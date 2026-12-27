import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { releaseNotes } from "../tools/release-notes.ts";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

test("this version has its release notes, written before it is tagged", () => {
  expect(existsSync(new URL(`../docs/releases/v${pkg.version}.md`, import.meta.url))).toBe(true);
});

test("release notes: images are linked where GitHub's release page can show them, then where to download", () => {
  const notes = releaseNotes("## New\n\n![A screen](images/x.jpg)\n", "v1.2.3");
  expect(notes).toContain("](https://raw.githubusercontent.com/sigmaSd/Chef/v1.2.3/docs/releases/images/x.jpg)");
  expect(notes).toContain("Download for your system");
});
