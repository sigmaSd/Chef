// Screenshots of the app's pages, for the README and the release notes: Electron offscreen (no window shown),
// light and/or dark, at 2× for sharp text. The app runs on sample data (started with --dev --no-window on
// scratch folders), and this opens its pages with the printed link.
//   electron tools/screenshots.ts '<link with ?k=…>' [out-dir] [name…]     (all the shots without a name)
// Only the page is captured, not the window's buttons around it. Paths of the scratch folders are rewritten
// to a plausible home folder in the page first. Edit SHOTS for the release at hand.
// No top-level await before app is ready: Electron's ESM entry would hang (app.whenReady().then(main)).

import { app, BrowserWindow, nativeTheme } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Shot {
  name: string; // file name, without extension
  path: string; // the page, on the app's origin
  theme: "light" | "dark";
  before?: string; // a script run in the page first (open a dialog, click a tab…)
}
const tab = (name: string) =>
  `[...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.startsWith("${name}")).click()`;
const SHOTS: Shot[] = [
  { name: "installed", path: "/", theme: "dark", before: tab("Installed") },
  { name: "discover", path: "/", theme: "light", before: tab("Discover") },
  {
    name: "recipe",
    path: "/",
    theme: "dark",
    before: `${tab("Discover")};
      setTimeout(() => [...document.querySelectorAll(".row-text")].find((r) => r.textContent.startsWith("ripgrep-all")).click(), 300)`,
  },
  {
    // needs the site's recipe copied into the sample data's config/recipes
    name: "own-copy",
    path: "/",
    theme: "dark",
    before: `${tab("Installed")};
      setTimeout(() => [...document.querySelectorAll(".row-text")].find((r) => r.textContent.startsWith("ripgrep-all")).click(), 300)`,
  },
  {
    name: "editor",
    path: "/",
    theme: "dark",
    before: `${tab("Discover")};
      setTimeout(() => [...document.querySelectorAll(".row-text")].find((r) => r.textContent.startsWith("zola")).click(), 300);
      setTimeout(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Edit a copy").click(), 1200)`,
  },
];
const WIDTH = 1000,
  HEIGHT = 640,
  ZOOM = 2; // the page laid out at WIDTH×HEIGHT CSS px, captured at ZOOM×
const SCRATCH = process.env.CHEF_HOME ?? tmpdir(); // where the sample data lives
const SAMPLE_HOME = "/home/alex/chef"; // what readers see instead

const [link, out = "docs/screenshots", ...names] = process.argv
  .slice(2)
  .filter((a) => !a.startsWith("-") && !a.endsWith("screenshots.ts"));
if (!link?.includes("?k=")) {
  console.error("usage: electron tools/screenshots.ts '<link printed by --dev>' [out-dir]");
  process.exit(2);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every text in the page with the scratch folder's path replaced by SAMPLE_HOME, also what the page draws later. */
const hidePaths = `(() => { const hide = () => {
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode()); ) n.nodeValue = n.nodeValue.replaceAll(${JSON.stringify(SCRATCH)}, ${JSON.stringify(SAMPLE_HOME)});
  for (const i of document.querySelectorAll("input")) i.value = i.value.replaceAll(${JSON.stringify(SCRATCH)}, ${JSON.stringify(SAMPLE_HOME)});
  };
  hide();
  // setting a text without the path again would call this for ever: only when one is there
  new MutationObserver(() => document.body.textContent.includes(${JSON.stringify(SCRATCH)}) && hide())
    .observe(document.body, { childList: true, characterData: true, subtree: true });
})()`;

async function main() {
  mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({
    show: false,
    width: WIDTH * ZOOM,
    height: HEIGHT * ZOOM,
    webPreferences: { offscreen: true, zoomFactor: ZOOM, sandbox: true, contextIsolation: true },
  });
  win.setContentSize(WIDTH * ZOOM, HEIGHT * ZOOM); // the constructor clamps the size to the screen's
  await win.loadURL(link); // the ?k= key becomes the guard's cookie in this session
  const origin = new URL(link).origin;
  for (const shot of SHOTS.filter((s) => !names.length || names.includes(s.name))) {
    nativeTheme.themeSource = shot.theme; // the page's prefers-color-scheme
    await win.loadURL(new URL(shot.path, origin).href);
    await sleep(1500); // data loaded, fonts and transitions settled
    if (shot.before) await win.webContents.executeJavaScript(shot.before);
    await sleep(shot.before ? 3000 : 0);
    await win.webContents.executeJavaScript(hidePaths);
    await sleep(300); // drawn
    const image = await win.webContents.capturePage();
    const file = join(out, `${shot.name}.jpg`); // JPEG keeps the repository small; .png for the README if preferred
    writeFileSync(file, image.toJPEG(88));
    console.log(file);
  }
  app.quit();
}

app
  .whenReady()
  .then(main)
  .catch((e: Error) => {
    console.error(e);
    app.exit(1);
  });
