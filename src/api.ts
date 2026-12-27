// The module recipes import as "chef". It runs inside the sandbox, with the recipe.

export { currentPlatform, defineRecipe } from "./recipe.ts";
export type { BuildContext, DesktopEntry, Platform, Recipe } from "./recipe.ts";
export { github, npm } from "./sources.ts";
