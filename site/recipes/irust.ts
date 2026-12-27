import { chmodSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe, download, github, pick } from "chef";

const repo = "sigmaSd/IRust";

export default defineRecipe({
  name: "irust",
  description: "Cross platform Rust REPL",
  ...github.project(repo),
  bin: ["irust"],
  platforms: ["linux-x64", "macos-x64", "macos-arm64", "windows-x64"],
  build: async ({ version, platform, out }) => {
    const file = pick(platform, {
      "linux-x64": "irust-x86_64-unknown-linux-gnu",
      "macos-x64": "irust-x86_64-apple-darwin",
      "macos-arm64": "irust-aarch64-apple-darwin",
      "windows-x64": "irust-x86_64-pc-windows-msvc.exe",
    });
    const program = join(out, platform.startsWith("windows") ? "irust.exe" : "irust");
    await download(github.asset(repo, version, file), program);
    chmodSync(program, 0o755);
    await download(
      `https://raw.githubusercontent.com/${repo}/cff9d6e91dcf015e22ca256bb4b4bc0dfdd858eb/distro/io.github.sigmasd.IRust.svg`,
      join(out, "irust.svg"),
    );
  },
  desktop: { name: "IRust", comment: "Rust REPL", categories: ["Development"], icon: "irust.svg", terminal: true },
});
