import { chmodSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe, download, github } from "chef";

const repo = "zerx-lab/zap-warp";

// The project is archived: its last release is from July 2026
export default defineRecipe({
  name: "zap",
  description: "A terminal with AI agents built in, made from Warp",
  ...github.project(repo),
  bin: ["zap"],
  platforms: ["linux-x64"],
  build: async ({ version, out }) => {
    await download(github.asset(repo, version, "Zap-x86_64.AppImage"), join(out, "zap"));
    chmodSync(join(out, "zap"), 0o755);
    await download(
      `https://raw.githubusercontent.com/${repo}/${version}/app/channels/oss/icon/padded/512x512.png`,
      join(out, "zap.png"),
    );
  },
  desktop: {
    id: "dev.zap.Zap",
    name: "Zap",
    comment: "Terminal emulator",
    categories: ["System", "TerminalEmulator"],
    icon: "zap.png",
  },
});
