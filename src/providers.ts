// Other package managers shown in Chef: each is a command that answers JSON lines on its standard input and output, given
// --chef. The user adds them, so they are trusted as any command of theirs. What is asked:
//
//   {id, command: "list"}                      → {type: "list", success, data: [{name, group?, version, latestVersion?, …}]}
//   {id, command: "update", name, version}     → {success, error?}
//   {id, command: "remove", name}              → {success, error?}
//   {id, command: "versions", name, page}      → {data: [version…]}
//   {id, command: "cancel", targetId}
//
// It is the protocol of the Chef before this one (its sdk.ts): providers written for it keep working.

import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { Store } from "./store.ts";

export type Provider = { name: string; command: string };

/** A package of a provider. */
export type Provided = {
  provider: string;
  name: string;
  /** What the provider calls it: a package with several commands is listed once for each, under one group. */
  app: string;
  commands: string[];
  version: string;
  latest: string | undefined;
  hasUpdate: boolean;
  hasVersions: boolean;
  description: string;
  /** The page of its releases. */
  page: string;
};

type Answer = { type?: string; success?: boolean; error?: string; data?: unknown };
type Session = { child: ChildProcess; waiting: Map<string, (answer: Answer) => void> };

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** A provider's list, a package once. */
export function readList(provider: string, data: unknown): Provided[] {
  if (!Array.isArray(data)) throw new Error(`${provider} gave no list`);
  const packages = new Map<string, Provided>();
  for (const raw of data as Record<string, unknown>[]) {
    const app = text(raw?.name);
    if (!app) continue;
    const name = text(raw.group) || app;
    const known = packages.get(name);
    if (known) {
      known.commands.push(app);
      continue;
    }
    const [version, latest] = [text(raw.version) || "-", text(raw.latestVersion) || undefined];
    packages.set(name, {
      provider,
      name,
      app,
      commands: [app],
      version,
      latest: latest === "-" ? undefined : latest,
      hasUpdate: version !== "-" && latest !== undefined && latest !== "-" && latest !== version,
      hasVersions: raw.hasVersions === true,
      description: text(raw.description),
      page: text(raw.releasesUrl).startsWith("https://") ? text(raw.releasesUrl) : "",
    });
  }
  return [...packages.values()].filter((p) => p.version !== "-");
}

export class Providers {
  #store: Store;
  #sessions = new Map<string, Session>();

  constructor(store: Store) {
    this.#store = store;
  }

  list(): Provider[] {
    return this.#store.providers;
  }

  /** Adds one that answers; the same name again replaces it. */
  async add(name: string, command: string): Promise<Provided[]> {
    if (!/^[a-z0-9][a-z0-9._-]{0,40}$/i.test(name)) throw new Error(`"${name}" can't be a provider's name`);
    if (!command.trim()) throw new Error("Which command?");
    const others = () => this.list().filter((p) => p.name !== name);
    const before = this.list().find((p) => p.name === name);
    this.#end(name);
    this.#store.providers = [...others(), { name, command: command.trim() }];
    try {
      return await this.#refresh(name);
    } catch (error) {
      this.#end(name);
      this.#store.providers = before ? [...others(), before] : others();
      throw error;
    }
  }

  remove(name: string): void {
    if (!this.list().some((p) => p.name === name)) throw new Error(`There is no provider "${name}"`);
    this.#end(name);
    this.#store.providers = this.list().filter((p) => p.name !== name);
    this.#store.provided = this.packages().filter((p) => p.provider !== name);
  }

  /** What they had when last asked. */
  packages(): Provided[] {
    return this.#store.provided;
  }

  find(provider: string, name: string): Provided {
    const found = this.packages().find((p) => p.provider === provider && p.name === name);
    if (!found) throw new Error(`${provider} has no "${name}"`);
    return found;
  }

  /** Asks them all; one that fails keeps what it had, and is told. */
  async refresh(signal?: AbortSignal): Promise<{ name: string; error: string }[]> {
    const failed: { name: string; error: string }[] = [];
    await Promise.all(
      this.list().map(({ name }) =>
        this.#refresh(name, signal).catch((error: Error) => failed.push({ name, error: error.message })),
      ),
    );
    return failed;
  }

  async #refresh(name: string, signal?: AbortSignal): Promise<Provided[]> {
    const list = readList(name, (await this.#ask(name, { command: "list" }, { signal, timeoutMs: 60_000 })).data);
    this.#store.provided = [...this.packages().filter((p) => p.provider !== name), ...list];
    return list;
  }

  async update(provider: string, name: string, version?: string, signal?: AbortSignal): Promise<void> {
    const { app, latest } = this.find(provider, name);
    const wanted = version ?? latest;
    if (!wanted) throw new Error(`${provider} knows no version of ${name}`);
    await this.#ask(provider, { command: "update", name: app, version: wanted }, { signal });
    await this.#refresh(provider, signal);
  }

  async uninstall(provider: string, name: string): Promise<void> {
    await this.#ask(provider, { command: "remove", name: this.find(provider, name).app });
    await this.#refresh(provider);
  }

  async versions(provider: string, name: string, page = 1): Promise<string[]> {
    const { app } = this.find(provider, name);
    const { data } = await this.#ask(provider, { command: "versions", name: app, page }, { timeoutMs: 60_000 });
    return Array.isArray(data) ? data.filter((v): v is string => typeof v === "string") : [];
  }

  stop(): void {
    for (const name of this.#sessions.keys()) this.#end(name);
  }

  #end(name: string): void {
    const session = this.#sessions.get(name);
    this.#sessions.delete(name);
    if (!session) return;
    session.child.stdin?.end();
    setTimeout(() => session.child.kill(), 500).unref();
  }

  #session(name: string): Session {
    const open = this.#sessions.get(name);
    if (open) return open;
    const provider = this.list().find((p) => p.name === name);
    if (!provider) throw new Error(`There is no provider "${name}"`);
    const [command, ...args] = provider.command.split(/\s+/) as [string, ...string[]];
    if (!args.includes("--chef")) args.push("--chef");
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      shell: process.platform === "win32", // a .cmd, as npm's are
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, APPIMAGE: undefined },
    });
    const session: Session = { child, waiting: new Map() };
    this.#sessions.set(name, session);
    let said = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (said = (said + chunk).slice(-2000)));
    child.stdin.on("error", () => {}); // it stopped: told below
    const over = (why: string) => {
      if (this.#sessions.get(name) === session) this.#sessions.delete(name);
      for (const answer of session.waiting.values()) answer({ success: false, error: why });
      session.waiting.clear();
    };
    child.once("error", (error) => over(`${name} didn't start: ${error.message}`));
    child.once("close", (code) => over(`${name} stopped (${code ?? "killed"})${said.trim() && `: ${said.trim()}`}`));
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: Answer & { id?: string };
      try {
        message = JSON.parse(line) as Answer & { id?: string };
      } catch {
        return; // something it printed
      }
      const answer = session.waiting.get(message?.id ?? "");
      if (!answer) return;
      session.waiting.delete(message.id!);
      answer(message);
    });
    return session;
  }

  async #ask(
    name: string,
    question: Record<string, unknown>,
    { signal, timeoutMs }: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<Answer> {
    signal?.throwIfAborted();
    const { child, waiting } = this.#session(name);
    const id = randomUUID();
    const send = (message: unknown) => child.stdin?.write(`${JSON.stringify(message)}\n`);
    let giveUp = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await new Promise<Answer>((resolve) => {
        waiting.set(id, resolve);
        const cancel = (why: string) => {
          send({ id: randomUUID(), command: "cancel", targetId: id });
          resolve({ success: false, error: why });
        };
        giveUp = () => cancel("Stopped");
        signal?.addEventListener("abort", giveUp);
        if (timeoutMs) timer = setTimeout(() => cancel(`${name} didn't answer`), timeoutMs);
        send({ id, ...question });
      });
      if (answer.success === false) throw new Error(answer.error || `${name} couldn't do it`);
      return answer;
    } finally {
      waiting.delete(id);
      clearTimeout(timer);
      signal?.removeEventListener("abort", giveUp);
    }
  }
}
