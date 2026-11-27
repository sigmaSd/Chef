import * as path from "@std/path";
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import type { App } from "../mod.ts";
import { expect } from "../src/utils.ts";
import { ChefInternal } from "../src/lib.ts";
import { DesktopFileManager } from "../src/desktop.ts";
import { ChefDatabase } from "../src/database.ts";
import type { Recipe } from "../mod.ts";

import { ChefPaths } from "../src/paths.ts";

class TestChef extends ChefInternal {
  // Override the base path for testing
  private testBasePath = path.join(Deno.makeTempDirSync(), "chef");

  private getScriptName() {
    return this.chefPath
      ? path.basename(this.chefPath, path.extname(this.chefPath))
      : "default";
  }

  async testInit(shared?: { basePath: string; scriptName: string }) {
    const paths = new ChefPaths(
      shared?.scriptName ?? this.getScriptName(),
      shared?.basePath ?? this.testBasePath,
    );
    await this.init({ paths });
  }

  override get binPath() {
    return this.paths.binPath;
  }

  override get iconsPath() {
    return this.paths.iconsPath;
  }

  override get dbPath() {
    return this.paths.dbPath;
  }
}

async function withTempDir(f: (dir: string) => Promise<void> | void) {
  const originalPath = Deno.cwd();
  const dir = Deno.makeTempDirSync();
  Deno.chdir(dir);
  try {
    await f(dir);
  } finally {
    Deno.chdir(originalPath);
    Deno.removeSync(dir, { recursive: true });
  }
}

Deno.test("test chef1", async () =>
  await withTempDir(async (dir: string) => {
    const version = "1.0.0";
    const exeCodePath = path.join(dir, `exe-${version}.js`);
    Deno.writeTextFileSync(
      exeCodePath,
      `Deno.writeTextFileSync("./hello", "hello written")`,
    );
    await new Deno.Command("deno", {
      args: ["compile", "--no-check", "--allow-write=.", exeCodePath],
    }).spawn()
      .status;
    const exePath = Deno.build.os === "windows"
      ? (exeCodePath.replace(".js", ".exe"))
      : exeCodePath.replace(".js", "");

    const versionPath = path.join(dir, "version");
    Deno.writeTextFileSync(versionPath, version);

    const chef = new TestChef();

    chef.addMany([{
      name: "hello",
      download: async ({ latestVersion }) => {
        const exe = `exe-${latestVersion}`;
        await Deno.copyFile(exePath, exe);
        await Deno.rename(exe, "exe");
        return { exe: "exe" };
      },
      version: () => Deno.readTextFile(versionPath),
    }]);

    // install hello exe
    await chef.testInit();
    await chef.start(["update"]);

    assertEquals(
      Deno.readTextFileSync(chef.dbPath),
      JSON.stringify({ hello: { version: "1.0.0" } }),
    );
    // doesn't throw because file exists
    const exeExtension = Deno.build.os === "windows" ? ".exe" : "";
    Deno.readTextFileSync(path.join(chef.binPath, "hello" + exeExtension));

    // run hello exe
    await chef.testInit();
    await chef.start(["run", "hello"]);
    // assert it works
    assertEquals(
      Deno.readTextFileSync(path.join(dir, "hello")),
      "hello written",
    );

    // uninstall hello
    await chef.testInit();
    await chef.start(["uninstall", "hello"]);
    assertEquals(
      Deno.readTextFileSync(chef.dbPath),
      JSON.stringify({}),
    );
    // file should be gone
    try {
      Deno.statSync(path.join(chef.binPath, "hello" + exeExtension));
      throw new Error("File should have been deleted");
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }));

Deno.test("test chef extern", async () =>
  await withTempDir(async (dir: string) => {
    const chef = new TestChef();
    const mockExe = path.join(dir, "mock-extern.js");
    Deno.writeTextFileSync(
      mockExe,
      `Deno.writeTextFileSync("./extern-run", "extern run worked")`,
    );
    const externName = "extern-mock-cmd";

    // Create a wrapper script to act as the external command
    const wrapper = Deno.build.os === "windows"
      ? path.join(dir, `${externName}.bat`)
      : path.join(dir, externName);
    const content = Deno.build.os === "windows"
      ? `@echo off\ndeno run -A "${mockExe}"`
      : `#!/bin/sh\ndeno run -A "${mockExe}"`;
    Deno.writeTextFileSync(wrapper, content);
    if (Deno.build.os !== "windows") {
      Deno.chmodSync(wrapper, 0o755);
    }

    // Add dir to PATH so 'which' or 'commandExists' can find it
    const originalPath = Deno.env.get("PATH");
    Deno.env.set("PATH", `${dir}${path.DELIMITER}${originalPath}`);

    try {
      chef.addMany([{
        name: "extern-app",
        // deno-lint-ignore require-await
        download: async () => {
          return { extern: externName };
        },
        version: () => Promise.resolve("1.0.0"),
      }]);

      // install extern app
      await chef.testInit();
      await chef.start(["update"]);

      assertEquals(
        Deno.readTextFileSync(chef.dbPath),
        JSON.stringify({
          "extern-app": { version: "1.0.0", extern: externName },
        }),
      );

      // check if installed
      assertEquals(chef.isInstalled("extern-app"), true);

      // run it (should execute the mock)
      await chef.testInit();
      await chef.start(["run", "extern-app"]);

      // assert it works
      assertEquals(
        Deno.readTextFileSync(path.join(dir, "extern-run")),
        "extern run worked",
      );

      // uninstall
      await chef.testInit();
      await chef.start(["uninstall", "extern-app"]);
      assertEquals(
        Deno.readTextFileSync(chef.dbPath),
        JSON.stringify({}),
      );
    } finally {
      Deno.env.set("PATH", originalPath ?? expect("PATH env var not set"));
    }
  }));

Deno.test("update refreshes cached current version", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();
    chef.addMany([{
      name: "provider-app",
      provider: "fake",
      // deno-lint-ignore require-await
      download: async () => ({ extern: "deno" }),
      version: () => Promise.resolve("2.0.0"),
      // Like provider recipes, the installed version is cached on the recipe
      _currentVersion: "1.0.0",
      _latestVersion: "2.0.0",
    }]);
    await chef.testInit();

    assertEquals((await chef.checkUpdate("provider-app")).needsUpdate, true);
    await chef.installOrUpdate("provider-app");

    const info = await chef.checkUpdate("provider-app");
    assertEquals(info.currentVersion, "2.0.0");
    assertEquals(info.needsUpdate, false);
  }));

Deno.test("changelog - app not found", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();
    chef.add({
      name: "test-app",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => Promise.resolve("v1.0.0"),
    });

    await chef.testInit();

    // Capture console.error output
    let errorMsg = "";
    const originalError = console.error;
    console.error = (msg) => {
      errorMsg += msg;
    };

    await chef.start(["changelog", "nonexistent"]);

    console.error = originalError;

    assertEquals(errorMsg.includes("not found"), true);
  }));

Deno.test("changelog - non-GitHub without explicit URL", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();
    chef.add({
      name: "test-no-repo",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => Promise.resolve("v1.0.0"),
    });

    await chef.testInit();

    let errorMsg = "";
    const originalError = console.error;
    console.error = (msg) => {
      errorMsg += msg;
    };

    await chef.start(["changelog", "test-no-repo"]);

    console.error = originalError;

    assertEquals(errorMsg.includes("Auto-search is only supported"), true);
  }));

Deno.test("desktop args - appended to Exec line", async () =>
  await withTempDir(async (dir: string) => {
    if (Deno.build.os !== "linux") return;

    const fakeHome = path.join(dir, "fake-home");
    Deno.mkdirSync(path.join(fakeHome, ".local/share/applications"), {
      recursive: true,
    });
    const originalHome = Deno.env.get("HOME");
    Deno.env.set("HOME", fakeHome);

    try {
      const recipes: Recipe[] = [{
        name: "testapp",
        download: () => Promise.resolve({ exe: "test" } as App),
        desktopFile: { args: ["--gui", "%F"] },
      }];
      const db = new ChefDatabase(path.join(dir, "db.json"), recipes);
      db.setEntry("testapp", { version: "1.0.0" });

      const desktopManager = new DesktopFileManager(
        path.join(dir, "icons"),
        "file:///fake/chef.ts",
        recipes,
        "io.github.sigmasd.chef.test",
        "test",
        db,
      );
      await desktopManager.create("testapp", {});

      const desktopContent = Deno.readTextFileSync(
        path.join(fakeHome, ".local/share/applications/testapp.desktop"),
      );
      const execLine = desktopContent.split("\n").find((l) =>
        l.startsWith("Exec=")
      );
      assert(
        execLine?.endsWith(" run testapp --gui %F"),
        `Unexpected Exec line: ${execLine}`,
      );
    } finally {
      if (originalHome !== undefined) {
        Deno.env.set("HOME", originalHome);
      } else {
        Deno.env.delete("HOME");
      }
    }
  }));

Deno.test("desktop icon - theme icon name is written as-is", async () =>
  await withTempDir(async (dir: string) => {
    if (Deno.build.os !== "linux") return;

    const fakeHome = path.join(dir, "fake-home");
    Deno.mkdirSync(path.join(fakeHome, ".local/share/applications"), {
      recursive: true,
    });
    const originalHome = Deno.env.get("HOME");
    Deno.env.set("HOME", fakeHome);

    try {
      const recipes: Recipe[] = [{
        name: "testapp",
        download: () => Promise.resolve({ exe: "test" } as App),
        desktopFile: { icon: "utilities-system-monitor" },
      }];
      const db = new ChefDatabase(path.join(dir, "db.json"), recipes);
      db.setEntry("testapp", { version: "1.0.0" });

      const internalIconsPath = path.join(dir, "icons");
      const desktopManager = new DesktopFileManager(
        internalIconsPath,
        "file:///fake/chef.ts",
        recipes,
        "io.github.sigmasd.chef.test",
        "test",
        db,
      );
      await desktopManager.create("testapp", {});

      const desktopContent = Deno.readTextFileSync(
        path.join(fakeHome, ".local/share/applications/testapp.desktop"),
      );
      assert(
        desktopContent.includes("\nIcon=utilities-system-monitor"),
        `Desktop file should contain Icon=utilities-system-monitor`,
      );
      assertEquals([...Deno.readDirSync(internalIconsPath)], []);
    } finally {
      if (originalHome !== undefined) {
        Deno.env.set("HOME", originalHome);
      } else {
        Deno.env.delete("HOME");
      }
    }
  }));

Deno.test("desktop id - install and uninstall with system icon", async () =>
  await withTempDir(async (dir: string) => {
    if (Deno.build.os !== "linux") return;

    const fakeHome = path.join(dir, "fake-home");
    Deno.mkdirSync(path.join(fakeHome, ".local/share/applications"), {
      recursive: true,
    });
    Deno.mkdirSync(
      path.join(fakeHome, ".local/share/icons/hicolor/scalable/apps"),
      { recursive: true },
    );
    Deno.mkdirSync(
      path.join(fakeHome, ".local/share/icons/hicolor/512x512/apps"),
      { recursive: true },
    );
    const originalHome = Deno.env.get("HOME");
    Deno.env.set("HOME", fakeHome);

    try {
      const svgIconPath = path.join(dir, "test-icon.svg");
      const svgContent =
        `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect fill="red" width="512" height="512"/></svg>`;
      Deno.writeTextFileSync(svgIconPath, svgContent);

      const desktopId = "dev.test.TestApp";
      const internalIconsPath = path.join(dir, "icons");
      const dbPath = path.join(dir, "db.json");

      const recipes: Recipe[] = [{
        name: "testapp",
        download: () => Promise.resolve({ exe: "test" } as App),
        version: () => Promise.resolve("1.0.0"),
        desktopFile: {
          name: "Test App",
          iconPath: `file://${svgIconPath}`,
          id: desktopId,
        },
      }];

      const db = new ChefDatabase(dbPath, recipes);
      db.setEntry("testapp", { version: "1.0.0", desktopId });

      const desktopManager = new DesktopFileManager(
        internalIconsPath,
        "file:///fake/chef.ts",
        recipes,
        "io.github.sigmasd.chef.test",
        "test",
        db,
      );

      await desktopManager.create("testapp", {});

      // Verify icon was installed to system location
      const systemIconPath = path.join(
        fakeHome,
        `.local/share/icons/hicolor/scalable/apps/${desktopId}.svg`,
      );
      try {
        Deno.statSync(systemIconPath);
      } catch {
        assert(false, `System icon not found at ${systemIconPath}`);
      }

      // Verify desktop file uses desktopId as filename
      const desktopPath = path.join(
        fakeHome,
        `.local/share/applications/${desktopId}.desktop`,
      );
      try {
        Deno.statSync(desktopPath);
      } catch {
        assert(false, `Desktop file not found at ${desktopPath}`);
      }

      // Verify desktop file uses iconId (not full path)
      const desktopContent = Deno.readTextFileSync(desktopPath);
      assert(
        desktopContent.includes(`Icon=${desktopId}`),
        `Desktop file should contain Icon=${desktopId}`,
      );
      assert(
        desktopContent.includes("--minimum-dependency-age=0"),
        `Desktop file should run deno with --minimum-dependency-age=0`,
      );

      // Uninstall
      desktopManager.remove("testapp", { silent: true });

      // Verify icon was removed
      try {
        Deno.statSync(systemIconPath);
        assert(false, "System icon should have been removed after uninstall");
      } catch (e) {
        if (!(e instanceof Deno.errors.NotFound)) throw e;
      }

      // Verify desktop file was removed
      try {
        Deno.statSync(desktopPath);
        assert(false, "Desktop file should have been removed after uninstall");
      } catch (e) {
        if (!(e instanceof Deno.errors.NotFound)) throw e;
      }
    } finally {
      if (originalHome !== undefined) {
        Deno.env.set("HOME", originalHome);
      } else {
        Deno.env.delete("HOME");
      }
    }
  }));

Deno.test("desktop id - desktop file renamed without iconPath", async () =>
  await withTempDir(async (dir: string) => {
    if (Deno.build.os !== "linux") return;

    const fakeHome = path.join(dir, "fake-home");
    Deno.mkdirSync(path.join(fakeHome, ".local/share/applications"), {
      recursive: true,
    });
    const originalHome = Deno.env.get("HOME");
    Deno.env.set("HOME", fakeHome);

    try {
      const desktopId = "com.example.MyApp";
      const dbPath = path.join(dir, "db.json");

      const recipes: Recipe[] = [{
        name: "myapp",
        download: () => Promise.resolve({ exe: "test" } as App),
        version: () => Promise.resolve("1.0.0"),
        desktopFile: {
          name: "My App",
          id: desktopId,
        },
      }];

      const db = new ChefDatabase(dbPath, recipes);
      db.setEntry("myapp", { version: "1.0.0", desktopId });

      const desktopManager = new DesktopFileManager(
        path.join(dir, "icons"),
        "file:///fake/chef.ts",
        recipes,
        "io.github.sigmasd.chef.test",
        "test",
        db,
      );

      await desktopManager.create("myapp", {});

      const desktopPath = path.join(
        fakeHome,
        `.local/share/applications/${desktopId}.desktop`,
      );
      try {
        Deno.statSync(desktopPath);
      } catch {
        assert(false, `Desktop file not found at ${desktopPath}`);
      }

      desktopManager.remove("myapp", { silent: true });

      try {
        Deno.statSync(desktopPath);
        assert(false, "Desktop file should have been removed");
      } catch (e) {
        if (!(e instanceof Deno.errors.NotFound)) throw e;
      }
    } finally {
      if (originalHome !== undefined) {
        Deno.env.set("HOME", originalHome);
      } else {
        Deno.env.delete("HOME");
      }
    }
  }));

Deno.test("desktop env - env vars are prepended to Exec line", async () =>
  await withTempDir(async (dir: string) => {
    if (Deno.build.os !== "linux") return;

    const fakeHome = path.join(dir, "fake-home");
    Deno.mkdirSync(path.join(fakeHome, ".local/share/applications"), {
      recursive: true,
    });
    const originalHome = Deno.env.get("HOME");
    Deno.env.set("HOME", fakeHome);

    try {
      const recipes: Recipe[] = [{
        name: "envapp",
        download: () => Promise.resolve({ exe: "test" } as App),
        version: () => Promise.resolve("1.0.0"),
        desktopFile: {
          name: "Env App",
          env: {
            MY_VAR: "hello",
            ANOTHER: "123",
          },
        },
      }];

      const dbPath = path.join(dir, "db.json");
      const db = new ChefDatabase(dbPath, recipes);
      db.setEntry("envapp", { version: "1.0.0" });

      const desktopManager = new DesktopFileManager(
        path.join(dir, "icons"),
        "file:///fake/chef.ts",
        recipes,
        "io.github.sigmasd.chef.test",
        "test",
        db,
      );

      await desktopManager.create("envapp", {});

      const desktopPath = path.join(
        fakeHome,
        `.local/share/applications/envapp.desktop`,
      );
      const content = Deno.readTextFileSync(desktopPath);

      assert(
        content.includes("Exec=env MY_VAR=hello ANOTHER=123 deno run"),
        `Desktop file should contain env vars in Exec line, got:\n${content}`,
      );

      desktopManager.remove("envapp", { silent: true });
    } finally {
      if (originalHome !== undefined) {
        Deno.env.set("HOME", originalHome);
      } else {
        Deno.env.delete("HOME");
      }
    }
  }));

Deno.test("versionCommand - populates _currentVersion and affects isInstalled/getVersion/checkUpdate", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();

    chef.addMany([{
      name: "detect-app",
      download: () => Promise.resolve({ exe: "test" }),
      version: () => Promise.resolve("2.0.0"),
      versionCommand: () => Promise.resolve("1.5.0"),
    }]);

    await chef.testInit();

    const recipe = chef.recipes.find((r) => r.name === "detect-app")!;
    assertEquals(recipe._currentVersion, undefined);

    await chef.refreshRecipes();

    assertEquals(recipe._currentVersion, "1.5.0");
    assertEquals(chef.isInstalled("detect-app"), true);
    assertEquals(chef.getVersion("detect-app"), "1.5.0");

    const updateInfo = await chef.checkUpdate("detect-app");
    assertEquals(updateInfo.currentVersion, "1.5.0");
    assertEquals(updateInfo.latestVersion, "2.0.0");
    assertEquals(updateInfo.needsUpdate, true);
  }));

Deno.test("versionCommand - failure leaves _currentVersion undefined", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();

    chef.addMany([{
      name: "failing-app",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => Promise.resolve("1.0.0"),
      versionCommand: () => Promise.reject(new Error("not found")),
    }]);

    await chef.testInit();
    await chef.refreshRecipes();

    const recipe = chef.recipes.find((r) => r.name === "failing-app")!;
    assertEquals(recipe._currentVersion, undefined);
    assertEquals(chef.isInstalled("failing-app"), false);
    assertEquals(chef.getVersion("failing-app"), undefined);
  }));

Deno.test("versionCommand - takes priority over database version in checkUpdate", async () =>
  await withTempDir(async (dir: string) => {
    const detectedVersionPath = path.join(dir, "detected-version");
    Deno.writeTextFileSync(detectedVersionPath, "2.0.0");

    const chef = new TestChef();
    chef.addMany([{
      name: "detect-app",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => Promise.resolve("2.0.0"),
      versionCommand: () => Deno.readTextFile(detectedVersionPath),
    }]);

    await chef.testInit();

    // Write DB entry manually to simulate install
    chef.database.setEntry("detect-app", { version: "2.0.0" });
    assertEquals(chef.database.getVersion("detect-app"), "2.0.0");

    // Refresh runs versionCommand
    await chef.refreshRecipes();
    const recipe = chef.recipes.find((r) => r.name === "detect-app")!;
    assertEquals(recipe._currentVersion, "2.0.0");

    // checkUpdate uses _currentVersion (not DB)
    let updateInfo = await chef.checkUpdate("detect-app");
    assertEquals(updateInfo.currentVersion, "2.0.0");
    assertEquals(updateInfo.latestVersion, "2.0.0");

    // Simulate external update: change what versionCommand detects
    Deno.writeTextFileSync(detectedVersionPath, "3.0.0");
    await chef.refreshRecipes();
    assertEquals(recipe._currentVersion, "3.0.0");

    // checkUpdate uses _currentVersion (3.0.0), not DB (2.0.0)
    updateInfo = await chef.checkUpdate("detect-app");
    assertEquals(updateInfo.currentVersion, "3.0.0");
    assertEquals(updateInfo.latestVersion, "2.0.0");
    assertEquals(updateInfo.needsUpdate, true);
  }));

Deno.test("versionCommand - trailing whitespace is trimmed", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();
    chef.addMany([{
      name: "trim-app",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => Promise.resolve("2.0.0"),
      versionCommand: () => Promise.resolve("2.0.0\n"),
    }]);

    await chef.testInit();
    await chef.refreshRecipes();

    const recipe = chef.recipes.find((r) => r.name === "trim-app")!;
    assertEquals(recipe._currentVersion, "2.0.0");

    const updateInfo = await chef.checkUpdate("trim-app");
    assertEquals(updateInfo.needsUpdate, false);
  }));

Deno.test("versionCommand - chef list shows version from versionCommand", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();
    chef.addMany([{
      name: "list-app",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => Promise.resolve("3.0.0"),
      versionCommand: () => Promise.resolve("2.0.0"),
    }]);

    await chef.testInit();
    await chef.refreshRecipes();

    assertEquals(chef.isInstalled("list-app"), true);
    assertEquals(chef.getVersion("list-app"), "2.0.0");

    let listOutput = "";
    const originalLog = console.log;
    console.log = (msg: string) => {
      listOutput += msg + "\n";
    };

    await chef.start(["list"]);

    console.log = originalLog;
    assertEquals(listOutput.includes("2.0.0"), true);
    assertEquals(listOutput.includes("list-app"), true);
  }));

Deno.test("update - refreshRecipes is not called twice", async () =>
  await withTempDir(async (dir: string) => {
    const version = "1.0.0";
    const exeCodePath = path.join(dir, `exe-${version}.js`);
    Deno.writeTextFileSync(
      exeCodePath,
      `Deno.writeTextFileSync("./hello", "hello written")`,
    );
    await new Deno.Command("deno", {
      args: ["compile", "--no-check", "--allow-write=.", exeCodePath],
    }).spawn()
      .status;
    const exePath = Deno.build.os === "windows"
      ? (exeCodePath.replace(".js", ".exe"))
      : exeCodePath.replace(".js", "");

    const versionPath = path.join(dir, "version");
    Deno.writeTextFileSync(versionPath, version);

    const chef = new TestChef();

    chef.addMany([{
      name: "hello",
      download: async ({ latestVersion }) => {
        const exe = `exe-${latestVersion}`;
        await Deno.copyFile(exePath, exe);
        await Deno.rename(exe, "exe");
        return { exe: "exe" };
      },
      version: () => Deno.readTextFile(versionPath),
    }]);

    await chef.testInit();

    // Install first so update finds an existing binary
    await chef.start(["update"]);

    // Count refreshRecipes calls during a named update
    let refreshCount = 0;
    const originalRefresh = chef.refreshRecipes;
    chef.refreshRecipes = async (signal) => {
      refreshCount++;
      await originalRefresh(signal);
    };

    await chef.start(["update", "hello"]);

    assertEquals(refreshCount, 1);
  }));

Deno.test("update - unknown binary is silently skipped", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();

    chef.add({
      name: "real-app",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();

    // Should not throw for unknown binary
    await chef.start(["update", "--dry-run", "nonexistent"]);

    // Should not print error for a known binary alongside an unknown one
    let logOutput = "";
    const originalLog = console.log;
    console.log = (msg: string) => {
      logOutput += msg;
    };

    await chef.start(["update", "--dry-run", "real-app", "nonexistent"]);

    console.log = originalLog;
    assertEquals(logOutput.includes("not found"), false);
  }));

Deno.test("exes install creates symlinks for each sub-binary", async () =>
  await withTempDir(async (dir: string) => {
    const exeDir = path.join(dir, "fake-extracted");
    Deno.mkdirSync(exeDir);
    Deno.writeTextFileSync(path.join(exeDir, "bin-a"), "binary a content");
    Deno.writeTextFileSync(path.join(exeDir, "bin-b"), "binary b content");

    const chef = new TestChef();

    chef.add({
      name: "multibin",
      download: async () => {
        Deno.mkdirSync("./extracted");
        await Deno.copyFile(
          path.join(exeDir, "bin-a"),
          "./extracted/bin-a",
        );
        await Deno.copyFile(
          path.join(exeDir, "bin-b"),
          "./extracted/bin-b",
        );
        return {
          dir: { path: "./extracted", exes: ["bin-a", "bin-b"] },
        } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();
    await chef.start(["update"]);

    const exeExtension = Deno.build.os === "windows" ? ".exe" : "";

    // Extracted directory exists with both binaries
    const extractedDir = path.join(chef.binPath, "multibin-dir");
    Deno.statSync(path.join(extractedDir, "bin-a"));
    Deno.statSync(path.join(extractedDir, "bin-b"));

    // Primary symlink exists (first exe) at {binPath}/{name}
    const primarySymlink = path.join(chef.binPath, "multibin" + exeExtension);
    assertEquals(Deno.lstatSync(primarySymlink).isSymlink, true);

    // Sub-binary symlinks exist at {binPath}/{name}-{exe}
    const symlinkA = path.join(chef.binPath, "multibin-bin-a" + exeExtension);
    const symlinkB = path.join(chef.binPath, "multibin-bin-b" + exeExtension);
    assertEquals(Deno.lstatSync(symlinkA).isSymlink, true);
    assertEquals(Deno.lstatSync(symlinkB).isSymlink, true);

    // DB has subBinaries
    const db = JSON.parse(Deno.readTextFileSync(chef.dbPath));
    assertEquals(db.multibin.subBinaries, ["bin-a", "bin-b"]);
  }));

Deno.test("run namespaced sub-binary", async () =>
  await withTempDir(async (dir: string) => {
    // Compile two small executables
    const exeACode = path.join(dir, "exe-a.js");
    Deno.writeTextFileSync(
      exeACode,
      `Deno.writeTextFileSync("./ran-a", "ran a")`,
    );
    const exeBCode = path.join(dir, "exe-b.js");
    Deno.writeTextFileSync(
      exeBCode,
      `Deno.writeTextFileSync("./ran-b", "ran b")`,
    );
    await new Deno.Command("deno", {
      args: ["compile", "--no-check", "--allow-write=.", exeACode],
    }).spawn().status;
    await new Deno.Command("deno", {
      args: ["compile", "--no-check", "--allow-write=.", exeBCode],
    }).spawn().status;
    const exeA = Deno.build.os === "windows"
      ? exeACode.replace(".js", ".exe")
      : exeACode.replace(".js", "");
    const exeB = Deno.build.os === "windows"
      ? exeBCode.replace(".js", ".exe")
      : exeBCode.replace(".js", "");

    const chef = new TestChef();

    chef.add({
      name: "multibin",
      download: async () => {
        Deno.mkdirSync("./extracted");
        await Deno.copyFile(exeA, "./extracted/bin-a");
        // Make sure bin-a is executable (compile already does this on linux)
        try {
          await Deno.chmod("./extracted/bin-a", 0o755);
          // deno-lint-ignore no-empty
        } catch {}
        await Deno.copyFile(exeB, "./extracted/bin-b");
        try {
          await Deno.chmod("./extracted/bin-b", 0o755);
          // deno-lint-ignore no-empty
        } catch {}
        return {
          dir: { path: "./extracted", exes: ["bin-a", "bin-b"] },
        } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();
    await chef.start(["update"]);

    // Run sub-binary via namespaced name
    await chef.start(["run", "multibin/bin-a"]);

    // Assert it ran
    assertEquals(
      Deno.readTextFileSync(path.join(dir, "ran-a")),
      "ran a",
    );
  }));

Deno.test("uninstall removes parent + all sub-binary artifacts", async () =>
  await withTempDir(async (dir: string) => {
    const exeDir = path.join(dir, "fake-extracted");
    Deno.mkdirSync(exeDir);
    Deno.writeTextFileSync(path.join(exeDir, "bin-a"), "binary a");
    Deno.writeTextFileSync(path.join(exeDir, "bin-b"), "binary b");

    const chef = new TestChef();
    chef.add({
      name: "multibin",
      download: async () => {
        Deno.mkdirSync("./extracted");
        await Deno.copyFile(path.join(exeDir, "bin-a"), "./extracted/bin-a");
        await Deno.copyFile(path.join(exeDir, "bin-b"), "./extracted/bin-b");
        return {
          dir: { path: "./extracted", exes: ["bin-a", "bin-b"] },
        } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();
    await chef.start(["update"]);

    // Verify installed
    assertEquals(chef.database.isInstalled("multibin"), true);

    // Uninstall
    await chef.start(["uninstall", "multibin"]);

    // DB entry gone
    assertEquals(chef.database.isInstalled("multibin"), false);

    // Primary symlink gone
    const exeExtension = Deno.build.os === "windows" ? ".exe" : "";
    const primaryPath = path.join(chef.binPath, "multibin" + exeExtension);
    try {
      Deno.statSync(primaryPath);
      throw new Error("should not exist");
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }

    // Sub-binary symlinks gone
    const symlinkA = path.join(chef.binPath, "multibin-bin-a" + exeExtension);
    try {
      Deno.statSync(symlinkA);
      throw new Error("should not exist");
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }

    // Extracted directory gone
    const extractedDir = path.join(chef.binPath, "multibin-dir");
    try {
      Deno.statSync(extractedDir);
      throw new Error("should not exist");
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }));

Deno.test("backward compat: dir.exe still works unchanged", async () =>
  await withTempDir(async (dir: string) => {
    const exeDir = path.join(dir, "fake-extracted");
    Deno.mkdirSync(exeDir);
    Deno.writeTextFileSync(path.join(exeDir, "my-bin"), "binary content");

    const chef = new TestChef();
    chef.add({
      name: "singlebin",
      download: async () => {
        Deno.mkdirSync("./extracted");
        await Deno.copyFile(path.join(exeDir, "my-bin"), "./extracted/my-bin");
        return { dir: { path: "./extracted", exe: "my-bin" } } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();
    await chef.start(["update"]);

    const exeExtension = Deno.build.os === "windows" ? ".exe" : "";
    const primarySymlink = path.join(chef.binPath, "singlebin" + exeExtension);
    assertEquals(Deno.lstatSync(primarySymlink).isSymlink, true);

    const extractedDir = path.join(chef.binPath, "extracted");
    Deno.statSync(path.join(extractedDir, "my-bin"));

    const db = JSON.parse(Deno.readTextFileSync(chef.dbPath));
    assertEquals(db.singlebin.dir, "./extracted");
    assertEquals(db.singlebin.subBinaries, undefined);
  }));

Deno.test('dir.path "." creates {name}-dir directory', async () =>
  await withTempDir(async (dir: string) => {
    const exeDir = path.join(dir, "fake-extracted");
    Deno.mkdirSync(exeDir);
    Deno.writeTextFileSync(path.join(exeDir, "my-bin"), "binary content");

    const chef = new TestChef();
    chef.add({
      name: "dotdir",
      download: async () => {
        Deno.mkdirSync("./extracted");
        await Deno.copyFile(path.join(exeDir, "my-bin"), "./extracted/my-bin");
        return { dir: { path: ".", exe: "./extracted/my-bin" } } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();
    await chef.start(["update"]);

    // When path is ".", dest dir must be {name}-dir, not dumped at binPath root
    const dotdirDir = path.join(chef.binPath, "dotdir-dir");
    Deno.statSync(path.join(dotdirDir, "extracted", "my-bin"));

    const db = JSON.parse(Deno.readTextFileSync(chef.dbPath));
    assertEquals(db.dotdir.dir, "dotdir-dir");
  }));

Deno.test("getVersions maps sub-binary name to parent recipe", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();
    chef.add({
      name: "multibin",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => Promise.resolve("2.0.0"),
    });

    await chef.testInit();
    const versions = await chef.getVersions("multibin/bin-a");
    assertEquals(versions, ["2.0.0"]);
  }));

Deno.test("link --rename renames export symlink (simple binary)", async () =>
  await withTempDir(async (dir: string) => {
    const exePath = path.join(dir, "myexe");
    Deno.writeTextFileSync(exePath, "content");
    if (Deno.build.os !== "windows") Deno.chmodSync(exePath, 0o755);

    const chef = new TestChef();
    chef.add({
      name: "hello",
      download: async () => {
        await Deno.copyFile(exePath, "./hello");
        return { exe: "./hello" } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();
    await chef.start(["update"]);

    await chef.start(["link", "hello", "--rename", "my-hello"]);

    const exeExtension = Deno.build.os === "windows" ? ".exe" : "";
    const linkPath = path.join(
      chef.paths.exportsPath,
      "my-hello" + exeExtension,
    );
    const stat = Deno.lstatSync(linkPath);
    assertEquals(stat.isSymlink, true);
  }));

Deno.test("link sub-binary --rename renames export symlink", async () =>
  await withTempDir(async (dir: string) => {
    const exeDir = path.join(dir, "fake-extracted");
    Deno.mkdirSync(exeDir);
    Deno.writeTextFileSync(path.join(exeDir, "bin-a"), "binary a");
    Deno.writeTextFileSync(path.join(exeDir, "bin-b"), "binary b");

    const chef = new TestChef();
    chef.add({
      name: "multibin",
      download: async () => {
        Deno.mkdirSync("./extracted");
        await Deno.copyFile(path.join(exeDir, "bin-a"), "./extracted/bin-a");
        await Deno.copyFile(path.join(exeDir, "bin-b"), "./extracted/bin-b");
        return {
          dir: { path: "./extracted", exes: ["bin-a", "bin-b"] },
        } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();
    await chef.start(["update"]);

    await chef.start(["link", "multibin/bin-a", "--rename", "run-a"]);

    const exeExtension = Deno.build.os === "windows" ? ".exe" : "";
    const linkPath = path.join(chef.paths.exportsPath, "run-a" + exeExtension);
    assertEquals(Deno.lstatSync(linkPath).isSymlink, true);
  }));

Deno.test("uninstall cleans up sub-binary export symlinks", async () =>
  await withTempDir(async (dir: string) => {
    const exeDir = path.join(dir, "fake-extracted");
    Deno.mkdirSync(exeDir);
    Deno.writeTextFileSync(path.join(exeDir, "bin-a"), "binary a");

    const chef = new TestChef();
    chef.add({
      name: "multibin",
      download: async () => {
        Deno.mkdirSync("./extracted");
        await Deno.copyFile(path.join(exeDir, "bin-a"), "./extracted/bin-a");
        return { dir: { path: "./extracted", exes: ["bin-a"] } } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();
    await chef.start(["update"]);

    await chef.start(["link", "multibin/bin-a", "--rename", "run-a"]);

    await chef.start(["uninstall", "multibin"]);

    const exeExtension = Deno.build.os === "windows" ? ".exe" : "";
    const linkPath = path.join(chef.paths.exportsPath, "run-a" + exeExtension);
    try {
      Deno.lstatSync(linkPath);
      throw new Error("symlink should be removed");
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }));

/** Two Chef instances (different scripts) sharing one exports directory. */
async function twoInstancesWithHello(dir: string) {
  const exePath = path.join(dir, "myexe");
  Deno.writeTextFileSync(exePath, "content");
  if (Deno.build.os !== "windows") Deno.chmodSync(exePath, 0o755);

  const basePath = path.join(dir, "chef-base");
  const make = async (scriptName: string) => {
    const chef = new TestChef();
    chef.add({
      name: "hello",
      download: async () => {
        await Deno.copyFile(exePath, "./hello");
        return { exe: "./hello" } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });
    await chef.testInit({ basePath, scriptName });
    await chef.start(["update"]);
    return chef;
  };
  const exeExtension = Deno.build.os === "windows" ? ".exe" : "";
  const oldChef = await make("old-chef");
  const newChef = await make("new-chef");
  const linkPath = path.join(newChef.paths.exportsPath, "hello" + exeExtension);
  return { oldChef, newChef, linkPath, exeExtension };
}

Deno.test("link takes over an export owned by another instance; uninstalling the old owner keeps it", async () =>
  await withTempDir(async (dir: string) => {
    const { oldChef, newChef, linkPath, exeExtension } =
      await twoInstancesWithHello(dir);

    await oldChef.start(["link", "hello"]);
    await newChef.start(["link", "hello"]);
    assertEquals(
      Deno.readLinkSync(linkPath),
      path.join(newChef.binPath, "hello" + exeExtension),
    );

    await oldChef.start(["uninstall", "hello"]);
    assertEquals(
      Deno.readLinkSync(linkPath),
      path.join(newChef.binPath, "hello" + exeExtension),
    );
  }));

Deno.test("unlink leaves an export owned by another instance alone", async () =>
  await withTempDir(async (dir: string) => {
    const { oldChef, newChef, linkPath, exeExtension } =
      await twoInstancesWithHello(dir);

    await oldChef.start(["link", "hello"]);
    await newChef.start(["link", "hello"]);
    await oldChef.start(["unlink", "hello"]);

    assertEquals(
      Deno.readLinkSync(linkPath),
      path.join(newChef.binPath, "hello" + exeExtension),
    );
    assertEquals(oldChef.database.getEntry("hello")?.exportLinks, []);
  }));

Deno.test("link refuses to replace a regular file in exports", async () =>
  await withTempDir(async (dir: string) => {
    const { newChef, linkPath } = await twoInstancesWithHello(dir);

    Deno.mkdirSync(path.dirname(linkPath), { recursive: true });
    Deno.writeTextFileSync(linkPath, "user file");
    await newChef.start(["link", "hello"]);

    assertEquals(Deno.lstatSync(linkPath).isSymlink, false);
    assertEquals(Deno.readTextFileSync(linkPath), "user file");
  }));

Deno.test(
  "refreshRecipes - providers are queried in parallel",
  async () =>
    await withTempDir(async () => {
      const fixturePath = path.join(
        path.dirname(path.fromFileUrl(import.meta.url)),
        "fixtures/fake-provider.ts",
      );
      const delay = 250;

      const chef = new TestChef();
      chef.addMany([{
        name: "native-app",
        download: () => Promise.resolve({ exe: "test" } as App),
        version: () => Promise.resolve("1.0.0"),
      }]);

      await chef.testInit();
      chef.addProvider(
        "slow-a",
        `deno run -A ${fixturePath} --name slow-a --app app-a --delay ${delay}`,
      );
      chef.addProvider(
        "slow-b",
        `deno run -A ${fixturePath} --name slow-b --app app-b --delay ${delay}`,
      );
      chef.addProvider(
        "slow-c",
        `deno run -A ${fixturePath} --name slow-c --app app-c --delay ${delay}`,
      );

      try {
        const start = performance.now();
        await chef.refreshRecipes();
        const elapsed = performance.now() - start;

        const providerRecipes = chef.recipes.filter((r) => r.provider);
        assertEquals(providerRecipes.length, 3);
        for (const name of ["app-a", "app-b", "app-c"]) {
          assert(
            providerRecipes.some((r) => r.name === name),
            `missing provider recipe ${name}`,
          );
        }

        const sequentialLowerBound = delay * 3 - 50;
        assert(
          elapsed < sequentialLowerBound,
          `refreshRecipes took ${
            elapsed.toFixed(0)
          }ms (>= ${sequentialLowerBound}ms) – providers were queried sequentially`,
        );
      } finally {
        await chef.providers.cleanup();
      }
    }),
);

Deno.test(
  "refreshRecipes - one failing provider does not block the others",
  async () =>
    await withTempDir(async () => {
      const fixturePath = path.join(
        path.dirname(path.fromFileUrl(import.meta.url)),
        "fixtures/fake-provider.ts",
      );

      const chef = new TestChef();
      await chef.testInit();

      chef.addProvider(
        "good",
        `deno run -A ${fixturePath} --name good --app good-app --delay 50`,
      );
      chef.addProvider("bad", "deno run -A /nonexistent/script.ts");

      try {
        await chef.refreshRecipes();

        const providerRecipes = chef.recipes.filter((r) => r.provider);
        assertEquals(providerRecipes.length, 1);
        assertEquals(providerRecipes[0].name, "good-app");
      } finally {
        await chef.providers.cleanup();
      }
    }),
);

Deno.test(
  "list - early progress log prints before providers finish",
  async () =>
    await withTempDir(async () => {
      const fixturePath = path.join(
        path.dirname(path.fromFileUrl(import.meta.url)),
        "fixtures/fake-provider.ts",
      );

      const chef = new TestChef();
      chef.addMany([{
        name: "list-native",
        download: () => Promise.resolve({ exe: "test" } as App),
        version: () => Promise.resolve("1.0.0"),
      }]);

      await chef.testInit();
      chef.addProvider(
        "slow-log",
        `deno run -A ${fixturePath} --name slow-log --app slow-app --delay 300`,
      );

      const lines: string[] = [];
      const originalLog = console.log;
      console.log = (...args: unknown[]) => {
        for (const a of args) lines.push(String(a));
      };

      try {
        await chef.start(["list"]);
      } finally {
        console.log = originalLog;
        await chef.providers.cleanup();
      }

      const joined = lines.join("\n");
      assert(
        joined.includes("📡 Querying"),
        `expected early progress log '📡 Querying', got: ${
          joined.slice(0, 400)
        }`,
      );
    }),
);

Deno.test(
  "cleanup - waits for provider subprocess to exit",
  async () =>
    await withTempDir(async () => {
      const fixturePath = path.join(
        path.dirname(path.fromFileUrl(import.meta.url)),
        "fixtures/fake-provider.ts",
      );

      const chef = new TestChef();
      await chef.testInit();
      chef.addProvider(
        "reap-test",
        `deno run -A ${fixturePath} --name reap-test --app reap-app --delay 0`,
      );

      await chef.refreshRecipes();

      const t0 = performance.now();
      await chef.providers.cleanup();
      const elapsed = performance.now() - t0;

      assert(
        elapsed < 500,
        `cleanup took ${
          elapsed.toFixed(0)
        }ms; expected < 500ms (provider subprocess must be fully reaped)`,
      );
    }),
);

Deno.test("add - rejects desktopFile.icon + iconPath conflict", () => {
  const chef = new TestChef();
  assertThrows(
    () => {
      chef.add({
        name: "conflict-icon",
        download: () => Promise.resolve({ exe: "test" } as App),
        version: () => Promise.resolve("1.0.0"),
        desktopFile: {
          icon: "my-icon",
          iconPath: "/path/to/icon.png",
        },
      });
    },
    Error,
    "use only one icon source",
  );
});

Deno.test("dir.icon - propagates through downloadAndInstallBinary (single exe)", async () =>
  await withTempDir(async (dir: string) => {
    const exeDir = path.join(dir, "extracted");
    Deno.mkdirSync(exeDir);
    Deno.writeTextFileSync(path.join(exeDir, "my-bin"), "binary content");
    Deno.writeTextFileSync(path.join(exeDir, "icon.png"), "fake png");

    const chef = new TestChef();
    chef.add({
      name: "icon-app",
      download: async () => {
        Deno.mkdirSync("./extracted");
        await Deno.copyFile(path.join(exeDir, "my-bin"), "./extracted/my-bin");
        await Deno.copyFile(
          path.join(exeDir, "icon.png"),
          "./extracted/icon.png",
        );
        return {
          dir: { path: "./extracted", exe: "my-bin", icon: "./icon.png" },
        } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();
    await chef.start(["update"]);

    const exeExtension = Deno.build.os === "windows" ? ".exe" : "";
    const primarySymlink = path.join(chef.binPath, "icon-app" + exeExtension);
    assertEquals(Deno.lstatSync(primarySymlink).isSymlink, true);

    // Icon should be in the extracted directory
    const extractedDir = path.join(chef.binPath, "extracted");
    Deno.statSync(path.join(extractedDir, "icon.png"));
  }));

Deno.test("dir.icon - propagates through downloadAndInstallBinary (multi exe)", async () =>
  await withTempDir(async (dir: string) => {
    const exeDir = path.join(dir, "extracted");
    Deno.mkdirSync(exeDir);
    Deno.writeTextFileSync(path.join(exeDir, "bin-a"), "binary a");
    Deno.writeTextFileSync(path.join(exeDir, "bin-b"), "binary b");
    Deno.writeTextFileSync(path.join(exeDir, "icon.png"), "fake png");

    const chef = new TestChef();
    chef.add({
      name: "icon-multi",
      download: async () => {
        Deno.mkdirSync("./extracted");
        await Deno.copyFile(path.join(exeDir, "bin-a"), "./extracted/bin-a");
        await Deno.copyFile(path.join(exeDir, "bin-b"), "./extracted/bin-b");
        await Deno.copyFile(
          path.join(exeDir, "icon.png"),
          "./extracted/icon.png",
        );
        return {
          dir: {
            path: "./extracted",
            exes: ["bin-a", "bin-b"],
            icon: "./icon.png",
          },
        } as App;
      },
      version: () => Promise.resolve("1.0.0"),
    });

    await chef.testInit();
    await chef.start(["update"]);

    // Multi-binary uses {name}-dir for the dest directory
    const multiDir = path.join(chef.binPath, "icon-multi-dir");
    Deno.statSync(path.join(multiDir, "bin-a"));
    Deno.statSync(path.join(multiDir, "bin-b"));
    Deno.statSync(path.join(multiDir, "icon.png"));
  }));

Deno.test("dir.icon - conflicts with desktopFile.icon", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();
    chef.add({
      name: "conflict-dir-icon",
      // deno-lint-ignore require-await
      download: async () => {
        Deno.mkdirSync("./extracted");
        Deno.writeTextFileSync("./extracted/icon.png", "fake");
        return {
          dir: { path: "./extracted", exe: "bin", icon: "./icon.png" },
        } as App;
      },
      version: () => Promise.resolve("1.0.0"),
      desktopFile: { icon: "my-icon" },
    });

    await chef.testInit();
    await assertRejects(
      () => chef.start(["update", "conflict-dir-icon"]),
      Error,
      "use only one icon source",
    );
  }));

Deno.test("dir.icon - conflicts with desktopFile.iconPath", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();
    chef.add({
      name: "conflict-dir-iconpath",
      // deno-lint-ignore require-await
      download: async () => {
        Deno.mkdirSync("./extracted");
        Deno.writeTextFileSync("./extracted/icon.png", "fake");
        return {
          dir: { path: "./extracted", exe: "bin", icon: "./icon.png" },
        } as App;
      },
      version: () => Promise.resolve("1.0.0"),
      desktopFile: { iconPath: "/path/to/icon.png" },
    });

    await chef.testInit();
    await assertRejects(
      () => chef.start(["update", "conflict-dir-iconpath"]),
      Error,
      "use only one icon source",
    );
  }));

Deno.test("desktop id - dir.icon is used when no desktopFile.icon/iconPath set", async () =>
  await withTempDir(async (dir: string) => {
    if (Deno.build.os !== "linux") return;

    const fakeHome = path.join(dir, "fake-home");
    Deno.mkdirSync(path.join(fakeHome, ".local/share/applications"), {
      recursive: true,
    });
    Deno.mkdirSync(
      path.join(fakeHome, ".local/share/icons/hicolor/scalable/apps"),
      { recursive: true },
    );
    Deno.mkdirSync(
      path.join(fakeHome, ".local/share/icons/hicolor/512x512/apps"),
      { recursive: true },
    );
    const originalHome = Deno.env.get("HOME");
    Deno.env.set("HOME", fakeHome);

    try {
      const iconPath = path.join(dir, "test-icon.svg");
      const svgContent =
        `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect fill="red" width="512" height="512"/></svg>`;
      Deno.writeTextFileSync(iconPath, svgContent);

      const desktopId = "dev.test.DirIconApp";
      const internalIconsPath = path.join(dir, "icons");
      const dbPath = path.join(dir, "db.json");

      const recipes: Recipe[] = [{
        name: "diricon-app",
        download: () => Promise.resolve({ exe: "test" } as App),
        version: () => Promise.resolve("1.0.0"),
        desktopFile: {
          name: "Dir Icon App",
          id: desktopId,
        },
      }];

      const db = new ChefDatabase(dbPath, recipes);
      db.setEntry("diricon-app", { version: "1.0.0", desktopId });

      const desktopManager = new DesktopFileManager(
        internalIconsPath,
        "file:///fake/chef.ts",
        recipes,
        "io.github.sigmasd.chef.test",
        "test",
        db,
      );

      // Pass dir.icon via options.icon (resolved absolute path)
      await desktopManager.create("diricon-app", {
        icon: `file://${iconPath}`,
      });

      // Verify icon was installed to system location
      const systemIconPath = path.join(
        fakeHome,
        `.local/share/icons/hicolor/scalable/apps/${desktopId}.svg`,
      );
      Deno.statSync(systemIconPath);

      // Verify desktop file uses iconId (bare icon-theme name)
      const desktopPath = path.join(
        fakeHome,
        `.local/share/applications/${desktopId}.desktop`,
      );
      const desktopContent = Deno.readTextFileSync(desktopPath);
      assert(
        desktopContent.includes(`Icon=${desktopId}`),
        `Desktop file should contain Icon=${desktopId}, got:\n${desktopContent}`,
      );

      desktopManager.remove("diricon-app", { silent: true });
    } finally {
      if (originalHome !== undefined) {
        Deno.env.set("HOME", originalHome);
      } else {
        Deno.env.delete("HOME");
      }
    }
  }));

Deno.test("checkUpdate - uses _latestVersion when available (cached)", async () =>
  await withTempDir(async () => {
    let versionCallCount = 0;

    const chef = new TestChef();
    chef.add({
      name: "cached-app",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => {
        versionCallCount++;
        return Promise.resolve("2.0.0");
      },
    });

    await chef.testInit();
    assertEquals(versionCallCount, 0);

    // Simulate what refreshRecipes does: set _latestVersion
    const recipe = chef.recipes.find((r) => r.name === "cached-app")!;
    recipe._latestVersion = "2.0.0";

    // First checkUpdate call — should use _latestVersion, not call version()
    const info1 = await chef.checkUpdate("cached-app");
    assertEquals(info1.latestVersion, "2.0.0");
    assertEquals(
      versionCallCount,
      0,
      "should not call recipe.version() when _latestVersion is set",
    );

    // Second checkUpdate — also uses cache
    const info2 = await chef.checkUpdate("cached-app");
    assertEquals(info2.latestVersion, "2.0.0");
    assertEquals(versionCallCount, 0, "should still not call recipe.version()");
  }));

Deno.test("refreshRecipes - picks up a newer latest version on later refreshes", async () =>
  await withTempDir(async () => {
    let latest = "1.0.0";

    const chef = new TestChef();
    chef.add({
      name: "moving-app",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => Promise.resolve(latest),
    });

    await chef.testInit();
    const recipe = chef.recipes.find((r) => r.name === "moving-app")!;

    await chef.refreshRecipes();
    assertEquals(recipe._latestVersion, "1.0.0");

    // A new release appears while Chef keeps running
    latest = "2.0.0";
    await chef.refreshRecipes();
    assertEquals(recipe._latestVersion, "2.0.0");
  }));

Deno.test("checkUpdate - falls back to recipe.version() when _latestVersion is unset", async () =>
  await withTempDir(async () => {
    let versionCallCount = 0;

    const chef = new TestChef();
    chef.add({
      name: "uncached-app",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => {
        versionCallCount++;
        return Promise.resolve("3.0.0");
      },
    });

    await chef.testInit();

    // _latestVersion is NOT set — should call recipe.version()
    const info = await chef.checkUpdate("uncached-app");
    assertEquals(info.latestVersion, "3.0.0");
    assertEquals(
      versionCallCount,
      1,
      "should call recipe.version() when _latestVersion is missing",
    );
  }));

Deno.test("checkUpdate - consistent with BinaryUpdater.update version target", async () =>
  await withTempDir(async (dir: string) => {
    const versionFile = path.join(dir, "current-version");
    Deno.writeTextFileSync(versionFile, "1.0.0");

    // Build a tiny executable so the download + install passes
    const exePath = path.join(dir, `exe-1.0.0.js`);
    Deno.writeTextFileSync(
      exePath,
      `Deno.writeTextFileSync("./ran", "ran")`,
    );
    await new Deno.Command("deno", {
      args: ["compile", "--no-check", "--allow-write=.", exePath],
    }).spawn().status;
    const exe = Deno.build.os === "windows"
      ? exePath.replace(".js", ".exe")
      : exePath.replace(".js", "");

    const chef = new TestChef();
    chef.add({
      name: "consistency-app",
      download: async () => {
        await Deno.copyFile(exe, "./exe");
        return { exe: "./exe" };
      },
      version: () => Deno.readTextFile(versionFile),
    });

    await chef.testInit();

    // Latest version is "2.0.0" — refreshRecipes re-fetches it on every
    // refresh, so recipe.version() and the cache must agree
    Deno.writeTextFileSync(versionFile, "2.0.0");
    const recipe = chef.recipes.find((r) => r.name === "consistency-app")!;
    recipe._latestVersion = "2.0.0";

    // checkUpdate sees "2.0.0" from cache
    const info = await chef.checkUpdate("consistency-app");
    assertEquals(
      info.latestVersion,
      "2.0.0",
      "checkUpdate should use cached _latestVersion",
    );

    // Install version 1.0.0 via the DB to mark it installed
    chef.database.setEntry("consistency-app", { version: "1.0.0" });

    // BinaryUpdater.update() also uses _latestVersion → target is "2.0.0"
    // (This matches what checkUpdate showed)
    await chef.start(["update", "consistency-app"]);

    // After update, DB should have version 2.0.0
    assertEquals(
      chef.database.getVersion("consistency-app"),
      "2.0.0",
      "BinaryUpdater.update should target the same version as checkUpdate showed",
    );
  }));

Deno.test("checkUpdate - versionCommand takes priority over database, latest uses _latestVersion", async () =>
  await withTempDir(async () => {
    const chef = new TestChef();

    chef.add({
      name: "priority-app",
      download: () => Promise.resolve({ exe: "test" } as App),
      version: () => Promise.resolve("4.0.0"),
      versionCommand: () => Promise.resolve("2.0.0"),
    });

    await chef.testInit();

    // Simulate refreshRecipes setting _latestVersion
    const recipe = chef.recipes.find((r) => r.name === "priority-app")!;
    recipe._latestVersion = "4.0.0";

    // Run refreshRecipes to populate _currentVersion via versionCommand
    await chef.refreshRecipes();
    assertEquals(recipe._currentVersion, "2.0.0");

    // checkUpdate should use _currentVersion (from versionCommand) and _latestVersion (cached)
    const info = await chef.checkUpdate("priority-app");
    assertEquals(
      info.currentVersion,
      "2.0.0",
      "currentVersion from versionCommand takes priority",
    );
    assertEquals(
      info.latestVersion,
      "4.0.0",
      "latestVersion from _latestVersion cache",
    );
    assertEquals(info.needsUpdate, true, "2.0.0 !== 4.0.0 → needs update");
  }));
