import { join } from "node:path";
import { defineRecipe, download, fetchAndExtract, github, pick } from "chef";

const repo = "Genymobile/scrcpy";

export default defineRecipe({
  name: "scrcpy",
  description: "Display and control Android devices",
  ...github.project(repo),
  bin: ["scrcpy"],
  platforms: ["linux-x64", "macos-x64", "macos-arm64", "windows-x64", "windows-arm64"],
  build: async ({ version, platform, out }) => {
    const file = pick(platform, {
      "linux-x64": `scrcpy-linux-x86_64-${version}.tar.gz`,
      "macos-x64": `scrcpy-macos-x86_64-${version}.tar.gz`,
      "macos-arm64": `scrcpy-macos-aarch64-${version}.tar.gz`,
      "windows-x64": `scrcpy-win64-${version}.zip`,
      "windows-arm64": `scrcpy-winarm64-${version}.zip`,
    });
    await fetchAndExtract(github.asset(repo, version, file), out, { strip: 1 });
    // a commit, not a branch: the output must be the same tomorrow
    await download(`https://raw.githubusercontent.com/${repo}/v3.3.4/app/data/icon.svg`, join(out, "scrcpy.svg"));
  },
  desktop: {
    name: "scrcpy",
    comment: "Display and control Android devices",
    categories: ["Utility"],
    icon: "scrcpy.svg",
  },
});
