// The checks of the recipes' repository (sigmaSd/chef-recipes), run by its workflows:
//
//   node tools/site.ts build <repository> <results> [--only a,b] [--published <address>]
//     Builds each recipe twice in the sandbox, on this system, and writes down what it makes. With --published, what that
//     site has a lock for is skipped. Fails when a recipe does, unless that site says already that it does.
//   node tools/site.ts index <repository> <results> <out> [--published <address>]
//     Makes the site: the index Chef reads, the recipes, and their pages. What was verified before is taken from the
//     published index, which is the only record of it.

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { Description } from "../src/check.ts";
import { isRecipeName } from "../src/check.ts";
import { Chef } from "../src/engine.ts";
import { compareManifests } from "../src/output.ts";
import { paths } from "../src/paths.ts";
import { currentPlatform, type Platform } from "../src/recipe.ts";
import { type Published, readIndex, Site } from "../src/site.ts";
import { sha256 } from "../src/store.ts";
import { mainPage, recipePage, SCRIPT, STYLE } from "./site-pages.ts";

export type Result = {
  name: string;
  hash: string;
  platform: Platform;
  description?: Pick<Description, "description" | "homepage" | "platforms"> & { commands: string[] };
  version?: string;
  /** What both builds made; missing when they differ. */
  output?: string;
  differences?: string[];
  error?: string;
};

/** Verified versions kept for each system: going back to one of them is still checked. */
const KEPT = 5;

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const text = (path: string) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");

export function recipesOf(repository: string): { name: string; text: string; hash: string }[] {
  return readdirSync(join(repository, "recipes"))
    .sort()
    .map((file) => {
      const name = file.replace(/\.ts$/, "");
      if (!file.endsWith(".ts") || !isRecipeName(name)) throw new Error(`recipes/${file} can't be a recipe`);
      const content = text(join(repository, "recipes", file));
      return { name, text: content, hash: sha256(content) };
    });
}

async function published(address: string | undefined): Promise<Published[]> {
  if (!address) return [];
  const response = await fetch(`${address.replace(/\/?$/, "/")}index.json`, { signal: AbortSignal.timeout(20_000) });
  if (response.status === 404) return []; // the first time
  // any other trouble stops here: going on would forget every lock
  if (!response.ok) throw new Error(`${address} answered ${response.status}`);
  return readIndex(await response.json());
}

async function build(repository: string, results: string, only: string[] | undefined, before: Published[]) {
  process.env.CHEF_HOME ??= mkdtempSync(join(tmpdir(), "chef-site-"));
  const places = paths();
  // no site: nothing is to be compared with what was verified before
  const chef = new Chef(
    places,
    { runner: here("../src/runner.ts"), api: here("../src/api.ts") },
    new Site(places.cache),
  );
  const platform = currentPlatform();
  mkdirSync(results, { recursive: true });
  let failed = 0;
  const lines: string[] = [];
  try {
    for (const recipe of recipesOf(repository)) {
      if (only && !only.includes(recipe.name)) continue;
      const result: Result = { name: recipe.name, hash: recipe.hash, platform };
      let told = "";
      try {
        // as the site's, not the user's own: every question to it is asked in the sandbox
        mkdirSync(places.site, { recursive: true });
        copyFileSync(join(repository, "recipes", `${recipe.name}.ts`), join(places.site, `${recipe.name}.ts`));
        const { description, homepage, platforms, bin } = await chef.describe(chef.library.find(recipe.name)!);
        result.description = { description, homepage, platforms, commands: Object.keys(bin) };
        if (platforms && !platforms.includes(platform)) told = "not for this system";
        else {
          result.version = await chef.latest(recipe.name);
          const known = before.find((p) => p.name === recipe.name && p.hash === recipe.hash);
          const lock = known?.locks.find((l) => l.platform === platform && l.version === result.version);
          if (lock) {
            // said again: the index step may be served an older index than this one was
            result.output = lock.output;
            told = `${result.version} was verified already`;
          } else {
            const first = await chef.test(recipe.name, { version: result.version });
            const second = await chef.test(recipe.name, { version: result.version });
            if (first.outputHash === second.outputHash) {
              result.output = first.outputHash;
              told = `✓ ${result.version}, twice the same`;
            } else {
              result.differences = compareManifests(first.manifest, second.manifest).slice(0, 50);
              told = `≠ ${result.version} works, but its two builds differ: ${result.differences.slice(0, 5).join(", ")}`;
            }
          }
        }
      } catch (error) {
        // GitHub writes to the owner when a run fails: once is enough for each recipe that breaks
        if (!before.some((p) => p.name === recipe.name && p.hash === recipe.hash && p.failing.includes(platform)))
          failed++;
        result.error = (error as Error).message;
        told = `✗ ${result.error}`;
      }
      writeFileSync(join(results, `${recipe.name}.${platform}.json`), JSON.stringify(result));
      lines.push(`${recipe.name}: ${told}`);
      console.log(lines.at(-1));
    }
  } finally {
    await chef.stop();
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const safe = lines.map((l) => `    ${l.replace(/[\r\n]+/g, " ")}`);
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${platform}\n\n${safe.join("\n")}\n`, { flag: "a" });
  }
  return failed;
}

/** What the site says of each recipe: this time's results over what it said before. */
export function merge(
  recipes: { name: string; hash: string; author: string; updatedAt: number }[],
  results: Result[],
  before: Published[],
): Published[] {
  return recipes.flatMap(({ name, hash, author, updatedAt }) => {
    const known = before.find((p) => p.name === name && p.hash === hash);
    const mine = results.filter((r) => r.name === name && r.hash === hash);
    const said = mine.find((r) => r.description)?.description ?? known;
    if (!said) return []; // it never ran anywhere: nothing to show
    const locks = [...(known?.locks ?? [])];
    for (const { version, platform, output } of mine)
      if (version && output && !locks.some((l) => l.version === version && l.platform === platform))
        locks.unshift({ recipe: hash, version, platform, output });
    const count = new Map<string, number>();
    const kept = locks.filter((l) => {
      count.set(l.platform, (count.get(l.platform) ?? 0) + 1);
      return count.get(l.platform)! <= KEPT;
    });
    const failing = [
      ...(known?.failing ?? []).filter((platform) => !mine.some((r) => r.platform === platform)),
      ...mine.filter((r) => r.error).map((r) => r.platform),
    ];
    const { description, homepage, commands, platforms } = said;
    return { name, description, homepage, author, commands, platforms, hash, updatedAt, locks: kept, failing };
  });
}

/**
 * Who first published a recipe, by their GitHub name, and when it last changed. Never the name in the commit, which can be
 * someone's real one: a commit GitHub knows no account for gives no author.
 */
export function historyOf(commits: unknown): { author: string; updatedAt: number } {
  const list = commits as { author?: { login?: string } | null; commit: { committer: { date: string } } }[];
  return {
    author: list.at(-1)?.author?.login ?? "",
    updatedAt: list[0] ? Date.parse(list[0].commit.committer.date) : 0,
  };
}

async function history(name: string): Promise<{ author: string; updatedAt: number }> {
  const { GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token } = process.env;
  if (!repository) return { author: "", updatedAt: 0 }; // tried by hand
  const query = new URLSearchParams({ path: `recipes/${name}.ts`, per_page: "100" });
  const response = await fetch(`https://api.github.com/repos/${repository}/commits?${query}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for the history of ${name}`);
  return historyOf(await response.json());
}

async function index(repository: string, results: string, out: string, before: Published[]) {
  const recipes = recipesOf(repository);
  const read = existsSync(results)
    ? readdirSync(results, { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".json"))
        .map((file) => JSON.parse(text(join(results, file))) as Result)
    : [];
  // through the same reading as Chef's: what it would leave out isn't published
  const dated = await Promise.all(recipes.map(async (r) => ({ ...r, ...(await history(r.name)) })));
  const list = readIndex({ recipes: merge(dated, read, before) });
  mkdirSync(join(out, "r"), { recursive: true });
  writeFileSync(join(out, "index.json"), JSON.stringify({ recipes: list }));
  writeFileSync(join(out, "style.css"), STYLE);
  writeFileSync(join(out, "search.js"), SCRIPT);
  copyFileSync(here("../app/icon.svg"), join(out, "icon.svg"));
  writeFileSync(join(out, "index.html"), mainPage(list));
  for (const recipe of list) {
    const content = recipes.find((r) => r.name === recipe.name)!.text;
    mkdirSync(join(out, "recipes", recipe.name), { recursive: true });
    writeFileSync(join(out, "recipes", recipe.name, `${recipe.hash}.ts`), content);
    writeFileSync(join(out, "r", `${recipe.name}.html`), recipePage(recipe, content));
  }
  console.log(`${list.length} recipes, ${list.filter((r) => r.locks.length > 0).length} of them verified`);
}

async function main() {
  // srt listens to these for its own cleaning, and Node then no longer stops by itself
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { only: { type: "string" }, published: { type: "string" } },
  });
  const [command, repository, results, out] = positionals;
  const before = await published(values.published);
  if (command === "build" && repository && results) {
    const only = values.only === undefined ? undefined : values.only.split(",").filter(Boolean);
    const failed = await build(repository, results, only, before);
    process.exit(failed > 0 ? 1 : 0);
  }
  if (command === "index" && repository && results && out) return await index(repository, results, out, before);
  throw new Error("See the top of tools/site.ts");
}
if (import.meta.url === pathToFileURL(process.argv[1]!).href) await main();
