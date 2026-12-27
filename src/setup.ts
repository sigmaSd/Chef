// What this computer lacks for Chef to work fully, and how to get it: the sandbox's needs, and the commands' folder in the
// PATH. Shown by the window; nothing is changed without a click.

import { installWindowsSandboxAsync, resolveSrtWin } from "@anthropic-ai/sandbox-runtime";
import { execFile } from "node:child_process";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Chef } from "./engine.ts";

export type Need = {
  id: "sandbox" | "path";
  title: string;
  text: string;
  /** A command to run in a terminal. */
  command?: string;
  /** What the button that does it says. */
  button?: string;
};

const run = promisify(execFile);

/** The user's PATH: the process's own, except on Windows, where a changed one only reaches new programs. */
async function userPath(): Promise<string> {
  if (process.platform !== "win32") return process.env.PATH ?? "";
  const { stdout } = await run("powershell.exe", [
    "-NoProfile",
    "-Command",
    "[Environment]::GetEnvironmentVariable('Path','User')",
  ]);
  return `${stdout.trim()}${delimiter}${process.env.PATH ?? ""}`;
}

export async function needs(chef: Chef): Promise<Need[]> {
  const found: Need[] = [];
  const missing = await chef.missing();
  if (missing.length > 0) {
    const need = {
      id: "sandbox",
      title: "Recipes from the site can't be used yet",
      text: "Chef runs them in a sandbox, so that they can't reach your files.",
    } as const;
    if (process.platform === "win32")
      found.push({
        ...need,
        text: `${need.text} Windows needs a separate account for it, which an administrator allows once.`,
        button: "Set it up",
      });
    else
      found.push({
        ...need,
        text: `${need.text} Missing: ${missing.join("; ")}.`,
        command: "sudo dnf install bubblewrap socat ripgrep   # Debian, Ubuntu: sudo apt install …",
      });
  }
  const folders = (await userPath()).split(delimiter).filter(Boolean);
  if (!folders.some((folder) => resolve(folder) === resolve(chef.paths.bin)))
    found.push({
      id: "path",
      title: "The terminal doesn't find the commands yet",
      text: `They are in ${chef.paths.bin}, which isn't in your PATH.`,
      ...(process.platform === "win32"
        ? { button: "Add it" }
        : { command: `echo 'export PATH="${chef.paths.bin}:$PATH"' >> ~/.profile` }),
    });
  return found;
}

/** Does what a need's button says (Windows). */
export async function fix(id: Need["id"], chef: Chef, helpers: string): Promise<void> {
  if (process.platform !== "win32") throw new Error("Nothing to do here");
  if (id === "sandbox") {
    const result = await installWindowsSandboxAsync({
      skipProfileGrant: true, // recipes read nothing of the user's folder
      srtWin: resolveSrtWin({ path: join(helpers, "srt-win", process.arch, "srt-win.exe") }),
    });
    if (result.cancelled) throw new Error("Nothing was changed");
    return;
  }
  // the folder goes through the environment: never read as PowerShell
  await run(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "$p=[Environment]::GetEnvironmentVariable('Path','User');" +
        "[Environment]::SetEnvironmentVariable('Path',(@($p.TrimEnd(';'),$env:CHEF_BIN)|?{$_}) -join ';','User')",
    ],
    { env: { ...process.env, CHEF_BIN: chef.paths.bin } },
  );
}
