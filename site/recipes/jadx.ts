import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe, fetchAndExtract, github } from "chef";

const repo = "skylot/jadx";

const javaOptions =
  "-XX:+IgnoreUnrecognizedVMOptions -Xms256M -XX:MaxRAMPercentage=70.0 -Djdk.util.zip.disableZip64ExtraFieldValidation=true --enable-native-access=ALL-UNNAMED";

// It needs Java. Its own scripts don't follow the link to them, so these take their place.
export default defineRecipe({
  name: "jadx",
  description: "Dex to Java decompiler for Android APKs",
  ...github.project(repo),
  bin: ["jadx", "jadx-gui"],
  platforms: ["linux-x64", "linux-arm64"],
  build: async ({ version, out }) => {
    const number = version.replace("v", "");
    await fetchAndExtract(github.asset(repo, version, `jadx-${number}.zip`), out);
    for (const [name, main] of [
      ["jadx", "jadx.cli.JadxCLI"],
      ["jadx-gui", "jadx.gui.JadxGUI"],
    ] as const) {
      const lines = [
        "#!/bin/sh",
        'DIR="$(dirname "$(readlink -f "$0")")"',
        `exec java ${javaOptions} -cp "$DIR/lib/jadx-${number}-all.jar" ${main} "$@"`,
        "",
      ];
      writeFileSync(join(out, name), lines.join("\n"));
      chmodSync(join(out, name), 0o755);
    }
  },
});
