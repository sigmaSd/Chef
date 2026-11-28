import { assertEquals } from "@std/assert";
import {
  buildSubpathExports,
  copyDirRecursively,
  extractGithubRepo,
  getVersionFromUrl,
  isDesktopFieldCode,
  isThemeIconName,
  jsrSpecifier,
  quoteDesktopExecArg,
  runInTempDir,
} from "../src/internal_utils.ts";
import * as path from "@std/path";

Deno.test("getVersionFromUrl should extract version from JSR URL", () => {
  assertEquals(getVersionFromUrl("jsr:@sigmasd/chef@0.41.0/mod.ts"), "0.41.0");
  assertEquals(
    getVersionFromUrl("jsr:@sigmasd/chef@0.41.0-alpha.1/mod.ts"),
    "0.41.0-alpha.1",
  );
  assertEquals(
    getVersionFromUrl("https://jsr.io/@sigmasd/chef/0.45.0/mod.ts"),
    "0.45.0",
  );
});

Deno.test("jsrSpecifier should convert jsr.io URLs to pinned jsr specifiers", () => {
  assertEquals(
    jsrSpecifier("https://jsr.io/@sigmasd/chef/0.94.0/mod.ts"),
    "jsr:@sigmasd/chef@0.94.0",
  );
  assertEquals(
    jsrSpecifier("https://jsr.io/@sigmasd/chef/0.94.0/src/utils.ts"),
    "jsr:@sigmasd/chef@0.94.0/src/utils.ts",
  );
  assertEquals(
    jsrSpecifier("https://jsr.io/@sigmasd/chef/0.41.0-alpha.1/mod.ts"),
    "jsr:@sigmasd/chef@0.41.0-alpha.1",
  );
});

Deno.test("jsrSpecifier should return undefined for non-jsr.io URLs", () => {
  assertEquals(
    jsrSpecifier("file:///home/mrcool/dev/deno/Chef/mod.ts"),
    undefined,
  );
  assertEquals(jsrSpecifier("https://jsr.io/@sigmasd/chef/mod.ts"), undefined);
});

Deno.test("jsrSpecifier should map subpaths via the exports map", () => {
  const subpathExports = {
    "/mod.ts": "",
    "/src/utils.ts": "/utils",
    "/src/sdk.ts": "/sdk",
  };
  assertEquals(
    jsrSpecifier(
      "https://jsr.io/@sigmasd/chef/0.94.0/src/utils.ts",
      subpathExports,
    ),
    "jsr:@sigmasd/chef@0.94.0/utils",
  );
  assertEquals(
    jsrSpecifier(
      "https://jsr.io/@sigmasd/chef/0.94.0/src/sdk.ts",
      subpathExports,
    ),
    "jsr:@sigmasd/chef@0.94.0/sdk",
  );
  assertEquals(
    jsrSpecifier(
      "https://jsr.io/@sigmasd/chef/0.94.0/src/unknown.ts",
      subpathExports,
    ),
    "jsr:@sigmasd/chef@0.94.0/src/unknown.ts",
  );
});

Deno.test("buildSubpathExports should build reverse map from deno.json", () => {
  assertEquals(
    buildSubpathExports({
      exports: {
        ".": "./mod.ts",
        "./utils": "./src/utils.ts",
        "./sdk": "./src/sdk.ts",
      },
    }),
    {
      "/mod.ts": "",
      "/src/utils.ts": "/utils",
      "/src/sdk.ts": "/sdk",
    },
  );
  assertEquals(
    buildSubpathExports({
      exports: "./mod.ts",
    }),
    { "/mod.ts": "" },
  );
  assertEquals(buildSubpathExports({}), {});
  assertEquals(buildSubpathExports(undefined), {});
});

Deno.test("getVersionFromUrl should extract version from import statement", () => {
  assertEquals(
    getVersionFromUrl('import { Chef } from "jsr:@sigmasd/chef@0.40.0";'),
    "0.40.0",
  );
  assertEquals(
    getVersionFromUrl(
      'import { getLatestGithubRelease } from "jsr:@sigmasd/chef@0.40.0/utils";',
    ),
    "0.40.0",
  );
});

Deno.test("getVersionFromUrl should return undefined if no version matches", () => {
  assertEquals(getVersionFromUrl("jsr:@sigmasd/chef/mod.ts"), undefined);
  assertEquals(
    getVersionFromUrl('import { Chef } from "jsr:@sigmasd/chef";'),
    undefined,
  );
});

Deno.test("ensureDefaultChefFile should update version if newer", async () => {
  const tempDir = await Deno.makeTempDir();
  const originalXdg = Deno.env.get("XDG_CACHE_HOME");
  Deno.env.set("XDG_CACHE_HOME", tempDir);

  try {
    const { ensureDefaultChefFile, getChefBasePath } = await import(
      "../src/internal_utils.ts"
    );
    const basePath = getChefBasePath();
    const scriptName = "chefjsrdefault";
    const scriptDir = `${basePath}/${scriptName}`;
    await Deno.mkdir(scriptDir, { recursive: true });

    const chefFile = `${scriptDir}/${scriptName}.ts`;
    const oldVersion = "0.40.0";
    const newVersion = "0.41.0";
    const libUrl = `https://jsr.io/@sigmasd/chef/${newVersion}/mod.ts`;
    const utilsUrl = `https://jsr.io/@sigmasd/chef/${newVersion}/src/utils.ts`;
    const subpathExports = {
      "/mod.ts": "",
      "/src/utils.ts": "/utils",
      "/src/sdk.ts": "/sdk",
    };

    // Use the full URL form (matching what the template actually generates)
    const oldLibUrl = libUrl.replace(newVersion, oldVersion);
    const oldUtilsUrl = utilsUrl.replace(newVersion, oldVersion);
    const content = [
      `import { Chef, $ } from "${oldLibUrl}";`,
      `import { getLatestGithubRelease } from "${oldUtilsUrl}";`,
      "",
      "const chef = new Chef();",
      "await chef.start(import.meta.url);",
    ].join("\n");

    await Deno.writeTextFile(chefFile, content);

    await ensureDefaultChefFile(libUrl, utilsUrl, subpathExports);

    const newContent = await Deno.readTextFile(chefFile);
    assertEquals(newContent.includes(`jsr:@sigmasd/chef@${newVersion}`), true);
    assertEquals(
      newContent.includes(`jsr:@sigmasd/chef@${newVersion}/utils`),
      true,
    );
    assertEquals(newContent.includes("/src/utils.ts"), false);
    assertEquals(newContent.includes(`@sigmasd/chef@${oldVersion}`), false);
    assertEquals(newContent.includes(`@sigmasd/chef/${oldVersion}`), false);

    // Test no update if version is same
    await ensureDefaultChefFile(libUrl, utilsUrl, subpathExports);
    const sameContent = await Deno.readTextFile(chefFile);
    assertEquals(sameContent, newContent);

    // Test no update if version is older
    const olderLibUrl = `https://jsr.io/@sigmasd/chef/0.39.0/mod.ts`;
    await ensureDefaultChefFile(olderLibUrl, utilsUrl, subpathExports);
    const stillNewContent = await Deno.readTextFile(chefFile);
    assertEquals(stillNewContent, newContent);
  } finally {
    if (originalXdg) {
      Deno.env.set("XDG_CACHE_HOME", originalXdg);
    } else {
      Deno.env.delete("XDG_CACHE_HOME");
    }
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("ensureDefaultChefFile should bump jsr-form file without doubling prefix", async () => {
  const tempDir = await Deno.makeTempDir();
  const originalXdg = Deno.env.get("XDG_CACHE_HOME");
  Deno.env.set("XDG_CACHE_HOME", tempDir);

  try {
    const { ensureDefaultChefFile, getChefBasePath } = await import(
      "../src/internal_utils.ts"
    );
    const basePath = getChefBasePath();
    const scriptDir = `${basePath}/chefjsrdefault`;
    await Deno.mkdir(scriptDir, { recursive: true });

    const chefFile = `${scriptDir}/chefjsrdefault.ts`;
    const subpathExports = {
      "/mod.ts": "",
      "/src/utils.ts": "/utils",
      "/src/sdk.ts": "/sdk",
    };
    const content = [
      'import { $, Chef } from "jsr:@sigmasd/chef@0.95.0";',
      'import { getLatestGithubRelease } from "jsr:@sigmasd/chef@0.95.0/utils";',
      "",
      "const chef = new Chef();",
      "await chef.start(import.meta.url);",
    ].join("\n");
    await Deno.writeTextFile(chefFile, content);

    const libUrl = "https://jsr.io/@sigmasd/chef/0.95.1/mod.ts";
    const utilsUrl = "https://jsr.io/@sigmasd/chef/0.95.1/src/utils.ts";
    await ensureDefaultChefFile(libUrl, utilsUrl, subpathExports);

    const newContent = await Deno.readTextFile(chefFile);
    assertEquals(
      newContent.includes('from "jsr:@sigmasd/chef@0.95.1";'),
      true,
    );
    assertEquals(
      newContent.includes('from "jsr:@sigmasd/chef@0.95.1/utils";'),
      true,
    );
    assertEquals(newContent.includes("jsr:jsr:"), false);
    assertEquals(newContent.includes("0.95.0"), false);
  } finally {
    if (originalXdg) {
      Deno.env.set("XDG_CACHE_HOME", originalXdg);
    } else {
      Deno.env.delete("XDG_CACHE_HOME");
    }
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("ensureDefaultChefFile should create file with pinned jsr specifiers", async () => {
  const tempDir = await Deno.makeTempDir();
  const originalXdg = Deno.env.get("XDG_CACHE_HOME");
  Deno.env.set("XDG_CACHE_HOME", tempDir);

  try {
    const { ensureDefaultChefFile } = await import(
      "../src/internal_utils.ts"
    );
    const libUrl = "https://jsr.io/@sigmasd/chef/0.94.0/mod.ts";
    const utilsUrl = "https://jsr.io/@sigmasd/chef/0.94.0/src/utils.ts";
    const subpathExports = {
      "/mod.ts": "",
      "/src/utils.ts": "/utils",
      "/src/sdk.ts": "/sdk",
    };

    const chefFile = await ensureDefaultChefFile(
      libUrl,
      utilsUrl,
      subpathExports,
    );
    const content = await Deno.readTextFile(chefFile);

    assertEquals(
      content.includes('from "jsr:@sigmasd/chef@0.94.0";'),
      true,
    );
    assertEquals(
      content.includes('from "jsr:@sigmasd/chef@0.94.0/utils";'),
      true,
    );
    assertEquals(content.includes("/src/utils.ts"), false);
    assertEquals(content.includes("https://jsr.io/"), false);
  } finally {
    if (originalXdg) {
      Deno.env.set("XDG_CACHE_HOME", originalXdg);
    } else {
      Deno.env.delete("XDG_CACHE_HOME");
    }
    await Deno.remove(tempDir, { recursive: true });
  }
});

Deno.test("copyDirRecursively copies symlinks", async () => {
  const src = await Deno.makeTempDir();
  const dst = await Deno.makeTempDir();
  try {
    const content = "lib content";
    // Regular file
    Deno.writeTextFileSync(path.join(src, "libfoo.so.1.0.0"), content);
    // Symlink to file
    await Deno.symlink("libfoo.so.1.0.0", path.join(src, "libfoo.so.0"), {
      type: "file",
    });
    // Chain of symlinks
    await Deno.symlink("libfoo.so.0", path.join(src, "libfoo.so"), {
      type: "file",
    });

    await copyDirRecursively(src, path.join(dst, "out"));

    const outDir = path.join(dst, "out");
    // Regular file copied
    const stat1 = Deno.statSync(path.join(outDir, "libfoo.so.1.0.0"));
    assertEquals(stat1.isFile, true);

    // Symlink resolved to regular file with correct content
    const stat0 = Deno.lstatSync(path.join(outDir, "libfoo.so.0"));
    assertEquals(stat0.isFile, true);
    assertEquals(stat0.isSymlink, false);
    assertEquals(
      Deno.readTextFileSync(path.join(outDir, "libfoo.so.0")),
      content,
    );

    // Chained symlink also resolved
    const statLink = Deno.lstatSync(path.join(outDir, "libfoo.so"));
    assertEquals(statLink.isFile, true);
    assertEquals(statLink.isSymlink, false);
    assertEquals(
      Deno.readTextFileSync(path.join(outDir, "libfoo.so")),
      content,
    );
  } finally {
    await Deno.remove(src, { recursive: true });
    await Deno.remove(dst, { recursive: true });
  }
});

Deno.test("runInTempDir runs concurrent calls in their own directory", async () => {
  const originalCwd = Deno.cwd();
  const job = (name: string) =>
    runInTempDir(async () => {
      const dir = Deno.cwd();
      await Deno.writeTextFile(name, name);
      // Let the other job get scheduled while this one is still running
      await new Promise((r) => setTimeout(r, 20));
      assertEquals(Deno.cwd(), dir);
      return await Deno.readTextFile(name);
    });

  assertEquals(await Promise.all([job("a"), job("b")]), ["a", "b"]);
  assertEquals(Deno.cwd(), originalCwd);
});

Deno.test("quoteDesktopExecArg follows the desktop entry Exec rules", () => {
  assertEquals(quoteDesktopExecArg("--gui"), "--gui");
  assertEquals(quoteDesktopExecArg("%F"), "%F");
  assertEquals(quoteDesktopExecArg("%"), "%%");
  assertEquals(quoteDesktopExecArg("100%"), "100%%");
  assertEquals(quoteDesktopExecArg(""), '""');
  assertEquals(quoteDesktopExecArg("a b"), '"a b"');
  assertEquals(quoteDesktopExecArg('say "hi"'), String.raw`"say \\"hi\\""`);
  assertEquals(quoteDesktopExecArg("$HOME"), String.raw`"\\$HOME"`);
  assertEquals(quoteDesktopExecArg(String.raw`a\b`), String.raw`"a\\\\b"`);
});

Deno.test("isDesktopFieldCode only matches file and URL field codes", () => {
  assertEquals(isDesktopFieldCode("%F"), true);
  assertEquals(isDesktopFieldCode("%u"), true);
  assertEquals(isDesktopFieldCode("%i"), false);
  assertEquals(isDesktopFieldCode("--gui"), false);
});

Deno.test("isThemeIconName tells theme names from URLs and paths", () => {
  assertEquals(isThemeIconName("utilities-system-monitor"), true);
  assertEquals(isThemeIconName("dev.test.TestApp"), true);
  assertEquals(isThemeIconName("/usr/share/icons/app.svg"), false);
  assertEquals(isThemeIconName("./icons/app.png"), false);
  assertEquals(isThemeIconName("https://example.com/app.svg"), false);
  assertEquals(isThemeIconName("file:///tmp/app.svg"), false);
});

Deno.test("extractGithubRepo prefers the GitHub release helpers", () => {
  // Stand-ins: only the function source text is inspected
  const getLatestGithubRelease = (_: string) => Promise.resolve("v1");
  const getGithubReleases = (_: string, __?: unknown) => Promise.resolve([]);
  assertEquals(
    extractGithubRepo({
      download: () =>
        fetch("https://github.com/other/icons/releases/download/x/icon.svg"),
      version: () => getLatestGithubRelease("wild-linker/wild"),
    }),
    "wild-linker/wild",
  );
  assertEquals(
    extractGithubRepo({
      download: () => Promise.resolve(),
      versions: (opts?: unknown) => getGithubReleases("owner/repo.js", opts),
    }),
    "owner/repo.js",
  );
});

Deno.test("extractGithubRepo falls back to github.com download URLs", () => {
  assertEquals(
    extractGithubRepo({
      download: ({ v }: { v: string }) =>
        fetch(`https://github.com/sigmaSd/IRust/releases/download/${v}/irust`),
    }),
    "sigmaSd/IRust",
  );
  assertEquals(
    extractGithubRepo({
      download: () => fetch("https://github.com/owner/repo.git"),
    }),
    "owner/repo",
  );
});

Deno.test("extractGithubRepo ignores non-repo GitHub hosts", () => {
  assertEquals(
    extractGithubRepo({
      download: () => fetch("https://api.github.com/repos/owner/repo/releases"),
    }),
    null,
  );
  assertEquals(
    extractGithubRepo({
      download: () => fetch("https://example.com/app.tar.gz"),
      version: () => Promise.resolve("1.0.0"),
    }),
    null,
  );
});
