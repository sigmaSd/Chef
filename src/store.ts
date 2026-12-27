// What Chef remembers: the installed programs and the choices made for them, in one SQLite file (the window and the `chef`
// command may write at the same time). What can be found again (recipes, versions) isn't here.

import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Description } from "./check.ts";
import type { Provided, Provider } from "./providers.ts";
import type { Manifest } from "./output.ts";

/** Where an installed program's recipe came from. */
export type Origin = "own" | "site";

/** One built version of a program, in its folder. */
export type Build = {
  app: string;
  version: string;
  /** Its folder's name, in apps/<app>/. */
  folder: string;
  recipeHash: string;
  outputHash: string;
  /** The output is the one the site published. */
  verified: boolean;
  origin: Origin;
  description: Description;
  manifest: Manifest;
  builtAt: number;
};

/** The user's choices for a program: kept when its recipe changes, and when it is removed and installed again. */
export type Choices = {
  /** Stay at this version. */
  pinned?: string;
  args?: string[];
  env?: Record<string, string>;
  menuName?: string;
  group?: string;
};

type Row = Record<string, string | number | null>;

/** A version as a folder's name on any system, with a part of the output's hash: a rebuild gets its own folder. */
export function folderOf(version: string, outputHash: string): string {
  const safe = version.replace(/[^A-Za-z0-9._+-]/g, (c) => `%${c.codePointAt(0)!.toString(16)}`);
  return `v_${safe.slice(0, 80)}~${outputHash.slice(0, 8)}`;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Does it again while another Chef has the database locked, for 5 seconds: SQLite's own waiting (`timeout`) leaves out the
 * change of journal, which two that start together both make.
 */
function patiently(work: () => void): void {
  for (let tries = 0; ; tries++) {
    try {
      return work();
    } catch (error) {
      const { errcode } = error as { errcode?: number };
      if (errcode === undefined || (errcode & 0xff) !== 5 || tries === 100) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

export class Store {
  #db: DatabaseSync;

  constructor(folder: string) {
    mkdirSync(folder, { recursive: true });
    this.#db = new DatabaseSync(join(folder, "chef.db"), { timeout: 5000 });
    patiently(() =>
      this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS builds (
        app TEXT NOT NULL, folder TEXT NOT NULL, version TEXT NOT NULL, recipe_hash TEXT NOT NULL,
        output_hash TEXT NOT NULL, verified INTEGER NOT NULL, origin TEXT NOT NULL, description TEXT NOT NULL,
        manifest TEXT NOT NULL, built_at INTEGER NOT NULL, PRIMARY KEY (app, folder)
      );
      CREATE TABLE IF NOT EXISTS current (app TEXT PRIMARY KEY, folder TEXT NOT NULL, previous TEXT);
      CREATE TABLE IF NOT EXISTS choices (app TEXT PRIMARY KEY, choices TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS latest (app TEXT PRIMARY KEY, version TEXT NOT NULL, checked_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS edits (app TEXT PRIMARY KEY, base TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS descriptions (recipe_hash TEXT PRIMARY KEY, description TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    `),
    );
  }

  close(): void {
    this.#db.close();
  }

  #build(row: Row | undefined): Build | undefined {
    if (!row) return undefined;
    return {
      app: String(row.app),
      folder: String(row.folder),
      version: String(row.version),
      recipeHash: String(row.recipe_hash),
      outputHash: String(row.output_hash),
      verified: row.verified === 1,
      origin: row.origin as Origin,
      description: JSON.parse(String(row.description)) as Description,
      manifest: JSON.parse(String(row.manifest)) as Manifest,
      builtAt: Number(row.built_at),
    };
  }

  /** The version in use of a program. */
  current(app: string): Build | undefined {
    const row = this.#db
      .prepare("SELECT b.* FROM current c JOIN builds b ON b.app = c.app AND b.folder = c.folder WHERE c.app = ?")
      .get(app);
    return this.#build(row as Row | undefined);
  }

  /** The version in use before it, to go back to. */
  previous(app: string): Build | undefined {
    const row = this.#db
      .prepare("SELECT b.* FROM current c JOIN builds b ON b.app = c.app AND b.folder = c.previous WHERE c.app = ?")
      .get(app);
    return this.#build(row as Row | undefined);
  }

  installed(): Build[] {
    const rows = this.#db
      .prepare("SELECT b.* FROM current c JOIN builds b ON b.app = c.app AND b.folder = c.folder ORDER BY b.app")
      .all();
    return rows.map((row) => this.#build(row as Row)!);
  }

  builds(app: string): Build[] {
    return this.#db
      .prepare("SELECT * FROM builds WHERE app = ? ORDER BY built_at DESC")
      .all(app)
      .map((row) => this.#build(row as Row)!);
  }

  /** Records a build and makes it the one in use. */
  use(build: Build): void {
    this.#transaction(() => {
      const before = this.current(build.app);
      this.#db
        .prepare("INSERT OR REPLACE INTO builds VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(
          build.app,
          build.folder,
          build.version,
          build.recipeHash,
          build.outputHash,
          build.verified ? 1 : 0,
          build.origin,
          JSON.stringify(build.description),
          JSON.stringify(build.manifest),
          build.builtAt,
        );
      const previous = before && before.folder !== build.folder ? before.folder : this.previous(build.app)?.folder;
      this.#db
        .prepare("INSERT OR REPLACE INTO current VALUES (?, ?, ?)")
        .run(build.app, build.folder, previous && previous !== build.folder ? previous : null);
    });
  }

  forgetBuild(app: string, folder: string): void {
    this.#db.prepare("DELETE FROM builds WHERE app = ? AND folder = ?").run(app, folder);
  }

  /** Forgets a program; its choices stay. */
  remove(app: string): void {
    this.#transaction(() => {
      for (const table of ["builds", "current", "latest"])
        this.#db.prepare(`DELETE FROM ${table} WHERE app = ?`).run(app);
    });
  }

  choices(app: string): Choices {
    const row = this.#db.prepare("SELECT choices FROM choices WHERE app = ?").get(app);
    return row ? (JSON.parse(String(row.choices)) as Choices) : {};
  }

  choose(app: string, choices: Choices): void {
    const kept = Object.fromEntries(Object.entries(choices).filter(([, value]) => value !== undefined));
    this.#db.prepare("INSERT OR REPLACE INTO choices VALUES (?, ?)").run(app, JSON.stringify(kept));
  }

  /** The latest version found, and when. */
  latest(app: string): { version: string; checkedAt: number } | undefined {
    const row = this.#db.prepare("SELECT version, checked_at FROM latest WHERE app = ?").get(app);
    return row && { version: String(row.version), checkedAt: Number(row.checked_at) };
  }

  setLatest(app: string, version: string): void {
    this.#db.prepare("INSERT OR REPLACE INTO latest VALUES (?, ?, ?)").run(app, version, Date.now());
  }

  /** The site's recipe a copy of the user's was made from (its text). */
  editBase(app: string): string | undefined {
    const row = this.#db.prepare("SELECT base FROM edits WHERE app = ?").get(app);
    return row && String(row.base);
  }

  setEditBase(app: string, base: string | undefined): void {
    if (base === undefined) this.#db.prepare("DELETE FROM edits WHERE app = ?").run(app);
    else this.#db.prepare("INSERT OR REPLACE INTO edits VALUES (?, ?)").run(app, base);
  }

  description(recipeHash: string): Description | undefined {
    const row = this.#db.prepare("SELECT description FROM descriptions WHERE recipe_hash = ?").get(recipeHash);
    return row && (JSON.parse(String(row.description)) as Description);
  }

  setDescription(recipeHash: string, description: Description): void {
    this.#db.prepare("INSERT OR REPLACE INTO descriptions VALUES (?, ?)").run(recipeHash, JSON.stringify(description));
  }

  /** Chef keeps running when its window is closed, and tells of new updates. */
  get background(): boolean {
    return this.#setting("background") === "yes";
  }

  set background(on: boolean) {
    this.#set("background", on ? "yes" : "no");
  }

  /** The updates the user was told of, as name@version. */
  get told(): string[] {
    return JSON.parse(this.#setting("told") ?? "[]") as string[];
  }

  set told(updates: string[]) {
    this.#set("told", JSON.stringify(updates));
  }

  /** The package managers shown in Chef, and what they had when last asked (providers.ts). */
  get providers(): Provider[] {
    return JSON.parse(this.#setting("providers") ?? "[]") as Provider[];
  }

  set providers(list: Provider[]) {
    this.#set("providers", JSON.stringify(list));
  }

  get provided(): Provided[] {
    return JSON.parse(this.#setting("provided") ?? "[]") as Provided[];
  }

  set provided(list: Provided[]) {
    this.#set("provided", JSON.stringify(list));
  }

  /** The programs of the Chef before (before.ts) were brought over, or the user doesn't want them. */
  get settled(): boolean {
    return this.#setting("settled") === "yes";
  }

  set settled(done: boolean) {
    this.#set("settled", done ? "yes" : "no");
  }

  #setting(name: string): string | undefined {
    const row = this.#db.prepare("SELECT value FROM settings WHERE name = ?").get(name);
    return row && String(row.value);
  }

  #set(name: string, value: string): void {
    this.#db.prepare("INSERT OR REPLACE INTO settings VALUES (?, ?)").run(name, value);
  }

  #transaction(work: () => void): void {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }
}
