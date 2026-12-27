// The commands in the terminal: a link per command in a folder of the PATH (src/paths.ts `bin`). A plain symlink, so that
// running a program never goes through Chef; a small script when it has arguments or variables to pass, and always on
// Windows, where links need rights. Chef only ever replaces or removes what it wrote.

import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const windows = process.platform === "win32";
const MARK = "chef-launcher"; // `# chef-launcher <app>`, the script's second line

export type Command = { app: string; command: string; program: string; args: string[]; env: Record<string, string> };

export function linkPath(bin: string, command: string): string {
  return join(bin, windows ? `${command}.cmd` : command);
}

/** Whose link is there: an app of Chef's, "other" for a file that isn't Chef's, undefined for nothing. */
export function linkOwner(apps: string, path: string): string | undefined {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return undefined;
  if (info.isSymbolicLink()) {
    const inside = relative(apps, resolve(dirname(path), readlinkSync(path)));
    return inside.startsWith("..") || resolve(inside) === inside ? "other" : inside.split(sep)[0]!;
  }
  if (!info.isFile() || info.size > 64_000) return "other";
  return readFileSync(path, "utf8").match(new RegExp(`${MARK} (\\S+)`))?.[1] ?? "other";
}

const shQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

function script({ app, program, args, env }: Command): string {
  if (windows) {
    // in a .cmd: % doubled; and quotes can't be escaped reliably, so they are refused
    const q = (text: string) => {
      if (/["\r\n]/.test(text)) throw new Error(`${app}: Windows can't pass this on: ${text}`);
      return `"${text.replaceAll("%", "%%")}"`;
    };
    const sets = Object.entries(env).map(([k, v]) => `set ${q(`${k}=${v}`)}`);
    return [
      "@echo off",
      `rem ${MARK} ${app}`,
      "setlocal",
      ...sets,
      `${[program, ...args].map(q).join(" ")} %*`,
      "",
    ].join("\r\n");
  }
  const sets = Object.entries(env).map(([k, v]) => `export ${k}=${shQuote(v)}`);
  return ["#!/bin/sh", `# ${MARK} ${app}`, ...sets, `exec ${[program, ...args].map(shQuote).join(" ")} "$@"`, ""].join(
    "\n",
  );
}

/** Puts a command in place, over an older one of the same app. False when something else has its name. */
export function link(apps: string, bin: string, command: Command): boolean {
  const path = linkPath(bin, command.command);
  const owner = linkOwner(apps, path);
  if (owner !== undefined && owner !== command.app) return false;
  mkdirSync(bin, { recursive: true });
  // written beside, then renamed: the command never misses, even for a moment
  const next = `${path}.chef-new`;
  rmSync(next, { force: true });
  if (windows || command.args.length > 0 || Object.keys(command.env).length > 0) {
    writeFileSync(next, script(command));
    if (!windows) chmodSync(next, 0o755);
  } else symlinkSync(command.program, next);
  renameSync(next, path);
  return true;
}

/** Removes an app's command, if it is still its own. */
export function unlink(apps: string, bin: string, app: string, command: string): void {
  const path = linkPath(bin, command);
  if (linkOwner(apps, path) === app) rmSync(path, { force: true });
}
