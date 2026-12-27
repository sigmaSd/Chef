import { scratch } from "./_env.ts";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { Chef, MismatchError } from "../src/engine.ts";
import { linkPath } from "../src/links.ts";
import { paths } from "../src/paths.ts";
import { currentPlatform } from "../src/recipe.ts";
import { Site } from "../src/site.ts";
import { FakeSite } from "./_site.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const windows = process.platform === "win32";
const fake = new FakeSite();
const home = mkdtempSync(join(scratch, "home-"));
process.env.CHEF_HOME = home;
const places = paths();
let chef: Chef;
beforeAll(async () => {
  const url = await fake.start();
  chef = new Chef(
    places,
    { runner: here("../src/runner.ts"), api: here("../src/api.ts") },
    new Site(places.cache, url),
  );
});
afterAll(async () => {
  await chef.stop();
  fake.stop();
});

/** A recipe whose program prints `says` and its version. */
const recipe = (name: string, version: string, says = name, more = "") => `
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe } from "chef";
export default defineRecipe({
  name: "${name}",
  bin: { "${name}": "${name}${windows ? ".cmd" : ""}" },
  version: () => "${version}",
  build: ({ version, out }) => {
    const file = join(out, "${name}${windows ? ".cmd" : ""}");
    writeFileSync(file, ${windows ? "`@echo off\\r\\necho " + says + " ${version} %*\\r\\n`" : "`#!/bin/sh\\necho " + says + ' ${version} "$@" $GREETING\\n`'});
    chmodSync(file, 0o755);
  },
  ${more}
});
`;
const run = (command: string, ...args: string[]) =>
  execFileSync(linkPath(places.bin, command), args, { encoding: "utf8", shell: windows }).trim();

test("engine: installs from the site, runs, updates, goes back, uninstalls", async () => {
  fake.publish("greet", recipe("greet", "1.0"));
  await chef.site.refresh();
  const { build, notes } = await chef.install("greet");
  expect(notes).toEqual([]);
  expect(build).toMatchObject({ version: "1.0", verified: false, origin: "site" });
  expect(run("greet", "you")).toBe("greet 1.0 you");

  // a new version: the same recipe text can't say so here, so ask for it by name
  await chef.install("greet", { version: "2.0/beta@3" });
  expect(run("greet")).toBe("greet 2.0/beta@3");
  expect(chef.item("greet")).toMatchObject({ installed: "2.0/beta@3", previous: "1.0", latest: "1.0" });

  chef.store.setLatest("greet", "2.0/beta@3");
  await chef.rollback("greet");
  expect(run("greet")).toBe("greet 1.0");
  expect(chef.item("greet")).toMatchObject({ pinned: "1.0", hasUpdate: false }); // or "update all" would undo it
  await chef.rollback("greet");
  expect(run("greet")).toBe("greet 2.0/beta@3");
  expect(chef.item("greet").pinned).toBeUndefined();

  // another build of the same version, once its recipe changed: which one is newer is told, their versions being the same
  expect(chef.item("greet").previousIsNewer).toBe(false);
  fake.publish("greet", recipe("greet", "1.0", "hello"));
  await chef.site.refresh();
  await chef.takeFromSite("greet");
  await chef.install("greet", { version: "2.0/beta@3" });
  expect(run("greet")).toBe("hello 2.0/beta@3");
  await chef.rollback("greet");
  expect(run("greet")).toBe("greet 2.0/beta@3");
  expect(chef.item("greet")).toMatchObject({ installed: "2.0/beta@3", previous: "2.0/beta@3", previousIsNewer: true });
  await chef.rollback("greet");
  expect(run("greet")).toBe("hello 2.0/beta@3");
  expect(chef.item("greet").previousIsNewer).toBe(false);

  await chef.install("greet", { version: "3.0" });
  expect(readdirSync(join(places.apps, "greet"))).toHaveLength(2); // the one in use, the one before

  await chef.uninstall("greet");
  expect(existsSync(linkPath(places.bin, "greet"))).toBe(false);
  expect(existsSync(join(places.apps, "greet"))).toBe(false);
  expect(chef.items()).toEqual([]);
}, 120_000);

test("engine: an output the site verified is checked; another one is refused, and nothing changes", async () => {
  const text = recipe("checked", "1.0");
  fake.publish("checked", text);
  await chef.site.refresh();
  const { build } = await chef.install("checked");
  const lock = (version: string, output: string) => ({ version, platform: currentPlatform(), output });
  fake.publish("checked", text, { locks: [lock("1.0", build.outputHash), lock("2.0", "0".repeat(64))] });
  await chef.site.refresh();
  expect((await chef.install("checked")).build.verified).toBe(true);
  await expect(chef.install("checked", { version: "2.0" })).rejects.toThrow(MismatchError);
  expect(run("checked")).toBe("checked 1.0");
  expect(readdirSync(join(places.cache, "work"))).toEqual([]);
}, 120_000);

test("engine: a recipe that isn't the one announced is refused", async () => {
  const hash = fake.publish("swapped", recipe("swapped", "1.0"));
  fake.tamper("swapped", hash, recipe("swapped", "6.6.6"));
  await chef.site.refresh();
  await expect(chef.install("swapped")).rejects.toThrow("isn't the one the site announced");
  // nor does a first install that fails leave its recipe behind
  fake.publish("broken", recipe("broken", "1.0").replace("chmodSync(file, 0o755);", 'throw new Error("no");'));
  await chef.site.refresh();
  await expect(chef.install("broken")).rejects.toThrow("no");
  expect(chef.library.find("broken")).toBeUndefined();
  expect(chef.items().map((i) => i.name)).not.toContain("broken");
}, 120_000);

test("engine: a recipe the site changed waits for a yes", async () => {
  fake.publish("moving", recipe("moving", "1.0", "old"));
  await chef.site.refresh();
  await chef.install("moving");
  fake.publish("moving", recipe("moving", "1.0", "new"));
  await chef.checkUpdates();
  expect(chef.item("moving").recipeChanged).toBe(true);
  await chef.install("moving");
  expect(run("moving")).toBe("old 1.0"); // still the recipe agreed to
  const change = await chef.recipeChange("moving");
  expect(change?.before).toContain("old");
  expect(change?.after).toContain("new");
  await chef.acceptRecipe("moving");
  await chef.install("moving");
  expect(run("moving")).toBe("new 1.0");
  expect(chef.item("moving").recipeChanged).toBe(false);
}, 120_000);

test("engine: the user's copy wins, and says when the site's moves on", async () => {
  fake.publish("mine", recipe("mine", "1.0", "theirs"));
  await chef.site.refresh();
  await chef.install("mine");
  const copy = chef.library.edit("mine");
  chef.saveOwn("mine", copy.text.replaceAll("theirs", "ours"));
  await chef.install("mine");
  expect(run("mine")).toBe("ours 1.0");
  expect(chef.item("mine")).toMatchObject({ origin: "own", siteMoved: false });

  fake.publish("mine", recipe("mine", "1.0", "theirs again"));
  await chef.site.refresh();
  expect(chef.item("mine").siteMoved).toBe(true);
  await chef.keepOwn("mine");
  expect(chef.item("mine")).toMatchObject({ origin: "own", siteMoved: false });
  await chef.acceptRecipe("mine");
  await chef.install("mine");
  expect(run("mine")).toBe("theirs again 1.0");
}, 120_000);

test("engine: a command that isn't Chef's is left alone", async () => {
  mkdirSync(places.bin, { recursive: true });
  writeFileSync(linkPath(places.bin, "taken"), "the user's own script");
  chef.saveOwn("taken", recipe("taken", "1.0"));
  const { notes } = await chef.install("taken");
  expect(notes[0]).toContain("isn't linked");
  await chef.uninstall("taken");
  expect(readFileSync(linkPath(places.bin, "taken"), "utf8")).toBe("the user's own script");
}, 120_000);

test("engine: choices outlive the recipe: arguments, variables, a pinned version", async () => {
  chef.saveOwn("tuned", recipe("tuned", "2.0"));
  chef.choose("tuned", { pinned: "1.5" });
  await chef.install("tuned");
  chef.choose("tuned", { args: ["it's", "two words"], env: windows ? {} : { GREETING: "hello" } });
  if (windows) expect(run("tuned")).toContain("tuned 1.5");
  else expect(run("tuned", "last")).toBe("tuned 1.5 it's two words last hello");
  await chef.latest("tuned");
  expect(chef.item("tuned")).toMatchObject({ pinned: "1.5", latest: "2.0", hasUpdate: false });
  chef.choose("tuned", { pinned: undefined });
  expect(chef.item("tuned").hasUpdate).toBe(true);
  expect(() => chef.choose("tuned", { env: { "X; rm -rf": "1" } })).toThrow("can't be a variable");
}, 120_000);

test("engine: a build that fails leaves the installed version", async () => {
  chef.saveOwn("fragile", recipe("fragile", "1.0"));
  await chef.install("fragile");
  chef.saveOwn(
    "fragile",
    recipe("fragile", "2.0").replace("chmodSync(file, 0o755);", 'throw new Error("no such file");'),
  );
  await expect(chef.install("fragile")).rejects.toThrow("no such file");
  expect(run("fragile")).toBe("fragile 1.0");
}, 120_000);

test("engine: a setup goes to another computer", async () => {
  const setup = chef.exportSetup();
  expect(chef.importSetup(setup)).toContainEqual({ name: "fragile", version: "1.0" });
  expect(() => chef.importSetup("{}")).toThrow("isn't a list");
});

test("engine: the user's own recipe is sandboxed as any other", async () => {
  const mine = mkdtempSync(join(homedir(), ".chef-engine-test-"));
  try {
    const secret = join(mine, "key");
    writeFileSync(secret, "the key");
    const reads = `import { readFileSync } from "node:fs";
import { defineRecipe } from "chef";
export default defineRecipe({
  name: "nosy",
  bin: ["nosy"],
  version: () => {
    try {
      readFileSync(${JSON.stringify(secret)});
      return "read";
    } catch {
      return "hidden";
    }
  },
  build: () => {},
}, 120_000);
`;
    chef.library.write("nosy", "own", reads);
    expect(await chef.latest("nosy")).toBe("hidden");
  } finally {
    rmSync(mine, { recursive: true, force: true });
    chef.library.remove("nosy", "own");
  }
});
