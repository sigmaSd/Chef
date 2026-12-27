// Where Chef keeps things: one Chef per user, in each system's own places (docs/design.md). CHEF_HOME puts everything
// under one folder instead, for tests and trials.

import { homedir } from "node:os";
import { join } from "node:path";

export type Paths = {
  /** The user's own recipes, `<name>.ts`: theirs to edit and keep in git. */
  recipes: string;
  /** What Chef manages: the database, the site's recipes, the installed programs. */
  data: string;
  /** `<name>/<version>/`. */
  apps: string;
  /** The site's recipes in use, `<name>.ts`. */
  site: string;
  /** The links to the commands: a folder of the PATH. */
  bin: string;
  /** Downloads and work folders: safe to delete. */
  cache: string;
};

export function paths(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Paths {
  const home = homedir();
  let config: string, data: string, cache: string, bin: string;
  if (env.CHEF_HOME) {
    [config, data, cache, bin] = ["config", "data", "cache", "bin"].map((p) => join(env.CHEF_HOME!, p)) as [
      string,
      string,
      string,
      string,
    ];
  } else if (platform === "win32") {
    const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    config = join(env.APPDATA ?? join(home, "AppData", "Roaming"), "chef");
    data = join(local, "chef", "data");
    cache = join(local, "chef", "cache");
    bin = join(local, "chef", "bin");
  } else if (platform === "darwin") {
    config = join(home, "Library", "Application Support", "chef");
    data = join(config, "data");
    cache = join(home, "Library", "Caches", "chef");
    bin = join(home, ".local", "bin");
  } else {
    config = join(env.XDG_CONFIG_HOME || join(home, ".config"), "chef");
    data = join(env.XDG_DATA_HOME || join(home, ".local", "share"), "chef");
    cache = join(env.XDG_CACHE_HOME || join(home, ".cache"), "chef");
    bin = join(home, ".local", "bin");
  }
  return { recipes: join(config, "recipes"), data, apps: join(data, "apps"), site: join(data, "site"), bin, cache };
}
