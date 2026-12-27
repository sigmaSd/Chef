// What a build made, checked and fingerprinted. The hash is what a lock compares (docs/design.md): names, contents, links
// and which files are programs; not dates or owners, which differ from one build to the next.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import { join, posix } from "node:path";

/** One line per entry: what the output's hash is made of, and what a mismatch is explained with. */
export type Manifest = Record<string, string>;

const MAX_ENTRIES = 200_000;

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Whether a link, at `at` in the output, leads inside it. */
function linkStaysInside(at: string, target: string): boolean {
  if (/^[/\\]|^[A-Za-z]:/.test(target)) return false;
  const lands = posix.normalize(posix.join(posix.dirname(at), target.replaceAll("\\", "/")));
  return lands !== ".." && !lands.startsWith("../");
}

/**
 * Reads the output folder: path → `file:<sha256>`, `program:<sha256>`, `link:<target>` or `folder`. Throws on what has no
 * place there: a link leading out, a socket, a device.
 */
export async function readOutput(out: string): Promise<Manifest> {
  const manifest: Manifest = {};
  const files: { path: string; at: string; kind: string }[] = [];
  let count = 0;
  async function walk(folder: string, prefix: string): Promise<void> {
    for (const name of (await readdir(folder)).sort()) {
      if (++count > MAX_ENTRIES) throw new Error("The recipe made too many files");
      const path = join(folder, name);
      const at = prefix + name;
      const info = await lstat(path);
      if (info.isSymbolicLink()) {
        const target = await readlink(path);
        if (!linkStaysInside(at, target))
          throw new Error(`The recipe made a link that leads outside: ${at} → ${target}`);
        manifest[at] = `link:${target.replaceAll("\\", "/")}`;
      } else if (info.isDirectory()) {
        manifest[at] = "folder";
        await walk(path, `${at}/`);
      } else if (info.isFile()) {
        // Windows has no executable bit: programs are told by their name there
        const program = process.platform !== "win32" && (info.mode & 0o111) !== 0;
        files.push({ path, at, kind: program ? "program" : "file" });
      } else throw new Error(`The recipe made something that isn't a file: ${at}`);
    }
  }
  await walk(out, "");
  // a few at a time: some outputs have thousands of files
  let next = 0;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let file = files[next++]; file; file = files[next++])
        manifest[file.at] = `${file.kind}:${await hashFile(file.path)}`;
    }),
  );
  return manifest;
}

/** The output's hash, which a lock holds. */
export function hashManifest(manifest: Manifest): string {
  const hash = createHash("sha256");
  // sorted by code unit, the same everywhere; NUL can't be in a name
  for (const path of Object.keys(manifest).sort()) hash.update(`${path}\0${manifest[path]}\0`);
  return hash.digest("hex");
}

/** What differs between two outputs, for people: "changed: bin/x". */
export function compareManifests(expected: Manifest, actual: Manifest): string[] {
  const all = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  return all
    .filter((path) => expected[path] !== actual[path])
    .map((path) => `${!(path in expected) ? "added" : !(path in actual) ? "missing" : "changed"}: ${path}`);
}

/** Where a path leads in the output, through its links. */
function follow(manifest: Manifest, path: string): string {
  let at = posix.normalize(path.replaceAll("\\", "/"));
  for (let hops = 0; manifest[at]?.startsWith("link:") && hops < 20; hops++)
    at = posix.normalize(posix.join(posix.dirname(at), manifest[at]!.slice("link:".length)));
  return at;
}

/** The programs of an output, the ones nearest its top first: what a recipe's `bin` could name. */
export function programsOf(manifest: Manifest, windows = process.platform === "win32"): string[] {
  return Object.keys(manifest)
    .filter((path) => (windows ? /\.(exe|cmd|bat)$/i.test(path) : manifest[path]!.startsWith("program:")))
    .filter((path) => !/\.(so|dylib|dll)(\.|$)/i.test(path))
    .sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1));
}

/**
 * Checks that a build made every command it promised, and gives where each is: on Windows, `bin: ["zola"]` finds zola.exe,
 * so that a recipe says it once for every system.
 */
export function checkCommands(manifest: Manifest, bin: Record<string, string>): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [command, path] of Object.entries(bin)) {
    const names = process.platform === "win32" ? [path, `${path}.exe`, `${path}.cmd`] : [path];
    const name = names.find((n) => /^(file|program):/.test(manifest[follow(manifest, n)] ?? ""));
    if (name === undefined) {
      const made = programsOf(manifest).slice(0, 10);
      const hint = made.length > 0 ? `. The programs it made: ${made.join(", ")}` : "";
      throw new Error(`The recipe didn't make "${path}", which its command "${command}" needs${hint}`);
    }
    if (process.platform !== "win32" && manifest[follow(manifest, name)]!.startsWith("file:"))
      throw new Error(`"${path}" isn't executable: the recipe must chmod it (command "${command}")`);
    found[command] = name;
  }
  return found;
}
