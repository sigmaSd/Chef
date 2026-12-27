// The file functions for what a build made. Electron's own take an `app.asar` for a folder, and fail on it or look inside:
// other Electron apps come with one, which is a file like any other here.

import { createRequire } from "node:module";

const name = process.versions.electron ? "original-fs" : "node:fs";
const files = createRequire(import.meta.url)(name) as typeof import("node:fs");

export const { cpSync, createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } =
  files;
export const { lstat, readdir, readlink } = files.promises;
