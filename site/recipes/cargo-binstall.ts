import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "cargo-bins/cargo-binstall";

export default defineRecipe({
  name: "cargo-binstall",
  description: "Binary installation for Rust/Cargo projects",
  ...github.project(repo),
  bin: ["cargo-binstall"],
  platforms: ["linux-x64", "linux-arm64", "macos-x64", "macos-arm64", "windows-x64", "windows-arm64"],
  build: async ({ version, platform, out }) => {
    const file = pick(platform, {
      "linux-x64": "cargo-binstall-x86_64-unknown-linux-gnu.tgz",
      "linux-arm64": "cargo-binstall-aarch64-unknown-linux-gnu.tgz",
      "macos-x64": "cargo-binstall-x86_64-apple-darwin.zip",
      "macos-arm64": "cargo-binstall-aarch64-apple-darwin.zip",
      "windows-x64": "cargo-binstall-x86_64-pc-windows-msvc.zip",
      "windows-arm64": "cargo-binstall-aarch64-pc-windows-msvc.zip",
    });
    await fetchAndExtract(github.asset(repo, version, file), out);
  },
});
