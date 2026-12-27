// The `chef` command (packed to cli.mjs, copied to the data folder: src/place.ts).

import { describe, runCli, UsageError } from "../src/cli.ts";
import { Chef } from "../src/engine.ts";
import { paths } from "../src/paths.ts";
import { cleanEnv, commandArgs, ownPlaces } from "../src/place.ts";

const args = commandArgs(process.argv, process.env);
cleanEnv(process.env);
const chef = new Chef(paths(), ownPlaces());
let code: number;
try {
  code = await runCli(chef, args);
} catch (error) {
  const usage = error instanceof UsageError || String((error as { code?: string }).code).startsWith("ERR_PARSE_ARGS");
  process.stderr.write(`${describe(error)}${usage ? "\nSee: chef help" : ""}\n`);
  code = usage ? 2 : 1;
}
await chef.stop();
process.exit(code);
