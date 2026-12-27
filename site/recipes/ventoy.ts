import { join } from "node:path";
import { defineRecipe, download, fetchAndExtract, github } from "chef";

const repo = "ventoy/Ventoy";

export default defineRecipe({
  name: "ventoy",
  description: "Makes a USB drive that starts the ISO files copied to it",
  ...github.project(repo),
  bin: { ventoy: process.arch === "arm64" ? "VentoyGUI.aarch64" : "VentoyGUI.x86_64" },
  // its log goes to ~/.cache. And with arguments Chef starts it by its real path: it doesn't work through a link
  args: ["--xdg"],
  platforms: ["linux-x64", "linux-arm64"],
  build: async ({ version, out }) => {
    await fetchAndExtract(github.asset(repo, version, `ventoy-${version.replace("v", "")}-linux.tar.gz`), out, {
      strip: 1,
    });
    await download(`https://raw.githubusercontent.com/${repo}/v1.1.19/ICON/logo_256.png`, join(out, "ventoy.png"));
  },
  desktop: {
    name: "Ventoy",
    comment: "Make a bootable USB drive",
    categories: ["System"],
    icon: "ventoy.png",
  },
});
