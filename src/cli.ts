// The `chef` command. Everything it does is engine.ts's; this reads arguments, asks, and shows.

import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs, stripVTControlCharacters, styleText } from "node:util";
import { around, diffLines } from "./diff.ts";
import { type Chef, type Item, MismatchError, type Watch } from "./engine.ts";
import { preparePublish } from "./publish.ts";
import { currentPlatform } from "./recipe.ts";

const HELP = `chef: installs programs from recipes

  chef search [words]          recipes on the site
  chef info <name>             a program, its versions here, its recipe
  chef install <name>[@version]...
  chef list                    what is installed
  chef check                   look for updates
  chef update [name]...        update everything, or these
  chef rollback <name>         go back to the version before
  chef remove <name>...
  chef run <name> [args]...    start a program's first command
  chef pin <name> [version]    stay at a version (the current one)
  chef unpin <name>
  chef set <name> [--arg=<text>]... [--env NAME=value]... [--menu-name <text>] [--group <name>]

Recipes
  chef new <GitHub link>       write a recipe for a project
  chef edit <name>             change a recipe (a copy of yours, for the site's)
  chef test <name>[@version]   build it in the sandbox, install nothing
  chef diff <name>             what the site changed in its recipe
  chef accept <name>           take the site's recipe, over yours if you have one
  chef publish <name>          offer yours to others

  chef provider                other package managers shown in Chef
  chef provider add <name> <command>
  chef provider remove <name>

  chef export [file]           your programs, for another computer
  chef import <file>

  -y, --yes   don't ask        -v, --verbose   show what recipes print
`;

export class UsageError extends Error {}

const terminal = Boolean(process.stdout.isTTY);
const paint = (style: Parameters<typeof styleText>[0], text: string) =>
  terminal && !process.env.NO_COLOR ? styleText(style, text, { validateStream: false }) : text;
const say = (text = "") => process.stdout.write(`${text}\n`);
const warn = (text: string) => process.stderr.write(`${text}\n`);

/** Columns, aligned. */
function table(rows: string[][]): string {
  const width = (text: string) => stripVTControlCharacters(text).length;
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((row) => width(row[i] ?? "")))) ?? [];
  return rows
    .map((row) =>
      row
        .map((cell, i) => cell + " ".repeat(Math.max(0, widths[i]! - width(cell))))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

async function ask(question: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) throw new UsageError(`${question} Say yes with --yes`);
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(y|yes)$/i.test((await reader.question(`${question} [y/N] `)).trim());
  } finally {
    reader.close();
  }
}

/** Shows a download's progress on one line, and the recipe's log when asked. */
function watching(verbose: boolean, signal: AbortSignal): Watch & { log: () => string; clear: () => void } {
  let log = "";
  let shown = false;
  const clear = () => {
    if (shown) process.stderr.write("\r\x1b[K");
    shown = false;
  };
  return {
    signal,
    log: () => log,
    clear,
    onLog: (line) => {
      log = `${log}${line}\n`.slice(-200_000);
      if (!verbose) return;
      clear();
      // a stranger's text: without the sequences that would drive the terminal
      warn(paint("dim", stripVTControlCharacters(line).replace(/\p{Cc}/gu, "")));
    },
    onProgress: ({ done, total }) => {
      if (!process.stderr.isTTY) return;
      const mb = (n: number) => (n / 1e6).toFixed(1);
      const part = total > 0 ? Math.min(1, done / total) : 0;
      const bar = total > 0 ? `${"█".repeat(Math.round(part * 24)).padEnd(24, "░")} ` : "";
      process.stderr.write(`\r\x1b[K  ${bar}${mb(done)}${total > 0 ? ` / ${mb(total)}` : ""} MB`);
      shown = true;
    },
  };
}

function split(target: string): { name: string; version?: string } {
  const at = target.indexOf("@");
  return at < 1 ? { name: target } : { name: target.slice(0, at), version: target.slice(at + 1) };
}

export function showDiff(before: string, after: string): string {
  return around(diffLines(before, after))
    .map((line) => {
      if (!line) return paint("dim", "  …");
      if (line.kind === "added") return paint("green", `+ ${line.text}`);
      return line.kind === "removed" ? paint("red", `- ${line.text}`) : `  ${line.text}`;
    })
    .join("\n");
}

function state(item: Item): string {
  const notes = [
    ...(item.pinned !== undefined ? [`pinned at ${item.pinned}`] : []),
    ...(item.origin === "own" ? ["your recipe"] : item.verified ? ["verified"] : []),
    ...(item.siteMoved || (item.recipeChanged && item.origin === "site") ? [paint("yellow", "recipe changed")] : []),
    ...(item.recipeChanged && item.origin === "own" ? [paint("yellow", "changed since installed")] : []),
  ];
  return notes.join(", ");
}

/** Runs a command line; gives the exit code. */
export async function runCli(chef: Chef, argv: string[]): Promise<number> {
  const [command = "help", ...rest] = argv;
  if (command === "run") return await run(chef, rest); // its arguments are the program's
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      yes: { type: "boolean", short: "y", default: false },
      verbose: { type: "boolean", short: "v", default: false },
      arg: { type: "string", multiple: true },
      env: { type: "string", multiple: true },
      "menu-name": { type: "string" },
      group: { type: "string" },
    },
  });
  const { yes, verbose } = values;
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop.abort(new Error("Stopped")));
  const one = () => {
    if (positionals.length !== 1) throw new UsageError(`chef ${command} takes one name`);
    return positionals[0]!;
  };

  /** Does something long with a program: its progress, then what came of it. */
  async function work<T>(name: string, doing: string, job: (watch: Watch) => Promise<T>): Promise<T> {
    say(`${doing} ${paint("bold", name)}`);
    const watch = watching(verbose, stop.signal);
    try {
      return await job(watch);
    } catch (error) {
      if (watch.log() && !verbose) (error as Error).message += `\nIts log: ${chef.saveLog(name, watch.log())}`;
      throw error;
    } finally {
      watch.clear();
    }
  }

  async function install(name: string, version?: string): Promise<void> {
    const before = chef.store.current(name)?.version;
    const { build, notes } = await work(name, before ? "Updating" : "Installing", (watch) =>
      chef.install(name, { version, watch }),
    );
    const from = before && before !== build.version ? `${before} → ` : "";
    say(
      `  ${paint("green", "✓")} ${from}${build.version}${build.verified ? " (verified)" : ""}: ${Object.keys(build.description.bin).join(", ")}`,
    );
    for (const note of notes) warn(paint("yellow", `  ! ${note}`));
  }

  /** Recipes only run in the sandbox: says what it lacks before anything else fails for it. */
  async function needSandbox(): Promise<void> {
    const missing = await chef.missing();
    if (missing.length > 0)
      throw new Error(`Recipes run in a sandbox, which can't start here:\n  ${missing.join("\n  ")}\n${sandboxHelp()}`);
  }

  switch (command) {
    case "help":
    case "--help":
    case "-h":
      say(HELP);
      return 0;

    case "search": {
      const all = await chef.site.refresh(stop.signal).catch((error: Error) => {
        warn(`${error.message}: showing what was known`);
        return chef.site.known();
      });
      const words = positionals.join(" ").toLowerCase().split(/\s+/).filter(Boolean);
      const found = all.filter((r) => {
        const text = `${r.name} ${r.description} ${r.commands.join(" ")}`.toLowerCase();
        return words.every((w) => text.includes(w));
      });
      const here = currentPlatform();
      say(
        table(
          found.map((r) => [
            paint("bold", r.name),
            chef.store.current(r.name)
              ? "installed"
              : r.platforms && !r.platforms.includes(here)
                ? "not for this system"
                : "",
            r.description,
          ]),
        ) || "Nothing found",
      );
      return 0;
    }

    case "info": {
      const name = one();
      const item = chef.item(name);
      const published =
        chef.site.find(name) ?? (await chef.site.refresh(stop.signal).catch(() => [])).find((r) => r.name === name);
      const recipe = chef.library.find(name);
      if (!recipe && !published) throw new Error(`There is no recipe "${name}"`);
      const locks = published?.locks.filter((l) => l.platform === currentPlatform()) ?? [];
      say(
        paint("bold", name) +
          (item.description || published?.description ? `: ${item.description || published?.description}` : ""),
      );
      const rows: [string, string | undefined][] = [
        ["installed", item.installed && `${item.installed}${item.verified ? " (verified)" : ""}`],
        ["before it", item.previous],
        ["latest", item.latest],
        ["verified by the site", [...new Set(locks.map((l) => l.version))].join(", ") || undefined],
        ["homepage", published?.homepage],
        ["recipe by", item.origin === "own" ? "you" : published?.author],
        ["recipe", recipe?.path],
      ];
      say(table(rows.filter(([, v]) => v).map(([k, v]) => [`  ${k}`, v!])));
      return 0;
    }

    case "install": {
      if (positionals.length === 0) throw new UsageError("chef install <name>");
      for (const target of positionals) {
        const { name, version } = split(target);
        await needSandbox();
        if (!chef.library.find(name)) {
          await chef.site.refresh(stop.signal);
          const published = chef.site.find(name);
          if (!published) throw new Error(`There is no recipe "${name}". Try: chef search`);
          say(`${paint("bold", name)}: ${published.description}`);
          say(`  Recipe by ${published.author || "unknown"}`);
          const verified = published.locks.some(
            (l) => l.platform === currentPlatform() && (!version || l.version === version),
          );
          if (!verified) warn(paint("yellow", "  The site hasn't verified it for this system."));
          say(`  Installed programs run with all your rights. Its recipe: chef info ${name}`);
          if (!(await ask("Install it?", yes))) return 1;
        }
        await install(name, version);
      }
      const path = (process.env.PATH ?? "").split(delimiter).map((p) => resolve(p));
      if (!path.includes(resolve(chef.paths.bin)))
        warn(paint("yellow", `! ${chef.paths.bin} isn't in your PATH: the commands aren't found until it is`));
      return 0;
    }

    case "list": {
      const items = chef.items().filter((i) => i.installed !== undefined);
      say(
        table([
          ...items.map((i) => [
            paint("bold", i.name),
            i.hasUpdate ? `${i.installed} → ${paint("green", i.latest!)}` : i.installed!,
            state(i),
          ]),
          ...chef.providers
            .packages()
            .map((p) => [
              paint("bold", p.name),
              p.hasUpdate ? `${p.version} → ${paint("green", p.latest!)}` : p.version,
              `from ${p.provider}`,
            ]),
        ]) || "Nothing is installed. Try: chef search",
      );
      return 0;
    }

    case "check":
    case "update": {
      const names = command === "update" ? positionals : [];
      const theirs = () => chef.providers.packages().filter((p) => names.length === 0 || names.includes(p.name));
      for (const name of names)
        if (!chef.store.current(name) && !theirs().some((p) => p.name === name))
          throw new Error(`${name} isn't installed`);
      say("Looking for updates");
      for (const { name, error } of await chef.checkUpdates({ signal: stop.signal }))
        warn(paint("yellow", `  ! ${name}: ${error}`));
      const items = chef
        .items()
        .filter((i) => i.installed !== undefined && (names.length === 0 || names.includes(i.name)));
      const updates = items.filter((i) => i.hasUpdate);
      const changed = items.filter((i) => i.siteMoved || (i.origin === "site" && i.recipeChanged));
      if (command === "check")
        say(
          table([
            ...updates.map((i) => [paint("bold", i.name), `${i.installed} → ${paint("green", i.latest!)}`, ""]),
            ...theirs()
              .filter((p) => p.hasUpdate)
              .map((p) => [paint("bold", p.name), `${p.version} → ${paint("green", p.latest!)}`, `from ${p.provider}`]),
          ]) || "Everything is up to date",
        );
      let failed = 0;
      if (command === "update") {
        const outdated = names.length > 0 ? items.filter((i) => i.hasUpdate || i.recipeChanged) : updates;
        const failure = (error: Error) => {
          if (stop.signal.aborted) throw error;
          failed++;
          warn(`  ${paint("red", "✗")} ${describe(error)}`);
        };
        for (const { name } of outdated) await install(name).catch(failure);
        const more = theirs().filter((p) => p.hasUpdate);
        for (const { provider, name, version, latest } of more)
          await work(name, "Updating", (watch) => chef.providers.update(provider, name, undefined, watch.signal))
            .then(() => say(`  ${paint("green", "✓")} ${version} → ${latest} (${provider})`))
            .catch(failure);
        if (outdated.length + more.length === 0) say("Everything is up to date");
      }
      for (const { name } of changed)
        say(`${paint("bold", name)}: its recipe changed on the site. See it: chef diff ${name}`);
      return failed > 0 ? 1 : 0;
    }

    case "rollback": {
      const { installed } = chef.item(one());
      const { build } = await chef.rollback(one());
      const stays = chef.store.choices(build.app).pinned !== undefined;
      // a recipe that changed gives another build of the same version
      const newer = !chef.item(build.app).previousIsNewer;
      const same = installed === build.version ? `, its ${newer ? "newer" : "older"} build` : "";
      say(`${paint("green", "✓")} ${build.app} is back at ${build.version}${same}`);
      if (stays) say(`It stays there until: chef unpin ${build.app}`);
      return 0;
    }

    case "remove":
    case "uninstall": {
      if (positionals.length === 0) throw new UsageError("chef remove <name>");
      for (const name of positionals) {
        await chef.uninstall(name);
        say(`${paint("green", "✓")} ${name} is removed`);
      }
      return 0;
    }

    case "pin": {
      const [name, version = name && chef.store.current(name)?.version] = positionals;
      if (!name || !version) throw new UsageError("chef pin <name> <version>");
      chef.choose(name, { pinned: version });
      say(`${name} stays at ${version}`);
      if (chef.store.current(name) && chef.store.current(name)!.version !== version) await install(name, version);
      return 0;
    }
    case "unpin": {
      const name = one();
      chef.choose(name, { pinned: undefined });
      say(`${name} follows its latest version`);
      return 0;
    }
    case "set": {
      const name = one();
      const env = values.env?.map((pair) => {
        const at = pair.indexOf("=");
        if (at < 1) throw new UsageError("--env NAME=value");
        return [pair.slice(0, at), pair.slice(at + 1)] as const;
      });
      const notes = chef.choose(name, {
        ...(values.arg && { args: values.arg.filter((a) => a !== "") }),
        ...(env && { env: Object.fromEntries(env) }),
        ...(values["menu-name"] !== undefined && { menuName: values["menu-name"] || undefined }),
        ...(values.group !== undefined && { group: values.group || undefined }),
      });
      for (const note of notes) warn(paint("yellow", `! ${note}`));
      say(JSON.stringify(chef.store.choices(name), null, 2));
      return 0;
    }

    case "new": {
      const link = one();
      await needSandbox();
      const draft = await work(link, "Reading", (watch) => chef.draft(link, watch));
      const existing = chef.library.read(draft.name, "own");
      if (existing && !(await ask(`You have a recipe "${draft.name}" already. Replace it?`, yes))) return 1;
      const { path } = chef.saveOwn(draft.name, draft.text);
      say(`${paint("green", "✓")} ${path}`);
      if (draft.note) warn(paint("yellow", `! ${draft.note}`));
      say(`Next: chef edit ${draft.name}, chef test ${draft.name}, chef install ${draft.name}`);
      return 0;
    }
    case "edit": {
      const name = one();
      if (!chef.library.find(name)) await chef.takeFromSite(name);
      const { path } = chef.library.edit(name);
      const editor = process.env.VISUAL || process.env.EDITOR;
      say(path);
      if (!editor || !process.stdin.isTTY) return 0;
      const [program, ...args] = editor.split(/\s+/);
      return spawnSync(program!, [...args, path], { stdio: "inherit" }).status ?? 1;
    }
    case "test": {
      const { name, version } = split(one());
      await needSandbox();
      if (!chef.library.find(name)) await chef.takeFromSite(name);
      const build = await work(name, "Building", (watch) => chef.test(name, { version, watch }));
      const files = Object.entries(build.manifest).filter(([, kind]) => kind !== "folder");
      say(
        files
          .slice(0, 40)
          .map(([path]) => `  ${path}`)
          .join("\n"),
      );
      if (files.length > 40) say(`  … ${files.length - 40} more`);
      say(`${paint("green", "✓")} ${build.version}, commands: ${Object.keys(build.description.bin).join(", ")}`);
      say(`  output ${build.outputHash}`);
      return 0;
    }
    case "diff": {
      await chef.site.refresh(stop.signal);
      const change = await chef.recipeChange(one());
      say(change ? showDiff(change.before, change.after) : "The site hasn't changed it");
      if (change) say(`\nTake it: chef accept ${one()}`);
      return 0;
    }
    case "accept": {
      const name = one();
      await needSandbox();
      await chef.site.refresh(stop.signal);
      const change = await chef.recipeChange(name);
      if (change) say(showDiff(change.before, change.after));
      const own = chef.library.read(name, "own") !== undefined;
      if (!change && !own) {
        say("The site hasn't changed it");
        return 0;
      }
      if (!(await ask(own ? "Replace your recipe with the site's?" : "Take it?", yes))) return 1;
      await chef.acceptRecipe(name);
      if (chef.store.current(name)) await install(name);
      return 0;
    }
    case "publish": {
      const name = one();
      await needSandbox();
      const page = await work(name, "Testing", () => preparePublish(chef, name));
      if (page.paste) say(`Paste the recipe there: ${chef.library.read(name, "own")!.path}`);
      say(`Offer it on GitHub:\n${page.url}`);
      return 0;
    }

    case "provider": {
      const [what, name, ...rest] = positionals;
      if (what === "add" && name && rest.length > 0) {
        const packages = await chef.providers.add(name, rest.join(" "));
        say(`${paint("green", "✓")} ${name}: ${packages.length} packages`);
      } else if (what === "remove" && name) {
        chef.providers.remove(name);
        say(`${paint("green", "✓")} ${name} is forgotten; its packages stay installed`);
      } else if (what === undefined)
        say(table(chef.providers.list().map((p) => [paint("bold", p.name), p.command])) || "None");
      else throw new UsageError("chef provider add <name> <command>");
      return 0;
    }

    case "export": {
      const setup = chef.exportSetup();
      if (positionals[0]) writeFileSync(positionals[0], setup);
      else process.stdout.write(setup);
      return 0;
    }
    case "import": {
      const text = readFileSync(one(), "utf8");
      const apps = (JSON.parse(text) as { apps?: { name?: unknown; own?: unknown }[] }).apps ?? [];
      const own = apps.filter((a) => typeof a.own === "string").map((a) => String(a.name));
      say(`${apps.length} programs: ${apps.map((a) => String(a.name)).join(", ")}`);
      if (own.length > 0)
        warn(paint("yellow", `It brings its own recipes, which run with all your rights: ${own.join(", ")}`));
      if (!(await ask("Install them?", yes))) return 1;
      let failed = 0;
      await chef.site.refresh(stop.signal).catch((error: Error) => warn(error.message));
      for (const { name } of chef.importSetup(text))
        await install(name).catch((error: Error) => {
          if (stop.signal.aborted) throw error;
          failed++;
          warn(`  ${paint("red", "✗")} ${describe(error)}`);
        });
      return failed > 0 ? 1 : 0;
    }
  }
  throw new UsageError(`There is no "chef ${command}"`);
}

/** How to get what the sandbox needs. */
export function sandboxHelp(): string {
  if (process.platform === "linux")
    return "On Fedora: sudo dnf install bubblewrap socat ripgrep. On Debian or Ubuntu: sudo apt install bubblewrap socat ripgrep";
  if (process.platform === "win32")
    return "Open Chef's window, which sets it up (Windows asks for an administrator once).";
  return "";
}

/** An error, for people. */
export function describe(error: unknown): string {
  if (error instanceof MismatchError && error.differences.length > 0)
    return `${error.message}\n  ${error.differences.slice(0, 20).join("\n  ")}`;
  return error instanceof Error ? error.message : String(error);
}

async function run(chef: Chef, [name, ...args]: string[]): Promise<number> {
  if (!name) throw new UsageError("chef run <name>");
  const build = chef.store.current(name);
  if (!build) throw new Error(`${name} isn't installed. Try: chef install ${name}`);
  const choices = chef.store.choices(name);
  const program = join(chef.paths.apps, name, build.folder, Object.values(build.description.bin)[0]!);
  const child = spawn(program, [...build.description.args, ...(choices.args ?? []), ...args], {
    stdio: "inherit",
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: undefined,
      APPIMAGE: undefined,
      ...build.description.env,
      ...choices.env,
    },
  });
  // Ctrl+C reaches the program by itself, and it decides
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => signal === "SIGTERM" && child.kill(signal));
  return await new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", (code, signal) => done(code ?? (signal ? 1 : 0)));
  });
}
