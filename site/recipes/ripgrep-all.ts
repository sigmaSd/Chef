import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "phiresky/ripgrep-all";

export default defineRecipe({
  name: "ripgrep-all",
  description: "Search pdfs, ebooks, office documents, and more using ripgrep",
  ...github.project(repo),
  bin: ["rga", "rga-fzf", "rga-fzf-open", "rga-preproc"],
  platforms: ["linux-x64", "linux-arm64", "macos-x64", "macos-arm64"],
  build: async ({ version, platform, out }) => {
    const file = pick(platform, {
      "linux-x64": `ripgrep_all-${version}-x86_64-unknown-linux-musl.tar.gz`,
      "linux-arm64": `ripgrep_all-${version}-aarch64-unknown-linux-gnu.tar.gz`,
      "macos-x64": `ripgrep_all-${version}-x86_64-apple-darwin.tar.gz`,
      "macos-arm64": `ripgrep_all-${version}-aarch64-apple-darwin.tar.gz`,
    });
    await fetchAndExtract(github.asset(repo, version, file), out, { strip: 1 });
  },
});
