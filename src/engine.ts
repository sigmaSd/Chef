// Chef itself, for the `chef` command and the window: finds recipes, asks them their version, builds them in the sandbox,
// checks what they made, and puts it in place. An installed version is never touched before the new one is complete.

import { join } from "node:path";
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "./files.ts";
import { checkChoices, checkDescription, type Description, isVersion, supports } from "./check.ts";
import { type Draft, readProject, writeProbe, writeRecipe } from "./draft.ts";
import { Library, type RecipeFile } from "./library.ts";
import { folderBefore, setAside } from "./before.ts";
import { link, linkPath, unlink } from "./links.ts";
import { addToMenu, removeFromMenu } from "./menu.ts";
import { checkCommands, compareManifests, hashManifest, type Manifest, readOutput } from "./output.ts";
import type { Paths } from "./paths.ts";
import { Providers } from "./providers.ts";
import { type Progress, readProgress } from "./progress.ts";
import { currentPlatform } from "./recipe.ts";
import { Sandbox, type SandboxPlaces } from "./sandbox.ts";
import { type Published, Site } from "./site.ts";
import { type Build, type Choices, folderOf, sha256, Store } from "./store.ts";

/** What a long piece of work tells while it goes. */
export type Watch = {
  onLog?: (line: string) => void;
  onProgress?: (progress: Progress) => void;
  signal?: AbortSignal;
};

export type Installed = { build: Build; /** What to tell the user: a command's name already taken… */ notes: string[] };

/** One program, for a list. */
export type Item = {
  name: string;
  description: string;
  origin: "own" | "site";
  installed: string | undefined;
  previous: string | undefined;
  latest: string | undefined;
  pinned: string | undefined;
  group: string | undefined;
  verified: boolean;
  /** The recipe isn't the one it was installed with (the user's own), or the site has a newer one (needs a yes). */
  recipeChanged: boolean;
  /** For the user's copy of a site's recipe: the site's has changed since. */
  siteMoved: boolean;
  hasUpdate: boolean;
};

/** The output isn't the one the site verified. */
export class MismatchError extends Error {
  differences: string[];
  constructor(name: string, version: string, differences: string[]) {
    super(`${name} ${version} isn't what the site verified: not installed`);
    this.differences = differences;
  }
}

/** The recipe changed since the user agreed to it. */
export class RecipeChangedError extends Error {
  before: string;
  after: string;
  constructor(name: string, before: string, after: string) {
    super(`The recipe of ${name} has changed: look at what changed before updating`);
    this.before = before;
    this.after = after;
  }
}

/** Turns pieces of output into lines, and takes the progress out of them. */
function lines({ onLog, onProgress }: Watch): (text: string) => void {
  let rest = "";
  return (text) => {
    const parts = (rest + text).split(/\r?\n/);
    rest = parts.pop()!;
    for (const part of parts) {
      const progress = readProgress(part);
      if (progress) onProgress?.(progress);
      else onLog?.(part);
    }
  };
}

export class Chef {
  readonly paths: Paths;
  readonly store: Store;
  readonly library: Library;
  readonly site: Site;
  readonly providers: Providers;
  #sandbox: Sandbox;
  #busy = new Map<string, Promise<unknown>>();

  constructor(paths: Paths, places: Omit<SandboxPlaces, "work">, site?: Site) {
    this.paths = paths;
    this.store = new Store(paths.data);
    this.library = new Library(paths, this.store);
    this.providers = new Providers(this.store);
    this.site = site ?? new Site(paths.cache);
    this.#sandbox = new Sandbox({ ...places, work: join(paths.cache, "work") });
  }

  /** What the sandbox needs that isn't here, in words: the site's recipes don't run until it is. */
  async missing(): Promise<string[]> {
    return await this.#sandbox.missing();
  }

  async stop(): Promise<void> {
    await Promise.allSettled(this.#busy.values());
    this.providers.stop();
    await this.#sandbox.stop();
    this.store.close();
  }

  #recipe(name: string): RecipeFile {
    const recipe = this.library.find(name);
    if (!recipe) throw new Error(`There is no recipe "${name}"`);
    return recipe;
  }

  /** One thing at a time per program. */
  async #alone<T>(name: string, work: () => Promise<T>): Promise<T> {
    if (this.#busy.has(name)) throw new Error(`${name} is being worked on already`);
    const running = work();
    this.#busy.set(name, running);
    try {
      return await running;
    } finally {
      this.#busy.delete(name);
    }
  }

  /** What a recipe says of itself; asked once per text. */
  async describe(recipe: RecipeFile, watch: Watch = {}): Promise<Description> {
    const known = this.store.description(recipe.hash);
    if (known) return known;
    const description = checkDescription(
      await this.#sandbox.run(recipe.path, { ask: "describe" }, (answer) => answer, {
        onLog: lines(watch),
        signal: watch.signal,
        timeoutMs: 60_000,
        trusted: recipe.origin === "own",
      }),
    );
    if (description.name !== recipe.name)
      throw new Error(`${recipe.name}.ts holds a recipe named "${description.name}": the two must be the same`);
    this.store.setDescription(recipe.hash, description);
    return description;
  }

  /** Asks a recipe its latest version. */
  async latest(name: string, watch: Watch = {}): Promise<string> {
    const recipe = this.#recipe(name);
    const { version } = (await this.#sandbox.run(recipe.path, { ask: "version" }, (answer) => answer, {
      onLog: lines(watch),
      signal: watch.signal,
      timeoutMs: 60_000,
      trusted: recipe.origin === "own",
    })) as { version?: unknown };
    if (!isVersion(version)) throw new Error(`The recipe of ${name} found no version`);
    this.store.setLatest(name, version);
    return version;
  }

  /** Versions to choose from. */
  async versions(name: string, page = 1): Promise<string[]> {
    const recipe = this.#recipe(name);
    const { versions } = (await this.#sandbox.run(recipe.path, { ask: "versions", page }, (answer) => answer, {
      timeoutMs: 60_000,
      trusted: recipe.origin === "own",
    })) as { versions?: unknown };
    return Array.isArray(versions) ? versions.filter(isVersion).slice(0, 200) : [];
  }

  /** Looks for newer versions of everything installed, a few at a time. Gives the names that couldn't be asked. */
  async checkUpdates(watch: Watch = {}): Promise<{ name: string; error: string }[]> {
    const names = this.store.installed().map((b) => b.app);
    const failed: { name: string; error: string }[] = [];
    let next = 0;
    await Promise.all([
      this.site.refresh(watch.signal).catch((error: unknown) => {
        failed.push({ name: "the recipes' site", error: String((error as Error).message) });
      }),
      this.providers.refresh(watch.signal).then((problems) => failed.push(...problems)),
      ...Array.from({ length: 6 }, async () => {
        for (let name = names[next++]; name !== undefined; name = names[next++]) {
          if (!this.library.find(name)) continue;
          const app = name;
          await this.latest(app, { signal: watch.signal }).catch((error: unknown) => {
            failed.push({ name: app, error: String((error as Error).message) });
          });
        }
      }),
    ]);
    return failed;
  }

  item(name: string): Item {
    const current = this.store.current(name);
    const recipe = this.library.find(name);
    const published = this.site.find(name);
    const choices = this.store.choices(name);
    const latest = this.store.latest(name)?.version;
    const base = this.store.editBase(name);
    const origin = recipe?.origin ?? current?.origin ?? "site";
    const known = recipe && this.store.description(recipe.hash);
    return {
      name,
      description: known?.description ?? current?.description.description ?? published?.description ?? "",
      origin,
      installed: current?.version,
      previous: this.store.previous(name)?.version,
      latest,
      pinned: choices.pinned,
      group: choices.group,
      verified: current?.verified ?? false,
      recipeChanged:
        origin === "site"
          ? recipe !== undefined && published !== undefined && published.hash !== recipe.hash
          : current !== undefined && recipe !== undefined && current.recipeHash !== recipe.hash,
      siteMoved: base !== undefined && published !== undefined && published.hash !== sha256(base),
      hasUpdate:
        current !== undefined && latest !== undefined && choices.pinned === undefined && latest !== current.version,
    };
  }

  /** Every program installed, or with a recipe of the user's. */
  items(): Item[] {
    const own = this.library.list().filter((r) => r.origin === "own");
    const names = new Set([...this.store.installed().map((b) => b.app), ...own.map((r) => r.name)]);
    return [...names].sort().map((name) => this.item(name));
  }

  /** Takes a site's recipe: what the user agrees to by installing it, or by accepting its change. */
  async takeFromSite(name: string): Promise<RecipeFile> {
    let published: Published | undefined = this.site.find(name);
    if (!published) published = (await this.site.refresh()).find((r) => r.name === name);
    if (!published) throw new Error(`There is no recipe "${name}"`);
    return this.library.write(name, "site", await this.site.text(published));
  }

  /** What changed in the site's recipe: its text as it is here (or as the user's copy started), and as the site has it. */
  async recipeChange(name: string): Promise<{ before: string; after: string } | undefined> {
    const published = this.site.find(name);
    if (!published) return undefined;
    const before = this.store.editBase(name) ?? this.library.read(name, "site")?.text;
    if (before === undefined || sha256(before) === published.hash) return undefined;
    return { before, after: await this.site.text(published) };
  }

  /** Installs a program, or updates it: its latest version unless told, or the one it is pinned to. */
  async install(name: string, { version, watch = {} }: { version?: string; watch?: Watch } = {}): Promise<Installed> {
    return await this.#alone(name, async () => {
      try {
        return await this.#install(name, version, watch);
      } catch (error) {
        // a first install that fails leaves nothing: not the site's recipe either, which may be another one next time
        if (!this.store.current(name)) this.library.remove(name, "site");
        throw error;
      }
    });
  }

  async #install(name: string, version: string | undefined, watch: Watch): Promise<Installed> {
    const recipe = this.library.find(name) ?? (await this.takeFromSite(name));
    const wanted = version ?? this.store.choices(name).pinned ?? (await this.latest(name, watch));
    if (!isVersion(wanted)) throw new Error(`"${wanted}" can't be a version`);
    const description = await this.describe(recipe, watch);
    if (!supports(description)) throw new Error(`${name} has no version for this computer (${currentPlatform()})`);
    const { build, isNew } = await this.#build(recipe, description, wanted, watch, async (out, made) => {
      const folder = join(this.paths.apps, name, made.folder);
      if (existsSync(folder)) return false;
      mkdirSync(join(this.paths.apps, name), { recursive: true });
      const beside = `${folder}.new`;
      rmSync(beside, { recursive: true, force: true });
      move(out, beside);
      renameSync(beside, folder);
      return true;
    });
    const before = this.store.current(name);
    this.store.use(build);
    const aside = join(this.paths.data, "before");
    const old = !before && setAside(folderBefore(), name, Object.keys(build.description.bin), aside);
    const notes = this.#place(build, before);
    if (old) notes.push(`The links of the Chef before are now in ${aside}`);
    if (isNew) this.#clean(name);
    return { build, notes };
  }

  /** Builds a recipe and shows what it makes, without installing it. */
  async test(name: string, { version, watch = {} }: { version?: string; watch?: Watch } = {}): Promise<Build> {
    const recipe = this.#recipe(name);
    const description = await this.describe(recipe, watch);
    const wanted = version ?? (await this.latest(name, watch));
    // in the sandbox even when it's the user's own: what others would get
    const { build } = await this.#build({ ...recipe, origin: "site" }, description, wanted, watch, async () => false);
    return build;
  }

  async #build(
    recipe: RecipeFile,
    description: Description,
    version: string,
    watch: Watch,
    keep: (out: string, build: Build) => Promise<boolean>,
  ): Promise<{ build: Build; isNew: boolean }> {
    const platform = currentPlatform();
    return await this.#sandbox.run(
      recipe.path,
      { ask: "build", version, platform },
      async (_, work) => {
        const out = join(work, "out");
        const manifest: Manifest = await readOutput(out);
        const bin = checkCommands(manifest, description.bin);
        if (description.desktop?.icon && !manifest[description.desktop.icon.replace(/^(\.\/)+/, "")])
          throw new Error(`The recipe didn't make its icon, ${description.desktop.icon}`);
        const outputHash = hashManifest(manifest);
        const lock = this.site.lock(recipe.hash, recipe.name, version, platform);
        if (lock && lock.output !== outputHash) {
          const known = this.store.builds(recipe.name).find((b) => b.outputHash === lock.output);
          throw new MismatchError(recipe.name, version, known ? compareManifests(known.manifest, manifest) : []);
        }
        const build: Build = {
          app: recipe.name,
          version,
          folder: folderOf(version, outputHash),
          recipeHash: recipe.hash,
          outputHash,
          verified: lock !== undefined,
          origin: recipe.origin,
          description: { ...description, bin },
          manifest,
          builtAt: Date.now(),
        };
        return { build, isNew: await keep(out, build) };
      },
      { onLog: lines(watch), signal: watch.signal, trusted: recipe.origin === "own" },
    );
  }

  /** Puts a version's commands and menu entry in place, and removes those only the version before had. */
  #place(build: Build, before: Build | undefined): string[] {
    const { apps, bin } = this.paths;
    const folder = join(apps, build.app, build.folder);
    const choices = this.store.choices(build.app);
    const notes: string[] = [];
    for (const command of Object.keys(before?.description.bin ?? {}))
      if (!Object.hasOwn(build.description.bin, command)) unlink(apps, bin, build.app, command);
    for (const [command, path] of Object.entries(build.description.bin)) {
      const done = link(apps, bin, {
        app: build.app,
        command,
        program: join(folder, path),
        args: [...build.description.args, ...(choices.args ?? [])],
        env: { ...build.description.env, ...choices.env },
      });
      if (!done)
        notes.push(`"${command}" isn't linked: ${linkPath(bin, command)} is there already, and isn't this app's`);
    }
    if (before?.description.desktop) removeFromMenu(build.app, before.description);
    if (!addToMenu(build.app, build.description, folder, choices))
      notes.push("There is already a menu entry of that name, which isn't Chef's");
    return notes;
  }

  /** Keeps the version in use and the one before; the others go. */
  #clean(name: string): void {
    const keep = new Set([this.store.current(name)?.folder, this.store.previous(name)?.folder]);
    const root = join(this.paths.apps, name);
    for (const folder of readdirSync(root)) {
      if (keep.has(folder)) continue;
      try {
        rmSync(join(root, folder), { recursive: true, force: true });
      } catch {
        continue; // still running (Windows): next time
      }
      this.store.forgetBuild(name, folder);
    }
  }

  /** Goes back to the version before, and stays there: the next "update all" would bring the other one back. */
  async rollback(name: string): Promise<Installed> {
    return await this.#alone(name, async () => {
      const before = this.store.current(name);
      const build = this.store.previous(name);
      if (!build || !existsSync(join(this.paths.apps, name, build.folder)))
        throw new Error(`${name} has no version to go back to`);
      this.store.use(build);
      const newest = this.store.latest(name)?.version === build.version;
      this.store.choose(name, { ...this.store.choices(name), pinned: newest ? undefined : build.version });
      return { build, notes: this.#place(build, before) };
    });
  }

  /** Removes a program. Its recipe stays when it is the user's own; the choices made for it always do. */
  async uninstall(name: string): Promise<void> {
    await this.#alone(name, async () => {
      const current = this.store.current(name);
      if (!current) throw new Error(`${name} isn't installed`);
      for (const command of Object.keys(current.description.bin))
        unlink(this.paths.apps, this.paths.bin, name, command);
      removeFromMenu(name, current.description);
      rmSync(join(this.paths.apps, name), { recursive: true, force: true });
      this.store.remove(name);
      this.library.remove(name, "site");
    });
  }

  /** Changes the choices made for a program, and applies them at once. */
  choose(name: string, change: Choices): string[] {
    this.store.choose(name, checkChoices({ ...this.store.choices(name), ...change }));
    const current = this.store.current(name);
    return current ? this.#place(current, current) : [];
  }

  /** Accepts the site's changed recipe. For a copy of the user's, `mine: false` drops it for the site's. */
  async acceptRecipe(name: string): Promise<void> {
    const recipe = await this.takeFromSite(name);
    if (this.library.read(name, "own")) this.library.remove(name, "own");
    await this.describe(recipe);
  }

  /** Keeps the user's copy, and stops saying the site's has changed until it does again. */
  async keepOwn(name: string): Promise<void> {
    const published = this.site.find(name);
    if (published && this.library.read(name, "own")) this.store.setEditBase(name, await this.site.text(published));
  }

  /** What another computer needs to get the same programs. */
  exportSetup(): string {
    const apps = this.store.installed().map((b) => ({
      name: b.app,
      version: b.version,
      recipe: b.recipeHash,
      output: { [currentPlatform()]: b.outputHash },
      choices: this.store.choices(b.app),
      own: b.origin === "own" ? this.library.read(b.app, "own")?.text : undefined,
    }));
    return `${JSON.stringify({ chef: 1, apps }, null, 2)}\n`;
  }

  /** Writes a recipe for a GitHub project, from its last release's files: a draft to look at, not yet saved. */
  async draft(link: string, watch: Watch = {}): Promise<Draft> {
    const project = await readProject(link);
    const mine = project.files[currentPlatform()];
    if (!mine)
      return { name: project.name, text: writeRecipe(project), note: "No file of the release is for this computer" };
    // unpacked as it is, in the sandbox, to see what is inside
    const probe = join(this.paths.cache, "draft.ts");
    writeFileSync(probe, writeProbe(project, mine));
    const made = await this.#sandbox.run(
      probe,
      { ask: "build", version: project.version, platform: currentPlatform() },
      (_, work) => readOutput(join(work, "out")),
      { onLog: lines(watch), signal: watch.signal },
    );
    return { name: project.name, text: writeRecipe(project, made) };
  }

  /** The user's own recipe, new or changed. */
  saveOwn(name: string, text: string): RecipeFile {
    return this.library.write(name, "own", text);
  }

  /** Writes the setup's own recipes and choices here; gives the names and versions to install. */
  importSetup(text: string): { name: string; version: string }[] {
    const setup = JSON.parse(text) as { chef?: unknown; apps?: unknown };
    if (setup.chef !== 1 || !Array.isArray(setup.apps)) throw new Error("This isn't a list of programs from Chef");
    return (setup.apps as { name: string; version: string; own?: string; choices?: Choices }[]).map((app) => {
      if (typeof app.own === "string" && !this.library.read(app.name, "own")) this.saveOwn(app.name, app.own);
      if (app.choices && !this.store.current(app.name)) this.store.choose(app.name, checkChoices(app.choices));
      return { name: app.name, version: app.version };
    });
  }

  /** Writes a log beside the cache, for "what happened?" after a failure. */
  saveLog(name: string, log: string): string {
    const folder = join(this.paths.cache, "logs");
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `${name}.log`);
    writeFileSync(path, log);
    return path;
  }
}

/** Moves a folder, copying when it is on another disk. */
function move(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  }
}
