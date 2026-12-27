---
name: add-recipe
description: Write or fix a recipe for Chef (personal package manager). Use when the user wants to add a program to Chef, e.g. "add X to chef", "create a chef recipe for X", or when a Chef recipe stopped working.
---

# Writing a Chef recipe

A recipe is one TypeScript file for one program. It runs on Node and fills one folder, `out`; Chef installs that folder.
The user's own recipes are in `~/.config/chef/recipes/<name>.ts` (`chef info <name>` says where). Look first whether the
site already has it: `chef search <name>`.

```ts
import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "getzola/zola";

export default defineRecipe({
  name: "zola", // lower case, the file's name
  description: "A fast static site generator",
  ...github.project(repo), // homepage, version, versions, changelog
  bin: ["zola"], // the commands, as paths in `out`; or { zola: "bin/zola" }
  platforms: ["linux-x64", "macos-arm64"], // the ones the project has files for
  build: async ({ version, platform, out }) => {
    const target = pick(platform, {
      "linux-x64": "x86_64-unknown-linux-gnu",
      "macos-arm64": "aarch64-apple-darwin",
    });
    await fetchAndExtract(github.asset(repo, version, `zola-${version}-${target}.tar.gz`), out);
  },
});
```

`"chef"` also has `download(url, file)`, `extract(archive, folder, { strip })`, `github.latest/releases/assets`,
`npm.latest`, `currentPlatform`. `fetchAndExtract` takes `{ strip: 1 }` to drop the archive's own top folder.

## Steps

1. `chef new https://github.com/owner/name` writes a draft from the project's last release. Start from it.
2. Look at the release's real files (names, what the archive holds) before changing names or paths. Don't guess.
3. A program with a window gets `desktop: { name, categories, icon }`, the icon being a file put in `out`.
4. A single file needs its executable bit: `chmodSync(join(out, "name"), 0o755)`.
5. `chef test <name>` builds it in the sandbox and installs nothing. Repeat until it passes, then `chef install <name>`.

## What a recipe can't do

It is sandboxed: no home folder, no local services, no environment. It has the internet, its work folder (the current
one) and the system's programs. Two builds of a version must give the same files to be verified on the site: write no
dates or random names into `out`.

Offer it to others with `chef publish <name>`, only when the user asks: it opens a page on GitHub for them to send.
