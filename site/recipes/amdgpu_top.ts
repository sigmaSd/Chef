import { chmodSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe, download, github, pick } from "chef";

const repo = "Umio-Yasuno/amdgpu_top";
// a commit, not a branch: the output must be the same tomorrow
const icons =
  "https://raw.githubusercontent.com/PapirusDevelopmentTeam/papirus-icon-theme/6d74cbd69a7d689026b9a4fbcb3e660ab28c1bff";

export default defineRecipe({
  name: "amdgpu_top",
  description: "Tool to display AMD GPU usage",
  ...github.project(repo),
  bin: ["amdgpu_top"],
  platforms: ["linux-x64", "linux-arm64"],
  build: async ({ version, platform, out }) => {
    const cpu = pick(platform, { "linux-x64": "x86_64", "linux-arm64": "aarch64" });
    await download(github.asset(repo, version, `amdgpu_top-${cpu}.AppImage`), join(out, "amdgpu_top"));
    chmodSync(join(out, "amdgpu_top"), 0o755);
    await download(`${icons}/Papirus/64x64/apps/radeon-profile.svg`, join(out, "amdgpu_top.svg"));
  },
  desktop: {
    name: "AMDGPU TOP",
    comment: "AMDGPU monitoring tool",
    categories: ["System", "Monitor"],
    icon: "amdgpu_top.svg",
    args: ["--gui"],
  },
});
