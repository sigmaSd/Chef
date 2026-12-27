// Where Chef's own programs are: the sources in a checkout; else the packed files (dist/app), side by side. The package
// keeps those inside an archive or a mounted image, which a sandbox can't be shown: the app copies them to its data
// folder when it starts, and runs recipes and the `chef` command from there.

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { linkOwner, linkPath } from "./links.ts";
import type { Paths } from "./paths.ts";
import type { SandboxPlaces } from "./sandbox.ts";

const here = import.meta.dirname;

/** Running from the sources. */
export const CHECKOUT = existsSync(join(here, "place.ts"));

/** srt's helpers this system needs, inside its vendor folder. */
const HELPERS =
  process.platform === "linux"
    ? [join("seccomp", process.arch, "apply-seccomp")]
    : process.platform === "win32"
      ? [join("srt-win", process.arch, "srt-win.exe")]
      : [];

type Places = Pick<SandboxPlaces, "runner" | "api" | "helpers">;

/** The programs of the packed files in a folder. */
function packed(folder: string): Places {
  return { runner: join(folder, "runner.mjs"), api: join(folder, "api.mjs"), helpers: join(folder, "vendor") };
}

/** Chef's programs, as they are now. */
export function ownPlaces(): Places {
  return CHECKOUT ? { runner: join(here, "runner.ts"), api: join(here, "api.ts") } : packed(here);
}

function same(from: string, to: string): boolean {
  if (statSync(to, { throwIfNoEntry: false })?.size !== statSync(from).size) return false;
  return readFileSync(from).equals(readFileSync(to));
}

/** Copies the packed programs to the data folder, changed files only, and gives where they are. */
export function copyPrograms(paths: Paths, version: string, from: string = here): Places {
  const to = join(paths.data, "command");
  mkdirSync(to, { recursive: true });
  const programs = readdirSync(from).filter((f) => f.endsWith(".mjs") && f !== "electron.mjs");
  // the shared pieces first, the programs that import them last
  const entries = new Set(["cli.mjs", "runner.mjs", "api.mjs"]);
  programs.sort((a, b) => Number(entries.has(a)) - Number(entries.has(b)));
  for (const file of [...HELPERS.map((h) => join("vendor", h)), ...programs]) {
    const [source, target] = [join(from, file), join(to, file)];
    if (same(source, target)) continue;
    mkdirSync(dirname(target), { recursive: true });
    const fresh = `${target}.${process.pid}`; // the window and a command may both do this
    copyFileSync(source, fresh);
    if (process.platform !== "win32" && file.startsWith("vendor")) chmodSync(fresh, 0o755);
    renameSync(fresh, target);
  }
  mkdirSync(join(to, "vendor"), { recursive: true }); // empty on macOS, but there
  for (const old of readdirSync(to)) if (old.endsWith(".mjs") && !programs.includes(old)) rmSync(join(to, old));
  writeFileSync(join(to, "package.json"), `${JSON.stringify({ type: "module", version })}\n`);
  return packed(to);
}

/**
 * Takes out of an environment what the AppImage's start script put in it (its own libraries, first in the PATH), which
 * the programs Chef starts would get too. APPIMAGE stays: updates need it.
 */
export function cleanEnv(env: NodeJS.ProcessEnv): void {
  const dir = env.APPDIR;
  if (!dir || !env.APPIMAGE) return;
  for (const name of ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"]) {
    if (env[name] === undefined) continue;
    const kept = env[name].split(":").filter((part) => part && part !== dir && !part.startsWith(`${dir}/`));
    if (kept.length > 0) env[name] = kept.join(":");
    else delete env[name];
  }
  for (const name of ["APPDIR", "ARGV0", "OWD"]) delete env[name];
}

/** Ends the arguments when `chef` runs on the AppImage: see installCommand. */
const LAST = "--no-sandbox";

/** The command's arguments, without the one its launcher adds for the AppImage. */
export function commandArgs(argv: string[], env: NodeJS.ProcessEnv): string[] {
  const args = argv.slice(2);
  if (env.CHEF_ON_APPIMAGE && args.at(-1) === LAST) args.pop();
  delete env.CHEF_ON_APPIMAGE;
  return args;
}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Puts the `chef` command in place: the copied cli.mjs on the user's Node when it is recent enough, else on Electron's own
 * (`electron`: the app's program). It never opens a window. False when another `chef` is there.
 *
 * Where user namespaces are off (Ubuntu's default), the AppImage's start script puts --no-sandbox, an option of Chromium,
 * before the arguments, unless it is among them; as Node, Electron refuses it. So the launcher gives it last, where it is
 * only an argument, and commandArgs takes it off. It has nothing to do with the recipes' sandbox.
 */
export function installCommand(paths: Paths, electron: string): boolean {
  const cli = join(paths.data, "command", "cli.mjs");
  const path = linkPath(paths.bin, "chef");
  const owner = linkOwner(paths.apps, path);
  if (owner !== undefined && owner !== "chef") return false;
  const text =
    process.platform === "win32"
      ? [
          "@echo off",
          "rem chef-launcher chef",
          "setlocal",
          "set ELECTRON_RUN_AS_NODE=1",
          `"${electron.replaceAll("%", "%%")}" "${cli.replaceAll("%", "%%")}" %*`,
          "",
        ].join("\r\n")
      : [
          "#!/bin/sh",
          "# chef-launcher chef",
          'case "$(node --version 2>/dev/null)" in',
          `  v2[4-9].* | v[3-9][0-9].*) exec node ${quoted(cli)} "$@" ;;`,
          "esac",
          electron.endsWith(".AppImage")
            ? `CHEF_ON_APPIMAGE=1 ELECTRON_RUN_AS_NODE=1 exec ${quoted(electron)} ${quoted(cli)} "$@" ${LAST}`
            : `ELECTRON_RUN_AS_NODE=1 exec ${quoted(electron)} ${quoted(cli)} "$@"`,
          "",
        ].join("\n");
  if (existsSync(path) && readFileSync(path, "utf8") === text) return true;
  mkdirSync(paths.bin, { recursive: true });
  writeFileSync(`${path}.chef-new`, text);
  if (process.platform !== "win32") chmodSync(`${path}.chef-new`, 0o755);
  renameSync(`${path}.chef-new`, path);
  return true;
}
