import { scratch } from "./_env.ts";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vite-plus/test";
import { readBefore, setAside } from "../src/before.ts";
import { Providers, readList } from "../src/providers.ts";
import { Store } from "../src/store.ts";

const home = mkdtempSync(join(scratch, "providers-"));
const store = new Store(join(home, "data"));
const providers = new Providers(store);
afterAll(() => {
  providers.stop();
  store.close();
});

/** A package manager with one package of two commands, which prints other things too. */
const program = join(home, "manager.mjs");
writeFileSync(
  program,
  `import { createInterface } from "node:readline";
if (!process.argv.includes("--chef")) process.exit(3);
let version = "1.0";
console.log("hello");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, command, ...ask } = JSON.parse(line);
  const say = (answer) => console.log(JSON.stringify({ id, ...answer }));
  if (command === "list") say({ type: "list", success: true, data: [
    { name: "tool-a", group: "tools", version, latestVersion: "2.0" },
    { name: "tool-b", group: "tools", version, latestVersion: "2.0" },
    { name: "broken", version: "1", latestVersion: "2", releasesUrl: "javascript:x" },
    { name: "absent", version: "-", latestVersion: "2" },
  ] });
  if (command === "update" && ask.name === "tool-a") { version = ask.version; say({ success: true }); }
  if (command === "update" && ask.name === "broken") say({ success: false, error: "no room" });
});`,
);

test("providers: listed by package, updated, and one that can't says why", async () => {
  const list = await providers.add("mine", `node ${program}`);
  expect(list.map((p) => [p.name, p.version, p.latest, p.hasUpdate, p.commands, p.page])).toEqual([
    ["tools", "1.0", "2.0", true, ["tool-a", "tool-b"], ""],
    ["broken", "1", "2", true, ["broken"], ""],
  ]);
  await providers.update("mine", "tools");
  expect(providers.find("mine", "tools")).toMatchObject({ version: "2.0", hasUpdate: false });
  await expect(providers.update("mine", "broken")).rejects.toThrow("no room");
});

test("providers: one that doesn't start isn't added, one that stops working keeps its list", async () => {
  await expect(providers.add("ghost", join(home, "nowhere"))).rejects.toThrow();
  expect(providers.list().map((p) => p.name)).toEqual(["mine"]);
  providers.stop();
  store.providers = [{ name: "mine", command: `node ${join(home, "gone.mjs")}` }];
  expect(await providers.refresh()).toMatchObject([{ name: "mine" }]);
  expect(providers.packages()).toHaveLength(2);
  providers.remove("mine");
  expect(providers.packages()).toEqual([]);
});

test("providers: a list that isn't one", () => {
  expect(() => readList("x", { a: 1 })).toThrow();
  expect(readList("x", [null, {}, { name: 3 }])).toEqual([]);
  expect(readList("x", [{ name: "local", version: "local" }])[0]).toMatchObject({ hasUpdate: false });
});

test("before: what the old Chef had, and only its own links and entries are moved aside", () => {
  const old = join(home, "old");
  for (const folder of ["a", "exports"]) mkdirSync(join(old, folder), { recursive: true });
  expect(readBefore(join(home, "none"))).toBeUndefined();
  expect(readBefore(old)).toBeUndefined();
  const db = {
    zola: { version: "1" },
    irust: { version: "1", extern: "irust" },
    "../evil": { version: "1" },
    _providers: [{ name: "nub", command: "nub --chef" }, { name: 3 }],
    _settings: { stayInBackground: "true" },
  };
  writeFileSync(join(old, "a", "db.json"), JSON.stringify(db));
  expect(readBefore(old)).toEqual({
    programs: ["zola"],
    providers: [{ name: "nub", command: "nub --chef" }],
    background: true,
  });
  if (process.platform !== "linux") return;
  const [menu, aside] = [join(home, "menu"), join(home, "aside")];
  mkdirSync(menu);
  symlinkSync(join(old, "a", "bin", "zola"), join(old, "exports", "zola"));
  symlinkSync("/usr/bin/true", join(old, "exports", "other"));
  writeFileSync(join(menu, "zola.desktop"), `[Desktop Entry]\nExec=deno run -A file://${old}/a/a.ts run zola --gui\n`);
  writeFileSync(join(menu, "mine.desktop"), `[Desktop Entry]\nExec=/usr/bin/something run zola\n`);
  expect(setAside(old, "zola", ["zola", "other"], aside, menu)).toBe(true);
  expect(existsSync(join(menu, "zola.desktop"))).toBe(false);
  expect(readFileSync(join(aside, "zola.desktop"), "utf8")).toContain("run zola");
  expect(lstatSync(join(aside, "zola")).isSymbolicLink()).toBe(true);
  expect(existsSync(join(menu, "mine.desktop"))).toBe(true);
  expect(lstatSync(join(old, "exports", "other")).isSymbolicLink()).toBe(true);
  expect(setAside(old, "zola", ["zola", "other"], aside, menu)).toBe(false);
});
