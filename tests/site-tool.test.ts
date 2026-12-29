import { expect, test } from "vite-plus/test";
import type { Published } from "../src/site.ts";
import { mainPage, recipePage } from "../tools/site-pages.ts";
import { historyOf, merge, recipesOf, type Result } from "../tools/site.ts";
import { fileURLToPath } from "node:url";

const [A, B, OUT] = ["a", "b", "c"].map((c) => c.repeat(64)) as [string, string, string];
const recipe = { name: "x", hash: A, author: "me", updatedAt: 1 };
const description = { description: "It", homepage: "", platforms: undefined, commands: ["x"] };
const result = (version: string, more: Partial<Result> = {}): Result => ({
  name: "x",
  hash: A,
  platform: "linux-x64",
  description,
  version,
  output: OUT,
  ...more,
});

test("site: new results come over the old, a changed recipe starts anew", () => {
  const first = merge([recipe], [result("1"), result("1", { platform: "macos-arm64", output: undefined })], []);
  expect(first[0]!.locks).toEqual([{ recipe: A, version: "1", platform: "linux-x64", output: OUT }]);
  // nothing new: all it knew stays
  expect(merge([recipe], [], first)).toEqual(first);
  // a lock once published isn't replaced by another output for the same version
  expect(merge([recipe], [result("1", { output: B })], first)[0]!.locks).toEqual(first[0]!.locks);
  let list: Published[] = first;
  for (const version of ["2", "3", "4", "5", "6"]) list = merge([recipe], [result(version)], list);
  expect(list[0]!.locks.map((l) => l.version)).toEqual(["6", "5", "4", "3", "2"]);
  // another text: neither its locks nor results for the old one count
  expect(merge([{ ...recipe, hash: B }], [result("7")], list)).toEqual([]);
  expect(merge([{ ...recipe, hash: B }], [result("7", { hash: B, output: undefined })], list)[0]!.locks).toEqual([]);
});

test("site: a recipe that stops building is told, until it builds again", () => {
  const first = merge([recipe], [result("1")], []);
  const broken = merge([recipe], [result("2", { output: undefined, error: "404" })], first);
  expect(broken[0]).toMatchObject({ failing: ["linux-x64"], locks: [{ version: "1" }] });
  expect(recipePage(broken[0]!, "")).toContain("latest version fails, 1 verified");
  // no news from that system changes nothing
  expect(merge([recipe], [result("2", { platform: "macos-arm64" })], broken)[0]!.failing).toEqual(["linux-x64"]);
  expect(merge([recipe], [result("2")], broken)[0]!.failing).toEqual([]);
});

test("site: what recipes say can't become part of the pages", () => {
  const evil = `<img src=x onerror="alert(1)">'&`;
  const bad: Published = {
    ...recipe,
    ...description,
    description: evil,
    author: evil,
    commands: [evil],
    locks: [],
    failing: [],
    homepage: `https://a.example/"onclick="x`,
  };
  for (const html of [mainPage([bad]), recipePage(bad, `// ${evil}</pre><script>alert(1)</script>`)]) {
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain(`"onclick=`);
  }
});

test("site: every file in recipes/ is one", () => {
  expect(recipesOf(fileURLToPath(new URL("./", import.meta.url))).map((r) => r.name)).toEqual(["hello", "hostile"]);
});

test("site: an author is their GitHub name, never the one in the commit", () => {
  const commit = (date: string) => ({ author: { name: "Real Name" }, committer: { name: "Real Name", date } });
  const last = { author: { login: "other" }, commit: commit("2026-12-02T00:00:00Z") };
  expect(historyOf([last, { author: { login: "sigmaSd" }, commit: commit("2026-12-01T00:00:00Z") }])).toEqual({
    author: "sigmaSd",
    updatedAt: Date.parse("2026-12-02T00:00:00Z"),
  });
  expect(historyOf([{ author: null, commit: commit("2026-12-01T00:00:00Z") }]).author).toBe("");
});
