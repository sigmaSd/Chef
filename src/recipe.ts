// What a recipe is: the types recipes are written against (re-exported by api.ts as "chef"), and the names Chef accepts.
// Used on both sides of the sandbox: runner.ts inside it, sandbox.ts and what installs outside.

/** The systems a recipe can build for, as `<os>-<cpu>`. */
export type Platform = `${"linux" | "macos" | "windows"}-${"x64" | "arm64"}`;

/** A menu entry for a program with a window. */
export type DesktopEntry = {
  /** The name in the menu (the recipe's name otherwise). */
  name?: string;
  comment?: string;
  /** Freedesktop categories, e.g. `["Development"]`. */
  categories?: string[];
  /** The icon, a path inside `out` (svg or png). */
  icon?: string;
  /** Which of `bin` it starts (the first otherwise). */
  bin?: string;
  /** Arguments for the menu entry only. */
  args?: string[];
  terminal?: boolean;
  /** The .desktop file's id, when the program expects one (its windows are matched by it). */
  id?: string;
};

export type BuildContext = {
  /** The version to build, one that `version()` or `versions()` gave. */
  version: string;
  platform: Platform;
  /** The folder to fill: everything in it is installed, nothing else is. It exists and is empty. */
  out: string;
};

export type Recipe = {
  /** Lower-case letters, digits, `.`, `_`, `-`. */
  name: string;
  description?: string;
  homepage?: string;
  /** The commands, as paths inside `out`: `"zola"`, or `{ zola: "bin/zola" }` to name them otherwise. */
  bin: string[] | Record<string, string>;
  /** The systems it builds for (all of them otherwise). */
  platforms?: Platform[];
  /** The latest version. */
  version: () => Promise<string | undefined> | string | undefined;
  /** Versions to choose from, newest first. */
  versions?: (options: { page: number }) => Promise<string[]> | string[];
  build: (context: BuildContext) => Promise<void> | void;
  changelog?: (version: string) => string;
  /** Always passed to the commands, before the user's own arguments. */
  args?: string[];
  /** Always set for the commands. */
  env?: Record<string, string>;
  desktop?: DesktopEntry;
};

/** Gives a recipe its types; it returns it as is. */
export function defineRecipe(recipe: Recipe): Recipe {
  return recipe;
}

const OS: Partial<Record<NodeJS.Platform, string>> = { linux: "linux", darwin: "macos", win32: "windows" };

/** This computer's platform. */
export function currentPlatform(): Platform {
  const os = OS[process.platform];
  if (!os || (process.arch !== "x64" && process.arch !== "arm64"))
    throw new Error(`Chef doesn't support ${process.platform}-${process.arch}`);
  return `${os}-${process.arch}` as Platform;
}

/** What differs from one platform to another: `pick(platform, { "linux-x64": "…", "macos-arm64": "…" })`. */
export function pick<T>(platform: Platform, choices: Partial<Record<Platform, T>>): T {
  const choice = choices[platform];
  if (choice === undefined) throw new Error(`This recipe has nothing for ${platform}`);
  return choice;
}
