import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "ggml-org/llama.cpp";

// Builds are tagged bNNNN, while GitHub's "latest" release can be another tag, without programs
const versions = async (options?: { page: number }) =>
  (await github.releases(repo, options)).filter((tag) => /^b\d+$/.test(tag));

export default defineRecipe({
  name: "llama.cpp",
  description: "Runs language models on your computer (Vulkan, and Metal on macOS)",
  ...github.project(repo),
  bin: [
    "llama-cli",
    "llama-server",
    "llama-bench",
    "llama-perplexity",
    "llama-tokenize",
    "llama-imatrix",
    "llama-quantize",
    "llama-completion",
  ],
  platforms: ["linux-x64", "linux-arm64", "macos-arm64"],
  version: async () => (await versions())[0],
  versions,
  build: async ({ version, platform, out }) => {
    const system = pick(platform, {
      "linux-x64": "ubuntu-vulkan-x64",
      "linux-arm64": "ubuntu-vulkan-arm64",
      "macos-arm64": "macos-arm64",
    });
    await fetchAndExtract(github.asset(repo, version, `llama-${version}-bin-${system}.tar.gz`), out, { strip: 1 });
  },
});
