// Make the Chef in the desktop menu run this checkout (`vp run install-dev`), for working on it: every launch rebuilds the
// window and the programs (a second or so) and starts Electron on them, so what opens is always the code as it is now. A
// build that fails keeps the last one.
//   ~/.local/share/chef/dev-launch.sh           the launcher
//   ~/.local/share/applications/chef.desktop    the menu entry, pointing at it
// The `chef` command follows: the app copies its programs to the data folder when it starts (src/place.ts). `vp run
// install-app` puts the AppImage back in the menu. What is installed with Chef is shared by both, and not touched.

import { chmod, copyFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const home = process.env.HOME!;
const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const data = process.env.XDG_DATA_HOME ?? `${home}/.local/share`;
const launcher = `${data}/chef/dev-launch.sh`;
const desktop = `${home}/.local/share/applications/chef.desktop`;
const iconDir = `${home}/.local/share/icons/hicolor/scalable/apps`;

await mkdir(`${data}/chef`, { recursive: true });
await writeFile(
  launcher,
  `#!/bin/sh
# Chef from the checkout at ${root} (written by its tools/install-dev.ts;
# \`vp run install-app\` there puts the AppImage back)
cd "${root}" || exit 1
log="\${XDG_STATE_HOME:-$HOME/.local/state}/chef-dev-build.log"
mkdir -p "$(dirname "$log")"
# on failure the last build stays (see the log). The menu's PATH has no node; Chef itself is to see the PATH as it is
( PATH="$HOME/.local/share/vite-plus/bin:$PATH"; node_modules/.bin/vp build && node_modules/.bin/vp pack ) > "$log" 2>&1
exec node_modules/electron/dist/electron . "$@"
`,
);
await chmod(launcher, 0o755);
await mkdir(iconDir, { recursive: true });
await copyFile(`${root}/app/icon.svg`, `${iconDir}/chef.svg`);
await mkdir(`${home}/.local/share/applications`, { recursive: true });
await writeFile(
  desktop,
  `[Desktop Entry]
Type=Application
Name=Chef
Comment=Installs programs from recipes
Exec=${launcher} %U
Icon=chef
Terminal=false
StartupWMClass=chef
Categories=System;
`,
);
console.log(`Chef in the menu now runs ${root}:\n  ${launcher}\n  ${desktop}`);
