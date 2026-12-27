import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "zellij-org/zellij";

export default defineRecipe({
  name: "zellij",
  description: "A terminal workspace / multiplexer",
  ...github.project(repo),
  bin: ["zellij"],
  platforms: ["linux-x64", "linux-arm64", "macos-x64", "macos-arm64", "windows-x64"],
  build: async ({ version, platform, out }) => {
    const file = pick(platform, {
      "linux-x64": "zellij-x86_64-unknown-linux-musl.tar.gz",
      "linux-arm64": "zellij-aarch64-unknown-linux-musl.tar.gz",
      "macos-x64": "zellij-x86_64-apple-darwin.tar.gz",
      "macos-arm64": "zellij-aarch64-apple-darwin.tar.gz",
      "windows-x64": "zellij-x86_64-pc-windows-msvc.zip",
    });
    await fetchAndExtract(github.asset(repo, version, file), out);
  },
});
