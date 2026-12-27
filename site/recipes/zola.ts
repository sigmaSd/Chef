import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "getzola/zola";

export default defineRecipe({
  name: "zola",
  description: "A fast static site generator in a single binary with everything built-in",
  ...github.project(repo),
  bin: ["zola"],
  platforms: ["linux-x64", "linux-arm64", "macos-x64", "macos-arm64", "windows-x64"],
  build: async ({ version, platform, out }) => {
    const file = pick(platform, {
      "linux-x64": `zola-${version}-x86_64-unknown-linux-musl.tar.gz`,
      "linux-arm64": `zola-${version}-aarch64-unknown-linux-gnu.tar.gz`,
      "macos-x64": `zola-${version}-x86_64-apple-darwin.tar.gz`,
      "macos-arm64": `zola-${version}-aarch64-apple-darwin.tar.gz`,
      "windows-x64": `zola-${version}-x86_64-pc-windows-msvc.zip`,
    });
    await fetchAndExtract(github.asset(repo, version, file), out);
  },
});
