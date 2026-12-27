import { chmodSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe, download, github, pick } from "chef";

const repo = "cjpais/Handy";

export default defineRecipe({
  name: "handy",
  description: "Speech to text that runs on your computer",
  ...github.project(repo),
  bin: ["handy"],
  platforms: ["linux-x64", "linux-arm64"],
  build: async ({ version, platform, out }) => {
    const cpu = pick(platform, { "linux-x64": "amd64", "linux-arm64": "aarch64" });
    const file = `Handy_${version.replace("v", "")}_${cpu}.AppImage`;
    await download(github.asset(repo, version, file), join(out, "handy"));
    chmodSync(join(out, "handy"), 0o755);
    await download(
      `https://raw.githubusercontent.com/${repo}/${version}/src-tauri/icons/icon.png`,
      join(out, "handy.png"),
    );
  },
  desktop: { name: "Handy", comment: "Speech to text", categories: ["Utility"], icon: "handy.png" },
});
