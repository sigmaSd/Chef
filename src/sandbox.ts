// Runs recipes where they can't reach the user's files: runner.ts in a process confined by @anthropic-ai/sandbox-runtime
// (srt): bubblewrap on Linux, Seatbelt on macOS, a separate account on Windows. docs/design.md says what a recipe may do.
// There is no way around it here: when the sandbox can't start, this throws.

import { SandboxManager, type SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rmSync } from "./files.ts";
import type { Job } from "./runner.ts";
import { PROGRESS } from "./progress.ts";

type Ask = Job extends infer J ? (J extends Job ? Omit<J, "recipe" | "work" | "api"> : never) : never;

/** Chef's own files the sandboxed process needs, and where work folders go. */
export type SandboxPlaces = {
  /** Holds a folder per question, deleted after. */
  work: string;
  runner: string;
  api: string;
  /** The Node that runs the recipes: Electron's, or the one running Chef. */
  node?: string;
  /** srt's helper programs (its vendor/ folder): the package's own, or a copy outside the app's archive. */
  helpers?: string;
};

export type RunOptions = {
  onLog?: (text: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** The user's own recipe: their code, run as any program of theirs, outside the sandbox. */
  trusted?: boolean;
};

const windows = process.platform === "win32";

/** The end of what a recipe said, without its progress (progress.ts). */
const said = (tail: string) =>
  tail
    .split("\n")
    .filter((line) => !line.includes(PROGRESS.trim()))
    .join("\n")
    .trim();

// Electron as plain Node; and fetch() through srt's proxy, or the user's own
// no asar: an app.asar is a file like any other to a recipe (src/files.ts)
const vars = { ELECTRON_RUN_AS_NODE: "1", ELECTRON_NO_ASAR: "1", NODE_USE_ENV_PROXY: "1" };

// Node otherwise looks at every folder above a file, to follow links: Windows keeps the user's own from the sandbox, and
// Chef's folders are in there
const NODE_OPTIONS = windows ? ["--preserve-symlinks", "--preserve-symlinks-main"] : [];

// What of the system a recipe may read. Linux: everything is hidden but this; no /home, /run (sockets), /mnt, /var.
const LINUX_READABLE = [
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib64",
  "/nix/store",
  "/etc/alternatives",
  "/etc/ld.so.cache",
  "/etc/hosts",
  "/etc/nsswitch.conf",
  "/etc/ssl",
  "/etc/pki",
  "/etc/ca-certificates",
  "/etc/crypto-policies",
];
// macOS programs need far more of the system than can be listed: what holds people's files is hidden instead
const MACOS_HIDDEN = ["/Users", "/Volumes", "/private/tmp", "/private/var/folders", "/private/var/root"];

// The home network and this computer, for names that lead there (srt already refuses loopback and our own addresses)
const PRIVATE_NETWORKS = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
  "169.254.0.0/16",
  "fc00::/7",
  "fe80::/10",
];

function config(places: Required<SandboxPlaces>): SandboxRuntimeConfig {
  // the helpers too: on Linux one of them starts the command, from inside
  // Electron on macOS is a whole folder, Electron.app, its libraries beside the program's own folder
  const node = places.node.match(/^.*?\.app(?=\/Contents\/)/)?.[0] ?? dirname(places.node);
  const chef = [dirname(places.runner), dirname(places.api), node, places.helpers];
  // Node looks for one above every program: macOS says "not permitted" for a hidden one, and Node stops there
  const described = packageOf(places.runner);
  if (described) chef.push(described);
  return {
    network: { allowedDomains: [], deniedDomains: [], deniedResolvedAddresses: PRIVATE_NETWORKS },
    filesystem: {
      denyRead: process.platform === "linux" ? ["/"] : process.platform === "darwin" ? MACOS_HIDDEN : [],
      allowRead: [...(process.platform === "linux" ? LINUX_READABLE.filter(exists) : []), ...chef, places.work],
      allowWrite: [places.work],
      denyWrite: [],
    },
    seccomp: { applyPath: join(places.helpers, "seccomp", process.arch, "apply-seccomp") },
    windows: { srtWin: { path: join(places.helpers, "srt-win", process.arch, "srt-win.exe") } },
  };
}

function packagedHelpers(): string {
  return fileURLToPath(new URL("../vendor", import.meta.resolve("@anthropic-ai/sandbox-runtime")));
}

/** The package.json that speaks for a file. */
function packageOf(path: string): string | undefined {
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    const found = join(folder, "package.json");
    if (exists(found)) return found;
    if (folder === dirname(folder)) return undefined;
  }
}

function exists(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false }) !== undefined;
}

/** Quoted for the shell srt runs the command with: sh, or cmd.exe. */
function quote(text: string): string {
  if (!windows) return `'${text.replaceAll("'", `'\\''`)}'`;
  if (/["%\r\n]/.test(text)) throw new Error(`Chef can't work in a folder named like this: ${text}`);
  return `"${text}"`;
}

/** Runs recipes in the sandbox. One per process: srt keeps its state in the module. */
export class Sandbox {
  #places: Required<SandboxPlaces>;
  #ready: Promise<void> | undefined;

  constructor(places: SandboxPlaces) {
    mkdirSync(places.work, { recursive: true });
    // folders a crash left: a day old, so not one of another Chef running now
    for (const name of readdirSync(places.work)) {
      const old = join(places.work, name);
      const age = Date.now() - (statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (name.startsWith("run-") && age > 24 * 3600_000) rmSync(old, { recursive: true, force: true });
    }
    this.#places = {
      ...places,
      work: realpathSync(places.work),
      node: realpathSync(places.node ?? process.execPath),
      helpers: realpathSync(places.helpers ?? packagedHelpers()),
    };
  }

  /** What is missing for it to work here, in words; empty when nothing is. */
  async missing(): Promise<string[]> {
    if (!SandboxManager.isSupportedPlatform()) return ["This system has no sandbox Chef can use"];
    // srt looks for its helpers where its config says, which it otherwise only gets when it starts
    if (!this.#ready) SandboxManager.updateConfig(config(this.#places));
    return (await SandboxManager.checkDependenciesAsync()).errors;
  }

  async #start(): Promise<void> {
    // every site is allowed, by name: an address written as a number is either the home network's or a way to hide
    await SandboxManager.initialize(config(this.#places), async ({ host }) => {
      const name = host.replace(/^\[|\]$/g, "").toLowerCase();
      return isIP(name) === 0 && name.includes(".") && !name.endsWith(".local") && !name.endsWith(".localhost");
    });
  }

  /**
   * Asks one recipe one question, and gives `use` the answer with the work folder (`out/` in it after a build), which is
   * deleted once `use` is done. Both come from the recipe: check them.
   */
  async run<T>(
    recipe: string,
    ask: Ask,
    use: (answer: unknown, work: string) => T | Promise<T>,
    { onLog, signal, timeoutMs = 15 * 60_000, trusted = false }: RunOptions = {},
  ): Promise<T> {
    if (!trusted) await (this.#ready ??= this.#start());
    const work = mkdtempSync(join(this.#places.work, "run-"));
    try {
      // its own copy: the original's folder stays out of sight
      const copy = join(work, "recipe.ts");
      writeFileSync(copy, readFileSync(recipe));
      writeFileSync(join(work, "package.json"), '{ "type": "module" }'); // see packageOf's use
      const job = join(work, "job.json");
      writeFileSync(job, JSON.stringify({ ...ask, recipe: copy, work, api: this.#places.api }));
      await this.#spawn(work, job, { onLog, signal, timeoutMs, trusted });
      const answer = JSON.parse(readFileSync(join(work, "answer.json"), "utf8")) as { ok?: unknown; error?: unknown };
      if (answer.error !== undefined) throw new Error(String(answer.error));
      return await use(answer.ok, work);
    } finally {
      rmSync(work, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  /** The command line of a confined run, and its environment. */
  async #confined(
    work: string,
    job: string,
    signal?: AbortSignal,
  ): Promise<{ argv: string[]; env: NodeJS.ProcessEnv }> {
    const run = [this.#places.node, ...NODE_OPTIONS, this.#places.runner, job].map(quote).join(" ");
    const command = windows
      ? `${Object.entries(vars)
          .map(([k, v]) => `set "${k}=${v}"&& `)
          .join("")}${run}`
      : run;
    // one work folder per recipe: not the other ones running beside it (Windows takes folders per session only)
    const own = windows ? undefined : { filesystem: config({ ...this.#places, work }).filesystem };
    // Linux: the way to srt's proxy, two sockets in /tmp, hidden with the rest of it otherwise
    for (const socket of [SandboxManager.getLinuxHttpSocketPath(), SandboxManager.getLinuxSocksSocketPath()])
      if (socket) own?.filesystem.allowRead?.push(socket);
    // the system's shell: the first one of the PATH may be in the home folder, which is hidden
    const { argv, env } = await SandboxManager.wrapWithSandboxArgv(
      command,
      windows ? undefined : "/bin/sh",
      own,
      signal,
      work,
      {
        commandId: randomUUID(), // the command itself otherwise, shown to the recipe in its proxy's address
      },
    );
    // nothing of the user's environment (keys, tokens): Windows gives the sandbox's account its own already
    const clean = windows ? env : { ...vars, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: work, LANG: "C.UTF-8" };
    return { argv, env: clean };
  }

  async #spawn(work: string, job: string, { onLog, signal, timeoutMs, trusted }: RunOptions): Promise<void> {
    const { argv, env } = trusted
      ? { argv: [this.#places.node, this.#places.runner, job], env: { ...process.env, ...vars } }
      : await this.#confined(work, job, signal);
    const child = spawn(argv[0]!, argv.slice(1), { cwd: work, env, stdio: ["ignore", "pipe", "pipe"], signal });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    let tail = "";
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (text: string) => {
        tail = (tail + text).slice(-4000);
        onLog?.(text);
      });
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
      if (!exists(join(work, "answer.json")))
        throw new Error(`The recipe stopped without an answer (${code ?? "killed"}): ${said(tail)}`);
    } finally {
      clearTimeout(timer);
      if (!trusted) SandboxManager.cleanupAfterCommand();
    }
  }

  async stop(): Promise<void> {
    if (!this.#ready) return;
    this.#ready = undefined;
    await SandboxManager.reset();
  }
}
