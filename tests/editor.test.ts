import { readdirSync, readFileSync } from "node:fs";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { expect, test } from "vite-plus/test";
import { complete, FUNCTIONS, MEMBERS } from "../app/ui/completions.ts";
import { pieces } from "../app/ui/highlight.ts";
import * as api from "../src/api.ts";

const whole = (code: string) =>
  pieces(code)
    .map((p) => p.text)
    .join("");

test("highlight: the text comes out unchanged, for every recipe and for code half typed", () => {
  const folder = new URL("../site/recipes/", import.meta.url);
  for (const file of readdirSync(folder)) {
    const text = readFileSync(new URL(file, folder), "utf8");
    expect(whole(text)).toBe(text);
  }
  for (const code of ["", '"abc', "`a${", "/* x", "'a\nb", "a = /", "}", "`${`${`"]) expect(whole(code)).toBe(code);
});

test("highlight: words get their colours", () => {
  const got = pieces('const a = f("x"); // note').filter((p) => p.class);
  expect(got.map((p) => [p.class, p.text])).toEqual([
    ["t-keyword", "const"],
    ["t-call", "f"],
    ["t-string", '"x"'],
    ["t-comment", "// note"],
  ]);
});

test("completions: they are what the module has, no more and no less", () => {
  const exported = Object.entries(api);
  const names = (list: { label: string }[]) => list.map((c) => c.label).sort();
  expect(names(FUNCTIONS)).toEqual(
    exported.flatMap(([name, value]) => (typeof value === "function" ? [name] : [])).sort(),
  );
  const objects = exported.filter(([, value]) => typeof value === "object");
  expect(Object.keys(MEMBERS).sort()).toEqual(objects.map(([name]) => name).sort());
  for (const [name, value] of objects) expect(names(MEMBERS[name]!)).toEqual(Object.keys(value).sort());
});

test("completions: members after a dot, fields at the start of a line", () => {
  const at = (doc: string) =>
    complete(new CompletionContext(EditorState.create({ doc }), doc.length, false))?.options.map((o) => o.label) ?? [];
  expect(at("github.la")).toContain("latest");
  expect(at("other.la")).toEqual([]);
  expect(at("  de")).toContain("description");
  expect(at("const x = de")).not.toContain("description");
});
