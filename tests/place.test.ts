import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { cleanEnv, commandArgs, installCommand } from "../src/place.ts";
import type { Paths } from "../src/paths.ts";

test("cleanEnv: what the AppImage's start script added is gone, the rest stays", () => {
  const env: NodeJS.ProcessEnv = {
    APPDIR: "/m/x",
    APPIMAGE: "/a/Chef.AppImage",
    PATH: "/m/x:/m/x/usr/sbin:/usr/bin:/m/xy",
    LD_LIBRARY_PATH: "/m/x/usr/lib",
  };
  cleanEnv(env);
  expect(env).toEqual({ APPIMAGE: "/a/Chef.AppImage", PATH: "/usr/bin:/m/xy" });
  const other = { APPDIR: "/m/x", PATH: "/m/x" };
  cleanEnv(other);
  expect(other.PATH).toBe("/m/x");
});

test("commandArgs: only the launcher's own last argument is taken off", () => {
  expect(commandArgs(["e", "cli", "list", "--no-sandbox"], { CHEF_ON_APPIMAGE: "1" })).toEqual(["list"]);
  expect(commandArgs(["e", "cli", "run", "a", "--no-sandbox"], {})).toEqual(["run", "a", "--no-sandbox"]);
});

test.skipIf(process.platform === "win32")("installCommand: without Node, the AppImage gets its option last", () => {
  const home = mkdtempSync(join(tmpdir(), "chef-place-"));
  try {
    const app = join(home, "it's Chef.AppImage");
    writeFileSync(
      app,
      '#!/bin/sh\necho "$ELECTRON_RUN_AS_NODE|$CHEF_ON_APPIMAGE"\nfor a in "$@"; do echo "$a"; done\n',
    );
    chmodSync(app, 0o755);
    mkdirSync(join(home, "bin"));
    const where = { data: join(home, "data"), apps: join(home, "apps"), bin: join(home, "bin") } as Paths;
    expect(installCommand(where, app)).toBe(true);
    expect(readFileSync(join(home, "bin", "chef"), "utf8")).toContain("chef-launcher chef");
    const { stdout } = spawnSync("/bin/sh", [join(home, "bin", "chef"), "run", "a b"], { env: { PATH: "/nowhere" } });
    expect(String(stdout).trim().split("\n")).toEqual([
      "1|1",
      join(home, "data", "command", "cli.mjs"),
      "run",
      "a b",
      "--no-sandbox",
    ]);
  } finally {
    rmSync(home, { recursive: true });
  }
});
