import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "fencesandbox/fence";

export default defineRecipe({
  name: "fence",
  description: "Sandbox for running untrusted code with configurable filesystem/network restrictions",
  ...github.project(repo),
  bin: ["fence"],
  platforms: ["linux-x64", "linux-arm64", "macos-x64", "macos-arm64"],
  build: async ({ version, platform, out }) => {
    const number = version.replace("v", "");
    const file = pick(platform, {
      "linux-x64": `fence_${number}_Linux_x86_64.tar.gz`,
      "linux-arm64": `fence_${number}_Linux_arm64.tar.gz`,
      "macos-x64": `fence_${number}_Darwin_x86_64.tar.gz`,
      "macos-arm64": `fence_${number}_Darwin_arm64.tar.gz`,
    });
    await fetchAndExtract(github.asset(repo, version, file), out);
  },
});
