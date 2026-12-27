// Unpacks what releases ship (.tar.gz, .tgz, .tar.zst, .tar.xz, .zip, .deb) without the system's tar or unzip, which
// differ or are missing. For recipes, through api.ts, in the sandbox: the output is checked again outside it.
// Only .xz needs a program, `xz`: Node doesn't read it.

import { spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  createReadStream,
  createWriteStream,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { createGunzip, createInflateRaw, createZstdDecompress } from "node:zlib";

/** An entry's place under `to`, without its first `strip` folders; undefined when nothing is left of it. */
function place(to: string, name: string, strip: number): string | undefined {
  const parts = name.split(/[/\\]/).filter((p) => p !== "" && p !== ".");
  if (parts.includes("..") || /^[A-Za-z]:/.test(name))
    throw new Error(`The archive has a file outside its folder: ${name}`);
  const left = parts.slice(strip);
  return left.length === 0 ? undefined : join(to, ...left);
}

/** Reads exact amounts from a stream. */
class Reader {
  #chunks: AsyncIterator<Buffer>;
  #left: Buffer = Buffer.alloc(0);
  constructor(stream: Readable) {
    this.#chunks = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }
  /** Up to `max` bytes, at least one; undefined at the end. */
  async some(max: number): Promise<Buffer | undefined> {
    while (this.#left.length === 0) {
      const { value, done } = await this.#chunks.next();
      if (done) return undefined;
      this.#left = value;
    }
    const part = this.#left.subarray(0, max);
    this.#left = this.#left.subarray(part.length);
    return part;
  }
  async exactly(size: number): Promise<Buffer | undefined> {
    const parts: Buffer[] = [];
    for (let need = size; need > 0;) {
      const part = await this.some(need);
      if (!part) {
        if (parts.length === 0) return undefined;
        throw new Error("The archive is cut short");
      }
      parts.push(part);
      need -= part.length;
    }
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
  }
}

const string = (b: Buffer) => b.toString("utf8").replace(/\0.*$/s, "");
/** A tar number: octal text, or base 256 when its first bit is set. */
function number(b: Buffer): number {
  if (b[0]! & 0x80) return Number(b.subarray(1).reduce((n, byte) => n * 256n + BigInt(byte), 0n));
  return Number.parseInt(string(b).trim() || "0", 8);
}

function pax(b: Buffer): Record<string, string> {
  const found: Record<string, string> = {};
  for (let at = 0; at < b.length;) {
    const space = b.indexOf(0x20, at);
    const size = Number(b.toString("latin1", at, space));
    if (space < 0 || !(size > 0)) break;
    const line = b.toString("utf8", space + 1, at + size - 1);
    const equals = line.indexOf("=");
    found[line.slice(0, equals)] = line.slice(equals + 1);
    at += size;
  }
  return found;
}

async function untar(stream: Readable, to: string, strip: number): Promise<void> {
  const reader = new Reader(stream);
  let next: Record<string, string> = {}; // what a pax or GNU header says of the entry after it
  const links: { path: string; target: string }[] = [];
  const hardLinks: { path: string; target: string }[] = [];
  for (let header; (header = await reader.exactly(512));) {
    if (header.every((b) => b === 0)) continue;
    const type = String.fromCharCode(header[156]!);
    const size = next.size !== undefined ? Number(next.size) : number(header.subarray(124, 136));
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("The archive is damaged");
    const padding = (512 - (size % 512)) % 512;
    if (type === "x" || type === "g" || type === "L" || type === "K") {
      if (size > 1 << 20) throw new Error("The archive is damaged");
      const body =
        size > 0 ? ((await reader.exactly(size + padding)) ?? Buffer.alloc(0)).subarray(0, size) : Buffer.alloc(0);
      if (type === "x") next = { ...next, ...pax(body) };
      else if (type === "L") next.path = string(body);
      else if (type === "K") next.linkpath = string(body);
      continue;
    }
    const prefix = header.toString("latin1", 257, 262) === "ustar" ? string(header.subarray(345, 500)) : "";
    const name = next.path ?? (prefix ? `${prefix}/` : "") + string(header.subarray(0, 100));
    const target = next.linkpath ?? string(header.subarray(157, 257));
    const mode = number(header.subarray(100, 108));
    next = {};
    const path = place(to, name, strip);
    if (path && type === "5") mkdirSync(path, { recursive: true });
    else if (path && type === "2") links.push({ path, target });
    else if (path && type === "1") {
      const from = place(to, target, strip);
      if (from) hardLinks.push({ path, target: from });
    } else if (path && (type === "0" || type === "\0" || type === "7")) {
      mkdirSync(dirname(path), { recursive: true });
      const file = openSync(path, "w", mode & 0o111 ? 0o755 : 0o644);
      try {
        for (let need = size; need > 0;) {
          const part = await reader.some(need);
          if (!part) throw new Error("The archive is cut short");
          writeSync(file, part);
          need -= part.length;
        }
      } finally {
        closeSync(file);
      }
      if (padding) await reader.exactly(padding);
      continue;
    }
    for (let need = size + padding; need > 0;) need -= (await reader.some(need))?.length ?? need;
  }
  // last, so that no file is written through one
  for (const { path, target } of hardLinks) {
    mkdirSync(dirname(path), { recursive: true });
    linkSync(target, path);
  }
  for (const { path, target } of links) {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path);
  }
}

async function unzip(file: string, to: string, strip: number): Promise<void> {
  const fd = openSync(file, "r");
  const read = (at: number, size: number) => {
    const b = Buffer.alloc(size);
    if (readSync(fd, b, 0, size, at) !== size) throw new Error("The archive is cut short");
    return b;
  };
  try {
    const size = statSync(file).size;
    const tail = read(Math.max(0, size - 65_557), Math.min(size, 65_557));
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) throw new Error("This isn't a zip archive");
    let count = tail.readUInt16LE(end + 10);
    let length = tail.readUInt32LE(end + 12);
    let start = tail.readUInt32LE(end + 16);
    if (start === 0xffffffff || count === 0xffff) {
      // zip64: a locator right before says where the longer record is
      const locator = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 6, 7]));
      if (locator < 0) throw new Error("The archive is damaged");
      const record = read(Number(tail.readBigUInt64LE(locator + 8)), 56);
      count = Number(record.readBigUInt64LE(32));
      length = Number(record.readBigUInt64LE(40));
      start = Number(record.readBigUInt64LE(48));
    }
    const directory = read(start, length);
    const links: { path: string; target: string }[] = [];
    for (let at = 0, i = 0; i < count; i++) {
      if (directory.readUInt32LE(at) !== 0x02014b50) throw new Error("The archive is damaged");
      const flags = directory.readUInt16LE(at + 8);
      const method = directory.readUInt16LE(at + 10);
      let packed = directory.readUInt32LE(at + 20);
      const unpacked = directory.readUInt32LE(at + 24);
      const [nameSize, extraSize, commentSize] = [28, 30, 32].map((o) => directory.readUInt16LE(at + o)) as [
        number,
        number,
        number,
      ];
      const unix = directory.readUInt8(at + 5) === 3 ? directory.readUInt32LE(at + 38) >>> 16 : 0;
      let offset = directory.readUInt32LE(at + 42);
      const name = directory.toString("utf8", at + 46, at + 46 + nameSize);
      const extra = directory.subarray(at + 46 + nameSize, at + 46 + nameSize + extraSize);
      at += 46 + nameSize + extraSize + commentSize;
      for (let e = 0; e + 4 <= extra.length; e += 4 + extra.readUInt16LE(e + 2)) {
        if (extra.readUInt16LE(e) !== 1) continue;
        let field = e + 4; // zip64: only the numbers that didn't fit, in this order
        if (unpacked === 0xffffffff) field += 8;
        if (packed === 0xffffffff) {
          packed = Number(extra.readBigUInt64LE(field));
          field += 8;
        }
        if (offset === 0xffffffff) offset = Number(extra.readBigUInt64LE(field));
      }
      const path = place(to, name, strip);
      if (!path) continue;
      if (name.endsWith("/")) {
        mkdirSync(path, { recursive: true });
        continue;
      }
      if (flags & 1) throw new Error("The archive has a password");
      if (method !== 0 && method !== 8) throw new Error(`The archive uses a compression Chef doesn't know (${method})`);
      const local = read(offset, 30);
      const from = offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      mkdirSync(dirname(path), { recursive: true });
      if (packed === 0) {
        writeFileSync(path, "");
        continue;
      }
      const data = createReadStream(file, { start: from, end: from + packed - 1 });
      const isLink = (unix & 0o170000) === 0o120000;
      await pipeline([data, ...(method === 8 ? [createInflateRaw()] : []), createWriteStream(path)]);
      if (isLink) links.push({ path, target: "" });
      else if (unix & 0o111) chmodSync(path, 0o755);
    }
    for (const link of links) {
      const target = readFileSync(link.path, "utf8");
      rmSync(link.path);
      symlinkSync(target, link.path);
    }
  } finally {
    closeSync(fd);
  }
}

/** A .deb is an `ar` of three files: the program is in `data.tar.*`. */
async function undeb(file: string, to: string, strip: number): Promise<void> {
  const fd = openSync(file, "r");
  try {
    const header = Buffer.alloc(60);
    for (let at = 8; readSync(fd, header, 0, 60, at) === 60;) {
      const name = header.toString("latin1", 0, 16).trim().replace(/\/$/, "");
      const size = Number(header.toString("latin1", 48, 58).trim());
      if (name.startsWith("data.tar")) {
        const data = createReadStream(file, { start: at + 60, end: at + 60 + size - 1 });
        return await untar(decompressed(data, name), to, strip);
      }
      at += 60 + size + (size % 2);
    }
    throw new Error("This .deb has no data");
  } finally {
    closeSync(fd);
  }
}

function decompressed(stream: Readable, name: string): Readable {
  const through = /\.t?gz$/.test(name) ? createGunzip() : /\.t?zst$/.test(name) ? createZstdDecompress() : undefined;
  if (through) return stream.once("error", (e) => through.destroy(e)).pipe(through);
  if (/\.t?xz$/.test(name)) {
    const xz = spawn("xz", ["-dc"], { stdio: ["pipe", "pipe", "inherit"] });
    xz.once("error", () => xz.stdout.destroy(new Error("This archive needs the program xz")));
    xz.once("exit", (code) => code && xz.stdout.destroy(new Error("xz couldn't read the archive")));
    xz.stdin.on("error", () => {}); // it quit early: said above
    stream.pipe(xz.stdin);
    return xz.stdout;
  }
  return stream;
}

/**
 * Unpacks an archive into a folder, `strip` leaving out its first folders (`strip: 1` for the usual `app-1.0/`). The kind
 * is told by the name.
 */
export async function extract(file: string, to: string, { strip = 0 }: { strip?: number } = {}): Promise<void> {
  mkdirSync(to, { recursive: true });
  if (/\.zip$/i.test(file)) return await unzip(file, to, strip);
  if (/\.deb$/i.test(file)) return await undeb(file, to, strip);
  if (/\.(tar|tgz|txz|tzst|tar\.(gz|xz|zst))$/i.test(file))
    return await untar(decompressed(createReadStream(file), file.toLowerCase()), to, strip);
  throw new Error(`Chef can't unpack ${file}: it knows .zip, .deb and .tar with .gz, .xz or .zst`);
}
