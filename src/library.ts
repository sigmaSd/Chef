// The recipes: the user's own files, and the site's copies in use. The user's wins over the site's of the same name.
// A recipe is always known by the hash of its text, which is what the user agreed to and what locks speak of.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRecipeName } from "./check.ts";
import type { Paths } from "./paths.ts";
import { type Origin, sha256, type Store } from "./store.ts";

export type RecipeFile = { name: string; origin: Origin; path: string; text: string; hash: string };

/** The same text whatever the system's line endings. */
const normal = (text: string) => text.replaceAll("\r\n", "\n");

export class Library {
  #paths: Paths;
  #store: Store;

  constructor(paths: Paths, store: Store) {
    this.#paths = paths;
    this.#store = store;
  }

  #folder(origin: Origin): string {
    return origin === "own" ? this.#paths.recipes : this.#paths.site;
  }

  read(name: string, origin: Origin): RecipeFile | undefined {
    if (!isRecipeName(name)) throw new Error(`"${name}" can't be a recipe's name`);
    const path = join(this.#folder(origin), `${name}.ts`);
    if (!existsSync(path)) return undefined;
    const text = normal(readFileSync(path, "utf8"));
    return { name, origin, path, text, hash: sha256(text) };
  }

  /** The recipe in use for a name: the user's, else the site's. */
  find(name: string): RecipeFile | undefined {
    return this.read(name, "own") ?? this.read(name, "site");
  }

  list(): RecipeFile[] {
    const names = new Set(
      (["own", "site"] as const).flatMap((origin) =>
        existsSync(this.#folder(origin))
          ? readdirSync(this.#folder(origin))
              .filter((f) => f.endsWith(".ts"))
              .map((f) => f.slice(0, -3))
              .filter(isRecipeName)
          : [],
      ),
    );
    return [...names].sort().map((name) => this.find(name)!);
  }

  write(name: string, origin: Origin, text: string): RecipeFile {
    if (!isRecipeName(name)) throw new Error(`"${name}" can't be a recipe's name`);
    const folder = this.#folder(origin);
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `${name}.ts`);
    writeFileSync(`${path}.new`, normal(text));
    renameSync(`${path}.new`, path);
    return this.read(name, origin)!;
  }

  remove(name: string, origin: Origin): void {
    if (!isRecipeName(name)) return;
    rmSync(join(this.#folder(origin), `${name}.ts`), { force: true });
    if (origin === "own") this.#store.setEditBase(name, undefined);
  }

  /** Makes the site's recipe the user's, to change; the original is kept to show what the site changes later. */
  edit(name: string): RecipeFile {
    const own = this.read(name, "own");
    if (own) return own;
    const site = this.read(name, "site");
    if (!site) throw new Error(`There is no recipe "${name}"`);
    this.#store.setEditBase(name, site.text);
    return this.write(name, "own", site.text);
  }
}
