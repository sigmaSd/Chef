import { renameSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe, download, fetchAndExtract, github, pick } from "chef";

const repo = "godotengine/godot";
const program = { linux: "godot", win32: "godot.exe", darwin: "Godot_mono.app/Contents/MacOS/Godot" }[
  process.platform as string
];

export default defineRecipe({
  name: "godot",
  description: "Game engine, the version with C# (which needs the .NET SDK)",
  ...github.project(repo),
  bin: { godot: program ?? "godot" },
  // the files of version 3 have other names
  versions: async (options) => (await github.releases(repo, options)).filter((tag) => !tag.startsWith("3.")),
  build: async ({ version, platform, out }) => {
    const [file, inside] = pick(platform, {
      "linux-x64": ["linux_x86_64", "linux.x86_64"],
      "linux-arm64": ["linux_arm64", "linux.arm64"],
      "macos-x64": ["macos.x86_64"],
      "macos-arm64": ["macos.arm64"],
      "windows-x64": ["win64", "win64.exe"],
      "windows-arm64": ["windows_arm64", "windows_arm64.exe"],
    });
    const name = `Godot_v${version}_mono_`;
    await fetchAndExtract(github.asset(repo, version, `${name}${file}.zip`), out, { strip: inside ? 1 : 0 });
    if (inside) renameSync(join(out, name + inside), join(out, program!));
    await download(`https://raw.githubusercontent.com/${repo}/4.8-stable/misc/logo/icon.svg`, join(out, "godot.svg"));
  },
  desktop: {
    id: "org.godotengine.Godot",
    name: "Godot",
    comment: "Game engine",
    categories: ["Development", "IDE"],
    icon: "godot.svg",
  },
});
