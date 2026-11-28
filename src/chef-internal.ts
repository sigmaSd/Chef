import * as path from "@std/path";
import {
  debugTime,
  extractGithubRepo,
  getChefBasePath,
} from "./internal_utils.ts";
import type { Recipe } from "../mod.ts";
import { ChefDatabase } from "./database.ts";
import { DesktopFileManager } from "./desktop.ts";
import { BinaryRunner } from "./binary-runner.ts";
import { BinaryUpdater } from "./binary-updater.ts";
import { type CommandHandlers, parseAndExecute } from "./commands/commands.ts";
import denoJson from "../deno.json" with { type: "json" };
import { ChefPaths } from "./paths.ts";
import { SettingsManager } from "./settings.ts";
import { ProviderManager } from "./providers.ts";
import { pooledMap } from "@std/async/pool";

/**
 * Main internal coordinator class for Chef
 * This class coordinates between all the different components
 */
export class ChefInternal {
  chefPath: string = Deno.mainModule;
  recipes: Recipe[] = [];
  isBusy = false;

  #scriptName: string | null = null;
  #paths?: ChefPaths;
  #settings?: SettingsManager;
  #providers?: ProviderManager;

  async init(options: { paths?: ChefPaths } = {}) {
    if (this.#scriptName) return;

    const fullPath = this.chefPath.startsWith("file://")
      ? path.fromFileUrl(this.chefPath)
      : this.chefPath;

    const name = path.basename(fullPath, path.extname(fullPath)) || "default";

    // Use a hash of the full path to ensure uniqueness
    const data = new TextEncoder().encode(fullPath);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hashHex = hashArray
      .slice(0, 4) // Use first 4 bytes for a short hash
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    this.#scriptName = `${name}-${hashHex}`;
    this.#paths = options.paths ??
      new ChefPaths(this.#scriptName);
    this.#settings = new SettingsManager(this.database);
    this.#providers = new ProviderManager(this.database);
  }

  // Getters for extracted managers
  get paths(): ChefPaths {
    if (!this.#paths) throw new Error("ChefInternal not initialized");
    return this.#paths;
  }

  get settings(): SettingsManager {
    if (!this.#settings) throw new Error("ChefInternal not initialized");
    return this.#settings;
  }

  get providers(): ProviderManager {
    if (!this.#providers) throw new Error("ChefInternal not initialized");
    return this.#providers;
  }

  // Get the script name for namespacing
  get scriptName() {
    if (!this.#scriptName) {
      throw new Error("ChefInternal not initialized. Call init() first.");
    }
    return this.#scriptName;
  }

  /**
   * Get a valid appId for GTK based on the script name
   */
  getAppId = () => {
    const sanitized = this.scriptName
      .toLowerCase()
      .replace(/[^a-z0-9.-]/g, "-")
      .replace(/^-+|-+$/g, "")
      .replace(/^([0-9])/, "n$1");
    return `io.github.sigmasd.chef.${sanitized}`;
  };

  // Re-map path properties for backward compatibility within this class
  get scriptDir() {
    return this.paths.scriptDir;
  }
  get binPath() {
    return this.paths.binPath;
  }
  get iconsPath() {
    return this.paths.iconsPath;
  }
  get dbPath() {
    return this.paths.dbPath;
  }
  get exportsPath() {
    return this.paths.exportsPath;
  }

  // Lazy initialization of service classes
  #database?: ChefDatabase;
  public get database() {
    if (this.#database) return this.#database;
    const dbPath = this.#paths ? this.#paths.dbPath : path.join(
      getChefBasePath(),
      this.#scriptName || "default",
      "db.json",
    );
    Deno.mkdirSync(path.dirname(dbPath), { recursive: true });
    return this.#database = new ChefDatabase(dbPath, this.recipes);
  }

  #desktopManager?: DesktopFileManager;
  private get desktopManager() {
    return this.#desktopManager ??= new DesktopFileManager(
      this.iconsPath,
      this.chefPath,
      this.recipes,
      this.getAppId(),
      this.scriptName,
      this.database,
    );
  }

  #binaryRunner?: BinaryRunner;
  private get binaryRunner() {
    return this.#binaryRunner ??= new BinaryRunner(
      this.binPath,
      this.database,
      this.recipes,
    );
  }

  #binaryUpdater?: BinaryUpdater;
  private get binaryUpdater() {
    return this.#binaryUpdater ??= new BinaryUpdater(
      this.binPath,
      this.database,
      this.recipes,
      this.desktopManager,
    );
  }

  /**
   * Add multiple recipes at once
   */
  addMany = (recipes: Recipe[]) => {
    for (const recipe of recipes) this.add(recipe);
  };

  /**
   * Add a single recipe
   */
  add = (recipe: Recipe) => {
    if (this.recipes.some((r) => r.name === recipe.name)) {
      throw new Error(`Recipe with name "${recipe.name}" already exists.`);
    }
    if (recipe.desktopFile?.icon && recipe.desktopFile?.iconPath) {
      throw new Error(
        `Recipe "${recipe.name}" has both desktopFile.icon and desktopFile.iconPath — use only one icon source`,
      );
    }
    this.recipes.push(recipe);
  };

  /**
   * Add an external provider
   */
  addProvider = (name: string, command: string) => {
    this.database.addProvider({ name, command });
  };

  /**
   * Remove an external provider
   */
  removeProvider = (name: string) => {
    this.database.removeProvider(name);
  };

  /**
   * List all registered providers
   */
  getProviders = () => {
    return this.providers.getProviders();
  };

  /**
   * Fetch recipes from all registered providers and add them to internal list
   */
  refreshRecipes = async (
    signal?: AbortSignal,
    options: { only?: string[] } = {},
  ) => {
    try {
      const nativeRecipes = this.recipes.filter((r) =>
        !(r.provider && r._dynamic)
      );

      // Fast path: only native recipes were requested, so skip providers
      // and only refresh the requested recipes.
      if (options.only && options.only.length > 0) {
        const targets = options.only.map((name) =>
          nativeRecipes.find((r) => r.name === name)
        );
        if (targets.every((r) => r !== undefined)) {
          await this.#fetchLatestVersions(targets, signal);
          await this.#fetchCurrentVersions(targets);
          return;
        }
      }

      const quiet = !!options.only?.length;
      const registeredProviders = this.providers.getProviders();
      if (!quiet && registeredProviders.length > 0) {
        console.log(
          `📡 Querying ${registeredProviders.length} provider(s)…`,
        );
      }
      if (!quiet && nativeRecipes.length > 4) {
        console.log(
          `🔎 Checking versions for ${nativeRecipes.length} native recipes…`,
        );
      }

      const [providerRecipes] = await Promise.all([
        this.providers.getProviderRecipes(
          (name, opts) => this.getVersions(name, opts),
          signal,
        ),
        this.#fetchLatestVersions(nativeRecipes, signal),
      ]);

      // Name de-duplication: Native recipes always keep their name.
      // Provider recipes are prefixed if they collide with native or previous provider recipes.
      const seenNames = new Set(nativeRecipes.map((r) => r.name));
      for (const recipe of providerRecipes) {
        if (seenNames.has(recipe.name)) {
          const originalName = recipe.name;
          // Use - as separator for cross-platform compatibility
          recipe.name = `${recipe.provider}-${originalName}`;

          // Extreme edge case: what if the prefixed name also collides?
          let counter = 1;
          const basePrefixedName = recipe.name;
          while (seenNames.has(recipe.name)) {
            recipe.name = `${basePrefixedName}-${counter}`;
            counter++;
          }
          if (!quiet) {
            console.warn(
              `⚠️ Name collision: renamed provider app "${originalName}" to "${recipe.name}"`,
            );
          }
        }
        seenNames.add(recipe.name);
      }

      this.recipes.splice(
        0,
        this.recipes.length,
        ...nativeRecipes,
        ...providerRecipes,
      );
      this.recipes.sort((a, b) => a.name.localeCompare(b.name));

      await this.#fetchCurrentVersions(this.recipes);

      if (!quiet && providerRecipes.length > 0) {
        console.log(
          `📡 Refreshed recipes: found ${providerRecipes.length} from providers`,
        );
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        return;
      }
      throw e;
    }
  };

  /**
   * Run versionCommand for the given recipes in parallel to detect current installed versions
   */
  #fetchCurrentVersions = async (recipes: Recipe[]): Promise<void> => {
    const vcResults = pooledMap(8, recipes, async (recipe) => {
      if (!recipe.versionCommand) return;
      recipe._currentVersion = undefined;
      try {
        const version = await recipe.versionCommand();
        if (version) recipe._currentVersion = version.trim();
      } catch {
        // versionCommand failed, leave _currentVersion undefined
      }
    });
    for await (const _ of vcResults) {
      // Just consume the stream so all versionCommand calls finish.
    }
  };

  /**
   * Concurrently fetch latest versions for the given native recipes.
   * Sets `recipe._latestVersion` on each recipe. Failures are swallowed.
   */
  #fetchLatestVersions = async (
    recipes: Recipe[],
    signal?: AbortSignal,
  ): Promise<void> => {
    const results = pooledMap(8, recipes, async (recipe) => {
      if (signal?.aborted) return;
      try {
        let latest = await recipe.version?.();
        if (!latest && recipe.versions) {
          const all = await recipe.versions({ page: 1 });
          latest = all[0];
        }
        // Keep the previous value if the lookup yielded nothing
        if (latest) recipe._latestVersion = latest;
      } catch {
        // Ignore errors
      }
    });
    for await (const _ of results) {
      // Just consume the stream
    }
  };

  /**
   * Install or update a single binary
   */
  installOrUpdate = async (
    name: string,
    options: {
      force?: boolean;
      allowNewVersions?: boolean;
      signal?: AbortSignal;
      dryRun?: boolean;
      version?: string;
    } = {},
  ) => {
    const { parentName } = BinaryRunner.parseSubName(name);
    await this.binaryUpdater.update({
      force: options.force,
      allowNewVersions: options.allowNewVersions,
      binary: [parentName],
      signal: options.signal,
      dryRun: options.dryRun,
      only: parentName,
      version: options.version,
    });
  };

  /**
   * Get all available versions of a binary
   */
  getVersions = async (
    name: string,
    options: { page?: number; signal?: AbortSignal } = {},
  ): Promise<string[]> => {
    const { parentName } = BinaryRunner.parseSubName(name);
    const recipe = this.recipes.find((r) => r.name === parentName);
    if (!recipe) return [];

    if (recipe.provider) {
      try {
        const msg = await this.providers.callProvider(
          recipe.provider,
          "versions",
          {
            name: name,
            page: options.page,
          },
          options.signal,
        ) as { success: boolean; data: unknown };

        if (msg.success && Array.isArray(msg.data)) {
          return msg.data as string[];
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          throw error;
        }
        console.error(
          `Failed to fetch versions from provider "${recipe.provider}":`,
          error,
        );
      }
      return [];
    }

    if (recipe.versions) {
      return await recipe.versions(options);
    }

    const latest = await recipe.version?.();
    return latest ? [latest] : [];
  };

  /**
   * Show changelog for a binary
   */
  changelog = async (name: string): Promise<void> => {
    const { parentName } = BinaryRunner.parseSubName(name);
    const recipe = this.recipes.find((r) => r.name === parentName);
    if (!recipe) {
      console.error(`App "${name}" not found.`);
      return;
    }

    let version: string | undefined;
    try {
      version = await recipe.version?.();
    } catch {
      // ignore
    }

    if (recipe.changelog) {
      const url = recipe.changelog({ latestVersion: version ?? "" });
      await this.#fetchAndDisplayChangelog(url, version);
      return;
    }

    const repo = extractGithubRepo(recipe);
    if (!repo) {
      console.error(
        `No changelog found for "${name}". Auto-search is only supported for GitHub-based apps.`,
      );
      return;
    }

    const changelogMdUrl =
      `https://raw.githubusercontent.com/${repo}/HEAD/CHANGELOG.md`;
    const changelogContent = await this.#fetchChangelogFromUrl(changelogMdUrl);

    if (changelogContent && version) {
      const section = this.#extractVersionSection(changelogContent, version);
      if (section) {
        console.log(`\n📋 CHANGELOG.md (${changelogMdUrl})\n`);
        console.log(section);
        return;
      }
    }

    const releaseTag = version?.startsWith("v") ? version : `v${version ?? ""}`;
    await this.#fetchGitHubRelease(repo, releaseTag);
  };

  async #fetchGitHubRelease(repo: string, tag: string): Promise<void> {
    try {
      const apiUrl =
        `https://api.github.com/repos/${repo}/releases/tags/${tag}`;
      const response = await fetch(apiUrl, {
        headers: { "User-Agent": "Chef-Package-Manager" },
      });

      if (!response.ok) {
        console.error(`No changelog found for this version.`);
        return;
      }

      const data = await response.json() as {
        body: string | null;
        html_url: string;
      };
      const body = data.body;

      if (body && body.trim()) {
        console.log(`\n📋 Release Notes (${data.html_url})\n`);
        console.log(body);
        return;
      }

      console.error(`No changelog found for this version.`);
    } catch {
      console.error(`No changelog found for this version.`);
    }
  }

  /**
   * URL of a binary's releases page: the recipe's `releasesUrl`, or the
   * GitHub releases page of the repo the recipe uses
   */
  getReleasesUrl = (name: string): string | undefined => {
    const { parentName } = BinaryRunner.parseSubName(name);
    const recipe = this.recipes.find((r) => r.name === parentName);
    if (!recipe) return undefined;
    if (recipe.releasesUrl) return recipe.releasesUrl;
    const repo = extractGithubRepo(recipe);
    return repo ? `https://github.com/${repo}/releases` : undefined;
  };

  #extractVersionSection(content: string, version: string): string | null {
    const cleanVersion = version.startsWith("v") ? version.slice(1) : version;
    const patterns = [
      new RegExp(
        `##\\s+\\[?${
          version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        }?\\]?\\s*([\\s\\S]*?)(?=##\\s+\\d|###\\s+\\d|$)`,
        "i",
      ),
      new RegExp(
        `###\\s+${
          version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        }[^\\n]*\\n\\s*([\\s\\S]*?)(?=###\\s|##\\s)`,
        "i",
      ),
      new RegExp(
        `##\\s+${cleanVersion}\\s*\\n\\s*([\\s\\S]*?)(?=##\\s+\\d)`,
        "i",
      ),
      new RegExp(
        `^${
          version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        }\\s*$\\n([\\s\\S]*?)(?=^\\d|^[A-Z])`,
        "im",
      ),
    ];

    for (const pattern of patterns) {
      const match = content.match(pattern);
      if (match) {
        return match[0].trim();
      }
    }

    const lines = content.split("\n");
    let inSection = false;
    const sectionLines: string[] = [];
    let firstHeading = false;

    for (const line of lines) {
      if (!firstHeading && /^#+\s+/.test(line)) {
        firstHeading = true;
      }

      if (firstHeading && /^#+\s+/.test(line)) {
        const headingVersion = line.replace(/^#+\s*/, "").replace(/[\[\]]/g, "")
          .trim();
        const headingClean = headingVersion.startsWith("v")
          ? headingVersion.slice(1)
          : headingVersion;

        if (headingClean === cleanVersion || headingVersion === version) {
          inSection = true;
          sectionLines.push(line);
        } else if (inSection && /^#+\s+/.test(line)) {
          break;
        } else if (inSection) {
          sectionLines.push(line);
        }
      } else if (inSection) {
        sectionLines.push(line);
      }
    }

    if (sectionLines.length > 0) {
      return sectionLines.join("\n").trim();
    }

    return null;
  }

  async #fetchChangelogFromUrl(url: string): Promise<string | null> {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "Chef-Package-Manager" },
      });
      if (response.ok) {
        return await response.text();
      }
    } catch {
      // ignore
    }
    return null;
  }

  async #fetchAndDisplayChangelog(
    url: string,
    version?: string,
  ): Promise<void> {
    const githubMatch = url.match(
      /github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)\/releases\/tag\/([^\/\?#]+)/,
    );
    if (githubMatch) {
      const [, repo, tag] = githubMatch;
      await this.#fetchGitHubRelease(repo, decodeURIComponent(tag));
      return;
    }

    const blobMatch = url.match(
      /github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)\/blob\/([^\/]+)\/(.+)/,
    );
    if (blobMatch) {
      const [, repo, branch, path] = blobMatch;
      url = `https://raw.githubusercontent.com/${repo}/${branch}/${path}`;
    }

    const isRawFile = /\.(md|txt|markdown|text)(\?|$|#)/i.test(url) ||
      url.includes("/raw/") || url.includes("/blob/");

    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "Chef-Package-Manager" },
        redirect: "follow",
      });

      if (!response.ok) {
        console.log(
          `\n🔗 ${url}\n\nFailed to fetch. Open in a browser to view the changelog.`,
        );
        return;
      }

      const contentType = response.headers.get("content-type") || "";
      const text = await response.text();

      if (
        isRawFile || contentType.includes("text/plain") ||
        contentType.includes("text/markdown") || text.trim().startsWith("#")
      ) {
        if (version) {
          const section = this.#extractVersionSection(text, version);
          if (section) {
            console.log(`\n📋 ${url}\n`);
            console.log(section);
            return;
          }
        }
        console.log(`\n📋 ${url}\n`);
        console.log(text);
        return;
      }

      console.log(
        `\n🔗 ${url}\n\nThis appears to be an HTML page. Open the URL in a browser to view the changelog.`,
      );
    } catch {
      console.log(
        `\n🔗 ${url}\n\nFailed to fetch. Open in a browser to view the changelog.`,
      );
    }
  }

  /**
   * Update all binaries
   */
  updateAll = async (
    options: {
      force?: boolean;
      allowNewVersions?: boolean;
      signal?: AbortSignal;
      dryRun?: boolean;
    } = {},
  ) => {
    await this.binaryUpdater.update(options);
  };

  /**
   * Run a binary
   */
  runBin = async (name: string, args: string[]) => {
    return await this.binaryRunner.run(name, args);
  };

  /**
   * Run a binary in a terminal
   */
  runInTerminal = async (name: string, args: string[]) => {
    const binPath = await this.binaryRunner.getBinaryPath(name);
    if (!binPath) return;

    const { parentName } = BinaryRunner.parseSubName(name);
    const recipe = this.recipes.find((r) => r.name === parentName);
    let finalArgs = recipe?.cmdArgs ? [...recipe.cmdArgs] : [];
    finalArgs = finalArgs.concat(args);

    const terminalCommand = await this.settings.getTerminalCommand();
    const [termBin, ...termArgs] = terminalCommand.split(" ");

    try {
      const process = new Deno.Command(termBin, {
        args: [...termArgs, binPath, ...finalArgs],
      }).spawn();

      this.binaryRunner.trackProcess(name, process);
      return process;
    } catch (e) {
      console.error(`Failed to run in terminal: ${e}`);
    }
  };

  /**
   * Kill all running instances of a binary
   */
  killAll = (name: string) => {
    this.binaryRunner.killAll(name);
  };

  /**
   * Set a listener for binary status changes
   */
  setBinaryStatusListener = (
    listener: (name: string, running: boolean) => void,
  ) => {
    this.binaryRunner.setStatusListener(listener);
  };

  /**
   * Check if a binary is installed
   */
  isInstalled = (name: string) => {
    const { parentName } = BinaryRunner.parseSubName(name);
    const recipe = this.recipes.find((r) => r.name === parentName);
    if (recipe?._currentVersion && recipe._currentVersion !== "-") {
      return true;
    }
    if (recipe?.provider) {
      return false;
    }
    return this.database.isInstalled(parentName);
  };

  /**
   * Get the installed version of a binary
   */
  getVersion = (name: string) => {
    const { parentName } = BinaryRunner.parseSubName(name);
    const recipe = this.recipes.find((r) => r.name === parentName);
    if (recipe?._currentVersion) {
      return recipe._currentVersion;
    }
    if (recipe?.provider) {
      return undefined;
    }
    return this.database.getVersion(parentName);
  };

  /**
   * Check if a binary needs updating
   */
  checkUpdate = async (name: string) => {
    const { parentName } = BinaryRunner.parseSubName(name);
    const recipe = this.recipes.find((r) => r.name === parentName);
    if (!recipe) return { needsUpdate: false };

    if (recipe.provider) {
      const current = recipe._currentVersion;
      const latest = recipe._latestVersion;
      const hasLatest = latest && latest !== "-";

      return {
        needsUpdate: !!(hasLatest && current !== latest),
        currentVersion: current ?? "-",
        latestVersion: latest ?? "-",
      };
    }

    const currentVersion = recipe._currentVersion ??
      this.database.getVersion(recipe.name);
    try {
      let latestVersion = recipe._latestVersion ?? await recipe.version?.();

      if (!latestVersion && recipe.versions) {
        const all = await recipe.versions({ page: 1 });
        latestVersion = all[0];
      }

      if (!latestVersion) {
        return { needsUpdate: false };
      }

      return {
        needsUpdate: currentVersion !== latestVersion,
        currentVersion,
        latestVersion,
      };
    } catch (e) {
      console.warn(`Failed to check version for ${recipe.name}:`, e);
      return { needsUpdate: false };
    }
  };

  /**
   * Main entry point - parse arguments and execute commands
   */
  start = async (args: string[]) => {
    await this.init();
    await this.desktopManager.refreshGui().catch((e) =>
      console.error("Failed to refresh Chef desktop file:", e)
    );

    const handlers: CommandHandlers = {
      run: async (name: string, binArgs: string[]) => {
        const { parentName } = BinaryRunner.parseSubName(name);
        const isNative = this.recipes.some((r) => r.name === parentName);
        if (name && !isNative && !this.database.isInstalled(parentName)) {
          await this.refreshRecipes();
        }

        const process = await this.binaryRunner.run(name, binArgs);
        if (process instanceof Deno.ChildProcess) {
          await process.status;
        }
      },
      list: async () => {
        await this.refreshRecipes();
        debugTime("before binaryRunner.list()");
        await this.binaryRunner.list();
        debugTime("after binaryRunner.list() returned");
      },
      update: async (options) => {
        const binaries = options.only ? [options.only] : options.binary ?? [];
        await this.refreshRecipes(undefined, {
          only: binaries.map((b) => BinaryRunner.parseSubName(b).parentName),
        });
        if (binaries.length > 0) {
          for (const name of binaries) {
            await this.installOrUpdate(name, {
              force: options.force,
              dryRun: options.dryRun,
            });
          }
        } else {
          await this.updateAll({
            force: options.force,
            dryRun: options.dryRun,
          });
        }
      },
      uninstall: async (binary) => {
        for (const name of binary) {
          await this.uninstall(name);
        }
      },
      link: async (name: string, options?: { rename?: string }) => {
        await this.link(name, options);
      },
      unlink: async (name: string) => {
        await this.unlink(name);
      },
      edit: () => {
        return this.edit();
      },
      gui: async (options) => {
        if (options?.install) {
          await this.desktopManager.installGui();
          await this.cleanup();
          Deno.exit(0);
        }
        if (options?.uninstall) {
          this.desktopManager.uninstallGui();
          await this.cleanup();
          Deno.exit(0);
        }
        const { startGui } = await import("./gui.ts");
        await startGui(this);
        await this.cleanup();
        Deno.exit(0);
      },
      createDesktop: async (name: string, options) => {
        await this.desktopManager.create(name, options);
      },
      removeDesktop: (name: string) => {
        this.desktopManager.remove(name);
      },
      providerAdd: (name, command) => {
        this.addProvider(name, command);
        console.log(`✅ Added provider "${name}"`);
      },
      providerRemove: (name) => {
        this.removeProvider(name);
        console.log(`✅ Removed provider "${name}"`);
      },
      providerList: () => {
        const providers = this.getProviders();
        if (providers.length === 0) {
          console.log("No providers registered.");
          return;
        }
        console.log("Registered Providers:");
        for (const p of providers) {
          console.log(`- ${p.name}: ${p.command}`);
        }
      },
      changelog: async (name: string) => {
        await this.changelog(name);
      },
    };

    await parseAndExecute(args, handlers);
    debugTime("parseAndExecute resolved");
  };

  /**
   * Close all provider sessions
   */
  cleanup = async () => {
    if (this.#providers) {
      debugTime("ChefInternal.cleanup() start");
      await this.#providers.cleanup();
      debugTime("ChefInternal.cleanup() end");
    }
  };

  /**
   * Uninstall a binary
   */
  uninstall = async (
    name: string,
    options: { signal?: AbortSignal } = {},
  ) => {
    const { parentName } = BinaryRunner.parseSubName(name);
    const targetName = parentName;

    const recipe = this.recipes.find((r) => r.name === targetName);
    if (recipe?.provider) {
      console.log(
        `🗑️ Uninstalling "${targetName}" (via ${recipe.provider})...`,
      );
      try {
        const msg = await this.providers.callProvider(
          recipe.provider,
          "remove",
          { name: targetName },
          options.signal,
        ) as { success: boolean };

        if (msg.success) {
          console.log(`✅ Successfully uninstalled "${targetName}"`);
          await this.refreshRecipes(options.signal);
        } else {
          console.error(`❌ Failed to uninstall "${targetName}"`);
        }
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") throw e;
        console.error(`Failed to uninstall ${targetName}:`, e);
      }
      return;
    }

    const entry = this.database.getEntry(targetName);
    if (!entry) {
      console.error(`Binary "${name}" is not installed.`);
      return;
    }

    console.log(`🗑️ Uninstalling "${targetName}"...`);

    // Remove desktop file
    this.desktopManager.remove(targetName, { silent: true });

    // Remove all tracked export symlinks that still point into this instance
    if (entry.exportLinks?.length) {
      for (const linkName of entry.exportLinks) {
        const exeExt = Deno.build.os === "windows" ? ".exe" : "";
        const linkPath = path.join(this.exportsPath, linkName + exeExt);
        try {
          const owner = await this.#exportOwner(linkPath);
          if (owner.kind === "ours") {
            await Deno.remove(linkPath);
          } else if (owner.kind === "foreign") {
            console.log(
              `ℹ️ Keeping export "${linkName}": it now points to ${owner.target}`,
            );
          }
        } catch {
          // Ignore
        }
      }
    }

    // Remove parent export symlink
    await this.unlink(name, { silent: true });

    if (!entry.extern) {
      const exeExtension = Deno.build.os === "windows" ? ".exe" : "";

      // Remove sub-binary symlinks first
      if (entry.subBinaries) {
        for (const sub of entry.subBinaries) {
          try {
            await Deno.remove(
              path.join(this.binPath, `${targetName}-${sub}${exeExtension}`),
            );
          } catch {
            // Ignore
          }
        }
      }

      // Remove primary binary file
      const binaryPath = path.join(this.binPath, targetName + exeExtension);
      try {
        await Deno.remove(binaryPath);
      } catch {
        // Ignore
      }

      // Remove directory if it was a directory install
      if (entry.dir) {
        try {
          const dirPath = path.join(this.binPath, entry.dir);
          await Deno.remove(dirPath, { recursive: true });
        } catch {
          // Ignore
        }
      }
    }

    // Remove from database
    this.database.removeBinary(targetName);

    console.log(`✅ Successfully uninstalled "${targetName}"`);
  };

  /**
   * Get the version of the Chef library being used
   */
  get chefVersion(): string {
    return denoJson.version;
  }

  /**
   * Get the path to the chef script for editing
   */
  edit = () => {
    if (this.chefPath.startsWith("file://")) {
      return path.fromFileUrl(this.chefPath);
    }
    return this.chefPath;
  };

  // Redirect settings methods to SettingsManager
  getEditorCommand = () => this.settings.getEditorCommand();
  setEditorCommand = (command: string) =>
    this.settings.setEditorCommand(command);
  getTerminalCommand = () => this.settings.getTerminalCommand();
  setTerminalCommand = (command: string) =>
    this.settings.setTerminalCommand(command);
  getStayInBackground = () => this.settings.getStayInBackground();
  setStayInBackground = (stay: boolean) =>
    this.settings.setStayInBackground(stay);
  getAutoUpdateCheck = () => this.settings.getAutoUpdateCheck();
  setAutoUpdateCheck = (auto: boolean) =>
    this.settings.setAutoUpdateCheck(auto);
  getBackgroundUpdateNotification = () =>
    this.settings.getBackgroundUpdateNotification();
  setBackgroundUpdateNotification = (notify: boolean) =>
    this.settings.setBackgroundUpdateNotification(notify);
  getSeenUpdates = () => this.settings.getSeenUpdates();
  setSeenUpdates = (keys: string[]) => this.settings.setSeenUpdates(keys);
  getMutedUpdates = () => this.settings.getMutedUpdates();
  setMutedUpdates = (keys: string[]) => this.settings.setMutedUpdates(keys);

  /**
   * Create a symlink to a binary in the exports directory
   */
  link = async (name: string, options?: { rename?: string }) => {
    const { parentName, subName } = BinaryRunner.parseSubName(name);
    const recipe = this.recipes.find((r) => r.name === parentName);
    if (!recipe) {
      console.error(`Recipe "${parentName}" not found`);
      return;
    }

    const db = this.database;
    if (!db.isInstalled(parentName)) {
      console.error(
        `Binary "${parentName}" is not installed. Run 'chef update' first.`,
      );
      return;
    }

    const entry = db.getEntry(parentName);
    if (!subName && entry?.subBinaries?.length) {
      console.error(
        `"${parentName}" has multiple binaries. Pick one:\n`,
      );
      for (const sub of entry.subBinaries) {
        console.log(`  chef link ${parentName}/${sub}`);
      }
      return;
    }

    await Deno.mkdir(this.exportsPath, { recursive: true });

    const exeExtension = Deno.build.os === "windows" ? ".exe" : "";
    const baseName = subName ?? name;
    const linkName = options?.rename ?? baseName;
    const binaryPath = subName
      ? path.join(this.binPath, `${parentName}-${subName}${exeExtension}`)
      : path.join(this.binPath, name + exeExtension);
    const linkPath = path.join(this.exportsPath, linkName + exeExtension);

    try {
      const existing = await this.#exportOwner(linkPath);
      if (existing.kind === "file") {
        console.error(
          `"${linkPath}" exists and is not a symlink, refusing to replace it`,
        );
        return;
      }
      if (existing.kind === "foreign") {
        console.warn(
          `⚠️ "${linkName}" pointed to ${existing.target}, which is not managed by this Chef instance (${this.scriptName}). Replacing it.`,
        );
      }
      if (existing.kind !== "missing") await Deno.remove(linkPath);

      await Deno.symlink(binaryPath, linkPath);

      // Track in DB
      const entry2 = db.getEntry(parentName);
      if (entry2) {
        const links = entry2.exportLinks ?? [];
        if (!links.includes(linkName)) {
          links.push(linkName);
          db.setEntry(parentName, { ...entry2, exportLinks: links });
        }
      }

      console.log(`✅ Created symlink for "${linkName}"`);
      console.log(`📂 Exports directory: ${this.exportsPath}`);
      console.log(`🔗 Symlink created: ${linkPath} -> ${binaryPath}`);
      console.log();
      console.log(
        `💡 To use "${linkName}" from anywhere, add exports to your PATH:`,
      );
      console.log(`   export PATH="${this.exportsPath}:$PATH"`);
      console.log();
      console.log(`📝 Add this line to your shell config file:`);
      console.log(`   ~/.bashrc, ~/.zshrc, ~/.config/fish/config.fish, etc.`);
    } catch (error) {
      console.error(`Failed to create symlink: ${error}`);
    }
  };

  /**
   * Remove a symlink from the exports directory
   */
  unlink = async (name: string, options: { silent?: boolean } = {}) => {
    const { parentName, subName } = BinaryRunner.parseSubName(name);
    const recipe = this.recipes.find((r) => r.name === parentName);
    if (!recipe) {
      if (!options.silent) console.error(`Recipe "${parentName}" not found`);
      return;
    }

    const entry = this.database.getEntry(parentName);
    if (!subName && entry?.subBinaries?.length) {
      if (!options.silent) {
        console.error(
          `"${parentName}" has multiple binaries. Pick one:\n`,
        );
        for (const sub of entry.subBinaries) {
          console.log(`  chef unlink ${parentName}/${sub}`);
        }
      }
      return;
    }

    const exeExtension = Deno.build.os === "windows" ? ".exe" : "";
    const linkName = subName ?? name;
    const linkPath = path.join(this.exportsPath, linkName + exeExtension);

    try {
      const owner = await this.#exportOwner(linkPath);
      if (owner.kind === "missing") {
        throw new Deno.errors.NotFound(linkPath);
      }
      if (owner.kind === "file") {
        if (!options.silent) {
          console.error(`"${linkName}" exists but is not a symlink`);
        }
        return;
      }
      if (owner.kind === "foreign") {
        // The export was taken over elsewhere; stop tracking it, but leave it
        this.#untrackExportLink(parentName, linkName);
        if (!options.silent) {
          console.error(
            `"${linkName}" points to ${owner.target}, which is not managed by this Chef instance (${this.scriptName}). Not removing it.`,
          );
        }
        return;
      }

      await Deno.remove(linkPath);
      this.#untrackExportLink(parentName, linkName);

      if (!options.silent) {
        console.log(`✅ Removed symlink for "${linkName}"`);
        console.log(`📂 From: ${this.exportsPath}`);
      }
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) {
        if (!options.silent) {
          console.error(`Symlink for "${linkName}" does not exist`);
        }
      } else {
        if (!options.silent) {
          console.error(`Failed to remove symlink: ${error}`);
        }
      }
    }
  };

  #untrackExportLink(parentName: string, linkName: string) {
    const entry = this.database.getEntry(parentName);
    if (entry?.exportLinks?.includes(linkName)) {
      const links = entry.exportLinks.filter((l) => l !== linkName);
      this.database.setEntry(parentName, { ...entry, exportLinks: links });
    }
  }

  /**
   * Classify an exports-directory entry. The exports directory is shared by
   * every Chef instance, so a link may point into another instance's bin dir.
   */
  async #exportOwner(linkPath: string): Promise<
    | { kind: "missing" }
    | { kind: "file" }
    | { kind: "ours" | "foreign"; target: string }
  > {
    let stat: Deno.FileInfo;
    try {
      stat = await Deno.lstat(linkPath);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return { kind: "missing" };
      throw error;
    }
    if (!stat.isSymlink) return { kind: "file" };

    const target = path.resolve(
      path.dirname(linkPath),
      await Deno.readLink(linkPath),
    );
    const ours = path.dirname(target) === path.resolve(this.binPath);
    return { kind: ours ? "ours" : "foreign", target };
  }
}
