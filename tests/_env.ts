// Imported first by every test file: tests must never touch the user's own Chef (its recipes, its installed programs).
// ES modules run their imports in order, so this happens before anything reads the variables.

import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** This worker's own folder: test files run side by side. (Not under node_modules: Node runs no TypeScript there.) */
export const scratch = fileURLToPath(new URL(`../dist/tests/${process.env.VITEST_POOL_ID ?? 0}/`, import.meta.url));
mkdirSync(scratch, { recursive: true });
process.env.CHEF_HOME = scratch;
