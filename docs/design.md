# Design

Chef installs programs that no package manager carries, from small TypeScript recipes, on Linux, macOS and Windows.
Decided with the owner on 2026-12-27; the reasons are kept here so they aren't argued again by accident.

## A recipe is a black box that fills one folder

```ts
import { defineRecipe, github } from "chef";

export default defineRecipe({
  name: "zola",
  bin: ["zola"],
  version: () => github.latest("getzola/zola"),
  build: async ({ version, platform, out }) => {
    // put anything in `out`
  },
});
```

- **Code, not data.** Recipes being TypeScript is the point of Chef.
- **One recipe, one app**, which may have several commands (`bin`).
- **Always a folder**, even for one program: one case to handle. A recipe returns no paths; Chef chooses where things go.
- `"chef"` is whatever version is installed: recipes don't pin Chef, and Chef never rewrites a recipe.
- No `postInstall`: whatever it did belongs in `build`.

## Everything a recipe runs is sandboxed

Loading the file, `version()`, `versions()` and `build()` all run in a separate process under
`@anthropic-ai/sandbox-runtime` (bubblewrap, Seatbelt, a separate Windows account). It sees the system's programs, its
own work folder and the internet. It doesn't see the home folder, other local services, the home network or the
environment. If the sandbox can't start, no recipe runs: there is no way around it.

The owner's own recipes too, with no switch to turn it off: many start as a copy of a stranger's, and a switch is what a
bad recipe would ask for. If one ever needs local files, let it read a named folder instead.

The sandbox covers the build only. **An installed app runs with all the user's rights.**

## The output is what gets verified

After `build`, Chef checks that every `bin` exists and that no link leaves the folder, then hashes names, contents, links
and executable bits (not dates). A lock says: this recipe (hash), this version, this platform gives this output (hash).
The site's checks build twice on each system and publish the lock when both agree: "verified". How the recipe got there
(fetch, curl…) doesn't matter. A matching hash proves the files are the ones checked, not that the app is safe.

## Recipes from the site, and your own

- Site recipes are read-only; an update replaces the whole file. A changed recipe always shows its diff and waits for a yes,
  since Chef can't tell a risky change from a harmless one. The old one works meanwhile.
- Editing one makes a copy that is yours and wins over the site's. Chef keeps the version it started from, and shows when
  the site's moves on. Never merged automatically.
- Pinned version, arguments, environment and desktop name are settings, not edits, so they survive recipe updates.

## One Chef, fixed folders

There used to be one Chef per script, in folders named by a hash of its path, all under `~/.cache`. Now one per user, with
groups instead (Linux paths; each system's own elsewhere):

| Folder | Contents |
|---|---|
| `~/.config/chef/recipes/` | the user's own recipes |
| `~/.local/share/chef/` | site recipes, the database, `apps/<name>/<version>/` |
| `~/.local/bin/` | links to the commands |
| `~/.cache/chef/` | downloads and work folders, safe to delete |

One folder per version gives rollback, and an update that fails leaves the old one in place.

## The site

`sigmaSd/chef-recipes` holds only recipes; its workflow runs `tools/site.ts` from this repository. Every six hours it asks
each recipe for its latest version, builds what is new twice on each system, and publishes the pages and `index.json`.
That index is the only record of what was verified: no workflow writes to the repository. GitHub mails the owner when a
recipe starts failing, once.

Publishing from Chef opens GitHub's own page with the recipe in it: Chef holds no account or token.

## Updates of programs

Chef asks hourly while it runs, and stays running when its window is closed if the user chose so. Each new version is
told once. Nothing is installed without a click. `github` in recipes reads GitHub's pages, not its API: that allows 60
questions an hour from an address.

## Other package managers

A provider is a command that answers JSON lines (`src/providers.ts`), the same protocol as in the Chef before: the ones
written for it work unchanged. They are the user's own commands, so they aren't sandboxed.

## The editor

CodeMirror, not Monaco: a tenth of the size, and recipes are one small file. It completes what `"chef"` exports.
