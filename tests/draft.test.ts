import "./_env.ts";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { expect, test } from "vite-plus/test";
import { chooseFiles, type Project, writeRecipe } from "../src/draft.ts";

test("draft: finds each system's file by its name", () => {
  // lazygit, whose 32-bit files must not be taken for the usual ones
  expect(
    chooseFiles([
      "checksums.txt",
      "lazygit_0.5_darwin_arm64.tar.gz",
      "lazygit_0.5_darwin_x86_64.tar.gz",
      "lazygit_0.5_linux_32-bit.tar.gz",
      "lazygit_0.5_linux_arm64.tar.gz",
      "lazygit_0.5_linux_armv6.tar.gz",
      "lazygit_0.5_linux_x86_64.tar.gz",
      "lazygit_0.5_windows_32-bit.zip",
      "lazygit_0.5_windows_x86_64.zip",
    ]),
  ).toEqual({
    "linux-x64": "lazygit_0.5_linux_x86_64.tar.gz",
    "linux-arm64": "lazygit_0.5_linux_arm64.tar.gz",
    "macos-x64": "lazygit_0.5_darwin_x86_64.tar.gz",
    "macos-arm64": "lazygit_0.5_darwin_arm64.tar.gz",
    "windows-x64": "lazygit_0.5_windows_x86_64.zip",
  });
  // programs without an archive, signatures beside them
  expect(
    chooseFiles(["app-linux-amd64", "app-linux-amd64.sha256", "app-windows-amd64.exe", "app_1.0_amd64.deb"]),
  ).toEqual({
    "linux-x64": "app-linux-amd64",
    "windows-x64": "app-windows-amd64.exe",
  });
  expect(chooseFiles(["App-1.0.dmg", "source.tar.gz", "SHA256SUMS"])).toEqual({});
});

const project = (files: Project["files"], more: Partial<Project> = {}): Project => ({
  name: "app",
  repo: "someone/app",
  description: "An app",
  version: "v1.2.0",
  files,
  ...more,
});

test("draft: the recipe leaves out the version, the archive's folder and what isn't a program to start", () => {
  const text = writeRecipe(project({ "linux-x64": "app-1.2.0-linux.tar.gz", "windows-x64": "app-1.2.0-win64.zip" }), {
    "app-1.2.0": "folder",
    "app-1.2.0/bin": "folder",
    "app-1.2.0/bin/app": "program:0",
    "app-1.2.0/bin/appctl": "program:0",
    "app-1.2.0/install.sh": "program:0",
    "app-1.2.0/lib": "folder",
    "app-1.2.0/lib/helper": "program:0",
  });
  if (process.platform !== "win32") expect(text).toContain('bin: ["bin/app", "bin/appctl"]');
  expect(text).toContain("`app-${number}-linux.tar.gz`");
  expect(text).toContain('version.replace("v", "")');
  expect(text).toContain("{ strip: 1 }");
});

test.skipIf(process.platform === "win32")("draft: a program named after its system gets the project's name", () => {
  const text = writeRecipe(project({ "linux-x64": "app_linux_amd64.tar.gz" }), { app_linux_amd64: "program:0" });
  expect(text).toContain('bin: ["app"]');
  expect(text).toContain('file.startsWith("app")');
});

test("draft: names from the internet stay text in the recipe", async () => {
  const evil = '`+process.exit()+`${process.exit()}"\\';
  for (const files of [{ "linux-x64": `app-${evil}-1.2.0.tar.gz` }, { "linux-x64": evil }] as const) {
    const text = writeRecipe(project(files, { description: `${evil}\n*/ process.exit()`, version: "v1.2.0" }));
    const js = stripTypeScriptTypes(text)
      .replace(/import .*;/g, "")
      .replace("export default", "result =");
    const calls: string[] = [];
    // the recipe's text run with stand-ins: nothing of the names may run as code
    const recipe = runInNewContext(`let result; ${js}; result`, {
      defineRecipe: (r: unknown) => r,
      github: { asset: (...a: string[]) => a[2], project: () => ({}) },
      pick: (_: string, choices: Record<string, string>) => choices["linux-x64"],
      fetchAndExtract: (url: string) => calls.push(url),
      process: {
        exit: () => {
          throw new Error("ran");
        },
      },
    }) as { build: (context: object) => Promise<void>; description: string };
    expect(recipe.description).toContain(evil);
    if (!files["linux-x64"].endsWith(".gz")) continue;
    await recipe.build({ version: "v1.2.0", platform: "linux-x64", out: "" });
    expect(calls).toEqual([files["linux-x64"]]);
  }
});
