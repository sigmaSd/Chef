// Publishing a recipe: a pull request on the recipes' repository, made by the user on GitHub's own pages (which fork it
// for them), so that Chef needs no account or token.

import type { Chef } from "./engine.ts";

export const RECIPES_REPO = "sigmaSd/chef-recipes";

/** The page to open. `paste`: the recipe is already published, or too long for an address: its text is to be pasted there. */
export function publishPage(name: string, text: string, published: boolean): { url: string; paste: boolean } {
  const base = `https://github.com/${RECIPES_REPO}`;
  if (published) return { url: `${base}/edit/main/recipes/${name}.ts`, paste: true };
  const query = new URLSearchParams({ filename: `recipes/${name}.ts`, value: text });
  const url = `${base}/new/main?${query}`;
  if (url.length <= 7500) return { url, paste: false };
  return { url: `${base}/new/main?${new URLSearchParams({ filename: `recipes/${name}.ts` })}`, paste: true };
}

/** Readies the user's recipe for others: it must pass its test, in the sandbox. */
export async function preparePublish(chef: Chef, name: string): Promise<{ url: string; paste: boolean; text: string }> {
  const own = chef.library.read(name, "own");
  if (!own) throw new Error(`"${name}" isn't a recipe of yours`);
  await chef.test(name);
  return { ...publishPage(name, own.text, chef.site.find(name) !== undefined), text: own.text };
}
