import { currentPlatform, defineRecipe, fetchAndExtract, github, type Platform, pick } from "chef";

const repo = "ggml-org/llama.cpp";

// Builds are tagged bNNNN, while GitHub's "latest" release can be another tag, without programs
const versions = async (options?: { page: number }) =>
  (await github.releases(repo, options)).filter((tag) => /^b\d+$/.test(tag));

const fileOf = (version: string, platform: Platform) => {
  const system = pick(platform, {
    "linux-x64": "ubuntu-vulkan-x64",
    "linux-arm64": "ubuntu-vulkan-arm64",
    "macos-arm64": "macos-arm64",
  });
  return `llama-${version}-bin-${system}.tar.gz`;
};

// A build is released before its files are there, which takes some 15 minutes, and a few never get them
async function newest(): Promise<string | undefined> {
  const platform = currentPlatform();
  for (const build of (await versions()).slice(0, 10))
    if ((await github.assets(repo, build)).includes(fileOf(build, platform))) return build;
  throw new Error(`None of the last builds has a file for ${platform}`);
}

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
  version: newest,
  versions,
  build: async ({ version, platform, out }) => {
    await fetchAndExtract(github.asset(repo, version, fileOf(version, platform)), out, { strip: 1 });
  },
});
