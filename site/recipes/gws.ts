import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "googleworkspace/cli";

export default defineRecipe({
  name: "gws",
  description: "CLI for Google Workspace (Gmail, Drive, Calendar, etc.)",
  ...github.project(repo),
  bin: ["gws"],
  platforms: ["linux-x64", "linux-arm64", "macos-x64", "macos-arm64", "windows-x64"],
  build: async ({ version, platform, out }) => {
    const file = pick(platform, {
      "linux-x64": "google-workspace-cli-x86_64-unknown-linux-gnu.tar.gz",
      "linux-arm64": "google-workspace-cli-aarch64-unknown-linux-gnu.tar.gz",
      "macos-x64": "google-workspace-cli-x86_64-apple-darwin.tar.gz",
      "macos-arm64": "google-workspace-cli-aarch64-apple-darwin.tar.gz",
      "windows-x64": "google-workspace-cli-x86_64-pc-windows-msvc.zip",
    });
    await fetchAndExtract(github.asset(repo, version, file), out);
  },
});
