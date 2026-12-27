import { scratch } from "./_env.ts";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { checkDescription, isInside, isRecipeName } from "../src/check.ts";
import { checkCommands, compareManifests, hashManifest, readOutput } from "../src/output.ts";

const unix = process.platform !== "win32";

function output(contents = "program"): string {
  const out = mkdtempSync(join(scratch, "out-"));
  mkdirSync(join(out, "bin"));
  writeFileSync(join(out, "bin", "app"), contents);
  chmodSync(join(out, "bin", "app"), 0o755);
  writeFileSync(join(out, "readme"), "hi");
  return out;
}

test("output: the same files give the same hash, whatever their dates", async () => {
  const [a, b] = [output(), output()];
  utimesSync(join(b, "readme"), 1, 1);
  expect(hashManifest(await readOutput(a))).toBe(hashManifest(await readOutput(b)));
});

test("output: a changed, added or missing file shows, and changes the hash", async () => {
  const a = await readOutput(output());
  const changed = output("other");
  writeFileSync(join(changed, "new"), "");
  const b = await readOutput(changed);
  expect(hashManifest(a)).not.toBe(hashManifest(b));
  expect(compareManifests(a, b)).toEqual(["changed: bin/app", "added: new"]);
  expect(compareManifests(b, a)).toEqual(["changed: bin/app", "missing: new"]);
});

test.skipIf(!unix)("output: links inside are kept, links outside refused", async () => {
  const out = output();
  symlinkSync("bin/app", join(out, "app"));
  symlinkSync("../readme", join(out, "bin", "up"));
  const manifest = await readOutput(out);
  expect(manifest.app).toBe("link:bin/app");
  checkCommands(manifest, { app: "app" });
  for (const target of ["/etc/passwd", "../../x", ".."]) {
    const bad = output();
    symlinkSync(target, join(bad, "evil"));
    await expect(readOutput(bad)).rejects.toThrow("leads outside");
  }
});

test("output: every command must be there, and be a program", async () => {
  const manifest = await readOutput(output());
  checkCommands(manifest, { app: "./bin/app" });
  expect(() => checkCommands(manifest, { x: "bin/x" })).toThrow("didn't make");
  expect(() => checkCommands(manifest, { x: "bin" })).toThrow("didn't make");
  if (unix) expect(() => checkCommands(manifest, { x: "readme" })).toThrow("isn't executable");
});

test("check: names and paths that could lead elsewhere are refused", () => {
  for (const name of ["zola", "llama.cpp", "a_b-1"]) expect(isRecipeName(name)).toBe(true);
  for (const name of ["", ".", "..", "a/b", "../x", "A", "con", "a..b", "x.", "-x"])
    expect(isRecipeName(name)).toBe(false);
  for (const path of ["a", "./a/b", "..a", "a..b/c"]) expect(isInside(path)).toBe(true);
  for (const path of ["", ".", "./", "..", "../a", "a/../../b", "/a", "\\a", "C:\\a", "C:a", "a\nb"])
    expect(isInside(path)).toBe(false);
});

test("check: a description is read, and a wrong one says what is wrong", () => {
  const good = checkDescription({
    name: "app",
    description: "Two\nlines\u001b[31m",
    bin: ["bin/app", "tool.exe"],
    homepage: "javascript:alert(1)",
  });
  expect(good.bin).toEqual({ app: "bin/app", tool: "tool.exe" });
  expect(good.description).toBe("Two lines [31m");
  expect(good.homepage).toBe("");
  const wrong = (more: object, why: string) =>
    expect(() => checkDescription({ name: "app", bin: ["app"], ...more })).toThrow(why);
  wrong({ name: "../app" }, "can't be a recipe's name");
  wrong({ bin: [] }, "names no command");
  wrong({ bin: ["../../x"] }, "isn't in out");
  wrong({ bin: { "../x": "x" } }, "can't be a command's name");
  wrong({ env: { "A=B": "x" } }, "can't be a variable");
  wrong({ desktop: { id: "../../x" } }, "desktop.id");
  // a Java program's window has such a name
  expect(checkDescription({ name: "app", bin: ["app"], desktop: { id: "app-Main" } }).desktop?.id).toBe("app-Main");
  wrong({ desktop: { icon: "/etc/passwd" } }, "desktop.icon");
});

const electron = join(import.meta.dirname, "../node_modules/electron/dist/electron");

test.runIf(existsSync(electron))("output: under Electron, an app.asar is a file like any other", async () => {
  const out = output();
  writeFileSync(join(out, "app.asar"), "not even a real one");
  const read = `import(process.argv[1]).then(async (o) => console.log(o.hashManifest(await o.readOutput(process.argv[2]))))`;
  const told = execFileSync(electron, ["-e", read, join(import.meta.dirname, "../src/output.ts"), out], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    encoding: "utf8",
  });
  expect(told.trim()).toBe(hashManifest(await readOutput(out)));
});
