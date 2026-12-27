// The programs of the Chef before this one (written in Deno, up to 0.101), to bring over: its recipes can't run here, but
// the site has most of them. It kept everything in ~/.cache/chef/<name>/, with a db.json, the commands' links in
// ~/.cache/chef/exports. Nothing of it is deleted: what would hide the new commands or menu entries is moved aside.

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { isRecipeName } from "./check.ts";
import { menuFolder } from "./menu.ts";
import type { Provider } from "./providers.ts";

export type Before = { programs: string[]; providers: Provider[]; background: boolean };

/** Its folder; none for a Chef kept in a folder of its own (tests, trials) unless said. */
export function folderBefore(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.CHEF_BEFORE) return env.CHEF_BEFORE;
  if (env.CHEF_HOME) return undefined;
  if (process.platform === "win32") return env.LOCALAPPDATA && join(env.LOCALAPPDATA, "chef");
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "chef");
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "chef");
}

export function readBefore(folder: string | undefined): Before | undefined {
  if (!folder || !existsSync(folder)) return undefined;
  // one for each recipes' file it was started from: the last used is the one
  const last = readdirSync(folder)
    .map((name) => join(folder, name, "db.json"))
    .filter((path) => existsSync(path))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!last) return undefined;
  let db: Record<string, unknown>;
  try {
    db = JSON.parse(readFileSync(last, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  // "extern": it came from a provider, which still has it
  const programs = Object.entries(db)
    .filter(
      ([name, entry]) => isRecipeName(name) && typeof entry === "object" && entry !== null && !("extern" in entry),
    )
    .map(([name]) => name)
    .sort();
  const providers = (Array.isArray(db._providers) ? (db._providers as Record<string, unknown>[]) : []).flatMap((p) =>
    typeof p?.name === "string" && typeof p.command === "string" ? [{ name: p.name, command: p.command }] : [],
  );
  const settings = (db._settings ?? {}) as Record<string, unknown>;
  return { programs, providers, background: settings.stayInBackground === "true" };
}

/** Moves the old links and menu entry of a program, now installed here, into `aside`; tells whether there were any. */
export function setAside(
  folder: string | undefined,
  app: string,
  commands: string[],
  aside: string,
  menu = menuFolder(),
): boolean {
  if (!folder || !existsSync(folder)) return false;
  let moved = false;
  // written anew, then removed: the folders may be on different disks, and a link may lead nowhere
  const move = (path: string, name: string) => {
    mkdirSync(aside, { recursive: true });
    rmSync(join(aside, name), { force: true });
    if (lstatSync(path).isSymbolicLink()) symlinkSync(readlinkSync(path), join(aside, name));
    else copyFileSync(path, join(aside, name));
    unlinkSync(path);
    moved = true;
  };
  for (const command of commands) {
    const link = join(folder, "exports", command);
    if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(link).startsWith(folder + sep))
      move(link, command);
  }
  if (process.platform !== "linux" || !existsSync(menu)) return moved;
  for (const file of readdirSync(menu)) {
    if (!file.endsWith(".desktop")) continue;
    const path = join(menu, file);
    const exec = existsSync(path) ? /^Exec=(.*)$/m.exec(readFileSync(path, "utf8"))?.[1] : undefined;
    if (exec?.includes(`${folder}/`) && ` ${exec} `.includes(` run ${app} `)) move(path, file);
  }
  return moved;
}
