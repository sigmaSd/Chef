// Runs one question for one recipe (its details, its version, its versions, a build), then quits. sandbox.ts starts it, in
// the sandbox, on Electron's own Node (or the Node running Chef): `runner <job.json>`. What the recipe prints is its log;
// the answer goes to a file in the work folder, which the other side reads as a stranger's writing.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Platform, Recipe } from "./recipe.ts";

export type Job = { recipe: string; work: string; api: string } & (
  | { ask: "describe" }
  | { ask: "version" }
  | { ask: "versions"; page: number }
  | { ask: "build"; version: string; platform: Platform }
);

const job = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Job;

// recipes import "chef", whichever version is installed
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "chef" ? { url: pathToFileURL(job.api).href, shortCircuit: true } : next(specifier, context),
});

const tmp = join(job.work, "tmp");
mkdirSync(tmp, { recursive: true });
process.env.TMPDIR = process.env.TEMP = process.env.TMP = tmp;

async function answer(): Promise<unknown> {
  const recipe = ((await import(pathToFileURL(job.recipe).href)) as { default?: Recipe }).default;
  if (!recipe) throw new Error("the recipe has no default export");
  switch (job.ask) {
    case "describe": // functions are left out by JSON
      return { ...recipe, hasVersions: Boolean(recipe.versions) };
    case "version":
      return { version: await recipe.version() };
    case "versions":
      return { versions: (await recipe.versions?.({ page: job.page })) ?? [] };
    case "build": {
      const out = join(job.work, "out");
      mkdirSync(out);
      const scratch = join(job.work, "scratch");
      mkdirSync(scratch);
      process.chdir(scratch);
      await recipe.build({ version: job.version, platform: job.platform, out });
      return {};
    }
  }
}

let result: unknown;
try {
  result = { ok: await answer() };
} catch (error) {
  console.error(error);
  result = { error: error instanceof Error ? error.message : String(error) };
}
writeFileSync(join(job.work, "answer.json"), JSON.stringify(result));
process.exit(0); // whatever the recipe left running
