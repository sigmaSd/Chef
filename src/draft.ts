// A first recipe for a GitHub project, written from the files of its last release: which one is for which system is told
// by their names, and what is inside by unpacking the one for this computer (engine.ts draft).

import { isRecipeName } from "./check.ts";
import { type Manifest, programsOf } from "./output.ts";
import type { Platform } from "./recipe.ts";
import { github } from "./sources.ts";

export type Draft = { name: string; text: string; note?: string };

export type Project = {
  name: string;
  repo: string;
  description: string;
  version: string;
  /** The release's file for each system. */
  files: Partial<Record<Platform, string>>;
};

const ARCHIVE = /\.(zip|tar|tgz|txz|tzst|tar\.(gz|xz|zst))$/i;
const NOT_PROGRAMS =
  /\.(sha\d*(sum)?|sig|asc|minisig|pem|crt|cert|json|jsonl|txt|md|sbom|spdx|yml|yaml|rpm|apk|msi|msixbundle|dmg|pkg|flatpak|snap|whl|jar|blockmap|zsync|pdb|dsym|debug)$|sha\d+|checksum|(^|[-_.])(src|source|vendor|debug|dbgsym|symbols)([-_.]|$)|completions?|manpages?/i;

const OS = {
  linux: /linux|\.appimage$|\.deb$/i,
  macos: /darwin|macos|apple|osx|(^|[-_.])mac([-_.]|$)/i,
  windows: /windows|(^|[-_.])win(32|64|[-_.]|$)|\.exe$|pc-windows/i,
};
const CPU = {
  x64: /x86[-_]?64|amd64|(^|[-_.])x64|64[-_]?bit|linux64|win64/i,
  arm64: /aarch64|arm64|armv8/i,
};
/** `yq_linux_amd64`: a program named after its system. */
const SYSTEM_IN_NAME = /[-_.](linux|darwin|macos|apple|windows|win(32|64)?|x86_64|amd64|x64|aarch64|arm64)([-_.]|$)/i;
const OTHER_CPU =
  /i[36]86|(^|[-_.])(x86|386|32[-_]?bit|x32|armv?[67]\w*|arm|armhf|riscv\w*|ppc\w*|powerpc\w*|s390x|mips\w*|loong\w*)([-_.]|$)/i;

/** How good a file is for a platform; 0 for not at all. */
function score(file: string, platform: Platform): number {
  const [os, cpu] = platform.split("-") as [keyof typeof OS, keyof typeof CPU];
  if (NOT_PROGRAMS.test(file)) return 0;
  // "darwin" holds "win", and some names say two systems: the file's own system comes first
  const system = (["macos", "linux", "windows"] as const).find((s) => OS[s].test(file));
  if (system !== os) return 0;
  const other = cpu === "x64" ? "arm64" : "x64";
  const universal = os === "macos" && /universal|(^|[-_.])all([-_.]|$)/i.test(file);
  if (!CPU[cpu].test(file) && !universal) {
    if (CPU[other].test(file) || OTHER_CPU.test(file)) return 0;
    if (cpu === "arm64" && os !== "macos") return 0; // unsaid means x64
  }
  let points = 10;
  if (ARCHIVE.test(file)) points += 4;
  else if (/\.appimage$/i.test(file)) points += 1;
  else if (/\.deb$/i.test(file)) points -= 2;
  else points += 3; // the program itself
  if (/gnu/i.test(file)) points += 1;
  if (/msvc/i.test(file)) points += 1;
  if (/setup|install/i.test(file)) points -= 6;
  if (/cuda|vulkan|rocm|baseline|debug|static|min(imal)?([-_.]|$)/i.test(file)) points -= 2;
  return points;
}

/** The release's file for each platform. */
export function chooseFiles(files: string[]): Partial<Record<Platform, string>> {
  const chosen: Partial<Record<Platform, string>> = {};
  for (const platform of [
    "linux-x64",
    "linux-arm64",
    "macos-x64",
    "macos-arm64",
    "windows-x64",
    "windows-arm64",
  ] as const) {
    const best = files
      .map((file) => ({ file, points: score(file, platform) }))
      .filter((f) => f.points > 0)
      .sort((a, b) => b.points - a.points || a.file.length - b.file.length)[0];
    if (best) chosen[platform] = best.file;
  }
  return chosen;
}

/** Reads a project from its address, or `owner/name`. */
export async function readProject(link: string): Promise<Project> {
  const [, owner, repo] =
    link.trim().match(/^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/) ??
    [];
  if (!owner || !repo) throw new Error("Chef writes recipes from a GitHub project: https://github.com/owner/name");
  const full = `${owner}/${repo}`;
  const version = await github.latest(full);
  if (!version) throw new Error(`${full} has no release to install`);
  const files = chooseFiles(await github.assets(full, version));
  if (Object.keys(files).length === 0) throw new Error(`The release ${version} of ${full} has no file Chef can use`);
  const about = await github.about(full);
  const name = repo
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .replace(/^[^a-z0-9]+/, "");
  return { name: isRecipeName(name) ? name : "my-app", repo: full, description: about, version, files };
}

/** Its files' names with the version left out: `app-${number}.zip`, as the code of a template. */
function template(file: string, version: string): { code: string; number: boolean } {
  const number = version.match(/\d+(\.\d+)+.*$|\d+$/)?.[0];
  const safe = file.replace(/[\\`$]/g, "\\$&");
  if (safe.includes(version)) return { code: safe.replaceAll(version, "${version}"), number: false };
  if (number && safe.includes(number)) return { code: safe.replaceAll(number, "${number}"), number: true };
  return { code: safe, number: false };
}

/** A recipe that only unpacks its file, to look inside. */
export function writeProbe(project: Project, file: string): string {
  return `import { defineRecipe, download, extract, github } from "chef";
export default defineRecipe({ name: "probe", bin: ["probe"], version: () => "", build: async ({ out }) => {
  const file = await download(${JSON.stringify(github.asset(project.repo, project.version, file))}, ${JSON.stringify(file)});
  ${ARCHIVE.test(file) || /\.deb$/i.test(file) ? "await extract(file, out);" : ""}
} });
`;
}

/** The recipe, from what its file holds on this computer when it was looked into. */
export function writeRecipe(project: Project, made?: Manifest): string {
  const { name, repo, version, files } = project;
  const platforms = Object.keys(files) as Platform[];
  const inside = Object.keys(made ?? {});
  const archives = platforms.some((p) => /\.deb$/i.test(files[p]!) || ARCHIVE.test(files[p]!));
  const singles = platforms.some((p) => !/\.deb$/i.test(files[p]!) && !ARCHIVE.test(files[p]!));

  // most archives hold one folder, "app-1.0": left out
  const top = new Set(inside.map((path) => path.split("/")[0]!));
  const strip = top.size === 1 && made?.[[...top][0]!] === "folder" ? 1 : 0;
  const programs = (made ? programsOf(made) : [])
    .map((path) => path.split("/").slice(strip).join("/"))
    .filter((path) => !/\.(sh|bash|fish|zsh|py|pl|ps1)$/i.test(path) && !/(^|\/)(un)?install[^/]*$/i.test(path));
  // the ones beside the program named like the project; else the first
  const same =
    programs.find(
      (p) =>
        p
          .split("/")
          .at(-1)!
          .replace(/\.exe$/i, "")
          .toLowerCase() === name,
    ) ?? programs[0];
  const system = same === undefined ? undefined : SYSTEM_IN_NAME.exec(same);
  const renamed = same !== undefined && system ? same.slice(0, system.index) : undefined;
  const folder = same?.includes("/") ? same.slice(0, same.lastIndexOf("/") + 1) : "";
  const chosen =
    same === undefined
      ? [name]
      : [same, ...programs.filter((p) => p !== same && p.startsWith(folder) && !p.slice(folder.length).includes("/"))]
          .slice(0, 10)
          .map((p) => p.replace(/\.exe$/i, ""));

  const names = platforms.map((p) => [p, template(files[p]!, version)] as const);
  const number = names.some(([, t]) => t.number);
  const prefix = number ? version.slice(0, version.search(/\d+(\.\d+)+.*$|\d+$/)) : "";
  const q = JSON.stringify;
  const list = (items: string[]) => `[${items.map((item) => q(item)).join(", ")}]`;
  const program = `platform.startsWith("windows") ? ${q(`${name}.exe`)} : ${q(name)}`;

  const steps: string[] = [];
  if (number) steps.push(`const number = version${prefix ? `.replace(${q(prefix)}, "")` : ""};`);
  steps.push(
    "const url = github.asset(",
    "  repo,",
    "  version,",
    "  pick(platform, {",
    ...names.map(([p, t]) => `    ${q(p)}: ${t.code.includes("${") ? `\`${t.code}\`` : q(files[p]!)},`),
    "  }),",
    ");",
  );
  const unpack = `await fetchAndExtract(url, out${strip ? ", { strip: 1 }" : ""});`;
  const single = [`const file = join(out, ${program});`, "await download(url, file);", "chmodSync(file, 0o755);"];
  if (archives && singles) {
    // some systems get an archive, others the program itself
    steps.push(
      `if (/\\.(zip|deb|tar|t[gx]z|tar\\.\\w+)$/i.test(url)) ${unpack}`,
      "else {",
      ...single.map((l) => `  ${l}`),
      "}",
    );
  } else steps.push(...(archives ? [unpack] : single));
  if (archives && renamed !== undefined)
    steps.push(
      "// its name in the archive says the system",
      `const made = readdirSync(out).find((file) => file.startsWith(${q(renamed)}) && !/\\.\\d$/.test(file));`,
      `renameSync(join(out, made!), join(out, ${program}));`,
    );

  const fs = [
    ...(singles ? ["chmodSync"] : []),
    ...(archives && renamed !== undefined ? ["readdirSync", "renameSync"] : []),
  ];
  const chef = [
    "defineRecipe",
    "github",
    "pick",
    ...(archives ? ["fetchAndExtract"] : []),
    ...(singles ? ["download"] : []),
  ];
  return `${fs.length > 0 ? `import { ${fs.join(", ")} } from "node:fs";\nimport { join } from "node:path";\n` : ""}import { ${chef.sort().join(", ")} } from "chef";

const repo = ${q(repo)};

export default defineRecipe({
  name: ${q(name)},
  description: ${q(project.description)},
  homepage: \`https://github.com/\${repo}\`,
  bin: ${list((singles && !archives) || renamed !== undefined ? [name] : chosen)},
  platforms: ${list(platforms)},
  version: () => github.latest(repo),
  versions: ({ page }) => github.releases(repo, { page }),
  changelog: (version) => \`https://github.com/\${repo}/releases/tag/\${version}\`,
  build: async ({ version, platform, out }) => {
${steps.map((line) => `    ${line}`).join("\n")}
  },
});
`;
}
