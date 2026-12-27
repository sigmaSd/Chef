import { join } from "node:path";
import { defineRecipe, download, fetchAndExtract } from "chef";

const apt = "https://downloads.claude.ai/claude-desktop/apt/stable";
const cpu = process.arch === "arm64" ? "arm64" : "amd64";

async function versions(): Promise<string[]> {
  const response = await fetch(`${apt}/dists/stable/main/binary-${cpu}/Packages`);
  if (!response.ok) throw new Error(`The packages' list answered ${response.status}`);
  return [...(await response.text()).matchAll(/^Version: (.+)$/gm)].map((m) => m[1]!).reverse();
}

export default defineRecipe({
  name: "claude-desktop",
  description: "Desktop application for Claude.ai",
  homepage: "https://claude.ai/download",
  bin: { "claude-desktop": "usr/lib/claude-desktop/claude-desktop" },
  platforms: ["linux-x64", "linux-arm64"],
  version: async () => (await versions())[0],
  versions: async ({ page }) => (page === 1 ? await versions() : []),
  build: async ({ version, out }) => {
    await fetchAndExtract(`${apt}/pool/main/c/claude-desktop/claude-desktop_${version}_${cpu}.deb`, out);
    await download(
      "https://upload.wikimedia.org/wikipedia/commons/b/b0/Claude_AI_symbol.svg",
      join(out, "claude-desktop.svg"),
    );
  },
  desktop: {
    name: "Claude",
    id: "com.anthropic.Claude",
    comment: "Desktop application for Claude.ai",
    categories: ["Network"],
    icon: "claude-desktop.svg",
  },
});
