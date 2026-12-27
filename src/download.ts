// Downloads for recipes (through api.ts, in the sandbox). Progress goes to the log as lines starting with PROGRESS, which
// the outside shows as a bar (engine.ts) and leaves out of the log.

import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { basename, dirname } from "node:path";
import { extract } from "./archive.ts";
import { PROGRESS } from "./progress.ts";

/**
 * Downloads a file, into the current folder under its own name unless told where. With `sha256`, a different file is
 * refused. Gives back where it is.
 */
export async function download(url: string, to?: string, { sha256 }: { sha256?: string } = {}): Promise<string> {
  const path = to ?? basename(decodeURIComponent(new URL(url).pathname));
  if (!path) throw new Error(`Where to put ${url}? Give a file name`);
  console.log(`Downloading ${url}`);
  const response = await fetch(url, { headers: { "User-Agent": "Chef-Package-Manager" } });
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}`);
  const total = Number(response.headers.get("content-length")) || 0;
  mkdirSync(dirname(path), { recursive: true });
  const file = openSync(path, "w");
  const hash = createHash("sha256");
  let done = 0;
  let said = 0;
  try {
    for await (const chunk of response.body) {
      writeSync(file, chunk);
      hash.update(chunk);
      done += chunk.length;
      if (Date.now() - said > 200) {
        said = Date.now();
        console.log(`${PROGRESS}${done}/${total}`);
      }
    }
  } finally {
    closeSync(file);
  }
  console.log(`${PROGRESS}${done}/${done}`);
  const got = hash.digest("hex");
  if (sha256 && got !== sha256.toLowerCase()) {
    rmSync(path);
    throw new Error(`${url} isn't the expected file (sha256 ${got})`);
  }
  return path;
}

/** Downloads an archive and unpacks it into a folder: most recipes in one line. */
export async function fetchAndExtract(
  url: string,
  to: string,
  options: { strip?: number; sha256?: string } = {},
): Promise<void> {
  const file = await download(url, undefined, options);
  await extract(file, to, options);
  rmSync(file);
}
