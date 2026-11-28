import * as infer from "@sigmasd/infer";
import * as path from "@std/path";
import { expect, isUrl } from "./utils.ts";

const DEBUG_TIMING = Deno.env.get("CHEF_DEBUG_TIMING") === "1";
let debugAnchor = 0;
export function debugTime(label: string) {
  if (!DEBUG_TIMING) return;
  if (!debugAnchor) debugAnchor = performance.now();
  console.error(
    `[debug t=${(performance.now() - debugAnchor).toFixed(1)}ms] ${label}`,
  );
}

export function getChefBasePath() {
  return path.join(
    cacheDir() ?? expect("cache dir not found"),
    "chef",
  );
}

export function getVersionFromUrl(text: string): string | undefined {
  const match = text.match(/@sigmasd\/chef[@/]([0-9]+\.[0-9]+\.[0-9]+[^"'/]*)/);
  return match ? match[1] : undefined;
}

export function buildSubpathExports(
  denoJson: unknown,
): Record<string, string> {
  const exports = (denoJson as { exports?: unknown } | undefined)?.exports;
  if (typeof exports === "string") {
    const target = exports.startsWith("./")
      ? `/${exports.slice(2)}`
      : `/${exports}`;
    return target === "/mod.ts" ? { "/mod.ts": "" } : { [target]: "" };
  }
  if (typeof exports !== "object" || exports === null) return {};
  const map: Record<string, string> = {};
  for (
    const [key, value] of Object.entries(exports as Record<string, unknown>)
  ) {
    let target: string;
    if (typeof value === "string") {
      target = value;
    } else if (
      typeof value === "object" && value !== null && "import" in value &&
      typeof value.import === "string"
    ) {
      target = value.import;
    } else {
      continue;
    }
    const targetPath = target.startsWith("./")
      ? `/${target.slice(2)}`
      : `/${target}`;
    const subpath = key === "." ? "" : `/${key.replace(/^\.\//, "")}`;
    map[targetPath] = subpath;
  }
  return map;
}

export function jsrSpecifier(
  url: string,
  subpathExports?: Record<string, string>,
): string | undefined {
  const match = url.match(
    /^https:\/\/jsr\.io\/(@[^/]+\/[^/]+)\/([^/]+)(\/.*)?$/,
  );
  if (!match) return undefined;
  const [, pkg, version, rest = ""] = match;
  if (!/^[0-9]+\.[0-9]+\.[0-9]+/.test(version)) return undefined;
  const path = rest === "/mod.ts" ? "" : subpathExports?.[rest] ?? rest;
  return `jsr:${pkg}@${version}${path}`;
}

export async function ensureDefaultChefFile(
  libUrl: string,
  utilsUrl: string,
  subpathExports?: Record<string, string>,
): Promise<string> {
  const basePath = getChefBasePath();
  const isLocal = libUrl.startsWith("file://");
  const scriptName = isLocal ? "cheflocaldefault" : "chefjsrdefault";
  const scriptDir = path.join(basePath, scriptName);
  const defaultChefPath = path.join(scriptDir, `${scriptName}.ts`);

  try {
    await Deno.stat(defaultChefPath);
    if (!isLocal) {
      const content = await Deno.readTextFile(defaultChefPath);
      const fileVersion = getVersionFromUrl(content);
      const runningVersion = getVersionFromUrl(libUrl);

      if (fileVersion && runningVersion) {
        const [{ statusMessage }, semver] = await Promise.all([
          import("./ui.ts"),
          import("@std/semver"),
        ]);
        if (
          semver.greaterThan(
            semver.parse(runningVersion),
            semver.parse(fileVersion),
          )
        ) {
          const escaped = fileVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          let newContent = content.replace(
            new RegExp(
              `(jsr:)?(?:https://jsr\\.io/)?@sigmasd/chef[@/]${escaped}`,
              "g",
            ),
            `jsr:@sigmasd/chef@${runningVersion}`,
          );
          for (
            const [target, subpath] of Object.entries(
              subpathExports ?? {},
            )
          ) {
            newContent = newContent.replaceAll(
              `jsr:@sigmasd/chef@${runningVersion}${target}`,
              `jsr:@sigmasd/chef@${runningVersion}${subpath}`,
            );
          }
          if (newContent !== content) {
            await Deno.writeTextFile(defaultChefPath, newContent);
            statusMessage(
              "update",
              `Updated ${scriptName}.ts from version ${fileVersion} to ${runningVersion}`,
            );
          } else {
            statusMessage(
              "warning",
              `Could not update ${scriptName}.ts from version ${fileVersion} to ${runningVersion}`,
            );
          }
        }
      }
    }
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) {
      const template = `
import { Chef, $ } from "${jsrSpecifier(libUrl, subpathExports) ?? libUrl}";
import { getLatestGithubRelease } from "${
        jsrSpecifier(utilsUrl, subpathExports) ?? utilsUrl
      }";

const chef = new Chef();

chef.add({
  name: "irust",
  download: async ({ latestVersion }) => {
    await $.request(
      \`https://github.com/sigmaSd/IRust/releases/download/\${latestVersion}/irust-x86_64-unknown-linux-gnu\`,
    ).showProgress().pipeToPath();
    await Deno.chmod("./irust-x86_64-unknown-linux-gnu", 0o555);
    return {
      exe: "./irust-x86_64-unknown-linux-gnu",
    };
  },
  version: () => getLatestGithubRelease("sigmaSd/IRust"),
});

await chef.start(import.meta.url);
`.trim();
      await Deno.mkdir(scriptDir, { recursive: true });
      await Deno.writeTextFile(defaultChefPath, template);
    } else {
      throw err;
    }
  }
  return defaultChefPath;
}

// The cwd is process-global and recipes rely on it (relative downloads, `exe` paths),
// so concurrent calls (e.g. two updates started from the GUI) must run one at a time
let tempDirQueue: Promise<unknown> = Promise.resolve();

export function runInTempDir<T>(fn: () => Promise<T>): Promise<T> {
  const run = async () => {
    const currentDir = Deno.cwd();
    const tempDir = await Deno.makeTempDir();
    Deno.chdir(tempDir);
    try {
      return await fn();
    } finally {
      Deno.chdir(currentDir);
      await Deno.remove(tempDir, { recursive: true });
    }
  };
  const result = tempDirQueue.then(run);
  tempDirQueue = result.catch(() => {});
  return result;
}

// deno-lint-ignore no-namespace
export namespace Colors {
  export const lightGreen = "#00ff00";
  export const lightRed = "#ff0000";
  export const lightYellow = "#ffff00";
  export const blueMarine = "#00b0f0";
}

export async function copyDirRecursively(from: string, to: string) {
  await Deno.mkdir(to, { recursive: true });
  const readDir = Deno.readDir(from);
  for await (const entry of readDir) {
    const newFrom = path.join(from, entry.name);
    const newTo = path.join(to, entry.name);
    if (entry.isDirectory) {
      await copyDirRecursively(newFrom, newTo);
    } else {
      await Deno.copyFile(newFrom, newTo);
    }
  }
}

//https://deno.land/x/dir@1.5.2/cache_dir/mod.ts
export function cacheDir(): string | null {
  switch (Deno.build.os) {
    case "linux": {
      const xdg = Deno.env.get("XDG_CACHE_HOME");
      if (xdg) return xdg;
      const home = Deno.env.get("HOME");
      if (home) return `${home}/.cache`;
      break;
    }
    case "darwin": {
      const xdg = Deno.env.get("XDG_CACHE_HOME");
      if (xdg) return xdg;
      const home = Deno.env.get("HOME");
      if (home) return `${home}/Library/Caches`;
      break;
    }
    case "windows": {
      const xdg = Deno.env.get("XDG_CACHE_HOME");
      if (xdg) return xdg;
      return Deno.env.get("LOCALAPPDATA") ?? null;
    }
  }
  return null;
}

export async function getExt(iconPath: string) {
  const name = path.extname(iconPath);
  if (name) return name;

  const data = await fetch(iconPath);
  const header = await data.body?.getReader().read().then((d) => d.value);
  if (header) {
    const ext = infer.get(header)?.extension();
    if (ext) {
      return `.${ext}`;
    }
  }
}

export async function commandExists(cmd: string): Promise<boolean> {
  try {
    const process = new Deno.Command("which", {
      args: [cmd],
      stdout: "null",
      stderr: "null",
    });
    const { success } = await process.output();
    return success;
  } catch {
    return false;
  }
}

const DESKTOP_FIELD_CODES = new Set(["%f", "%F", "%u", "%U"]);

/** Whether `arg` is a desktop entry field code like `%F` (expanded by the launcher) */
export function isDesktopFieldCode(arg: string): boolean {
  return DESKTOP_FIELD_CODES.has(arg);
}

/**
 * Quote one argument for a desktop entry `Exec=` line, following the
 * freedesktop Desktop Entry spec: `%` becomes `%%`, arguments with reserved
 * characters are double-quoted, and backslashes get the extra string escape.
 * Field codes are returned unchanged.
 */
export function quoteDesktopExecArg(arg: string): string {
  if (isDesktopFieldCode(arg)) return arg;
  let quoted = arg.replaceAll("%", "%%");
  if (quoted === "" || /[\s"'\\><~|&;$*?#()`]/.test(quoted)) {
    quoted = `"${quoted.replace(/["`$\\]/g, "\\$&")}"`;
  }
  return quoted.replace(
    /[\\\n\t]/g,
    (c) => c === "\\" ? "\\\\" : c === "\n" ? "\\n" : "\\t",
  );
}

/**
 * Whether `icon` is an icon theme name (e.g. `utilities-system-monitor`) that
 * goes into `Icon=` as-is, rather than a URL or path to copy.
 */
export function isThemeIconName(icon: string): boolean {
  return !isUrl(icon) && !icon.includes("/");
}

/**
 * Finds the GitHub repo ("owner/repo") a recipe gets its releases from:
 * first a `getLatestGithubRelease("owner/repo")` / `getGithubReleases(...)`
 * call in its version functions, then a `github.com/owner/repo` URL in its
 * download or version functions.
 */
export function extractGithubRepo(
  recipe: {
    download: unknown;
    version?: unknown;
    versions?: unknown;
  },
): string | null {
  const sources = [recipe.version, recipe.versions, recipe.download]
    .filter((f): f is (...args: unknown[]) => unknown =>
      typeof f === "function"
    )
    .map((f) => f.toString());

  const helperPattern =
    /get(?:LatestGithubRelease|GithubReleases)\(\s*["'`]([\w.-]+\/[\w.-]+)["'`]/;
  for (const src of sources) {
    const match = src.match(helperPattern);
    if (match) return match[1];
  }

  // Skip hosts like api.github.com, whose paths are not owner/repo
  const urlPattern =
    /(?<![\w.-])(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?(?=[/"'`#?\s]|$)/;
  for (const src of [sources.at(-1), ...sources.slice(0, -1)]) {
    const match = src?.match(urlPattern);
    if (match) return match[1];
  }
  return null;
}
