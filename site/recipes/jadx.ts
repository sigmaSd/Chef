import { join } from "node:path";
import { defineRecipe, download, fetchAndExtract, github } from "chef";

const repo = "skylot/jadx";
const script = (name: string) => `bin/${name}${process.platform === "win32" ? ".bat" : ""}`;

export default defineRecipe({
  name: "jadx",
  description: "Dex to Java decompiler for Android APKs (needs Java 11 or later)",
  ...github.project(repo),
  bin: { jadx: script("jadx"), "jadx-gui": script("jadx-gui") },
  build: async ({ version, out }) => {
    await fetchAndExtract(github.asset(repo, version, `jadx-${version.replace("v", "")}.zip`), out);
    await download(
      `https://raw.githubusercontent.com/${repo}/v1.5.7/jadx-gui/src/main/resources/logos/jadx-logo.svg`,
      join(out, "jadx.svg"),
    );
  },
  desktop: {
    id: "jadx-gui-JadxGUI",
    name: "JADX",
    comment: "Dex to Java decompiler",
    categories: ["Development", "Java"],
    icon: "jadx.svg",
    bin: "jadx-gui",
  },
});
