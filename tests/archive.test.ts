import { scratch } from "./_env.ts";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync, gzipSync, zstdCompressSync } from "node:zlib";
import { expect, test } from "vite-plus/test";
import { extract } from "../src/archive.ts";

const unix = process.platform !== "win32";
const folder = () => mkdtempSync(join(scratch, "archive-"));

/** A tar made by the system's tar: app-1/{bin/app (a program), long…, link}. */
function tar(): Buffer {
  const dir = folder();
  mkdirSync(join(dir, "app-1", "bin"), { recursive: true });
  writeFileSync(join(dir, "app-1", "bin", "app"), "program".repeat(1000), { mode: 0o755 });
  const long = join(dir, "app-1", "a".repeat(90), "b".repeat(90));
  mkdirSync(long, { recursive: true });
  writeFileSync(join(long, "é.txt"), "long");
  if (unix) symlinkSync("bin/app", join(dir, "app-1", "link"));
  execFileSync("tar", ["-cf", "app.tar", "app-1"], { cwd: dir });
  return readFileSync(join(dir, "app.tar"));
}

/** A zip of these files: name, contents, unix mode. */
function zip(files: [string, string, number][]): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  for (const [name, text, mode] of files) {
    const data = deflateRawSync(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(Buffer.byteLength(name), 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt8(3, 5); // made on Unix: the mode means something
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(Buffer.byteLength(text), 24);
    entry.writeUInt16LE(Buffer.byteLength(name), 28);
    entry.writeUInt32LE((mode << 16) >>> 0, 38);
    entry.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), data);
    directory.push(entry, Buffer.from(name));
    at += 30 + Buffer.byteLength(name) + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

function checkApp(out: string): void {
  expect(readFileSync(join(out, "bin", "app"), "utf8")).toBe("program".repeat(1000));
  expect(readFileSync(join(out, "a".repeat(90), "b".repeat(90), "é.txt"), "utf8")).toBe("long");
  if (!unix) return;
  expect(lstatSync(join(out, "bin", "app")).mode & 0o777).toBe(0o755);
  expect(readlinkSync(join(out, "link"))).toBe("bin/app");
}

test("archive: tar, gzip and zstd, without the first folder", async () => {
  const plain = tar();
  for (const [name, data] of [
    ["app.tar", plain],
    ["app.tar.gz", gzipSync(plain)],
    ["app.tgz", gzipSync(plain)],
    ["app.tar.zst", zstdCompressSync(plain)],
  ] as const) {
    const dir = folder();
    writeFileSync(join(dir, name), data);
    await extract(join(dir, name), join(dir, "out"), { strip: 1 });
    checkApp(join(dir, "out"));
  }
});

test.skipIf(!unix)("archive: xz", async () => {
  const dir = folder();
  writeFileSync(join(dir, "app.tar"), tar());
  execFileSync("xz", ["app.tar"], { cwd: dir });
  await extract(join(dir, "app.tar.xz"), join(dir, "out"), { strip: 1 });
  checkApp(join(dir, "out"));
});

test("archive: a .deb's files", async () => {
  const dir = folder();
  const data = gzipSync(tar());
  const member = (name: string, body: Buffer) =>
    Buffer.concat([
      Buffer.from(
        `${name.padEnd(16)}${"0".padEnd(12)}${"0".padEnd(12)}${"100644".padEnd(8)}${String(body.length).padEnd(10)}\`\n`
          .slice(0, 60)
          .padEnd(60)
          .slice(0, 58) + "`\n",
      ),
      body,
      Buffer.alloc(body.length % 2),
    ]);
  writeFileSync(
    join(dir, "a.deb"),
    Buffer.concat([
      Buffer.from("!<arch>\n"),
      member("debian-binary", Buffer.from("2.0\n")),
      member("data.tar.gz", data),
    ]),
  );
  await extract(join(dir, "a.deb"), join(dir, "out"), { strip: 1 });
  checkApp(join(dir, "out"));
});

test("archive: zip, with its programs and links", async () => {
  const dir = folder();
  writeFileSync(
    join(dir, "a.zip"),
    zip([
      ["app/run", "#!/bin/sh\n", 0o100755],
      ["app/readme.txt", "hi", 0o100644],
      ["app/empty", "", 0o100644],
      ...(unix ? [["app/link", "run", 0o120777] as [string, string, number]] : []),
    ]),
  );
  await extract(join(dir, "a.zip"), join(dir, "out"));
  expect(readFileSync(join(dir, "out", "app", "readme.txt"), "utf8")).toBe("hi");
  expect(readFileSync(join(dir, "out", "app", "empty"), "utf8")).toBe("");
  if (!unix) return;
  expect(lstatSync(join(dir, "out", "app", "run")).mode & 0o111).not.toBe(0);
  expect(readlinkSync(join(dir, "out", "app", "link"))).toBe("run");
});

test("archive: refuses files outside its folder, and cut archives", async () => {
  const dir = folder();
  writeFileSync(join(dir, "a.zip"), zip([["../evil", "x", 0o100644]]));
  await expect(extract(join(dir, "a.zip"), join(dir, "out"))).rejects.toThrow("outside its folder");
  writeFileSync(join(dir, "b.tar"), tar().subarray(0, 3000));
  await expect(extract(join(dir, "b.tar"), join(dir, "out"))).rejects.toThrow("cut short");
  const gz = gzipSync(tar());
  writeFileSync(join(dir, "c.tar.gz"), gz.subarray(0, gz.length / 2));
  await expect(extract(join(dir, "c.tar.gz"), join(dir, "out"))).rejects.toThrow();
  await expect(extract(join(dir, "d.rar"), join(dir, "out"))).rejects.toThrow("can't unpack");
});
