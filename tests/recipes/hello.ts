// An honest recipe, without the network: one program and a folder, made with the system's own tools.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe } from "chef";

export default defineRecipe({
  name: "hello",
  description: "Says hello",
  bin: { hello: process.platform === "win32" ? "hello.cmd" : "hello" },
  version: () => "1.0.0",
  versions: () => ["1.0.0", "0.9.0"],
  build: ({ version, platform, out }) => {
    console.log(`building ${version}`);
    const file = join(out, platform.startsWith("windows") ? "hello.cmd" : "hello");
    writeFileSync(
      file,
      platform.startsWith("windows") ? `@echo hello ${version}\r\n` : `#!/bin/sh\necho hello ${version}\n`,
    );
    chmodSync(file, 0o755);
    mkdirSync(join(out, "share"));
    writeFileSync(join(out, "share", "readme.txt"), "hi\n");
  },
});
