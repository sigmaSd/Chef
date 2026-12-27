// Menu entries for programs with a window: a .desktop file on Linux, a Start menu shortcut on Windows. macOS has none to
// make: its programs are .app folders, linked into ~/Applications.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Description } from "./check.ts";
import type { Choices } from "./store.ts";

export type MenuPlaces = { folder: string };

export function menuFolder(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CHEF_HOME) return join(env.CHEF_HOME, "menu");
  if (process.platform === "win32")
    return join(env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs");
  if (process.platform === "darwin") return join(homedir(), "Applications");
  return join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "applications");
}

const MARK = "X-Chef-App=";

/** A value in a .desktop file: its own escapes. */
const value = (text: string) => text.replaceAll("\\", "\\\\").replace(/[\r\n]+/g, " ");
/** An argument of Exec: quoted, with Exec's escapes under the file's; field codes (%U, %f…) are kept. */
function execArgument(text: string): string {
  if (/^%[fFuU]$/.test(text)) return text;
  return value(`"${text.replace(/["`$\\]/g, "\\$&").replaceAll("%", "%%")}"`);
}

export function desktopFile(app: string, description: Description, folder: string, choices: Choices): string {
  const entry = description.desktop!;
  const program = join(folder, description.bin[entry.bin ?? Object.keys(description.bin)[0]!]!);
  const env = Object.entries({ ...description.env, ...choices.env }).map(([k, v]) => `${k}=${v}`);
  const run = [
    ...(env.length > 0 ? ["env", ...env] : []),
    program,
    ...description.args,
    ...(choices.args ?? []),
    ...(entry.args ?? []),
  ];
  return [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${value(choices.menuName ?? entry.name ?? app)}`,
    ...(entry.comment ? [`Comment=${value(entry.comment)}`] : []),
    `Exec=${run.map(execArgument).join(" ")}`,
    ...(entry.icon ? [`Icon=${value(join(folder, entry.icon))}`] : []),
    `Terminal=${entry.terminal === true}`,
    ...(entry.categories?.length ? [`Categories=${entry.categories.join(";")};`] : []),
    ...(entry.id ? [`StartupWMClass=${value(entry.id)}`] : []),
    `${MARK}${app}`,
    "",
  ].join("\n");
}

function place(folder: string, app: string, description: Description): string {
  if (process.platform === "win32")
    return join(folder, `${description.desktop!.name ?? app}`.replace(/[<>:"/\\|?*]/g, "") + ".lnk");
  if (process.platform === "darwin")
    return join(folder, `${(description.desktop!.name ?? app).replaceAll("/", "")}.app`);
  return join(folder, `${description.desktop!.id ?? `chef-${app}`}.desktop`);
}

/** Adds or renews a program's menu entry. Leaves a file it didn't write alone, and says so with false. */
export function addToMenu(
  app: string,
  description: Description,
  folder: string,
  choices: Choices,
  menu = menuFolder(),
): boolean {
  if (!description.desktop) return true;
  const path = place(menu, app, description);
  const program = join(folder, description.bin[description.desktop.bin ?? Object.keys(description.bin)[0]!]!);
  if (process.platform === "linux") {
    if (existsSync(path) && !readFileSync(path, "utf8").includes(`${MARK}${app}\n`)) return false;
    mkdirSync(menu, { recursive: true });
    writeFileSync(path, desktopFile(app, description, folder, choices));
    return true;
  }
  mkdirSync(menu, { recursive: true });
  if (process.platform === "darwin") {
    const bundle = program.match(/^.*?\.app(?=\/)/)?.[0];
    if (!bundle) return true; // a program without a bundle has no place in the menu
    const there = lstatSync(path, { throwIfNoEntry: false });
    if (there && !(there.isSymbolicLink() && readlinkSync(path).includes(`/apps/${app}/`))) return false;
    rmSync(path, { force: true });
    symlinkSync(bundle, path);
    return true;
  }
  // values go through the environment: nothing of the recipe's is ever read as PowerShell
  const shortcut =
    "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CHEF_LNK);$s.TargetPath=$env:CHEF_TARGET;" +
    "$s.Arguments=$env:CHEF_ARGS;$s.Description='chef:'+$env:CHEF_APP;$s.Save()";
  const args = [...description.args, ...(choices.args ?? []), ...(description.desktop.args ?? [])];
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", shortcut], {
    env: {
      ...process.env,
      CHEF_LNK: path,
      CHEF_TARGET: program,
      CHEF_APP: app,
      CHEF_ARGS: args.map((a) => `"${a.replaceAll('"', '\\"')}"`).join(" "),
    },
    windowsHide: true,
  });
  return true;
}

export function removeFromMenu(app: string, description: Description, menu = menuFolder()): void {
  if (!description.desktop) return;
  const path = place(menu, app, description);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  const ours =
    process.platform === "linux"
      ? readFileSync(path, "utf8").includes(`${MARK}${app}\n`)
      : process.platform === "darwin"
        ? info.isSymbolicLink() && readlinkSync(path).includes(`/apps/${app}/`)
        : readFileSync(path).includes(Buffer.from(`chef:${app}`, "utf16le"));
  if (ours) rmSync(path, { force: true });
}
