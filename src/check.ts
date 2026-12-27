// What comes out of the sandbox is a stranger's writing: this reads a recipe's description, and says what is wrong with
// it, before anything else uses it.

import { currentPlatform, type DesktopEntry, type Platform } from "./recipe.ts";

/** A recipe's description, checked: what it says besides its functions. */
export type Description = {
  name: string;
  description: string;
  homepage: string;
  /** Command name → path inside the output. */
  bin: Record<string, string>;
  platforms: Platform[] | undefined;
  hasVersions: boolean;
  args: string[];
  env: Record<string, string>;
  desktop: DesktopEntry | undefined;
};

const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// what a command may be called: also a file's name on every system
const COMMAND = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

export function isRecipeName(name: string): boolean {
  if (name === "chef") return false; // its own command
  return NAME.test(name) && !name.endsWith(".") && !name.includes("..") && !WINDOWS_RESERVED.test(name);
}

/** Whether a version can be a folder's name (many tags have a `/` or `@`: see folderOf in store.ts). */
export function isVersion(version: unknown): version is string {
  return typeof version === "string" && /^[\x21-\x7e]{1,128}$/.test(version);
}

/** Whether a path given by a recipe stays inside the output, on every system. */
export function isInside(path: string): boolean {
  if (path === "" || /^[/\\]|^[A-Za-z]:|[\0\r\n]/.test(path)) return false;
  const parts = path.split(/[/\\]/).filter((p) => p !== "" && p !== ".");
  return parts.length > 0 && !parts.includes("..");
}

class Problem extends Error {}

function text(value: unknown, what: string, max = 500): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new Problem(`${what} must be text`);
  // one line, no control characters: it goes into terminals and .desktop files
  return value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .trim()
    .slice(0, max);
}

function list(value: unknown, what: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) throw new Problem(`${what} must be a list`);
  return value.map((v) => text(v, what, 2000));
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Problem(`${what} is wrong`);
  return value as Record<string, unknown>;
}

function url(value: unknown): string {
  const link = text(value, "homepage");
  return /^https?:\/\//.test(link) && URL.canParse(link) ? link : "";
}

export function checkDescription(raw: unknown): Description {
  const r = record(raw, "The recipe");
  const name = text(r.name, "name");
  if (!isRecipeName(name)) throw new Error(`"${name}" can't be a recipe's name: small letters, digits, ".", "_", "-"`);
  try {
    const bin: Record<string, string> = {};
    const pairs = Array.isArray(r.bin)
      ? r.bin.map((p) => [
          String(p)
            .split("/")
            .at(-1)!
            .replace(/\.(exe|cmd|bat)$/i, ""),
          p,
        ])
      : Object.entries(record(r.bin, "bin"));
    for (const [command, path] of pairs as [string, unknown][]) {
      if (!COMMAND.test(command) || WINDOWS_RESERVED.test(command))
        throw new Problem(`"${text(command, "bin")}" can't be a command's name`);
      if (typeof path !== "string" || !isInside(path)) throw new Problem(`bin: "${text(path, "bin")}" isn't in out`);
      if (Object.hasOwn(bin, command)) throw new Problem(`bin: "${command}" is there twice`);
      bin[command] = path;
    }
    if (Object.keys(bin).length === 0) throw new Problem("bin names no command");

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(record(r.env, "env"))) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Problem(`env: "${text(key, "env")}" can't be a variable`);
      env[key] = text(value, "env", 2000);
    }
    return {
      name,
      description: text(r.description, "description"),
      homepage: url(r.homepage),
      bin,
      platforms: r.platforms === undefined ? undefined : (list(r.platforms, "platforms") as Platform[]),
      hasVersions: r.hasVersions === true,
      args: list(r.args, "args"),
      env,
      desktop: r.desktop === undefined ? undefined : desktop(r.desktop, bin),
    };
  } catch (error) {
    if (error instanceof Problem) throw new Error(`The recipe "${name}" is wrong: ${error.message}`, { cause: error });
    throw error;
  }
}

function desktop(raw: unknown, bin: Record<string, string>): DesktopEntry {
  const d = record(raw, "desktop");
  const icon = d.icon === undefined ? undefined : text(d.icon, "desktop.icon");
  if (icon !== undefined && (!isInside(icon) || !/\.(svg|png)$/i.test(icon)))
    throw new Problem("desktop.icon must be an svg or png in out");
  const id = d.id === undefined ? undefined : text(d.id, "desktop.id");
  if (id !== undefined && !/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/.test(id)) throw new Problem("desktop.id is wrong");
  const starts = d.bin === undefined ? undefined : text(d.bin, "desktop.bin");
  if (starts !== undefined && !Object.hasOwn(bin, starts)) throw new Problem(`desktop.bin: no command "${starts}"`);
  return {
    name: text(d.name, "desktop.name", 100) || undefined,
    comment: text(d.comment, "desktop.comment") || undefined,
    categories: list(d.categories, "desktop.categories").filter((c) => /^[A-Za-z0-9-]+$/.test(c)),
    icon,
    bin: starts,
    args: list(d.args, "desktop.args"),
    terminal: d.terminal === true,
    id,
  };
}

/** Whether a recipe builds for this computer. */
export function supports(description: Description, platform: Platform = currentPlatform()): boolean {
  return description.platforms === undefined || description.platforms.includes(platform);
}

/** Checks choices made by the user, or read from a setup file: they end up in scripts and menu entries. */
export function checkChoices<T extends { args?: string[]; env?: Record<string, string>; pinned?: string }>(
  choices: T,
): T {
  if (choices.pinned !== undefined && !isVersion(choices.pinned)) throw new Error("That can't be a version");
  if (
    choices.args !== undefined &&
    !(Array.isArray(choices.args) && choices.args.every((a) => typeof a === "string" && !/[\0\r\n]/.test(a)))
  )
    throw new Error("Arguments must be one line of text each");
  for (const [key, value] of Object.entries(choices.env ?? {}))
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== "string" || /[\0\r\n]/.test(value))
      throw new Error(`"${key}" can't be a variable`);
  return choices;
}
