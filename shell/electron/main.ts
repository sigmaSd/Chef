// Chef in Electron: the shell around its server (src/server.ts), which runs here, in the main process. Only Chef's window
// may talk to it: the cookie of src/guard.ts is set in its session. All the Electron code is in this folder.
//
// --dev prints a link that opens the page in a browser; --no-window starts without a window (tests, screenshots).
// CHEF_USERDATA moves Electron's own files.

import { app, type BrowserWindow, dialog, Menu, Notification, session, shell } from "electron";
import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Chef } from "../../src/engine.ts";
import { cookieName, entryUrl, newSecret } from "../../src/guard.ts";
import { serve } from "../../src/http.ts";
import { paths } from "../../src/paths.ts";
import { cleanEnv, copyPrograms, installCommand } from "../../src/place.ts";
import { Server } from "../../src/server.ts";
import { appMenu } from "./menu.ts";
import { installNow, watchUpdates } from "./updates.ts";
import { createWindow } from "./windows.ts";

/** The application's files: the checkout, or the package; this file is dist/app/electron.mjs in both. */
const APP_DIR = fileURLToPath(new URL("../../", import.meta.url));
const DEV = process.argv.includes("--dev");
const NO_WINDOW = process.argv.includes("--no-window");

cleanEnv(process.env);
app.setAppUserModelId("io.github.sigmasd.chef"); // Windows shows no notification without it
if (process.env.CHEF_USERDATA) app.setPath("userData", process.env.CHEF_USERDATA);
// GNOME's Wayland gets a harmless line every few frames otherwise ("buggy presentation feedback")
if (app.isPackaged) app.commandLine.appendSwitch("log-level", "3");

/** What is printed also goes to userData/journal.log (restarted past 5 MB): nobody sees a desktop app's output. */
function journal(): void {
  const path = join(app.getPath("userData"), "journal.log");
  mkdirSync(app.getPath("userData"), { recursive: true });
  const big = (statSync(path, { throwIfNoEntry: false })?.size ?? 0) > 5_000_000;
  const out = createWriteStream(path, { flags: big ? "w" : "a" });
  out.write(`\n--- ${new Date().toISOString()} Chef ${app.getVersion()}\n`);
  for (const level of ["log", "warn", "error"] as const) {
    const print = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      out.write(`${args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : String(a))).join(" ")}\n`);
      print(...args);
    };
  }
}

const isFree = (port: number) =>
  new Promise<boolean>((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });

/** A port kept from one launch to the next: what the page stores belongs to its address, port included. */
async function keptPort(): Promise<number> {
  const file = join(app.getPath("userData"), "port");
  const kept = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
  if (kept >= 20_000 && kept < 32_000 && (await isFree(kept))) return kept;
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 12_000); // under every system's own range
    if (!(await isFree(port))) continue;
    writeFileSync(file, String(port));
    return port;
  }
}

let window: BrowserWindow | undefined;
let quitting = false;

function show(): void {
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
}

/** Kept while on screen: one that is collected no longer answers clicks. */
const notices = new Set<Notification>();
function notify(title: string, body: string, onClick: () => void): void {
  if (!Notification.isSupported()) return;
  const notice = new Notification({ title, body, icon: join(APP_DIR, "app", "icon.png") });
  notices.add(notice);
  notice.on("close", () => notices.delete(notice));
  notice.on("click", () => {
    notices.delete(notice);
    onClick();
  });
  notice.show();
}

async function main(): Promise<void> {
  journal();
  Menu.setApplicationMenu(appMenu());
  const windows = session.defaultSession;
  const allowed = new Set(["clipboard-sanitized-write"]);
  windows.setPermissionRequestHandler((_page, permission, done) => done(allowed.has(permission)));
  windows.setPermissionCheckHandler((_page, permission) => allowed.has(permission));

  const where = paths();
  // recipes run from a copy: a sandbox can't be shown the inside of the package (src/place.ts)
  const places = copyPrograms(where, app.getVersion());
  if (app.isPackaged && !installCommand(where, process.env.APPIMAGE ?? process.execPath))
    console.warn(`Another "chef" is in ${where.bin}: left alone`);
  const chef = new Chef(where, { ...places, node: process.execPath });

  const port = await keptPort();
  const secret = newSecret();
  const origin = `http://127.0.0.1:${port}`;
  const server = new Server({
    chef,
    version: app.getVersion(),
    secret,
    port: () => port,
    pages: join(APP_DIR, "app", "ui", "dist"),
    helpers: places.helpers!,
    shell: {
      openLink: (url) => void shell.openExternal(url),
      installUpdate: installNow,
      async saveFile(name, text) {
        const options = { defaultPath: join(app.getPath("documents"), name) };
        const { filePath } = window
          ? await dialog.showSaveDialog(window, options)
          : await dialog.showSaveDialog(options);
        if (filePath) writeFileSync(filePath, text);
        return Boolean(filePath);
      },
      async openFile() {
        const options: Electron.OpenDialogOptions = { filters: [{ name: "JSON", extensions: ["json"] }] };
        const { filePaths } = window
          ? await dialog.showOpenDialog(window, options)
          : await dialog.showOpenDialog(options);
        return filePaths[0] === undefined ? undefined : readFileSync(filePaths[0], "utf8");
      },
      isOpen: () => window?.isVisible() ?? false,
      notify: (title, text) =>
        notify(title, text, () => {
          show();
          void window?.loadURL(`${origin}/#updates`); // the same page: only its address changes
        }),
      quit: () => app.quit(),
    },
  });
  const http = await serve(server.answer, { hostname: "127.0.0.1", port });
  await windows.cookies.set({ url: origin, name: cookieName(port), value: secret, httpOnly: true, sameSite: "strict" });
  server.start();
  watchUpdates(
    (version) => server.setUpdate(version, "ready"),
    (version) => server.setUpdate(version, "out"),
  );

  let stopped = false;
  // what is under way ends or is dropped: an installed version is never half replaced (src/engine.ts)
  const stop = async () => {
    server.stopJobs();
    await Promise.race([chef.stop().catch(() => {}), new Promise((done) => setTimeout(done, 5000))]);
    stopped = true;
    http.server.closeAllConnections();
  };
  app.on("before-quit", (event) => {
    quitting = true;
    window?.hide(); // gone at once: what follows can take a moment
    if (stopped) return;
    event.preventDefault();
    void stop().then(() => app.quit());
  });
  // srt listens to these for its own cleaning, and Node then no longer quits by itself. The window isn't asked: at the end
  // of a session its processes may be gone already, and it would never answer
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void stop().then(() => app.exit(0)));
  if (DEV) console.log(`Chef: ${entryUrl(port, secret)}`);
  if (NO_WINDOW) return;
  window = createWindow(origin, join(APP_DIR, "app", "icon.png"));
  let said = false;
  window.on("close", (event) => {
    if (quitting || !chef.store.background) return;
    event.preventDefault();
    window!.hide();
    if (!said) notify("Chef keeps running", "It will tell you of new updates. Click to open it again.", show);
    said = true; // once is enough
  });
  app.on("second-instance", show);
  app.on("activate", show);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("window-all-closed", () => {
    if (!NO_WINDOW) app.quit();
  });
  app
    .whenReady()
    .then(main)
    .catch((error: Error) => {
      console.error(error);
      dialog.showErrorBox("Chef", `Chef could not start: ${error.message}`);
      app.exit(1);
    });
}
