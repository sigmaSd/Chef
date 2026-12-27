// The recipes people publish, as Chef reads them: an index (index.json) and the recipes' files next to it, made by the
// checks of the recipes' repository (site/). Everything here comes from the internet: it is checked before use, and a
// recipe's text must have the hash the index gives.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRecipeName, isVersion } from "./check.ts";
import type { Platform } from "./recipe.ts";
import { sha256 } from "./store.ts";

export const SITE = "https://sigmasd.github.io/chef-recipes/";

/** A verified output: this recipe, at this version, on this platform, gives this. */
export type Lock = { recipe: string; version: string; platform: Platform; output: string };

export type Published = {
  name: string;
  description: string;
  homepage: string;
  author: string;
  commands: string[];
  platforms: Platform[] | undefined;
  /** The hash of its text. */
  hash: string;
  updatedAt: number;
  locks: Lock[];
  /** Systems where its latest version didn't build when last tried: the project changed something, most likely. */
  failing: Platform[];
};

const isHash = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const line = (value: unknown) =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
        .trim()
        .slice(0, 500)
    : "";

/** Reads an index, leaving out what isn't right in it. */
export function readIndex(raw: unknown): Published[] {
  const recipes = (raw as { recipes?: unknown } | null)?.recipes;
  if (!Array.isArray(recipes)) throw new Error("The recipes' index is damaged");
  return recipes.flatMap((r: Record<string, unknown> | null) => {
    if (!r || typeof r.name !== "string" || !isRecipeName(r.name) || !isHash(r.hash)) return [];
    const hash = r.hash;
    const homepage = line(r.homepage);
    return {
      name: r.name,
      description: line(r.description),
      homepage: /^https?:\/\//.test(homepage) && URL.canParse(homepage) ? homepage : "",
      author: line(r.author),
      commands: Array.isArray(r.commands) ? r.commands.map(line).slice(0, 100) : [],
      platforms: Array.isArray(r.platforms) ? (r.platforms.map(line) as Platform[]) : undefined,
      hash,
      updatedAt: Number(r.updatedAt) || 0,
      failing: Array.isArray(r.failing) ? (r.failing.map(line) as Platform[]) : [],
      locks: (Array.isArray(r.locks) ? (r.locks as Record<string, unknown>[]) : []).flatMap((l) =>
        l && isVersion(l.version) && isHash(l.output) && typeof l.platform === "string"
          ? { recipe: hash, version: l.version, platform: l.platform as Platform, output: l.output }
          : [],
      ),
    };
  });
}

export class Site {
  #url: string;
  #cached: string;
  #index: Published[] | undefined;

  constructor(cache: string, url: string = process.env.CHEF_SITE || SITE) {
    this.#url = url.endsWith("/") ? url : `${url}/`;
    mkdirSync(cache, { recursive: true });
    this.#cached = join(cache, "index.json");
  }

  /** The index as last read; from the disk before it has been. */
  known(): Published[] {
    if (!this.#index) {
      try {
        this.#index = readIndex(JSON.parse(readFileSync(this.#cached, "utf8")));
      } catch {
        return []; // never read yet, or damaged: refresh() writes it anew
      }
    }
    return this.#index;
  }

  async refresh(signal?: AbortSignal): Promise<Published[]> {
    const response = await fetch(`${this.#url}index.json`, { signal: signal ?? AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`The recipes' site answered ${response.status}`);
    const text = await response.text();
    this.#index = readIndex(JSON.parse(text));
    writeFileSync(`${this.#cached}.new`, text);
    renameSync(`${this.#cached}.new`, this.#cached);
    return this.#index;
  }

  find(name: string): Published | undefined {
    return this.known().find((r) => r.name === name);
  }

  /** A published recipe's text. */
  async text(recipe: Published): Promise<string> {
    const response = await fetch(`${this.#url}recipes/${recipe.name}/${recipe.hash}.ts`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`The recipes' site answered ${response.status}`);
    const text = (await response.text()).replaceAll("\r\n", "\n");
    if (sha256(text) !== recipe.hash) throw new Error(`The recipe "${recipe.name}" isn't the one the site announced`);
    return text;
  }

  /** The output the site verified for this very recipe, if it did. */
  lock(recipeHash: string, name: string, version: string, platform: Platform): Lock | undefined {
    return this.find(name)?.locks.find(
      (l) => l.recipe === recipeHash && l.version === version && l.platform === platform,
    );
  }
}
