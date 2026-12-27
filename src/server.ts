// What the window asks: a small JSON API over engine.ts, behind the guard (guard.ts), and the built pages. Long work is a
// job: started by one request, followed through /api/events, so the window can be closed over it or show several.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { around, type DiffLine, diffLines } from "./diff.ts";
import { type Chef, type Item, MismatchError, type Watch } from "./engine.ts";
import { CSP, guard } from "./guard.ts";
import type { Handler } from "./http.ts";
import type { Provided, Provider } from "./providers.ts";
import { type Before, folderBefore, readBefore } from "./before.ts";
import type { Progress } from "./progress.ts";
import { preparePublish } from "./publish.ts";
import { currentPlatform } from "./recipe.ts";
import { fix, type Need, needs } from "./setup.ts";
import type { Choices } from "./store.ts";

export type Job = {
  id: number;
  /** The program it works on. */
  name: string;
  kind: "install" | "test" | "draft" | "check" | "publish" | "provider";
  status: "running" | "done" | "failed";
  progress?: Progress;
  /** The last lines of the recipe's log. */
  log: string[];
  error?: string;
  /** What to tell once done: files made, notes… */
  result?: {
    files?: string[];
    commands?: string[];
    version?: string;
    notes?: string[];
    url?: string;
    paste?: boolean;
    text?: string;
    name?: string;
  };
};

export type AppItem = Item & {
  commands: string[];
  hasIcon: boolean;
  /** It has a window: it can be opened from here. */
  opens: boolean;
  homepage: string;
  author: string;
  choices: Choices;
  /** The site's checks built this very version for this system, twice, with one result. */
  siteVerified: boolean;
  onSite: boolean;
  supported: boolean;
};

export type State = {
  version: string;
  platform: string;
  /** Installed programs, and the user's recipes. */
  items: AppItem[];
  /** The site's. */
  site: AppItem[];
  jobs: Job[];
  needs: Need[];
  checkedAt: number | undefined;
  update: { version: string; kind: "ready" | "out" } | undefined;
  /** Closing the window leaves Chef running. */
  background: boolean;
  /** Other package managers, and what they have; jobs on these are named "<provider>/<name>". */
  providers: Provider[];
  provided: Provided[];
  /** Programs of the Chef before to bring over; `others`: no recipe on the site for them. */
  before: { programs: string[]; others: string[]; providers: string[] } | undefined;
};

export type RecipePage = {
  text: string;
  origin: "own" | "site" | "published";
  path: string | undefined;
  change: (DiffLine | null)[] | undefined;
  versions: string[];
};

/** What only the shell around the server can do. */
export type Shell = {
  openLink: (url: string) => void;
  installUpdate: () => void;
  saveFile: (name: string, text: string) => Promise<boolean>;
  openFile: () => Promise<string | undefined>;
  /** The user has the window before them, or could. */
  isOpen: () => boolean;
  notify: (title: string, text: string) => void;
  quit: () => void;
};

export type ServerOptions = {
  chef: Chef;
  shell: Shell;
  version: string;
  secret: string;
  port: () => number;
  pages: string;
  helpers: string;
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

/** The window can stay open, or closed with Chef in the background, for days. */
const CHECK_EVERY = 60 * 60 * 1000;

class BadRequest extends Error {}

type Working = { job: Job; ended: Promise<void> };

export class Server {
  #o: ServerOptions;
  #jobs: Job[] = [];
  #aborts = new Map<number, AbortController>();
  #lastJob = 0;
  #listeners = new Set<() => void>();
  #needs: Need[] = [];
  #checkedAt: number | undefined;
  #update: State["update"];
  #before: Before | undefined;
  #bringing = false;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: ServerOptions) {
    this.#o = options;
    if (!options.chef.store.settled) this.#before = readBefore(folderBefore());
  }

  /** Reads what the computer lacks, and looks for updates, now and every hour; without waiting. */
  start(): void {
    void this.#readNeeds();
    this.check();
    this.#timer = setInterval(() => this.check(), CHECK_EVERY);
    this.#timer.unref();
  }

  stopJobs(): void {
    clearInterval(this.#timer);
    for (const abort of this.#aborts.values()) abort.abort();
  }

  setUpdate(version: string, kind: "ready" | "out"): void {
    this.#update = { version, kind };
    this.#changed();
  }

  check(): void {
    if (this.#jobs.some((j) => j.kind === "check" && j.status === "running")) return;
    this.#work("", "check", async (watch) => {
      const failed = await this.#o.chef.checkUpdates(watch);
      this.#checkedAt = Date.now();
      this.#tellUpdates();
      return { notes: failed.map((f) => `${f.name}: ${f.error}`) };
    });
  }

  /** Tells once of each new update, when no window shows it. */
  #tellUpdates(): void {
    const { chef, shell } = this.#o;
    const updates = chef
      .items()
      .filter((i) => i.installed !== undefined && i.hasUpdate)
      .map((i) => ({ name: i.name, version: i.latest!, key: `${i.name}@${i.latest}` }));
    for (const p of chef.providers.packages())
      if (p.hasUpdate) updates.push({ name: p.name, version: p.latest!, key: `${p.provider}/${p.name}@${p.latest}` });
    const told = new Set(chef.store.told);
    const news = updates.filter((u) => !told.has(u.key));
    if (chef.store.background && news.length > 0 && !shell.isOpen()) {
      const [first] = news;
      if (news.length === 1) shell.notify(`${first!.name} ${first!.version} is out`, "Click to update it in Chef.");
      else shell.notify(`${news.length} updates`, news.map((u) => u.name).join(", "));
    }
    chef.store.told = updates.map((u) => u.key); // only what is still to do, so the list stays short
  }

  async #readNeeds(): Promise<void> {
    this.#needs = await needs(this.#o.chef).catch((error: Error) => {
      console.error(error);
      return [];
    });
    this.#changed();
  }

  #changed(): void {
    for (const tell of this.#listeners) tell();
  }

  #work(name: string, kind: Job["kind"], work: (watch: Watch) => Promise<Job["result"] | void>): Working {
    if (name && this.#jobs.some((j) => j.name === name && j.status === "running"))
      throw new BadRequest(`${name} is being worked on already`);
    const job: Job = { id: ++this.#lastJob, name, kind, status: "running", log: [] };
    // one finished job per program is enough to read what happened
    this.#jobs = [...this.#jobs.filter((j) => j.status === "running" || j.name !== name), job];
    const abort = new AbortController();
    this.#aborts.set(job.id, abort);
    const watch: Watch = {
      signal: abort.signal,
      onLog: (line) => {
        job.log.push(line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").slice(0, 2000)); // oxlint-disable-line no-control-regex
        if (job.log.length > 500) job.log.splice(0, 100);
        this.#changed();
      },
      onProgress: (progress) => {
        job.progress = progress;
        this.#changed();
      },
    };
    const ended = work(watch)
      .then((result) => {
        job.status = "done";
        if (result) job.result = result;
      })
      .catch((error: Error) => {
        job.status = "failed";
        job.error = abort.signal.aborted ? "Stopped" : error.message;
        if (error instanceof MismatchError) job.log.push(...error.differences);
      })
      .finally(() => {
        this.#aborts.delete(job.id);
        this.#changed();
      });
    this.#changed();
    return { job, ended };
  }

  #item(name: string): AppItem {
    const { chef } = this.#o;
    const item = chef.item(name);
    const build = chef.store.current(name);
    const published = chef.site.find(name);
    const recipe = chef.library.find(name);
    const known = build?.description ?? (recipe && chef.store.description(recipe.hash));
    const platform = currentPlatform();
    const platforms = known?.platforms ?? published?.platforms;
    return {
      ...item,
      commands: known ? Object.keys(known.bin) : (published?.commands ?? []),
      hasIcon: build?.description.desktop?.icon !== undefined,
      opens: build?.description.desktop !== undefined,
      homepage: known?.homepage || published?.homepage || "",
      author: item.origin === "own" ? "" : (published?.author ?? ""),
      choices: chef.store.choices(name),
      siteVerified: published?.locks.some((l) => l.platform === platform) ?? false,
      onSite: published !== undefined,
      supported: platforms === undefined || platforms.includes(platform),
    };
  }

  state(): State {
    const { chef } = this.#o;
    return {
      version: this.#o.version,
      platform: currentPlatform(),
      items: chef.items().map((i) => this.#item(i.name)),
      site: chef.site.known().map((r) => this.#item(r.name)),
      jobs: this.#jobs.map((j) => ({ ...j, log: j.log.slice(-200) })),
      needs: this.#needs,
      checkedAt: this.#checkedAt,
      update: this.#update,
      background: chef.store.background,
      providers: chef.providers.list(),
      provided: chef.providers.packages(),
      before: this.#toBring(),
    };
  }

  #toBring(): State["before"] {
    const { chef } = this.#o;
    // the site's list comes first: without it, no program could be told from one it hasn't
    if (!this.#before || this.#bringing || chef.site.known().length === 0) return undefined;
    const waiting = this.#before.programs.filter((name) => !chef.store.current(name));
    const known = new Set(chef.providers.list().map((p) => p.name));
    return {
      programs: waiting.filter((name) => chef.site.find(name)),
      others: waiting.filter((name) => !chef.site.find(name)),
      providers: this.#before.providers.map((p) => p.name).filter((name) => !known.has(name)),
    };
  }

  /** Installs the programs of the Chef before from the site, two at a time, and adds its providers. */
  async #bring(): Promise<void> {
    const { chef } = this.#o;
    const { programs = [], providers = [] } = this.#toBring() ?? {};
    if (!this.#before || this.#bringing) return;
    this.#bringing = true;
    const { providers: all, background } = this.#before;
    if (background) chef.store.background = true;
    const added = all
      .filter((p) => providers.includes(p.name))
      .map(({ name, command }) => {
        const { ended } = this.#work(name, "provider", async () => {
          await chef.providers.add(name, command);
        });
        return ended;
      });
    const next = programs.values();
    const worker = async () => {
      for (const name of next) await this.#install(name).ended;
    };
    await Promise.all([worker(), worker(), ...added]);
    this.#bringing = false;
    // what failed stays on offer
    const left = this.#toBring();
    if (left && left.programs.length + left.providers.length === 0) this.#settle();
    this.#changed();
  }

  #settle(): void {
    this.#o.chef.store.settled = true;
    this.#before = undefined;
  }

  #install(name: string, version?: string): Working {
    const { chef } = this.#o;
    return this.#work(name, "install", async (watch) => {
      const { build, notes } = await chef.install(name, { version, watch });
      return { version: build.version, commands: Object.keys(build.description.bin), notes };
    });
  }

  /** The state, sent again when something changes; at most ten times a second. */
  #events(signal: AbortSignal): Response {
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    const body = new ReadableStream<Uint8Array>({
      start: (stream) => {
        const send = () => {
          timer = undefined;
          stream.enqueue(encoder.encode(`data: ${JSON.stringify(this.state())}\n\n`));
        };
        const tell = () => (timer ??= setTimeout(send, 100));
        stop = () => {
          clearTimeout(timer);
          this.#listeners.delete(tell);
        };
        this.#listeners.add(tell);
        signal.addEventListener("abort", stop);
        send();
      },
      cancel: () => stop(),
    });
    return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  }

  async #recipe(name: string): Promise<RecipePage> {
    const { chef } = this.#o;
    const recipe = chef.library.find(name);
    const published = chef.site.find(name);
    if (!recipe && !published) throw new BadRequest(`There is no recipe "${name}"`);
    const change = recipe && (await chef.recipeChange(name).catch(() => undefined));
    return {
      text: recipe?.text ?? (await chef.site.text(published!)),
      origin: recipe?.origin ?? "published",
      path: recipe?.path,
      change: change && around(diffLines(change.before, change.after)).map((line) => line ?? null),
      versions: [],
    };
  }

  /** What a POST to /api/<action> does. */
  async #act(action: string, body: Record<string, unknown>): Promise<unknown> {
    const { chef, shell } = this.#o;
    const name = String(body.name ?? "");
    const text = String(body.text ?? "");
    const version = typeof body.version === "string" && body.version !== "" ? body.version : undefined;
    const provider = String(body.provider ?? "");
    const update = (from: string, app: string, wanted?: string) =>
      this.#work(`${from}/${app}`, "install", async ({ signal }) => {
        await chef.providers.update(from, app, wanted, signal);
        return { version: chef.providers.packages().find((p) => p.provider === from && p.name === app)?.version };
      });
    switch (action) {
      case "check":
        this.check();
        return {};
      case "install":
        return { job: (provider ? update(provider, name, version) : this.#install(name, version)).job.id };
      case "update-all": {
        // a recipe that changed waits for its yes: what is installed here is still the one agreed to
        const names = chef
          .items()
          .filter((i) => i.hasUpdate && !this.#jobs.some((j) => j.name === i.name && j.status === "running"));
        for (const item of names) this.#install(item.name);
        for (const p of chef.providers.packages())
          if (p.hasUpdate && !this.#jobs.some((j) => j.name === `${p.provider}/${p.name}` && j.status === "running"))
            update(p.provider, p.name);
        return {};
      }
      case "stop":
        this.#aborts.get(Number(body.job))?.abort();
        return {};
      case "dismiss":
        this.#jobs = this.#jobs.filter((j) => j.id !== Number(body.job) || j.status === "running");
        break;
      case "rollback": {
        const { notes } = await chef.rollback(name);
        this.#changed();
        return { notes };
      }
      case "uninstall":
        if (provider) this.#work(`${provider}/${name}`, "provider", () => chef.providers.uninstall(provider, name));
        else await chef.uninstall(name);
        break;
      case "add-provider":
        await chef.providers.add(name, String(body.command ?? ""));
        break;
      case "remove-provider":
        chef.providers.remove(name);
        break;
      case "bring":
        if (body.no === true) this.#settle();
        else void this.#bring();
        break;
      case "open":
        this.#open(name);
        break;
      case "choose": {
        const { pinned, args, env, menuName, group } = body.change as Record<string, unknown>;
        const change: Choices = {
          ...(pinned !== undefined && { pinned: (pinned as string | null) || undefined }),
          ...(args !== undefined && { args: args as string[] }),
          ...(env !== undefined && { env: env as Record<string, string> }),
          ...(menuName !== undefined && { menuName: String(menuName ?? "").trim() || undefined }),
          ...(group !== undefined && { group: String(group ?? "").trim() || undefined }),
        };
        const notes = chef.choose(name, change);
        this.#changed();
        return { notes };
      }
      case "versions":
        return { versions: await (provider ? chef.providers.versions(provider, name) : chef.versions(name)) };
      case "recipe":
        return await this.#recipe(name);
      case "edit":
        if (!chef.library.find(name)) await chef.takeFromSite(name);
        chef.library.edit(name);
        break;
      case "save":
        chef.saveOwn(name, text);
        break;
      case "discard": // the user's recipe; an installed program needs one, so the site's takes its place there
        if (chef.store.current(name) && !chef.library.read(name, "site")) await chef.takeFromSite(name);
        chef.library.remove(name, "own");
        break;
      case "accept":
        await chef.acceptRecipe(name);
        break;
      case "keep":
        await chef.keepOwn(name);
        break;
      case "test":
        return {
          job: this.#work(name, "test", async (watch) => {
            const build = await chef.test(name, { version, watch });
            const files = Object.keys(build.manifest).filter((path) => build.manifest[path] !== "folder");
            return { version: build.version, files: files.slice(0, 200), commands: Object.keys(build.description.bin) };
          }).job.id,
        };
      case "draft":
        return {
          job: this.#work(String(body.link ?? ""), "draft", async (watch) => {
            const draft = await chef.draft(String(body.link ?? ""), watch);
            return { name: draft.name, text: draft.text, notes: draft.note ? [draft.note] : [] };
          }).job.id,
        };
      case "publish":
        return {
          job: this.#work(name, "publish", async () => {
            const { url, paste } = await preparePublish(chef, name);
            return { url, paste };
          }).job.id,
        };
      case "link": {
        const url = String(body.url ?? "");
        if (!url.startsWith("https://") || !URL.canParse(url)) throw new BadRequest("Not a web address");
        shell.openLink(url);
        return {};
      }
      case "fix":
        await fix(body.id === "path" ? "path" : "sandbox", chef, this.#o.helpers);
        await this.#readNeeds();
        break;
      case "needs":
        await this.#readNeeds();
        break;
      case "background":
        chef.store.background = body.on === true;
        break;
      case "quit":
        shell.quit();
        return {};
      case "install-update":
        shell.installUpdate();
        return {};
      case "export":
        return { saved: await shell.saveFile("chef-programs.json", chef.exportSetup()) };
      case "import": {
        // twice: first what is in the file, for the user to read; then, agreed to, the very same text
        if (!text) {
          const picked = await shell.openFile();
          if (picked === undefined) return {};
          const { apps } = JSON.parse(picked) as { apps?: { name?: unknown; own?: unknown }[] };
          if (!Array.isArray(apps)) throw new BadRequest("This isn't a list of programs from Chef");
          const names = (list: { name?: unknown }[]) => list.map((a) => String(a.name));
          return { text: picked, names: names(apps), own: names(apps.filter((a) => typeof a.own === "string")) };
        }
        for (const app of chef.importSetup(text)) if (!chef.store.current(app.name)) this.#install(app.name);
        break;
      }
      default:
        throw new BadRequest(`There is no "${action}"`);
    }
    this.#changed();
    return {};
  }

  /** Starts a program that has a window, on its own. */
  #open(name: string): void {
    const { chef } = this.#o;
    const build = chef.store.current(name);
    const desktop = build?.description.desktop;
    if (!build || !desktop) throw new BadRequest(`${name} has no window to open`);
    const { bin, args, env } = build.description;
    const choices = chef.store.choices(name);
    const program = join(chef.paths.apps, name, build.folder, bin[desktop.bin ?? Object.keys(bin)[0]!]!);
    const child = spawn(program, [...args, ...(choices.args ?? []), ...(desktop.args ?? [])], {
      detached: true,
      stdio: "ignore",
      shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(program),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, APPIMAGE: undefined, ...env, ...choices.env },
    });
    child.once("error", (error) => console.error(`${name}: ${error.message}`));
    child.unref();
  }

  #icon(name: string): Response {
    const { chef } = this.#o;
    const build = chef.store.current(name);
    const icon = build?.description.desktop?.icon;
    if (!build || !icon) return new Response(null, { status: 404 });
    // a link in the output stays inside it (output.ts)
    const path = join(chef.paths.apps, name, build.folder, icon);
    if (!existsSync(path) || statSync(path).size > 5_000_000) return new Response(null, { status: 404 });
    // an svg is a page of its own when opened as one: nothing in it may run
    const headers = {
      "content-type": TYPES[extname(icon).toLowerCase()]!,
      "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
    };
    return new Response(readFileSync(path), { headers });
  }

  #page(path: string): Response {
    const file = normalize(join(this.#o.pages, path === "/" ? "index.html" : decodeURIComponent(path)));
    if (!file.startsWith(this.#o.pages + sep) || !existsSync(file) || !statSync(file).isFile())
      return new Response("Not found", { status: 404 });
    return new Response(readFileSync(file), {
      headers: { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-security-policy": CSP },
    });
  }

  answer: Handler = async (request) => {
    const refused = guard(request, { secret: this.#o.secret, port: this.#o.port });
    if (refused) return refused;
    const { pathname } = new URL(request.url);
    const secure = (response: Response) => {
      response.headers.set("x-content-type-options", "nosniff");
      response.headers.set("referrer-policy", "no-referrer");
      return response;
    };
    if (!pathname.startsWith("/api/")) return secure(this.#page(pathname));
    const action = pathname.slice("/api/".length);
    if (request.method === "GET") {
      if (action === "state") return secure(Response.json(this.state()));
      if (action === "events") return secure(this.#events(request.signal));
      if (action.startsWith("icon/")) return secure(this.#icon(decodeURIComponent(action.slice("icon/".length))));
      return secure(new Response("Not found", { status: 404 }));
    }
    try {
      return secure(Response.json((await this.#act(action, (await request.json()) as Record<string, unknown>)) ?? {}));
    } catch (error) {
      if (!(error instanceof BadRequest)) console.error(error);
      return secure(Response.json({ error: (error as Error).message }, { status: 400 }));
    }
  };
}
