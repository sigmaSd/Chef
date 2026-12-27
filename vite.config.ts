// The whole toolchain, through Vite+ (`vp`):
//   vp pack    Chef's programs, each one file → dist/app/ (what the package ships)
//   vp check   format (Oxfmt), lint (Oxlint) and type-check (TypeScript 7) — at commit (.vite-hooks/pre-commit)
//   vp lint    lint and type-check, no formatting: while editing
//   vp test    the tests (Vitest), tests/*.test.ts

import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    printWidth: 120,
    ignorePatterns: ["app/ui/dist/**", "dist/**", "pnpm-lock.yaml", "*.md"],
  },
  lint: {
    ignorePatterns: ["app/ui/dist/**", "dist/**"],
    options: { typeAware: true, typeCheck: true },
    rules: {
      // deliberate here: untyped input (JSON, forms) is cleaned with String(x ?? "")
      "typescript/no-base-to-string": "off",
      "typescript/restrict-template-expressions": "off",
    },
  },
  staged: { "*": "vp check --fix" },
  test: {
    root: fileURLToPath(new URL(".", import.meta.url)),
    include: ["tests/*.test.ts"],
  },
});
