// The site's pages: a list to search, and a page for each recipe. What comes from recipes is text, always escaped.

import { pieces } from "../app/ui/highlight.ts";
import { RECIPES_REPO } from "../src/publish.ts";
import type { Platform } from "../src/recipe.ts";
import type { Published } from "../src/site.ts";

export const esc = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const SYSTEMS: Record<Platform, string> = {
  "linux-x64": "Linux",
  "linux-arm64": "Linux ARM",
  "macos-x64": "macOS Intel",
  "macos-arm64": "macOS",
  "windows-x64": "Windows",
  "windows-arm64": "Windows ARM",
};
const APP = "https://github.com/sigmaSd/Chef";

const page = (title: string, root: string, body: string, script = "") => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'; script-src ${script ? "'self'" : "'none'"}; base-uri 'none'; form-action 'none'">
<title>${esc(title)}</title>
<link rel="icon" href="${root}icon.svg">
<link rel="stylesheet" href="${root}style.css">
<header><a class="home" href="${root}index.html"><img src="${root}icon.svg" alt="" width="28" height="28"> Chef recipes</a>
<nav><a href="${APP}">Get Chef</a><a href="https://github.com/${RECIPES_REPO}">Source</a></nav></header>
<main>
${body}
</main>
${script}</html>
`;

const latest = (recipe: Published) => recipe.locks[0]?.version;

export const SCRIPT = `const search = document.getElementById("search");
const rows = [...document.querySelectorAll("#list > li")];
const none = document.getElementById("none");
search.addEventListener("input", () => {
  const words = search.value.toLowerCase().split(/\\s+/).filter(Boolean);
  let shown = 0;
  for (const row of rows) {
    const text = row.textContent.toLowerCase();
    row.hidden = !words.every((word) => text.includes(word));
    if (!row.hidden) shown++;
  }
  none.hidden = shown > 0;
});
`;

export function mainPage(recipes: Published[]): string {
  const rows = recipes.map(
    (
      r,
    ) => `<li><a href="r/${esc(r.name)}.html"><strong>${esc(r.name)}</strong> <small>${esc(latest(r) ?? "")}</small>${r.failing.length > 0 ? ' <small class="bad">needs a fix</small>' : ""}
<span>${esc(r.description)}</span></a></li>`,
  );
  return page(
    "Chef recipes",
    "",
    `<h1>Programs, from small recipes</h1>
<p class="lead">Each is a short TypeScript file that Chef runs in a sandbox to fetch or build a program. Here they are
built twice on each system: where both give the same files, Chef refuses any others.</p>
<input id="search" type="search" placeholder="Search ${recipes.length} recipes" aria-label="Search" autofocus>
<ul id="list">
${rows.join("\n")}
</ul>
<p id="none" hidden>No recipe has that. In Chef, New recipe writes one from a GitHub link, and Publish sends it here.</p>`,
    `<script src="search.js"></script>\n`,
  );
}

export function recipePage(recipe: Published, text: string): string {
  const name = esc(recipe.name);
  const platforms = recipe.platforms ?? (Object.keys(SYSTEMS) as Platform[]);
  const systems = platforms.flatMap((platform) => {
    if (!SYSTEMS[platform]) return [];
    const lock = recipe.locks.find((l) => l.platform === platform);
    if (recipe.failing.includes(platform))
      return `<li class="bad" title="The project changed something: the recipe needs a fix">${SYSTEMS[platform]} <small>latest version fails${lock ? `, ${esc(lock.version)} verified` : ""}</small></li>`;
    return lock
      ? `<li class="ok" title="Built twice, with the same files">${SYSTEMS[platform]} <small>${esc(lock.version)} verified</small></li>`
      : `<li>${SYSTEMS[platform]} <small>not verified</small></li>`;
  });
  const code = pieces(text)
    .map((p) => (p.class ? `<span class="${p.class}">${esc(p.text)}</span>` : esc(p.text)))
    .join("");
  const about = [
    recipe.author && `Recipe by ${esc(recipe.author)}`,
    recipe.updatedAt && `Changed ${new Date(recipe.updatedAt).toISOString().slice(0, 10)}`,
  ].filter(Boolean);
  const homepage = recipe.homepage
    ? `<p><a href="${esc(recipe.homepage)}" rel="nofollow noopener">${esc(recipe.homepage.replace(/^https?:\/\//, ""))}</a></p>`
    : "";
  return page(
    `${recipe.name} · Chef recipes`,
    "../",
    `<h1>${name}</h1>
<p class="lead">${esc(recipe.description)}</p>
${homepage}
<pre class="install">chef install ${name}</pre>
<h2>Commands</h2>
<p>${recipe.commands.map((c) => `<code>${esc(c)}</code>`).join(" ")}</p>
<h2>Systems</h2>
<ul class="systems">
${systems.join("\n")}
</ul>
<h2>Recipe</h2>
<p class="muted">${about.map((part) => `${part} · `).join("")}<a href="https://github.com/${RECIPES_REPO}/blob/main/recipes/${name}.ts">on GitHub</a></p>
<pre class="code" tabindex="0">${code}</pre>`,
  );
}

export const STYLE = `:root {
  --bg: #f5f6f8; --panel: #fff; --text: #1d2330; --muted: #646c7a; --line: #e3e6eb; --accent: #17798b;
  --bad: #c0362c; --ok: #1c7a45; --ok-soft: #e4f5ea; --chip: #eceef2;
  --string: #1c7a45; --keyword: #9333a8; --number: #b04a00; --call: #1a62b8; --name: #17798b;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #15181e; --panel: #1d2129; --text: #e4e7ec; --muted: #9aa3b2; --line: #2f3440; --accent: #3db4c8;
    --bad: #f97066; --ok: #47cd89; --ok-soft: #15301f; --chip: #2b303a;
    --string: #7fd1a0; --keyword: #d79bf0; --number: #f3a873; --call: #82b8ff; --name: #6fd0de;
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.55 system-ui, sans-serif; }
a { color: var(--accent); }
header { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 12px max(20px, calc((100% - 820px) / 2)); background: var(--panel); border-bottom: 1px solid var(--line); }
.home { display: flex; align-items: center; gap: 10px; color: inherit; font-weight: 650; text-decoration: none; }
nav { display: flex; gap: 18px; }
main { max-width: 860px; margin: 0 auto; padding: 28px 20px 60px; }
h1 { margin: 0 0 6px; font-size: 28px; overflow-wrap: anywhere; }
h2 { margin: 28px 0 8px; font-size: 17px; }
.lead { margin: 0 0 18px; color: var(--muted); }
.muted, small { color: var(--muted); }
#search { width: 100%; padding: 11px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); color: inherit; font: inherit; }
#search:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
#list { margin: 16px 0 0; padding: 0; list-style: none; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
#list a { display: block; padding: 11px 16px; color: inherit; text-decoration: none; }
#list li + li { border-top: 1px solid var(--line); }
#list a:hover { background: var(--chip); }
#list span { display: block; color: var(--muted); font-size: 15px; }
code { padding: 2px 7px; border-radius: 6px; background: var(--chip); font: 14px ui-monospace, monospace; }
pre { margin: 0; padding: 14px 16px; overflow-x: auto; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; font: 13px/1.6 ui-monospace, monospace; tab-size: 2; }
.install { font-size: 15px; user-select: all; }
.systems { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; list-style: none; }
.systems li { padding: 5px 12px; border: 1px solid var(--line); border-radius: 99px; background: var(--panel); }
.systems .ok { border-color: transparent; background: var(--ok-soft); }
.systems .ok small { color: var(--ok); }
.bad, .systems .bad small { color: var(--bad); }
.systems .bad { border-color: var(--bad); color: inherit; }
.t-comment { color: var(--muted); font-style: italic; }
.t-string { color: var(--string); }
.t-keyword { color: var(--keyword); }
.t-number { color: var(--number); }
.t-call { color: var(--call); }
.t-name { color: var(--name); }
`;
