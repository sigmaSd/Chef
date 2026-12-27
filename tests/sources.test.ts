import { afterEach, expect, test, vi } from "vite-plus/test";
import { github } from "../src/sources.ts";

afterEach(() => vi.unstubAllGlobals());

/** GitHub, with these pages only; gives what was asked. */
function answer(pages: Record<string, string>): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    asked.push(url);
    return Promise.resolve(new Response(pages[url] ?? "", { status: url in pages ? 200 : 404 }));
  });
  return asked;
}

test("GitHub: releases and their files come from its pages, not from the API and its limit", async () => {
  const asked = answer({
    "https://github.com/o/r/releases?page=1":
      '<a href="/o/r/releases/tag/v2" class="Link--primary">v2</a><a href="/o/r/releases/tag/v2">v2</a>' +
      'since <a href="https://github.com/o/r/releases/tag/v0">v0</a><a href="/O/R/releases/tag/v1%2B1">v1</a>',
    "https://github.com/o/r/releases?page=2": '<a href="/o/r/releases/tag/v0.9">v0.9</a>',
    ...Object.fromEntries([3, 4, 5, 6].map((n) => [`https://github.com/o/r/releases?page=${n}`, ""])),
    "https://github.com/o/r/releases/expanded_assets/v1%2B1":
      '<a href="/o/r/releases/download/v1%2B1/a.tar.gz">a</a><a href="/o/r/releases/download/v1%2B1/a.tar.gz">a</a>' +
      '<a href="/o/r/archive/refs/tags/v1.zip">source</a><a href="/o/r/releases/download/v1%2B1/b%20c.zip">b</a>',
  });
  expect(await github.releases("o/r")).toEqual(["v2", "v1+1", "v0.9"]);
  expect(await github.releases("o/r", { page: 2 })).toEqual([]);
  expect(await github.assets("o/r", "v1+1")).toEqual(["a.tar.gz", "b c.zip"]);
  expect(asked.filter((url) => url.includes("api."))).toEqual([]);
});

test("GitHub: a page that says nothing is asked again of the API", async () => {
  answer({
    ...Object.fromEntries([1, 2, 3].map((n) => [`https://github.com/o/r/releases?page=${n}`, "<p>new design</p>"])),
    "https://api.github.com/repos/o/r/releases?per_page=30": '[{"tag_name":"v3"}]',
    "https://github.com/o/r/releases/expanded_assets/v3": "",
    "https://api.github.com/repos/o/r/releases/tags/v3": '{"assets":[{"name":"x"}]}',
  });
  expect(await github.releases("o/r")).toEqual(["v3"]);
  expect(await github.assets("o/r", "v3")).toEqual(["x"]);
});

test("GitHub: a project that isn't there is an error, not an empty list", async () => {
  answer({});
  await expect(github.releases("o/r")).rejects.toThrow("404");
});
