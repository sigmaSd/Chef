import { defineRecipe, fetchAndExtract, github } from "chef";

const repo = "ggml-org/llama.cpp";

// The ROCm version is part of the archive's name (ubuntu-rocm-10.0-x64), and not every build has one
const ROCM = /^llama-b\d+-bin-ubuntu-rocm-[\d.]+-x64\.tar\.gz$/;

// The project stopped making them for Linux after this one (December 2026); newer ones are taken if it starts again
const LAST = "b13468";

async function builds(page = 1): Promise<string[]> {
  const response = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=30&page=${page}`);
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const releases = (await response.json()) as { tag_name: string; assets: { name: string }[] }[];
  return releases.filter((r) => r.assets.some((a) => ROCM.test(a.name))).map((r) => r.tag_name);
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
  version: async () => (await builds())[0] ?? LAST,
  versions: async ({ page }) => [...(await builds(page)), ...(page === 1 ? [LAST] : [])],
  build: async ({ version, out }) => {
    const file = (await github.assets(repo, version)).find((name) => ROCM.test(name));
    if (!file) throw new Error(`${version} has no ROCm build for Linux`);
    await fetchAndExtract(github.asset(repo, version, file), out, { strip: 1 });
  },
});
