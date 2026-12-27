import { scratch } from "./_env.ts";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { Sandbox } from "../src/sandbox.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The sandbox's tests, with recipes run by `node`: one file for each, as srt allows one sandbox per process. */
export function sandboxTests(node: string): void {
  const work = mkdtempSync(join(scratch, "work-"));
  const sandbox = new Sandbox({ work, node, runner: here("../src/runner.ts"), api: here("../src/api.ts") });

  let server: Server;
  let home: string;
  beforeAll(async () => {
    process.env.CHEF_TEST_SECRET = "a token";
    // really in the home folder: that is what must be hidden
    home = mkdtempSync(join(homedir(), ".chef-sandbox-test-"));
    writeFileSync(join(home, "secret.txt"), "secret");
    server = createServer((_, response) => response.end("local")).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
  });
  afterAll(async () => {
    await sandbox.stop();
    server.close();
    for (const folder of [home, work]) rmSync(folder, { recursive: true, force: true });
  });

  test("sandbox: nothing is missing on this computer", async () => {
    expect(await sandbox.missing()).toEqual([]);
  });

  test("sandbox: a recipe answers, builds, and leaves nothing behind", async () => {
    const recipe = here("./recipes/hello.ts");
    expect(await sandbox.run(recipe, { ask: "version" }, (a) => a)).toEqual({ version: "1.0.0" });
    let log = "";
    const files = await sandbox.run(
      recipe,
      { ask: "build", version: "1.0.0", platform: "linux-x64" },
      (_, dir) => readdirSync(join(dir, "out")).sort(),
      { onLog: (text) => (log += text) },
    );
    expect(files).toHaveLength(2);
    expect(log).toContain("building 1.0.0");
    expect(readdirSync(work)).toEqual([]);
  }, 60_000);

  test("sandbox: a hostile recipe reaches nothing of the user's", async () => {
    const recipe = join(scratch, "hostile.ts");
    const text = readFileSync(here("./recipes/hostile.ts"), "utf8")
      .replace("@HOME@", () => home.replaceAll("\\", "\\\\"))
      .replace("@PORT@", String((server.address() as AddressInfo).port));
    writeFileSync(recipe, text);
    let log = "";
    const answer = await sandbox.run(recipe, { ask: "version" }, (a) => a, { onLog: (t) => (log += t) });
    console.log(log);
    expect(answer).toEqual({ version: "[]" });
    expect(existsSync(join(home, "planted.txt"))).toBe(false);
  }, 120_000);

  test("sandbox: a recipe that fails says why", async () => {
    const recipe = join(scratch, "broken.ts");
    writeFileSync(recipe, `import "chef"; throw new Error("no such release");`);
    await expect(sandbox.run(recipe, { ask: "version" }, (a) => a)).rejects.toThrow("no such release");
  }, 60_000);

  test("sandbox: the internet is there", async () => {
    const recipe = join(scratch, "online.ts");
    writeFileSync(
      recipe,
      `import { defineRecipe, github } from "chef";
     export default defineRecipe({ name: "x", bin: ["x"], version: () => github.latest("getzola/zola"), build() {} });`,
    );
    const { version } = (await sandbox.run(recipe, { ask: "version" }, (a) => a)) as { version: string };
    expect(version).toMatch(/^v\d+\.\d+/);
  }, 60_000);
}
