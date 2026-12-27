// Chef's window. Locked down: no Node in the page, Chromium's sandbox, navigation only within the server, other links in
// the system's browser. Its size and place are remembered (userData/window.json).

import { app, BrowserWindow, nativeTheme, screen, shell } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contextMenu } from "./menu.ts";

// No system title bar: the page's top bar takes its place (app/ui/style.css .topbar), the window's buttons drawn over its
// right end in its colours (--panel, --text). macOS keeps its own buttons, on the left.
const TOPBAR_HEIGHT = 47; // the bar without its 1px bottom line, left visible under the buttons
const titleBar = () =>
  nativeTheme.shouldUseDarkColors
    ? { color: "#1d2129", symbolColor: "#e4e7ec", height: TOPBAR_HEIGHT }
    : { color: "#ffffff", symbolColor: "#1d2330", height: TOPBAR_HEIGHT };

/** The page's --bg, behind it while it loads: no flash. */
const background = () => (nativeTheme.shouldUseDarkColors ? "#15181e" : "#f5f6f8");

type Place = { x: number; y: number; width: number; height: number; maximized?: boolean };
const placeFile = () => join(app.getPath("userData"), "window.json");

/** Where the window was last time, if that's still on a screen. */
function lastPlace(): Place | undefined {
  let place: Place;
  try {
    place = JSON.parse(readFileSync(placeFile(), "utf8")) as Place;
  } catch {
    return undefined; // the first time
  }
  const area = screen.getDisplayMatching(place).workArea;
  const visible =
    place.x < area.x + area.width - 100 &&
    place.x + place.width > area.x + 100 &&
    place.y >= area.y - 20 &&
    place.y < area.y + area.height - 100;
  return visible ? place : undefined;
}

export function createWindow(origin: string, icon: string): BrowserWindow {
  const place = lastPlace();
  const win = new BrowserWindow({
    title: "Chef",
    width: 1060,
    height: 760,
    ...(place ? { x: place.x, y: place.y, width: place.width, height: place.height } : {}),
    minWidth: 560,
    minHeight: 420,
    icon,
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: "hidden",
    ...(process.platform === "darwin" ? {} : { titleBarOverlay: titleBar() }),
    backgroundColor: background(),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  if (place?.maximized) win.maximize();
  win.once("ready-to-show", () => win.show());

  let timer: ReturnType<typeof setTimeout> | undefined;
  const keep = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (win.isDestroyed()) return;
      try {
        writeFileSync(placeFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
      } catch {
        // not worth failing for
      }
    }, 500);
  };
  win.on("resize", keep);
  win.on("move", keep);
  win.on("maximize", keep);
  win.on("unmaximize", keep);

  const recolor = () => {
    win.setBackgroundColor(background());
    if (process.platform !== "darwin") win.setTitleBarOverlay(titleBar());
  };
  nativeTheme.on("updated", recolor);
  win.on("closed", () => nativeTheme.off("updated", recolor));

  const page = win.webContents;
  const ours = (url: string) => url === origin || url.startsWith(`${origin}/`);
  const external = (url: string) => /^https?:\/\//.test(url) && void shell.openExternal(url);
  page.setWindowOpenHandler(({ url }) => {
    if (!ours(url)) external(url);
    return { action: "deny" };
  });
  page.on("will-navigate", (event, url) => {
    if (ours(url)) return;
    event.preventDefault(); // a dropped file, a link: never in place of the page
    external(url);
  });
  page.on("context-menu", (_event, params) => contextMenu(page, params)?.popup({ window: win }));
  void win.loadURL(origin);
  return win;
}
