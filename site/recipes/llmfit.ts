import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "AlexsJones/llmfit";

export default defineRecipe({
  name: "llmfit",
  description: "Find the best LLM for your hardware",
  ...github.project(repo),
  bin: ["llmfit"],
  platforms: ["linux-x64", "linux-arm64", "macos-x64", "macos-arm64", "windows-x64", "windows-arm64"],
  build: async ({ version, platform, out }) => {
    const file = pick(platform, {
      "linux-x64": `llmfit-${version}-x86_64-unknown-linux-gnu.tar.gz`,
      "linux-arm64": `llmfit-${version}-aarch64-unknown-linux-gnu.tar.gz`,
      "macos-x64": `llmfit-${version}-x86_64-apple-darwin.tar.gz`,
      "macos-arm64": `llmfit-${version}-aarch64-apple-darwin.tar.gz`,
      "windows-x64": `llmfit-${version}-x86_64-pc-windows-msvc.zip`,
      "windows-arm64": `llmfit-${version}-aarch64-pc-windows-msvc.zip`,
    });
    await fetchAndExtract(github.asset(repo, version, file), out, { strip: 1 });
  },
});
