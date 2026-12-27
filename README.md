# Chef

Installs the programs no package manager carries, and keeps them up to date. Each one is a small TypeScript recipe;
people share theirs at [sigmasd.github.io/chef-recipes](https://sigmasd.github.io/chef-recipes/).

![The programs installed with Chef](docs/screenshots/installed.jpg)

![Writing a recipe](docs/screenshots/editor.jpg)

## Get it

For Linux, Windows and macOS: [the latest release](https://github.com/sigmaSd/Chef/releases/latest).

## What it does

- Installs a program and its menu entry in a click, from the site or from your own recipe.
- Runs recipes in a sandbox: they can't read your files.
- Checks what it installs: the site builds every recipe twice, and Chef refuses files that differ from what it got.
- Finds updates, in the background if you like; goes back to the version before when one is bad.
- Drafts a recipe from a GitHub link, with an editor to finish and test it.
- Does it all in the terminal too: `chef help`.
- Shows the packages of other managers that know Chef, such as [rustman](https://jsr.io/@sigmasd/rustman).

## Build

With Node 24 and pnpm:

```bash
pnpm install
pnpm run dev           # run it
pnpm run install-app   # install it for you (Linux)
```

## License

[MIT](LICENSE)
