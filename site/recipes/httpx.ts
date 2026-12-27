import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "projectdiscovery/httpx";

export default defineRecipe({
  name: "httpx",
  description: "Fast and multi-purpose HTTP toolkit",
  ...github.project(repo),
  bin: ["httpx"],
  platforms: ["linux-x64", "linux-arm64", "macos-x64", "macos-arm64", "windows-x64"],
  build: async ({ version, platform, out }) => {
    const number = version.replace("v", "");
    const file = pick(platform, {
      "linux-x64": `httpx_${number}_linux_amd64.zip`,
      "linux-arm64": `httpx_${number}_linux_arm64.zip`,
      "macos-x64": `httpx_${number}_macOS_amd64.zip`,
      "macos-arm64": `httpx_${number}_macOS_arm64.zip`,
      "windows-x64": `httpx_${number}_windows_amd64.zip`,
    });
    await fetchAndExtract(github.asset(repo, version, file), out);
  },
});
