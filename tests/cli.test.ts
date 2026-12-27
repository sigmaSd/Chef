import { scratch } from "./_env.ts";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { around, diffLines } from "../src/diff.ts";
import { publishPage } from "../src/publish.ts";
import { FakeSite } from "./_site.ts";

const windows = process.platform === "win32";
const cli = fileURLToPath(new URL("../app/cli.ts", import.meta.url));
const home = mkdtempSync(join(scratch, "cli-"));
const fake = new FakeSite();
let url: string;
beforeAll(async () => {
  url = await fake.start();
});
afterAll(() => fake.stop());

/** Runs the command as a terminal would; nobody is there to answer its questions. */
const chef = (...args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((done) => {
    const env = { ...process.env, CHEF_HOME: home, CHEF_SITE: url, NO_COLOR: "1" };
    const child = execFile(process.execPath, [cli, ...args], { env }, (error, out, err) =>
      done({ code: error ? Number(error.code) : 0, out, err }),
    );
    child.stdin?.end();
  });

const program = windows ? "tool.cmd" : "tool";
const recipe = (say: string) => `
import { chmodSync, writeFileSync } from "node:fs";
import { defineRecipe } from "chef";
export default defineRecipe({
  name: "tool", description: "A tool", bin: { tool: "${program}" }, version: () => "1.0",
  build: ({ out }) => {
    writeFileSync(out + "/${program}", ${windows ? `"@echo ${say} %*\\r\\n"` : `'#!/bin/sh\\necho ${say} "$@"\\n'`});
    chmodSync(out + "/${program}", 0o755);
  },
});
`;

test("cli: finds, asks before a stranger's program, installs, changes, removes", async () => {
  fake.publish("tool", recipe("hello"), { description: "A tool", commands: ["tool"] });
  expect((await chef("search", "TOOL")).out).toContain("A tool");
  const refused = await chef("install", "tool");
  expect(refused.code).toBe(2);
  expect(refused.err).toContain("hasn't verified it");
  expect((await chef("list")).out).toContain("Nothing is installed");

  const installed = await chef("install", "tool", "--yes");
  expect(installed.err + installed.out).toContain("✓ 1.0: tool");
  if (!windows) expect((await chef("run", "tool", "--yes", "-v")).out.trim()).toBe("hello --yes -v"); // its own, not Chef's

  // the site changes the recipe: shown, not taken
  fake.publish("tool", recipe("bye"));
  expect((await chef("update")).out).toContain("its recipe changed on the site");
  const diff = await chef("diff", "tool");
  expect(diff.out).toMatch(/^- .*hello/m);
  expect(diff.out).toMatch(/^\+ .*bye/m);
  expect((await chef("accept", "tool", "-y")).code).toBe(0);
  if (!windows) expect((await chef("run", "tool")).out.trim()).toBe("bye");

  expect((await chef("remove", "tool")).code).toBe(0);
  expect((await chef("run", "tool")).err).toContain("isn't installed");
}, 120_000);

test("cli: a failure says why, keeps the log, and exits with 1", async () => {
  await chef("list"); // the folders
  const folder = join(home, "config", "recipes");
  (await import("node:fs")).mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "bad.ts"),
    recipe("x")
      .replace('name: "tool"', 'name: "bad"')
      .replace("build: ({ out }) => {", 'build: ({ out }) => { console.log("so far"); throw new Error("no luck");'),
  );
  const failed = await chef("install", "bad");
  expect(failed.code).toBe(1);
  expect(failed.err).toContain("no luck");
  const log = failed.err.match(/Its log: (.*)/)![1]!.trim();
  expect(existsSync(log)).toBe(true);
  expect(readFileSync(log, "utf8")).toContain("so far");
  expect((await chef("frobnicate")).code).toBe(2);
  expect((await chef("list", "--nope")).code).toBe(2);
}, 60_000);

test("diff: the changes, and a few lines around", () => {
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
  const changed = lines.with(10, "other").toSpliced(20, 1);
  const diff = diffLines(lines.join("\n"), changed.join("\n"));
  expect(diff.filter((l) => l.kind !== "same")).toEqual([
    { kind: "removed", text: "line 10" },
    { kind: "added", text: "other" },
    { kind: "removed", text: "line 20" },
  ]);
  const shown = around(diff, 2);
  expect(shown[0]?.text).toBe("line 8");
  expect(shown.filter((l) => l === undefined)).toHaveLength(1);
  expect(shown.at(-1)?.text).toBe("line 22");
});

test("publish: a new recipe goes in the address, a long or changed one is pasted", () => {
  const page = publishPage("tool", "a & b\n", false);
  expect(new URL(page.url).searchParams.get("value")).toBe("a & b\n");
  expect(page.paste).toBe(false);
  expect(publishPage("tool", "x".repeat(9000), false)).toMatchObject({ paste: true });
  expect(publishPage("tool", "x", true).url).toContain("/edit/main/recipes/tool.ts");
});
