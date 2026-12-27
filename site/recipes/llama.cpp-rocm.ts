import { defineRecipe, fetchAndExtract, github } from "chef";

const repo = "ggml-org/llama.cpp";

// The ROCm version is part of the archive's name (ubuntu-rocm-10.0-x64), and not every build has one
const ROCM = /^llama-b\d+-bin-ubuntu-rocm-[\d.]+-x64\.tar\.gz$/;

// The project stopped making them for Linux after this one (December 2026); newer ones are taken if it starts again
const LAST = "b13468";

const hasOne = async (build: string) => (await github.assets(repo, build)).some((name) => ROCM.test(name));

async function newest(): Promise<string> {
  const builds = (await github.releases(repo)).filter((tag) => /^b\d+$/.test(tag));
  for (const build of builds.slice(0, 3)) if (await hasOne(build)) return build;
  return LAST;
}

const commands = ["llama-server", "llama-cli", "llama-bench", "llama-fit-params"];

// For AMD cards: much faster than Vulkan for a model bigger than the card. It uses the system's ROCm
// (Fedora: rocm-hip hipblas rocblas rocsolver). Its commands are llama.cpp-rocm-<name>, beside llama.cpp's own.
export default defineRecipe({
  name: "llama.cpp-rocm",
  description: "Runs language models on AMD cards, through the system's ROCm",
  ...github.project(repo),
  bin: Object.fromEntries(commands.map((name) => [`llama.cpp-rocm-${name}`, name])),
  platforms: ["linux-x64"],
  version: newest,
  versions: async ({ page }) => (page === 1 ? [...new Set([await newest(), LAST])] : []),
  build: async ({ version, out }) => {
    const file = (await github.assets(repo, version)).find((name) => ROCM.test(name));
    if (!file) throw new Error(`${version} has no ROCm build for Linux`);
    await fetchAndExtract(github.asset(repo, version, file), out, { strip: 1 });
  },
});
