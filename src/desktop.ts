import * as path from "@std/path";
import { ensureDirSync } from "@std/fs";
import type { Recipe } from "../mod.ts";
import {
  Colors,
  getExt,
  isThemeIconName,
  quoteDesktopExecArg,
} from "./internal_utils.ts";
import { expect, isUrl } from "./utils.ts";
import type { ChefDatabase } from "./database.ts";

/**
 * Manages desktop file creation and removal for installed binaries
 */
export class DesktopFileManager {
  constructor(
    private iconsPath: string,
    private chefPath: string,
    private recipes: Recipe[],
    private appId: string,
    private scriptName: string,
    private database?: ChefDatabase,
  ) {}

  /**
   * Create a desktop file for a binary
   */
  async create(
    name: string,
    options: {
      terminal?: boolean;
      icon?: string;
    },
  ) {
    if (Deno.build.os !== "linux") return;
    const recipe = this.recipes.find((r) => r.name === name);
    if (!recipe) {
      console.error(
        `%cBinary ${name} is not installed`,
        `color: ${Colors.lightRed}`,
      );
      return;
    }

    const desktopDir = path.join(
      Deno.env.get("HOME") ?? expect("HOME env var not set"),
      ".local/share/applications",
    );
    ensureDirSync(desktopDir);
    ensureDirSync(this.iconsPath);

    const desktopId = recipe.desktopFile?.id;
    const iconId = desktopId;
    let finalIcon = options.icon ?? recipe.desktopFile?.icon ??
      recipe.desktopFile?.iconPath;
    const themeIcon = finalIcon !== undefined && isThemeIconName(finalIcon);

    if (iconId && !themeIcon) {
      const iconSource = options.icon ?? recipe.desktopFile?.icon ??
        recipe.desktopFile?.iconPath;
      if (iconSource) {
        const iconExt = await getExt(iconSource);
        const sizeDir = iconExt === ".svg" ? "scalable" : "512x512";
        const systemIconDir = path.join(
          Deno.env.get("HOME") ?? expect("HOME env var not set"),
          `.local/share/icons/hicolor/${sizeDir}/apps`,
        );
        ensureDirSync(systemIconDir);

        const destIconPath = path.join(systemIconDir, `${iconId}${iconExt}`);
        try {
          const bytes = await fetch(
            isUrl(iconSource) ? iconSource : `file://${iconSource}`,
          ).then((r) => r.bytes());
          await Deno.writeFile(destIconPath, bytes);
          finalIcon = iconId;
        } catch (e) {
          console.error(
            `%cFailed to install icon: ${e instanceof Error ? e.message : e}`,
            `color: ${Colors.lightRed}`,
          );
          finalIcon = recipe.desktopFile?.icon ?? recipe.desktopFile?.iconPath;
        }
      }
    } else if (
      !themeIcon &&
      (options.icon || recipe.desktopFile?.icon || recipe.desktopFile?.iconPath)
    ) {
      const iconProvidedPath = options.icon ?? recipe.desktopFile?.icon ??
        recipe.desktopFile?.iconPath ?? expect("icon path missing");
      const iconExt = await getExt(iconProvidedPath);
      const iconFileName = `${name}-icon${iconExt}`;
      const iconPath = path.join(this.iconsPath, iconFileName);

      try {
        await fetch(
          isUrl(iconProvidedPath)
            ? iconProvidedPath
            : `file://${iconProvidedPath}`,
        )
          .then((r) => r.bytes())
          .then((bytes) => Deno.writeFileSync(iconPath, bytes));
        finalIcon = iconPath;
      } catch (e) {
        console.error(
          `%cFailed to copy icon file: ${e instanceof Error ? e.message : e}`,
          `color: ${Colors.lightRed}`,
        );
        finalIcon = recipe.desktopFile?.icon ?? recipe.desktopFile?.iconPath;
      }
    }

    const desktopFile = this.generateDesktopFileContent(
      name,
      recipe,
      recipe.desktopFile?.terminal ?? options.terminal ?? false,
      finalIcon,
    );

    const desktopFileName = desktopId
      ? `${desktopId}.desktop`
      : `${name}.desktop`;
    const desktopPath = path.join(desktopDir, desktopFileName);
    await Deno.writeTextFile(desktopPath, desktopFile);
    await Deno.chmod(desktopPath, 0o755);
    console.log(
      `%cCreated desktop file for ${name}`,
      `color: ${Colors.lightGreen}`,
    );
  }

  /**
   * Install Chef GUI as a desktop application
   */
  async installGui() {
    if (Deno.build.os !== "linux") return;
    const desktopDir = path.join(
      Deno.env.get("HOME") ?? expect("HOME env var not set"),
      ".local/share/applications",
    );
    const iconDir = path.join(
      Deno.env.get("HOME") ?? expect("HOME env var not set"),
      ".local/share/icons/hicolor/scalable/apps",
    );
    ensureDirSync(desktopDir);
    ensureDirSync(iconDir);

    let iconValue = "package-x-generic";

    // Try to find and copy the chef icon
    try {
      // Default icon name in the distro
      const defaultAppId = "io.github.sigmasd.chef";
      const svgUrl = new URL(`../distro/${defaultAppId}.svg`, import.meta.url);
      const destIconPath = path.join(iconDir, `${this.appId}.svg`);

      const response = await fetch(svgUrl);
      if (response.ok) {
        const bytes = await response.bytes();
        await Deno.writeFile(destIconPath, bytes);
        iconValue = this.appId;
      }
    } catch {
      // Fallback to generic icon if icon not found
    }

    const desktopPath = path.join(desktopDir, `${this.appId}.desktop`);
    await Deno.writeTextFile(desktopPath, this.guiDesktopContent(iconValue));
    await Deno.chmod(desktopPath, 0o755);
    console.log(
      `%cChef GUI installed as a desktop application`,
      `color: ${Colors.lightGreen}`,
    );
    console.log(
      `%cDesktop file: ${desktopPath}`,
      `color: ${Colors.blueMarine}`,
    );
  }

  /**
   * Point an already installed Chef GUI desktop file at the current launcher,
   * so launching it from the app menu runs the same Chef version as the CLI
   */
  async refreshGui() {
    if (Deno.build.os !== "linux") return;
    const desktopPath = path.join(
      Deno.env.get("HOME") ?? expect("HOME env var not set"),
      ".local/share/applications",
      `${this.appId}.desktop`,
    );
    let content: string;
    try {
      content = await Deno.readTextFile(desktopPath);
    } catch {
      return;
    }
    const iconValue = content.match(/^Icon=(.*)$/m)?.[1] ??
      "package-x-generic";
    const newContent = this.guiDesktopContent(iconValue);
    if (newContent !== content) {
      await Deno.writeTextFile(desktopPath, newContent);
    }
  }

  private guiDesktopContent(iconValue: string): string {
    const baseName = this.scriptName.split("-").slice(0, -1).join("-") ||
      this.scriptName;
    const isLocal = this.chefPath.startsWith("file://") &&
      baseName !== "chefjsrdefault";
    const isStandardName = baseName === "chef" || baseName === "mod" ||
      baseName === "default" || baseName === "chefjsrdefault" ||
      baseName === "cheflocaldefault";

    const displayName = isStandardName
      ? (isLocal ? "Chef (Local)" : "Chef")
      : `Chef (${baseName})`;

    // The default script pins the chef version and only the launcher installed
    // by `deno install` bumps it, so launch through it to pick up updates
    const launcher = baseName === "chefjsrdefault"
      ? this.findLauncher()
      : undefined;
    const exec = launcher
      ? `"${launcher}" gui`
      : `deno run ${this.getConfigArg()}-A --minimum-dependency-age=0 ${this.chefPath} gui`;

    return `[Desktop Entry]
Name=${displayName}
Exec=${exec}
Type=Application
Terminal=false
Comment=Personal Package Manager
Categories=System;
Icon=${iconValue}`;
  }

  /**
   * Find the script `deno install` created for chef, preferring one named chef
   */
  private findLauncher(): string | undefined {
    const installRoot = Deno.env.get("DENO_INSTALL_ROOT") ??
      path.join(
        Deno.env.get("HOME") ?? expect("HOME env var not set"),
        ".deno",
      );
    const binDir = path.join(installRoot, "bin");
    const launchers: string[] = [];
    try {
      for (const entry of Deno.readDirSync(binDir)) {
        if (!entry.isFile) continue;
        const launcherPath = path.join(binDir, entry.name);
        // Launchers are tiny shell scripts, skip real binaries like deno
        if (Deno.statSync(launcherPath).size > 4096) continue;
        const content = Deno.readTextFileSync(launcherPath);
        if (/['"]jsr:@sigmasd\/chef(@[^'"\/]*)?['"]/.test(content)) {
          launchers.push(launcherPath);
        }
      }
    } catch {
      return undefined;
    }
    return launchers.find((l) => path.basename(l) === "chef") ??
      launchers.sort()[0];
  }

  private getConfigArg(): string {
    if (!import.meta.url.startsWith("file://")) {
      return "";
    }

    try {
      const configUrl = new URL("../deno.json", import.meta.url);
      const configPath = path.fromFileUrl(configUrl);
      Deno.statSync(configPath);
      return `--config ${configPath} `;
    } catch {
      return "";
    }
  }

  /**
   * Uninstall Chef GUI desktop application
   */
  uninstallGui() {
    if (Deno.build.os !== "linux") return;
    const desktopPath = path.join(
      Deno.env.get("HOME") ?? expect("HOME env var not set"),
      ".local/share/applications",
      `${this.appId}.desktop`,
    );

    // Remove icon if it exists
    try {
      const iconPath = path.join(
        Deno.env.get("HOME") ?? expect("HOME env var not set"),
        ".local/share/icons/hicolor/scalable/apps",
        `${this.appId}.svg`,
      );
      Deno.removeSync(iconPath);
    } catch {
      // Ignore
    }

    try {
      Deno.removeSync(desktopPath);
      console.log(
        `%cChef GUI uninstalled successfully`,
        `color: ${Colors.lightGreen}`,
      );
    } catch {
      console.error(
        `%cChef GUI is not installed as a desktop application`,
        `color: ${Colors.lightRed}`,
      );
    }
  }

  /**
   * Remove a desktop file for a binary
   */
  remove(name: string, options: { silent?: boolean } = {}) {
    if (Deno.build.os !== "linux") return;

    const entry = this.database?.getEntry(name);
    const desktopId = entry?.desktopId;
    const desktopFileName = desktopId
      ? `${desktopId}.desktop`
      : `${name}.desktop`;

    const desktopPath = path.join(
      Deno.env.get("HOME") ?? expect("HOME env var not set"),
      ".local/share/applications",
      desktopFileName,
    );

    // Remove system icon by desktopId from DB
    this.removeSystemIcon(name);

    // Remove internal icon if it exists
    this.removeIcon(name);

    try {
      Deno.removeSync(desktopPath);
      if (!options.silent) {
        console.log(
          `%cRemoved desktop file for ${name}`,
          `color: ${Colors.lightGreen}`,
        );
      }
    } catch {
      if (!options.silent) {
        console.error(
          `%cNo desktop file found for ${name}`,
          `color: ${Colors.lightRed}`,
        );
      }
    }
  }

  /**
   * Remove system icon file by iconId stored in DB
   */
  private removeSystemIcon(name: string) {
    const entry = this.database?.getEntry(name);
    const desktopId = entry?.desktopId;
    if (!desktopId) return;

    const home = Deno.env.get("HOME") ?? expect("HOME env var not set");
    for (const sizeDir of ["scalable", "512x512"]) {
      for (const ext of [".svg", ".png", ".jpg", ".jpeg", ".ico"]) {
        try {
          const iconPath = path.join(
            home,
            `.local/share/icons/hicolor/${sizeDir}/apps`,
            `${desktopId}${ext}`,
          );
          Deno.removeSync(iconPath);
          return;
        } catch {
          continue;
        }
      }
    }
  }

  /**
   * Generate desktop file content
   */
  private generateDesktopFileContent(
    name: string,
    recipe: Recipe,
    terminal: boolean,
    icon?: string,
  ): string {
    let exec = recipe.provider
      ? `${recipe.name}`
      : `deno run ${this.getConfigArg()}-A --minimum-dependency-age=0 ${this.chefPath} run ${recipe.name}`;

    const args = recipe.desktopFile?.args;
    if (args && args.length > 0) {
      exec = `${exec} ${args.map(quoteDesktopExecArg).join(" ")}`;
    }

    const envVars = recipe.desktopFile?.env;
    if (envVars && Object.keys(envVars).length > 0) {
      const envPrefix = Object.entries(envVars)
        .map(([k, v]) => `${k}=${v}`)
        .join(" ");
      exec = `env ${envPrefix} ${exec}`;
    }

    return `[Desktop Entry]
Name=${recipe.desktopFile?.name ?? name}
Exec=${exec}
Type=Application
Terminal=${terminal}
${recipe.desktopFile?.comment ? `Comment=${recipe.desktopFile.comment}` : ""}
${
      recipe.desktopFile?.categories
        ? `Categories=${recipe.desktopFile.categories}`
        : ""
    }
${icon ? `Icon=${icon}` : ""}`;
  }

  /**
   * Remove icon file for a binary
   */
  private removeIcon(name: string) {
    const iconBasePath = path.join(this.iconsPath, `${name}-icon`);
    for (const ext of [".png", ".jpg", ".jpeg", ".svg", ".ico"]) {
      try {
        Deno.removeSync(iconBasePath + ext);
        break;
      } catch {
        continue;
      }
    }
  }

  /**
   * Check if a desktop file exists for a binary
   */
  exists(name: string): boolean {
    if (Deno.build.os !== "linux") return false;
    const entry = this.database?.getEntry(name);
    const desktopId = entry?.desktopId;
    const desktopFileName = desktopId
      ? `${desktopId}.desktop`
      : `${name}.desktop`;
    const desktopPath = path.join(
      Deno.env.get("HOME") ?? expect("HOME env var not set"),
      ".local/share/applications",
      desktopFileName,
    );
    try {
      Deno.statSync(desktopPath);
      return true;
    } catch {
      return false;
    }
  }
}
