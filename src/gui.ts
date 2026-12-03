import {
  AboutWindow,
  AlertDialog,
  Application,
  ApplicationWindow,
  Box,
  Builder,
  Button,
  CheckButton,
  CssProvider,
  Entry,
  EventControllerKey,
  ExpanderRow,
  Image,
  Key,
  Label,
  ListBox,
  ListBoxRow,
  MenuButton,
  ModifierType,
  Popover,
  ProgressBar,
  ScrolledWindow,
  SearchBar,
  SearchEntry,
  SizeGroup,
  StyleContext,
  StyleProviderPriority,
  TextView,
  ToggleButton,
  ViewStack,
} from "@sigmasd/gtk/gtk4";
import { EventLoop } from "@sigmasd/gtk/eventloop";
import { Menu, Notification, SimpleAction } from "@sigmasd/gtk/gio";
import { decodeBase64 } from "@std/encoding/base64";
import { TextLineStream } from "@std/streams/text-line-stream";
import type { ChefInternal } from "./chef-internal.ts";
import type { Recipe } from "../mod.ts";
import { setStatusListener } from "./dax_wrapper.ts";
import { expect } from "./utils.ts";
import { isDesktopFieldCode } from "./internal_utils.ts";
import guiUiJson from "./ui/gen/gui.json" with { type: "json" };
import recipeRowUiJson from "./ui/gen/recipe_row.json" with { type: "json" };

export async function startGui(chef: ChefInternal) {
  const appId = chef.getAppId();
  Application.setName(`Chef - ${chef.scriptName}`);
  const app = new Application(appId, 0);

  app.register();
  if (app.getIsRemote()) {
    console.log("Another instance is already running. Focusing it.");
    app.activate();
    return;
  }

  const startTime = new Date();
  const eventLoop = new EventLoop();

  let window: ApplicationWindow | null = null;

  app.onActivate(() => {
    if (window) {
      app.withdrawNotification("chef-background");
      window.present();
      return;
    }
    const builder = new Builder();
    const uiData = new TextDecoder().decode(decodeBase64(guiUiJson.value));
    builder.addFromString(uiData);

    window = builder.get("window", ApplicationWindow) ?? expect(
      "missing window",
    );
    // Setting hide-on-close to true ensures that the window is just hidden by default
    // when clicking the close button.
    window.setHideOnClose(true);
    const versionLabel = builder.get("version_label", Label) ?? expect(
      "missing version_label",
    );
    const updateAllBtn = builder.get("update_all_btn", Button) ?? expect(
      "missing update_all_btn",
    );
    const editRecipesBtn = builder.get("edit_recipes_btn", Button) ?? expect(
      "missing edit_recipes_btn",
    );
    const cancelBtn = builder.get("cancel_btn", Button) ?? expect(
      "missing cancel_btn",
    );
    const listBox = builder.get("list_box", ListBox) ??
      expect("missing list_box");
    const headerRow = builder.get("header_row", ListBoxRow) ?? expect(
      "missing header_row",
    );
    // Recipe names are left aligned, keep their column title with them
    (builder.get("header_name", Label) ?? expect("missing header_name"))
      .setXalign(0);
    const editorEntry = builder.get("editor_entry", Entry) ?? expect(
      "missing editor_entry",
    );
    const terminalEntry = builder.get("terminal_entry", Entry) ?? expect(
      "missing terminal_entry",
    );
    const backgroundBtn = builder.get("background_btn", CheckButton) ?? expect(
      "missing background_btn",
    );
    const autoUpdateBtn = builder.get("auto_update_btn", CheckButton) ?? expect(
      "missing auto_update_btn",
    );
    const notificationBtn = builder.get("notification_btn", CheckButton) ??
      expect(
        "missing notification_btn",
      );
    const settingsPopover = builder.get("settings_popover", Popover) ?? expect(
      "missing settings_popover",
    );
    const saveSettingsBtn = builder.get("save_settings_btn", Button) ?? expect(
      "missing save_settings_btn",
    );
    const statusLabel = builder.get("status_label", Label) ?? expect(
      "missing status_label",
    );
    const progressBar = builder.get("progress_bar", ProgressBar) ?? expect(
      "missing progress_bar",
    );

    const searchBtn = builder.get("search_btn", ToggleButton) ?? expect(
      "missing search_btn",
    );
    const offlineIndicator = builder.get("offline_indicator", Image) ?? expect(
      "missing offline_indicator",
    );
    const exitBtn = builder.get("exit_btn", Button) ?? expect(
      "missing exit_btn",
    );
    const refreshBtn = builder.get("refresh_btn", Button) ?? expect(
      "missing refresh_btn",
    );
    const updatesOnlyBtn = builder.get("updates_only_btn", ToggleButton) ??
      expect(
        "missing updates_only_btn",
      );
    const searchBar = builder.get("search_bar", SearchBar) ?? expect(
      "missing search_bar",
    );
    const searchEntry = builder.get("search_entry", SearchEntry) ?? expect(
      "missing search_entry",
    );

    const stack = builder.get("stack", ViewStack) ?? expect("missing stack");
    const backBtn = builder.get("back_btn", Button) ??
      expect("missing back_btn");
    const hamburgerMenuModel = builder.get("hamburger_menu_model", Menu) ??
      expect(
        "missing hamburger_menu_model",
      );
    const scrollBottomBtn = builder.get("scroll_bottom_btn", Button) ?? expect(
      "missing scroll_bottom_btn",
    );
    const logScrolled = builder.get("log_scrolled", ScrolledWindow) ?? expect(
      "missing log_scrolled",
    );
    const logView = builder.get("log_view", TextView) ?? expect(
      "missing log_view",
    );
    const exitConfirmDialog = builder.get(
      "exit_confirm_dialog",
      AlertDialog,
    ) ?? expect("missing exit_confirm_dialog");

    const providersListBox = builder.get("providers_list_box", ListBox) ??
      expect("missing providers_list_box");
    const providerNameEntry = builder.get("provider_name_entry", Entry) ??
      expect("missing provider_name_entry");
    const providerCommandEntry = builder.get("provider_command_entry", Entry) ??
      expect("missing provider_command_entry");
    const addProviderBtn = builder.get("add_provider_btn", Button) ?? expect(
      "missing add_provider_btn",
    );

    searchBar.connectEntry(searchEntry);
    searchBar.setKeyCaptureWidget(window);

    searchBtn.onToggled(() => {
      searchBar.setSearchMode(searchBtn.getActive());
    });

    searchBar.onNotify("search-mode-enabled", () => {
      searchBtn.setActive(searchBar.getSearchMode());
    });

    const updateMenu = (page: string) => {
      hamburgerMenuModel.removeAll();
      if (page === "recipes") {
        hamburgerMenuModel.append("Refresh Recipes (Ctrl+R)", "win.refresh");
      }
      hamburgerMenuModel.append(
        page === "providers"
          ? "Show Recipes (Ctrl+P)"
          : "Manage Providers (Ctrl+P)",
        "win.toggle-providers",
      );
      hamburgerMenuModel.append(
        page === "logs" ? "Show Recipes (Ctrl+L)" : "Show Logs (Ctrl+L)",
        "win.toggle-logs",
      );
      hamburgerMenuModel.append("About Chef", "win.about");
      hamburgerMenuModel.append("Exit (Ctrl+Q)", "win.quit");
    };

    const toggleLogs = () => {
      const isLogsPage = stack.getVisibleChildName() === "logs";
      if (isLogsPage) {
        stack.setVisibleChildName("recipes");
        backBtn.setVisible(false);
        updateMenu("recipes");
      } else {
        stack.setVisibleChildName("logs");
        backBtn.setVisible(true);
        updateMenu("logs");
      }
    };

    const toggleProviders = () => {
      const isProvidersPage = stack.getVisibleChildName() === "providers";
      if (isProvidersPage) {
        stack.setVisibleChildName("recipes");
        backBtn.setVisible(false);
        updateMenu("recipes");
      } else {
        stack.setVisibleChildName("providers");
        backBtn.setVisible(true);
        updateMenu("providers");
        void refreshProvidersList();
      }
    };

    scrollBottomBtn.onClick(() => {
      const adj = logScrolled.getVadjustment();
      adj.setValue(adj.getUpper() - adj.getPageSize());
    });

    const toggleLogsAction = new SimpleAction("toggle-logs");
    toggleLogsAction.connect("activate", toggleLogs);
    window.addAction(toggleLogsAction);
    app.setAccelsForAction("win.toggle-logs", ["<Control>l"]);

    const toggleProvidersAction = new SimpleAction("toggle-providers");
    toggleProvidersAction.connect("activate", toggleProviders);
    window.addAction(toggleProvidersAction);
    app.setAccelsForAction("win.toggle-providers", ["<Control>p"]);

    const refreshProvidersList = async () => {
      providersListBox.removeAll();

      const installedProviders = chef.getProviders();

      // Show installed providers
      if (installedProviders.length > 0) {
        const header = new Label("<b>Installed Providers</b>");
        header.setUseMarkup(true);
        header.setMarginTop(10);
        header.setMarginBottom(10);
        header.setHalign(3); // Start
        providersListBox.append(header);

        for (const p of installedProviders) {
          const row = new ListBoxRow();
          const box = new Box(0, 10);
          box.setMarginTop(10);
          box.setMarginBottom(10);
          box.setMarginStart(10);
          box.setMarginEnd(10);

          const nameLabel = new Label(`<b>${p.name}</b>`);
          nameLabel.setUseMarkup(true);
          nameLabel.setHalign(3);
          box.append(nameLabel);

          const cmdLabel = new Label(p.command);
          cmdLabel.setHalign(3);
          cmdLabel.setHexpand(true);
          cmdLabel.setEllipsize(3); // End
          box.append(cmdLabel);

          const removeBtn = new Button();
          removeBtn.setLabel("Remove");
          removeBtn.addCssClass("destructive-action");
          removeBtn.onClick(() => {
            chef.removeProvider(p.name);
            void refreshProvidersList();
            void onRefresh(); // Refresh recipes to remove provider's apps
          });
          box.append(removeBtn);

          row.setChild(box);
          providersListBox.append(row);
        }
      }

      // Fetch from JSR
      const header = new Label("<b>Discover Providers (JSR)</b>");
      header.setUseMarkup(true);
      header.setMarginTop(20);
      header.setMarginBottom(10);
      header.setHalign(3);
      providersListBox.append(header);

      try {
        const response = await fetch(
          "https://api.jsr.io/scopes/sigmasd/packages/chef/dependents",
        );
        if (response.ok) {
          const data = await response.json();
          // Assume data is an array of package objects
          interface JsrPackage {
            scope: string;
            package: string;
            description?: string;
          }
          const dependents: JsrPackage[] = data.items || [];

          for (const pkg of dependents) {
            const fullName = `@${pkg.scope}/${pkg.package}`;
            const isInstalled = installedProviders.some((p) =>
              p.name === pkg.package
            );

            const row = new ListBoxRow();
            const box = new Box(0, 10);
            box.setMarginTop(10);
            box.setMarginBottom(10);
            box.setMarginStart(10);
            box.setMarginEnd(10);

            const nameLabel = new Label(`<b>${pkg.package}</b>`);
            nameLabel.setUseMarkup(true);
            nameLabel.setHalign(3);
            nameLabel.setTooltipText(fullName);
            box.append(nameLabel);

            const descLabel = new Label(pkg.description || "No description");
            descLabel.setHalign(3);
            descLabel.setHexpand(true);
            descLabel.setEllipsize(3);
            box.append(descLabel);

            // Try to fetch description asynchronously
            void (async () => {
              try {
                const pkgResponse = await fetch(
                  `https://api.jsr.io/scopes/${pkg.scope}/packages/${pkg.package}`,
                );
                if (pkgResponse.ok) {
                  const pkgData = await pkgResponse.json();
                  if (pkgData.description) {
                    descLabel.setText(pkgData.description);
                  }
                }
              } catch {
                // Ignore
              }
            })();

            if (!isInstalled) {
              const installBtn = new Button();
              installBtn.setLabel("Install");
              installBtn.addCssClass("suggested-action");
              installBtn.onClick(() => {
                chef.addProvider(pkg.package, `deno run -A jsr:${fullName}`);
                void refreshProvidersList();
                void onRefresh();
              });
              box.append(installBtn);
            } else {
              const installedLabel = new Label("Installed");
              installedLabel.addCssClass("dim-label");
              box.append(installedLabel);
            }

            row.setChild(box);
            providersListBox.append(row);
          }
        }
      } catch (e) {
        console.error("Failed to fetch providers from JSR:", e);
        providersListBox.append(new Label("Failed to fetch from JSR"));
      }
    };

    addProviderBtn.onClick(() => {
      const name = providerNameEntry.getText().trim();
      const command = providerCommandEntry.getText().trim();
      if (name && command) {
        chef.addProvider(name, command);
        providerNameEntry.setText("");
        providerCommandEntry.setText("");
        void refreshProvidersList();
        void onRefresh();
      }
    });

    const aboutAction = new SimpleAction("about");
    aboutAction.connect("activate", () => {
      const about = new AboutWindow();
      if (window) {
        about.setTransientFor(window);
      }
      about.setApplicationName("Chef");
      about.setApplicationIcon(appId);
      about.setDeveloperName("sigmaSd");
      about.setVersion(chef.chefVersion);
      about.setWebsite("https://github.com/sigmaSd/Chef");
      about.setIssueUrl("https://github.com/sigmaSd/Chef/issues");
      about.setLicenseType(7); // MIT
      about.present();
    });
    window.addAction(aboutAction);

    const quit = () => {
      const doQuit = () => {
        if (logProcess) {
          try {
            logProcess.kill();
          } catch {
            // Ignore
          }
        }
        Deno.exit(0);
      };

      if (chef.getStayInBackground()) {
        exitConfirmDialog.choose(window, null, (response) => {
          if (response === "exit") {
            doQuit();
          }
        });
      } else {
        doQuit();
      }
    };

    exitBtn.onClick(quit);

    const quitAction = new SimpleAction("quit");
    quitAction.connect("activate", quit);
    window.addAction(quitAction);
    app.setAccelsForAction("win.quit", ["<Control>q"]);

    backBtn.onClick(() => {
      const page = stack.getVisibleChildName();
      if (page === "logs") {
        toggleLogs();
      } else if (page === "providers") {
        toggleProviders();
      }
    });

    const logBuffer = logView.getBuffer();
    let logProcess: Deno.ChildProcess | null = null;

    const startLogging = async () => {
      try {
        // Format start time for journalctl --since "YYYY-MM-DD HH:MM:SS"
        const format = (d: Date) =>
          `${d.getFullYear()}-${
            (d.getMonth() + 1).toString().padStart(2, "0")
          }-${d.getDate().toString().padStart(2, "0")} ${
            d.getHours().toString().padStart(2, "0")
          }:${d.getMinutes().toString().padStart(2, "0")}:${
            d.getSeconds().toString().padStart(2, "0")
          }`;

        const since = format(startTime);

        const command = new Deno.Command("journalctl", {
          args: [
            "-f",
            "-a", // Show blob data
            "-o",
            "cat",
            "-t",
            `${appId}.desktop`,
            "--since",
            since,
          ],
          stdout: "piped",
          stderr: "piped",
        });

        logProcess = command.spawn();

        const stream = logProcess.stdout
          .pipeThrough(new TextDecoderStream())
          .pipeThrough(new TextLineStream());

        const ansiRegex =
          // deno-lint-ignore no-control-regex
          /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

        for await (const line of stream) {
          const cleanLine = line.replace(ansiRegex, "");
          const iter = logBuffer.getEndIter();
          logBuffer.insert(iter, cleanLine + "\n");

          // Auto scroll to bottom
          const adj = logScrolled.getVadjustment();
          adj.setValue(adj.getUpper() - adj.getPageSize());
        }
      } catch (e) {
        console.error("Failed to start logging:", e);
      }
    };

    // Logging starts immediately in background
    void startLogging();

    const applyFilters = () => {
      const filterText = searchEntry.getText().toLowerCase();
      const updatesOnly = updatesOnlyBtn.getActive();

      // Track which expanders should be visible
      const expanderVisibility = new Map<ExpanderRow, boolean>();

      let updateCount = 0;
      const countedGroups = new Set<string>();
      for (const r of recipeRows) {
        if (r.isInstalled && r.hasUpdate) {
          const groupKey = r.group && `${r.provider}/${r.group}`;
          if (!groupKey || !countedGroups.has(groupKey)) {
            if (groupKey) countedGroups.add(groupKey);
            updateCount++;
          }
        }

        const matchesSearch = !filterText ||
          r.name.toLowerCase().includes(filterText);
        const matchesUpdate = !updatesOnly || (r.isInstalled && r.hasUpdate);
        const matches = matchesSearch && matchesUpdate;

        r.row.setVisible(matches);
        if (matches) {
          expanderVisibility.set(r.expanderRow, true);
        }
      }

      // Set visibility of expanders based on their children
      for (const r of recipeRows) {
        r.expanderRow.setVisible(!!expanderVisibility.get(r.expanderRow));
      }

      for (const g of groupRows) {
        g.refresh(
          recipeRows.filter((r) =>
            r.provider === g.provider && r.group === g.group
          ),
        );
      }

      updateAllBtn.setLabel(updatesOnly ? "Update Available" : "Update All");

      if (updateCount > 0) {
        updatesOnlyBtn.setVisible(true);
        updatesOnlyBtn.addCssClass("warning");
        updatesOnlyBtn.setTooltipText(
          `Show updates only (${updateCount} available)`,
        );
      } else {
        updatesOnlyBtn.setVisible(false);
        if (!chef.isBusy) {
          updatesOnlyBtn.setActive(false);
        }
      }
    };

    updatesOnlyBtn.onToggled(applyFilters);

    const nameGroup = builder.get("name_group", SizeGroup) ?? expect(
      "missing name_group",
    );
    const versionGroup = builder.get("version_group", SizeGroup) ?? expect(
      "missing version_group",
    );
    const latestVersionGroup = builder.get("latest_version_group", SizeGroup) ??
      expect("missing latest_version_group");
    const statusGroup = builder.get("status_group", SizeGroup) ?? expect(
      "missing status_group",
    );
    const actionsGroup = builder.get("actions_group", SizeGroup) ?? expect(
      "missing actions_group",
    );

    let abortController: AbortController | null = null;
    const recipeRows: {
      row: ListBoxRow;
      setSensitive: (sensitive: boolean) => void;
      updateRunningStatus: (running: boolean) => void;
      updateStatusLabel: (text: string) => void;
      setGrouped: () => void;
      update: () => Promise<void>;
      installVersion: (version: string) => Promise<void>;
      install: () => Promise<void>;
      reinstall: () => Promise<void>;
      remove: () => Promise<void>;
      cancel: () => void;
      openChangelog: () => void;
      hasChangelog: boolean;
      isRunning?: boolean;
      busyStatus?: string;
      name: string;
      provider: string;
      group?: string;
      expanderRow: ExpanderRow;
      isInstalled: boolean;
      hasUpdate: boolean;
      latestVersion?: string;
      isBusy: boolean;
      updateStatus: () => Promise<void>;
      updateStatusPromise: Promise<void>;
      cleanup?: () => void;
    }[] = [];
    const groupRows: ReturnType<typeof createGroupRow>[] = [];

    searchEntry.onChanged(applyFilters);

    versionLabel.setText(`v${chef.chefVersion}`);

    const resetSettings = () => {
      editorEntry.setText(chef.getEditorCommand());
      void chef.getTerminalCommand().then((cmd) => terminalEntry.setText(cmd));
      backgroundBtn.setActive(chef.getStayInBackground());
      autoUpdateBtn.setActive(chef.getAutoUpdateCheck());
      notificationBtn.setActive(chef.getBackgroundUpdateNotification());
    };

    resetSettings();
    settingsPopover.onNotify("visible", () => {
      if (settingsPopover.getVisible()) {
        resetSettings();
      }
    });

    saveSettingsBtn.onClick(() => {
      chef.setEditorCommand(editorEntry.getText());
      chef.setTerminalCommand(terminalEntry.getText());
      chef.setStayInBackground(backgroundBtn.getActive());
      chef.setAutoUpdateCheck(autoUpdateBtn.getActive());
      chef.setBackgroundUpdateNotification(notificationBtn.getActive());
      settingsPopover.popdown();
    });

    const refreshList = async (
      skipProviderRefresh = false,
      signal?: AbortSignal,
    ) => {
      if (!skipProviderRefresh) {
        statusLabel.setText("Refreshing recipes...");
        await chef.refreshRecipes(signal);
      }

      // Call cleanup for each row to disconnect signals and dispose builder
      for (const r of recipeRows) {
        if (r.cleanup) {
          r.cleanup();
        }
      }

      listBox.removeAll();
      listBox.append(headerRow);

      recipeRows.length = 0;
      for (const g of groupRows) g.cleanup();
      groupRows.length = 0;

      const allRecipes = chef.recipes;
      statusLabel.setText("Idle");

      const recipesByProvider: Record<string, Recipe[]> = {};
      for (const recipe of allRecipes) {
        const provider = recipe.provider || "Chef apps";
        if (!recipesByProvider[provider]) recipesByProvider[provider] = [];
        recipesByProvider[provider].push(recipe);
      }

      // Sort providers: "Chef apps" first, then others alphabetically
      const sortedProviders = Object.keys(recipesByProvider).sort((a, b) => {
        if (a === "Chef apps") return -1;
        if (b === "Chef apps") return 1;
        return a.localeCompare(b);
      });

      for (const provider of sortedProviders) {
        const expander = new ExpanderRow();
        const titleCaseProvider = provider.split(" ").map((word) =>
          word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
        ).join(" ");
        expander.setTitle(
          `${titleCaseProvider} (${recipesByProvider[provider].length})`,
        );
        expander.setExpanded(true);
        listBox.append(expander);

        // Binaries of the same package get a shared header row, groups of
        // one are shown as plain rows
        const groupSizes = new Map<string, number>();
        for (const recipe of recipesByProvider[provider]) {
          if (!recipe._group) continue;
          groupSizes.set(
            recipe._group,
            (groupSizes.get(recipe._group) ?? 0) + 1,
          );
        }
        const sharedGroup = (recipe: Recipe) =>
          recipe._group && (groupSizes.get(recipe._group) ?? 0) > 1
            ? recipe._group
            : undefined;

        // Sort recipes within each provider alphabetically, keeping the
        // binaries of a package together under its name
        const providerRecipes = recipesByProvider[provider].sort((a, b) =>
          (sharedGroup(a) ?? a.name).localeCompare(sharedGroup(b) ?? b.name) ||
          a.name.localeCompare(b.name)
        );

        for (const recipe of providerRecipes) {
          const group = sharedGroup(recipe);
          if (
            group && !groupRows.some((g) =>
              g.group === group &&
              g.provider === (recipe.provider || "Chef apps")
            )
          ) {
            const groupRow = createGroupRow(
              chef,
              group,
              recipe.provider || "Chef apps",
              !!recipe.versions,
              {
                nameGroup,
                versionGroup,
                latestVersionGroup,
                statusGroup,
                actionsGroup,
              },
            );
            groupRows.push(groupRow);
            expander.addRow(groupRow.row);
          }
          const {
            row,
            setSensitive,
            updateRunningStatus,
            updateStatusLabel,
            setGrouped,
            update,
            installVersion,
            install,
            reinstall,
            remove,
            cancel,
            openChangelog,
            updateStatus,
            updateStatusPromise,
            cleanup,
          } = createRecipeRow(
            chef,
            recipe,
            {
              nameGroup,
              versionGroup,
              latestVersionGroup,
              statusGroup,
              actionsGroup,
            },
            applyFilters,
            recipeRows,
            (isInstalled, hasUpdate, latestVersion) => {
              const rowObj = recipeRows.find((r) =>
                r.name === recipe.name &&
                r.provider === (recipe.provider || "Chef apps")
              );
              if (rowObj) {
                rowObj.isInstalled = isInstalled;
                rowObj.hasUpdate = hasUpdate;
                rowObj.latestVersion = latestVersion;
                applyFilters();
              }
            },
            statusLabel,
          );
          recipeRows.push({
            row,
            setSensitive,
            updateRunningStatus,
            updateStatusLabel,
            setGrouped,
            update,
            installVersion,
            install,
            reinstall,
            remove,
            cancel,
            openChangelog,
            updateStatus,
            hasChangelog: !!recipe.changelog,
            name: recipe.name,
            provider: recipe.provider || "Chef apps",
            group: recipe._group,
            expanderRow: expander,
            isInstalled: false,
            hasUpdate: false,
            isBusy: false,
            updateStatusPromise,
            cleanup,
          });
          setSensitive(!chef.isBusy);
          if (group) setGrouped();
          expander.addRow(row);
        }
      }

      for (const g of groupRows) {
        recipeRows.findLast((r) =>
          r.provider === g.provider && r.group === g.group
        )?.row.addCssClass("package-last");
      }

      // Wait for all rows to finish checking updates
      await Promise.all(
        recipeRows.map((r) => r.updateStatusPromise),
      );
    };

    chef.setBinaryStatusListener((name, running) => {
      const row = recipeRows.find((r) => r.name === name);
      if (row) {
        row.updateRunningStatus(running);
      }
    });

    const updateConnectivity = async () => {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        const response = await fetch("https://1.1.1.1", {
          method: "HEAD",
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        offlineIndicator.setVisible(!response.ok);
      } catch {
        offlineIndicator.setVisible(true);
      }
    };

    // Check connectivity periodically
    setInterval(() => {
      void updateConnectivity();
    }, 30000);

    const onRefresh = async () => {
      if (!refreshBtn.getSensitive() || chef.isBusy) return;
      chef.isBusy = true;
      console.log("Refreshing recipes...");
      refreshBtn.setSensitive(false);
      cancelBtn.setVisible(true);
      recipeRows.forEach((r) => r.setSensitive(false));
      groupRows.forEach((g) => g.setSensitive(false));
      abortController = new AbortController();
      try {
        void updateConnectivity();
        await refreshList(false, abortController.signal);
      } catch (e) {
        if (!(e instanceof DOMException && e.name === "AbortError")) {
          console.error(e);
        }
      } finally {
        refreshBtn.setSensitive(true);
        cancelBtn.setVisible(false);
        recipeRows.forEach((r) => r.setSensitive(true));
        groupRows.forEach((g) => g.setSensitive(true));
        groupRows.forEach((g) => g.setSensitive(true));
        abortController = null;
        chef.isBusy = false;
        applyFilters();
      }
    };

    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    refreshBtn.onClick(onRefresh);

    const refreshAction = new SimpleAction("refresh");
    refreshAction.connect("activate", () => {
      console.log("Refresh action activated");
      const page = stack.getVisibleChildName();
      console.log("Current page:", page);
      if (page === "recipes") {
        void onRefresh();
      }
    });
    window.addAction(refreshAction);
    app.setAccelsForAction("win.refresh", ["<Control>r", "F5"]);

    const keyController = new EventControllerKey();
    keyController.onKeyPressed((keyval, _keycode, state) => {
      // Ctrl+f
      if (
        (state & ModifierType.CONTROL_MASK) &&
        (keyval === Key.f || keyval === Key.F)
      ) {
        searchBar.setSearchMode(!searchBar.getSearchMode());
        if (searchBar.getSearchMode()) {
          searchEntry.grabFocus();
        }
        return true;
      }
      // Ctrl+l
      if (
        (state & ModifierType.CONTROL_MASK) &&
        (keyval === Key.l || keyval === Key.L)
      ) {
        toggleLogs();
        return true;
      }
      // Ctrl+p
      if (
        (state & ModifierType.CONTROL_MASK) &&
        (keyval === Key.p || keyval === Key.P)
      ) {
        toggleProviders();
        return true;
      }
      // Ctrl+q
      if (
        (state & ModifierType.CONTROL_MASK) &&
        (keyval === Key.q || keyval === Key.Q)
      ) {
        void quit();
        return true;
      }
      // Ctrl+r
      if (
        (state & ModifierType.CONTROL_MASK) &&
        (keyval === Key.r || keyval === Key.R)
      ) {
        void onRefresh();
        return true;
      }
      // F5
      if (keyval === Key.F5) {
        void onRefresh();
        return true;
      }
      // F11
      if (keyval === Key.F11) {
        toggleProviders();
        return true;
      }
      // Escape
      if (keyval === Key.Escape) {
        if (searchBar.getSearchMode()) {
          searchBar.setSearchMode(false);
          return true;
        }
      }
      return false;
    });
    window.addController(keyController);

    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    updateAllBtn.onClick(async () => {
      if (chef.isBusy) return;
      chef.isBusy = true;
      const updatesOnly = updatesOnlyBtn.getActive();
      updateAllBtn.setSensitive(false);
      updateAllBtn.setLabel(
        updatesOnly ? "Updating Available..." : "Updating All...",
      );
      statusLabel.removeCssClass("error");
      cancelBtn.setVisible(true);
      recipeRows.forEach((r) => r.setSensitive(false));
      groupRows.forEach((g) => g.setSensitive(false));

      abortController = new AbortController();
      try {
        if (updatesOnly) {
          const toUpdate = recipeRows.filter((r) =>
            r.row.getVisible() && r.isInstalled && r.hasUpdate
          );
          const updatedGroups = new Set<string>();
          for (const r of toUpdate) {
            if (abortController.signal.aborted) break;
            if (r.group) {
              const groupKey = `${r.provider}/${r.group}`;
              if (updatedGroups.has(groupKey)) continue;
              updatedGroups.add(groupKey);
            }
            await chef.installOrUpdate(r.name, {
              allowNewVersions: true,
              signal: abortController.signal,
            });
          }
        } else {
          await chef.updateAll({
            allowNewVersions: true,
            signal: abortController.signal,
          });
        }
        await refreshList(false, abortController.signal);
      } catch (e) {
        if (!(e instanceof DOMException && e.name === "AbortError")) {
          console.error(e);
        }
      } finally {
        updateAllBtn.setSensitive(true);
        updateAllBtn.setLabel(updatesOnly ? "Update Available" : "Update All");
        cancelBtn.setVisible(false);
        recipeRows.forEach((r) => r.setSensitive(true));
        groupRows.forEach((g) => g.setSensitive(true));
        groupRows.forEach((g) => g.setSensitive(true));
        abortController = null;
        chef.isBusy = false;
        applyFilters();
      }
    });

    editRecipesBtn.onClick(() => {
      const chefPath = chef.edit();
      if (chefPath) {
        const fullCommand = chef.getEditorCommand();
        const [cmd, ...args] = fullCommand.split(" ");
        new Deno.Command(cmd, { args: [...args, chefPath] }).spawn();
      }
    });

    cancelBtn.onClick(() => {
      if (abortController) {
        abortController.abort();
      }
    });

    // Initial populate
    updateMenu("recipes");
    void updateConnectivity();
    void refreshList();

    // Register dax command listener
    setStatusListener((status) => {
      if (status.status === "running") {
        let text = status.command || "Running...";
        statusLabel.removeCssClass("error");
        if (
          status.progress !== undefined && status.loaded !== undefined &&
          status.total !== undefined
        ) {
          progressBar.setVisible(true);
          progressBar.setFraction(status.progress);
          text += ` [${formatBytes(status.loaded)} / ${
            formatBytes(status.total)
          }]`;
        } else {
          progressBar.setVisible(false);
        }
        statusLabel.setText(text);
      } else {
        statusLabel.setText("Idle");
        statusLabel.removeCssClass("error");
        progressBar.setVisible(false);
      }
    });

    window.onCloseRequest(() => {
      if (chef.getStayInBackground()) {
        window?.hide();
        // Clicking the notification activates the app, which shows the window again
        const notification = new Notification(
          "Chef is running in the background",
        );
        notification.setBody("Click to open Chef.");
        app.sendNotification("chef-background", notification);
        return true; // Signal that we handled it, preventing destruction
      }
      if (logProcess) {
        try {
          logProcess.kill();
        } catch {
          // Ignore
        }
      }
      app.quit();
      // Ensure the process exits
      setTimeout(() => {
        Deno.exit(0);
      }, 100);
      return false; // Default action (hide/destroy)
    });

    // Automatic update check every 60 minutes
    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    setInterval(async () => {
      if (chef.getAutoUpdateCheck()) {
        console.log("Automatic update check...");
        await onRefresh();

        const updates = recipeRows.filter((r) => r.isInstalled && r.hasUpdate);
        const updateKey = (r: typeof updates[number]) =>
          `${r.provider}/${r.name}@${r.latestVersion ?? ""}`;
        const seen = new Set(chef.getSeenUpdates());
        const muted = new Set(chef.getMutedUpdates());
        // Rows of the same group are one package, so notify about it once
        const notifiedGroups = new Set<string>();
        const newUpdates = updates.filter((r) => {
          if (seen.has(updateKey(r)) || muted.has(`${r.provider}/${r.name}`)) {
            return false;
          }
          if (!r.group) return true;
          const groupKey = `${r.provider}/${r.group}`;
          if (notifiedGroups.has(groupKey)) return false;
          notifiedGroups.add(groupKey);
          return true;
        });
        const displayName = (r: typeof updates[number]) => r.group ?? r.name;

        if (
          chef.getBackgroundUpdateNotification() &&
          window && !window.getVisible() && newUpdates.length > 0
        ) {
          const notification = new Notification("Chef Updates Available");
          notification.setBody(
            newUpdates.length === 1
              ? `New update available: ${displayName(newUpdates[0])}${
                newUpdates[0].latestVersion
                  ? ` ${newUpdates[0].latestVersion}`
                  : ""
              }`
              : `${newUpdates.length} new updates available: ${
                newUpdates.map(displayName).join(", ")
              }`,
          );
          app.sendNotification("chef-updates", notification);
        }

        // Remember only currently pending updates so the list stays small
        chef.setSeenUpdates(updates.map(updateKey));
      }
    }, 60 * 60 * 1000);

    const cssProvider = new CssProvider();
    cssProvider.loadFromData(PACKAGE_CSS);
    StyleContext.addProviderForDisplay(
      window.getDisplay(),
      cssProvider,
      StyleProviderPriority.APPLICATION,
    );

    window.maximize();
    window.present();
  });

  await eventLoop.start(app);
}

function formatBytes(bytes: number, decimals = 2) {
  if (bytes === 0) return "0 Bytes";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["Bytes", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + " " + sizes[i];
}

const RECIPE_ROW_UI_DATA = new TextDecoder().decode(
  decodeBase64(recipeRowUiJson.value),
);

function createRecipeRow(
  chef: ChefInternal,
  recipe: Recipe,
  groups: {
    nameGroup: SizeGroup;
    versionGroup: SizeGroup;
    latestVersionGroup: SizeGroup;
    statusGroup: SizeGroup;
    actionsGroup: SizeGroup;
  },
  applyFilters: () => void,
  recipeRows: {
    setSensitive: (sensitive: boolean) => void;
    updateStatusLabel: (text: string) => void;
    updateStatus: () => Promise<void>;
    name: string;
    provider: string;
    group?: string;
    expanderRow: ExpanderRow;
    isBusy: boolean;
    isRunning?: boolean;
    busyStatus?: string;
  }[],
  onStatusChanged: (
    isInstalled: boolean,
    hasUpdate: boolean,
    latestVersion?: string,
  ) => void,
  globalStatusLabel: Label,
): {
  row: ListBoxRow;
  setSensitive: (sensitive: boolean) => void;
  updateRunningStatus: (running: boolean) => void;
  updateStatusLabel: (text: string) => void;
  setGrouped: () => void;
  update: () => Promise<void>;
  installVersion: (version: string) => Promise<void>;
  install: () => Promise<void>;
  reinstall: () => Promise<void>;
  remove: () => Promise<void>;
  cancel: () => void;
  openChangelog: () => void;
  updateStatus: () => Promise<void>;
  updateStatusPromise: Promise<void>;
  cleanup: () => void; // Add cleanup function to disconnect signals
} {
  const builder = new Builder();
  builder.addFromString(RECIPE_ROW_UI_DATA);

  const row = builder.get("recipe_row", ListBoxRow) ?? expect(
    "missing recipe_row",
  );
  const nameLabel = builder.get("name_label", Label) ?? expect(
    "missing name_label",
  );
  const versionLabel = builder.get("version_label", Label) ?? expect(
    "missing version_label",
  );
  const latestVersionBox = builder.get("latest_version_box", Box) ?? expect(
    "missing latest_version_box",
  );
  const latestVersionLabel = builder.get("latest_version_label", Label) ??
    expect(
      "missing latest_version_label",
    );
  const latestVersionBtn = builder.get("latest_version_btn", MenuButton) ??
    expect(
      "missing latest_version_btn",
    );
  const versionsPopover = builder.get("versions_popover", Popover) ?? expect(
    "missing versions_popover",
  );
  const versionsSearch = builder.get("versions_search", SearchEntry) ?? expect(
    "missing versions_search",
  );
  const versionsList = builder.get("versions_list", ListBox) ?? expect(
    "missing versions_list",
  );
  const loadMoreBtn = builder.get("load_more_btn", Button) ?? expect(
    "missing load_more_btn",
  );
  const statusLabel = builder.get("status_label", Label) ?? expect(
    "missing status_label",
  );
  const runningCounterLabel = builder.get("running_counter_label", Label) ??
    expect("missing running_counter_label");
  const updateAvailableLabel = builder.get("update_available_label", Label) ??
    expect("missing update_available_label");
  const muteBtn = builder.get("mute_btn", ToggleButton) ??
    expect("missing mute_btn");
  const statusBox = builder.get("status_box", Box) ??
    expect("missing status_box");
  const actionBox = builder.get("action_box", Box) ??
    expect("missing action_box");

  const installBtn = builder.get("install_btn", Button) ?? expect(
    "missing install_btn",
  );
  const runBtn = builder.get("run_btn", Button) ?? expect("missing run_btn");
  const runInTerminalBtn = builder.get("run_in_terminal_btn", Button) ?? expect(
    "missing run_in_terminal_btn",
  );
  const releasesBtn = builder.get("releases_btn", Button) ?? expect(
    "missing releases_btn",
  );
  const killBtn = builder.get("kill_btn", Button) ?? expect("missing kill_btn");
  const cancelBtn = builder.get("cancel_btn", Button) ?? expect(
    "missing cancel_btn",
  );
  const moreBtn = builder.get("more_btn", MenuButton) ?? expect(
    "missing more_btn",
  );
  const morePopover = builder.get("more_popover", Popover) ?? expect(
    "missing more_popover",
  );
  const updateBtn = builder.get("update_btn", Button) ?? expect(
    "missing update_btn",
  );
  const reinstallBtn = builder.get("reinstall_btn", Button) ?? expect(
    "missing reinstall_btn",
  );
  const changelogBtn = builder.get("changelog_btn", Button) ?? expect(
    "missing changelog_btn",
  );
  const removeBtn = builder.get("remove_btn", Button) ?? expect(
    "missing remove_btn",
  );

  const setSensitive = (sensitive: boolean) => {
    installBtn.setSensitive(sensitive);
    removeBtn.setSensitive(sensitive);
    updateBtn.setSensitive(sensitive);
    reinstallBtn.setSensitive(sensitive);
    runBtn.setSensitive(sensitive);
    runInTerminalBtn.setSensitive(sensitive);
    killBtn.setSensitive(sensitive);
    changelogBtn.setSensitive(sensitive);
  };

  const updateStatusLabel = (text: string) => {
    if (!isGrouped) statusLabel.setText(text);
  };

  const setGroupState = (sensitive: boolean, status?: string) => {
    const provider = recipe.provider || "Chef apps";
    for (const row of recipeRows) {
      if (
        (row.name === recipe.name && row.provider === provider) ||
        (recipe._group && row.group === recipe._group)
      ) {
        row.isBusy = !sensitive;
        row.busyStatus = sensitive ? undefined : status;
        row.setSensitive(sensitive);
        if (status) {
          row.updateStatusLabel(status);
        } else if (sensitive) {
          void row.updateStatus();
        }
      }
    }
    applyFilters();
  };

  nameLabel.setMarkup(recipe.name);
  // Left aligned so package rows and their binaries line up with the rest
  nameLabel.setXalign(0);
  groups.nameGroup.addWidget(nameLabel);
  groups.versionGroup.addWidget(versionLabel);
  groups.latestVersionGroup.addWidget(latestVersionBox);
  groups.statusGroup.addWidget(statusBox);
  groups.actionsGroup.addWidget(actionBox);

  let rowAbortController: AbortController | null = null;
  const lifecycleAbortController = new AbortController();

  // Binaries of a package are updated from their group row (see createGroupRow)
  let isGrouped = false;
  const setGrouped = () => {
    isGrouped = true;
    row.addCssClass("package-binary");
    updateBtn.setVisible(false);
    // The group row shows the shared versions, the version picker and ✨
    versionLabel.setText("");
    latestVersionLabel.setText("");
    latestVersionLabel.setVisible(true);
    latestVersionBtn.setVisible(false);
    updateAvailableLabel.setText("  ");
    // Status, mute, install and the more menu act on the whole package too
    statusLabel.setText("");
    installBtn.setVisible(false);
    muteBtn.setVisible(false);
    moreBtn.setVisible(false);
    nameLabel.setMarkup(`<span alpha="50%">↳</span> ${recipe.name}`);
  };

  const checkUpdate = async () => {
    const rowObj = getRowObj();
    if (rowObj?.isBusy) return;
    try {
      const info = await chef.checkUpdate(recipe.name);
      if (lifecycleAbortController.signal.aborted) return;
      const hasVersions = !!recipe.versions;

      if (isGrouped) {
        // Shown on the group row instead
      } else if (info.latestVersion) {
        if (hasVersions) {
          latestVersionBtn.setLabel(info.latestVersion);
          latestVersionBtn.removeCssClass("dim-label");
          latestVersionBtn.setVisible(true);
          latestVersionLabel.setVisible(false);
        } else {
          latestVersionLabel.setText(info.latestVersion);
          latestVersionLabel.removeCssClass("dim-label");
          latestVersionLabel.setVisible(true);
          latestVersionBtn.setVisible(false);
        }
      } else {
        latestVersionLabel.setText("-");
        latestVersionLabel.setVisible(true);
        latestVersionBtn.setVisible(false);
      }

      const installed = chef.isInstalled(recipe.name);
      const hasUpdate = !!(installed && info.needsUpdate);
      onStatusChanged(installed, hasUpdate, info.latestVersion);

      if (installed) {
        const hasLatest = info.latestVersion && info.latestVersion !== "-";
        if (info.needsUpdate) {
          updateAvailableLabel.setText(isGrouped ? "  " : "✨");
          updateBtn.addCssClass("success");
          updateBtn.setLabel("Update");
          updateBtn.setVisible(!isGrouped);
          // Forcing allows versions too new for deno's minimum dependency age
          reinstallBtn.setLabel("Force Update");
          reinstallBtn.setVisible(true);
        } else if (
          hasLatest && info.currentVersion &&
          info.currentVersion === info.latestVersion
        ) {
          updateAvailableLabel.setText("  ");
          updateBtn.removeCssClass("success");
          updateBtn.setVisible(false);
          reinstallBtn.setLabel("Reinstall");
          reinstallBtn.setVisible(true);
        } else if (hasLatest) {
          updateAvailableLabel.setText("  ");
          updateBtn.removeCssClass("success");
          updateBtn.setVisible(false);
          reinstallBtn.setLabel("Reinstall");
          reinstallBtn.setVisible(true);
        } else {
          updateAvailableLabel.setText("  ");
          updateBtn.removeCssClass("success");
          updateBtn.setVisible(false);
          reinstallBtn.setVisible(false);
        }
      }
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      console.error(`Failed to check update for ${recipe.name}:`, e);
      latestVersionBtn.setLabel("Error");
    }
  };

  const getRowObj = () =>
    recipeRows.find((r) =>
      r.name === recipe.name &&
      r.provider === (recipe.provider || "Chef apps")
    );

  let runningCount = 0;
  const updateRunningStatus = async (running: boolean) => {
    if (running) {
      runningCount++;
    } else {
      runningCount = Math.max(0, runningCount - 1);
    }

    const isRunning = runningCount > 0;
    const rowObj = getRowObj();
    if (rowObj) rowObj.isRunning = isRunning;
    applyFilters();
    if (isRunning) {
      statusLabel.setText("Running");
      statusLabel.addCssClass("success");
      runningCounterLabel.setText(`(${runningCount})`);
    } else {
      runningCounterLabel.setText("");
      void updateStatus();
    }
    await updateButtons();
  };

  const updateStatus = async () => {
    const rowObj = getRowObj();
    if (rowObj?.isBusy) return;
    const installed = chef.isInstalled(recipe.name);
    if (lifecycleAbortController.signal.aborted) return;
    statusLabel.setText(
      isGrouped ? "" : installed ? "Installed" : "Not Installed",
    );
    const version = chef.getVersion(recipe.name);
    versionLabel.setText(isGrouped ? "" : version || "-");

    onStatusChanged(installed, false);

    statusLabel.removeCssClass("error");
    if (installed) {
      statusLabel.addCssClass("success");
      statusLabel.removeCssClass("dim-label");
    } else {
      statusLabel.addCssClass("dim-label");
      statusLabel.removeCssClass("success");
      updateAvailableLabel.setText("  ");
      updateBtn.removeCssClass("success");
      updateBtn.setVisible(false);
      reinstallBtn.setVisible(false);
    }
    // Always check for latest version regardless of installation status
    await checkUpdate();
    // Siblings of a package change state when another binary is installed
    void updateButtons();
  };
  const updateStatusPromise = updateStatus();

  const installVersion = async (version: string) => {
    const rowObj = getRowObj();
    if (rowObj?.isBusy) return;

    if (rowObj) rowObj.isBusy = true;
    setGroupState(false, `Installing ${version}...`);
    statusLabel.removeCssClass("success");
    cancelBtn.setVisible(!isGrouped);
    rowAbortController = new AbortController();
    try {
      await chef.installOrUpdate(recipe.name, {
        version,
        force: true,
        signal: rowAbortController.signal,
      });
      globalStatusLabel.removeCssClass("error");
      await updateStatus();
      applyFilters();
      void updateButtons();
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        console.log(`Installation of ${recipe.name} ${version} cancelled`);
      } else {
        console.error(e);
        globalStatusLabel.setText(
          `Error: ${e instanceof Error ? e.message : e}`,
        );
        globalStatusLabel.addCssClass("error");
      }
      void updateStatus();
      void updateButtons();
    } finally {
      setGroupState(true);
      cancelBtn.setVisible(false);
      rowAbortController = null;
      if (rowObj) rowObj.isBusy = false;
      void updateButtons();
    }
  };

  setupVersionPicker(
    { versionsPopover, versionsSearch, versionsList, loadMoreBtn },
    (page) =>
      chef.getVersions(recipe.name, {
        page,
        signal: lifecycleAbortController.signal,
      }),
    (version) => void installVersion(version),
    recipe.name,
    lifecycleAbortController.signal,
  );

  const releasesUrl = chef.getReleasesUrl(recipe.name);

  const updateButtons = () => {
    const rowObj = getRowObj();
    if (rowObj?.isBusy) return;
    const installed = chef.isInstalled(recipe.name);
    const isRunning = runningCount > 0;

    installBtn.setVisible(!installed && !isGrouped);
    muteBtn.setVisible(installed && !isGrouped);
    runBtn.setVisible(installed);
    runInTerminalBtn.setVisible(installed);
    killBtn.setVisible(isRunning);

    // updateBtn visibility is handled in checkUpdate but we also need to respect isRunning
    if (isRunning) {
      updateBtn.setVisible(false);
      reinstallBtn.setVisible(false);
      removeBtn.setVisible(false);
    } else {
      // If not running, checkUpdate will have set visibility for updateBtn/reinstallBtn
      removeBtn.setVisible(installed);
    }

    changelogBtn.setVisible(!!recipe.changelog);
    releasesBtn.setVisible(!!releasesUrl);

    moreBtn.setVisible(
      !isGrouped &&
        ((installed && !isRunning) || !!recipe.changelog || !!releasesUrl),
    );
  };
  void updateButtons();

  const install = async () => {
    const rowObj = getRowObj();
    if (rowObj?.isBusy) return;

    if (rowObj) rowObj.isBusy = true;
    setGroupState(false, "Installing...");
    installBtn.setLabel("Installing...");
    statusLabel.removeCssClass("success");
    cancelBtn.setVisible(!isGrouped);
    rowAbortController = new AbortController();
    try {
      await chef.installOrUpdate(recipe.name, {
        allowNewVersions: true,
        signal: rowAbortController.signal,
      });
      globalStatusLabel.removeCssClass("error");
      await updateStatus();
      applyFilters();
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        console.log(`Installation of ${recipe.name} cancelled`);
      } else {
        console.error(e);
        installBtn.setLabel("Failed");
        globalStatusLabel.setText(
          `Error: ${e instanceof Error ? e.message : e}`,
        );
        globalStatusLabel.addCssClass("error");
      }
      // Reset buttons on error or cancel
      updateButtons();
      void updateStatus();
    } finally {
      installBtn.setLabel("Install");
      setGroupState(true);
      cancelBtn.setVisible(false);
      rowAbortController = null;
      if (rowObj) rowObj.isBusy = false;
      void updateButtons();
    }
  };
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  installBtn.onClick(install);

  const remove = async () => {
    const rowObj = getRowObj();
    if (rowObj?.isBusy) return;
    if (rowObj) rowObj.isBusy = true;

    morePopover.popdown();
    setGroupState(false, "Removing...");
    statusLabel.removeCssClass("success");
    cancelBtn.setVisible(!isGrouped);
    rowAbortController = new AbortController();
    try {
      await chef.uninstall(recipe.name, { signal: rowAbortController.signal });
      globalStatusLabel.removeCssClass("error");
      await updateStatus();
      applyFilters();
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        console.log(`Removal of ${recipe.name} cancelled`);
      } else {
        console.error(e);
        globalStatusLabel.setText(
          `Error: ${e instanceof Error ? e.message : e}`,
        );
        globalStatusLabel.addCssClass("error");
      }
      void updateStatus();
      updateButtons();
    } finally {
      setGroupState(true);
      cancelBtn.setVisible(false);
      rowAbortController = null;
      if (rowObj) rowObj.isBusy = false;
      void updateButtons();
    }
  };
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  removeBtn.onClick(remove);

  const onUpdateOrReinstall = async (force: boolean) => {
    const rowObj = getRowObj();
    if (rowObj?.isBusy) return;
    if (rowObj) rowObj.isBusy = true;

    const isReinstall = force;
    const btn = isReinstall ? reinstallBtn : updateBtn;
    if (isReinstall) {
      morePopover.popdown();
    }
    const actionText = isReinstall ? "Reinstalling..." : "Updating...";
    setGroupState(false, actionText);
    const oldLabel = btn.getLabel();
    btn.setLabel(actionText);
    statusLabel.removeCssClass("success");
    cancelBtn.setVisible(!isGrouped);
    rowAbortController = new AbortController();
    try {
      // The user already saw the new version and chose it, so let providers
      // install it even if it's newer than deno's minimum dependency age
      await chef.installOrUpdate(recipe.name, {
        force,
        allowNewVersions: true,
        signal: rowAbortController.signal,
      });
      globalStatusLabel.removeCssClass("error");
      await updateStatus();
      applyFilters();
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        console.log(
          `${isReinstall ? "Reinstall" : "Update"} of ${recipe.name} cancelled`,
        );
      } else {
        console.error(e);
        btn.setLabel("Failed");
        if (!isGrouped) {
          statusLabel.setText(
            `Error: ${e instanceof Error ? e.message : e}`,
          );
          statusLabel.addCssClass("error");
        }
        globalStatusLabel.setText(
          `Error: ${e instanceof Error ? e.message : e}`,
        );
        globalStatusLabel.addCssClass("error");
      }
      // Reset buttons on error or cancel
      updateButtons();
      void updateStatus();
    } finally {
      btn.setLabel(oldLabel);
      setGroupState(true);
      cancelBtn.setVisible(false);
      rowAbortController = null;
      if (rowObj) rowObj.isBusy = false;
      void updateButtons();
    }
  };

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  updateBtn.onClick(() => onUpdateOrReinstall(false));
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  reinstallBtn.onClick(() => onUpdateOrReinstall(true));

  const cancel = () => {
    if (rowAbortController) {
      rowAbortController.abort();
    }
  };
  cancelBtn.onClick(cancel);

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  runBtn.onClick(async () => {
    try {
      const desktopArgs = (recipe.desktopFile?.args ?? []).filter((arg) =>
        !isDesktopFieldCode(arg)
      );
      await chef.runBin(recipe.name, desktopArgs);
    } catch (e) {
      console.error(`Failed to run ${recipe.name}:`, e);
    }
  });

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  runInTerminalBtn.onClick(async () => {
    try {
      await chef.runInTerminal(recipe.name, []);
    } catch (e) {
      console.error(`Failed to run ${recipe.name} in terminal:`, e);
    }
  });

  killBtn.onClick(() => {
    chef.killAll(recipe.name);
  });

  const muteKey = `${recipe.provider || "Chef apps"}/${recipe.name}`;
  const updateMuteIcon = () => styleMuteBtn(muteBtn);
  muteBtn.setActive(chef.getMutedUpdates().includes(muteKey));
  updateMuteIcon();
  muteBtn.onToggled(() => {
    const muted = new Set(chef.getMutedUpdates());
    if (muteBtn.getActive()) muted.add(muteKey);
    else muted.delete(muteKey);
    chef.setMutedUpdates([...muted]);
    updateMuteIcon();
  });

  const openChangelog = () => {
    const version = chef.getVersion(recipe.name);
    if (recipe.changelog && version) {
      const url = recipe.changelog({ latestVersion: version });
      console.log(`Opening changelog: ${url}`);
      openUrl(url);
    }
  };
  changelogBtn.onClick(() => {
    morePopover.popdown();
    openChangelog();
  });

  if (releasesUrl) {
    releasesBtn.setTooltipText(releasesUrl);
    releasesBtn.onClick(() => {
      morePopover.popdown();
      console.log(`Opening releases page: ${releasesUrl}`);
      openUrl(releasesUrl);
    });
  }

  // Cleanup function to disconnect signals and free resources
  const cleanup = () => {
    // Cancel all pending background tasks
    lifecycleAbortController.abort();

    // Dispose builder to free parser resources
    builder.unref();
  };

  return {
    row,
    setSensitive,
    updateRunningStatus,
    updateStatusLabel,
    setGrouped,
    update: () => onUpdateOrReinstall(false),
    installVersion,
    install,
    reinstall: () => onUpdateOrReinstall(true),
    remove,
    cancel,
    openChangelog,
    updateStatus,
    updateStatusPromise,
    cleanup,
    // for eslint TODO: figure this out
    // deno-lint-ignore no-explicit-any
  } as any;
}

function openUrl(url: string) {
  const command = Deno.build.os === "windows"
    ? "start"
    : Deno.build.os === "darwin"
    ? "open"
    : "xdg-open";
  new Deno.Command(command, { args: [url] }).spawn();
}

function styleMuteBtn(muteBtn: ToggleButton) {
  const muted = muteBtn.getActive();
  muteBtn.setIconName(
    muted
      ? "notifications-disabled-symbolic"
      : "preferences-system-notifications-symbolic",
  );
  muteBtn.setTooltipText(
    muted
      ? "Background update notifications muted"
      : "Mute background update notifications",
  );
  // Only draw attention to muted rows
  if (muted) muteBtn.removeCssClass("dim-label");
  else muteBtn.addCssClass("dim-label");
}

/**
 * Wire a latest version popover to list, search and pick versions
 */
function setupVersionPicker(
  widgets: {
    versionsPopover: Popover;
    versionsSearch: SearchEntry;
    versionsList: ListBox;
    loadMoreBtn: Button;
  },
  getVersions: (page: number) => Promise<string[]>,
  onPick: (version: string) => void,
  name: string,
  signal: AbortSignal,
) {
  const { versionsPopover, versionsSearch, versionsList, loadMoreBtn } =
    widgets;
  let fetchedVersions: string[] = [];
  let currentPage = 1;
  let isFetching = false;

  const fetchVersions = async (page: number) => {
    if (isFetching) return;
    isFetching = true;
    try {
      const versions = await getVersions(page);
      if (signal.aborted) return;
      if (page === 1) {
        fetchedVersions = versions;
      } else {
        fetchedVersions = [...fetchedVersions, ...versions];
      }
      loadMoreBtn.setVisible(versions.length === 30);
      updateVersionsList();
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      console.error(`Failed to fetch versions for ${name}:`, e);
    } finally {
      isFetching = false;
    }
  };

  const updateVersionsList = () => {
    versionsList.removeAll();
    const filter = versionsSearch.getText().toLowerCase();
    const filtered = fetchedVersions.filter((v) =>
      v.toLowerCase().includes(filter)
    );

    for (const v of filtered) {
      const row = new ListBoxRow();
      row.setData("version", v);
      const label = new Label(v);
      label.setMarginTop(5);
      label.setMarginBottom(5);
      row.setChild(label);
      versionsList.append(row);
    }

    if (filter && !filtered.some((v) => v.toLowerCase() === filter)) {
      const row = new ListBoxRow();
      row.setData("version", filter);
      const label = new Label();
      label.setMarkup(`Install custom version: <b>${filter}</b>`);
      label.setMarginTop(5);
      label.setMarginBottom(5);
      row.setChild(label);
      versionsList.append(row);
    }
  };

  versionsPopover.onNotify("visible", () => {
    if (versionsPopover.getVisible() && fetchedVersions.length === 0) {
      currentPage = 1;
      void fetchVersions(currentPage);
    }
  });

  versionsSearch.onChanged(() => {
    updateVersionsList();
  });

  loadMoreBtn.onClick(() => {
    currentPage++;
    void fetchVersions(currentPage);
  });

  versionsList.onRowActivated((row) => {
    const version = row.getData("version");
    if (!version) return;
    versionsPopover.popdown();
    onPick(version);
  });
}

/**
 * Header row for the binaries of one package, owning everything that acts on
 * the whole package: versions, status, mute, install, update and the more menu
 */
function createGroupRow(
  chef: ChefInternal,
  group: string,
  provider: string,
  hasVersions: boolean,
  groups: {
    nameGroup: SizeGroup;
    versionGroup: SizeGroup;
    latestVersionGroup: SizeGroup;
    statusGroup: SizeGroup;
    actionsGroup: SizeGroup;
  },
) {
  // Reuse the recipe row layout so the columns line up with the binaries
  const builder = new Builder();
  builder.addFromString(RECIPE_ROW_UI_DATA);
  const row = builder.get("recipe_row", ListBoxRow) ?? expect(
    "missing recipe_row",
  );
  const nameLabel = builder.get("name_label", Label) ?? expect(
    "missing name_label",
  );
  const versionLabel = builder.get("version_label", Label) ?? expect(
    "missing version_label",
  );
  const latestVersionBox = builder.get("latest_version_box", Box) ?? expect(
    "missing latest_version_box",
  );
  const latestVersionLabel = builder.get("latest_version_label", Label) ??
    expect("missing latest_version_label");
  const latestVersionBtn = builder.get("latest_version_btn", MenuButton) ??
    expect("missing latest_version_btn");
  const versionsPopover = builder.get("versions_popover", Popover) ?? expect(
    "missing versions_popover",
  );
  const versionsSearch = builder.get("versions_search", SearchEntry) ?? expect(
    "missing versions_search",
  );
  const versionsList = builder.get("versions_list", ListBox) ?? expect(
    "missing versions_list",
  );
  const loadMoreBtn = builder.get("load_more_btn", Button) ?? expect(
    "missing load_more_btn",
  );
  const statusLabel = builder.get("status_label", Label) ?? expect(
    "missing status_label",
  );
  const updateAvailableLabel = builder.get("update_available_label", Label) ??
    expect("missing update_available_label");
  const muteBtn = builder.get("mute_btn", ToggleButton) ??
    expect("missing mute_btn");
  const statusBox = builder.get("status_box", Box) ??
    expect("missing status_box");
  const actionBox = builder.get("action_box", Box) ??
    expect("missing action_box");
  const installBtn = builder.get("install_btn", Button) ?? expect(
    "missing install_btn",
  );
  const updateBtn = builder.get("update_btn", Button) ?? expect(
    "missing update_btn",
  );
  const cancelBtn = builder.get("cancel_btn", Button) ?? expect(
    "missing cancel_btn",
  );
  const moreBtn = builder.get("more_btn", MenuButton) ?? expect(
    "missing more_btn",
  );
  const morePopover = builder.get("more_popover", Popover) ?? expect(
    "missing more_popover",
  );
  const reinstallBtn = builder.get("reinstall_btn", Button) ?? expect(
    "missing reinstall_btn",
  );
  const changelogBtn = builder.get("changelog_btn", Button) ?? expect(
    "missing changelog_btn",
  );
  const removeBtn = builder.get("remove_btn", Button) ?? expect(
    "missing remove_btn",
  );
  const releasesBtn = builder.get("releases_btn", Button) ?? expect(
    "missing releases_btn",
  );
  for (const id of ["run_btn", "run_in_terminal_btn"]) {
    (builder.getWidget(id) ?? expect(`missing ${id}`)).setVisible(false);
  }

  nameLabel.setMarkup(
    `<b>${group.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</b>`,
  );
  nameLabel.setXalign(0);
  updateBtn.addCssClass("success");
  row.addCssClass("package-row");
  groups.nameGroup.addWidget(nameLabel);
  groups.versionGroup.addWidget(versionLabel);
  groups.latestVersionGroup.addWidget(latestVersionBox);
  groups.statusGroup.addWidget(statusBox);
  groups.actionsGroup.addWidget(actionBox);

  type Member = {
    name: string;
    row: ListBoxRow;
    isInstalled: boolean;
    hasUpdate: boolean;
    latestVersion?: string;
    isBusy: boolean;
    isRunning?: boolean;
    busyStatus?: string;
    hasChangelog: boolean;
    update: () => Promise<void>;
    installVersion: (version: string) => Promise<void>;
    install: () => Promise<void>;
    reinstall: () => Promise<void>;
    remove: () => Promise<void>;
    cancel: () => void;
    openChangelog: () => void;
  };
  let members: Member[] = [];
  let sensitive = true;
  const lifecycleAbortController = new AbortController();

  // Any binary acts for the whole package, prefer an installed one
  const leader = () => members.find((m) => m.isInstalled) ?? members[0];
  const muteKeys = () => members.map((m) => `${provider}/${m.name}`);

  setupVersionPicker(
    { versionsPopover, versionsSearch, versionsList, loadMoreBtn },
    (page) =>
      chef.getVersions(leader()?.name ?? expect("group has no binaries"), {
        page,
        signal: lifecycleAbortController.signal,
      }),
    (version) => void leader()?.installVersion(version),
    group,
    lifecycleAbortController.signal,
  );

  const syncSensitivity = () => {
    const enabled = sensitive && !members.some((m) => m.isBusy);
    for (
      const btn of [
        installBtn,
        updateBtn,
        reinstallBtn,
        removeBtn,
        changelogBtn,
      ]
    ) {
      btn.setSensitive(enabled);
    }
  };

  let releasesUrl: string | undefined;

  // Set from refresh, so ignore the toggled signal it triggers
  let syncingMute = false;
  const refresh = (newMembers: Member[]) => {
    members = newMembers;
    row.setVisible(members.some((m) => m.row.getVisible()));

    const installedMember = members.find((m) => m.isInstalled);
    const installed = !!installedMember;
    const busy = members.find((m) => m.isBusy);
    const running = members.some((m) => m.isRunning);
    const hasUpdate = members.some((m) => m.isInstalled && m.hasUpdate);
    const hasChangelog = members.some((m) => m.hasChangelog);

    versionLabel.setText(
      (installedMember && chef.getVersion(installedMember.name)) || "-",
    );
    const latest = members.find((m) => m.latestVersion)?.latestVersion;
    latestVersionLabel.setText(latest ?? "Checking...");
    if (latest) {
      latestVersionLabel.removeCssClass("dim-label");
      latestVersionBtn.setLabel(latest);
      latestVersionBtn.removeCssClass("dim-label");
    }
    latestVersionBtn.setVisible(hasVersions && !!latest);
    latestVersionLabel.setVisible(!(hasVersions && latest));

    statusLabel.setText(
      busy?.busyStatus ?? (installed ? "Installed" : "Not Installed"),
    );
    if (installed && !busy) {
      statusLabel.addCssClass("success");
      statusLabel.removeCssClass("dim-label");
    } else {
      statusLabel.removeCssClass("success");
      if (installed) statusLabel.removeCssClass("dim-label");
      else statusLabel.addCssClass("dim-label");
    }
    updateAvailableLabel.setText(hasUpdate ? "✨" : "  ");

    muteBtn.setVisible(installed);
    const muted = new Set(chef.getMutedUpdates());
    syncingMute = true;
    muteBtn.setActive(
      members.length > 0 && muteKeys().every((k) => muted.has(k)),
    );
    syncingMute = false;
    styleMuteBtn(muteBtn);

    // Like single binaries, don't replace the package while one is running
    installBtn.setVisible(!installed && !busy);
    updateBtn.setVisible(hasUpdate && !running && !busy);
    cancelBtn.setVisible(!!busy);
    reinstallBtn.setLabel(hasUpdate ? "Force Update" : "Reinstall");
    reinstallBtn.setVisible(installed && !running);
    removeBtn.setVisible(installed && !running);
    changelogBtn.setVisible(hasChangelog);
    // Binaries of a package share one recipe, so one releases page
    releasesUrl = members[0] && chef.getReleasesUrl(members[0].name);
    releasesBtn.setVisible(!!releasesUrl);
    releasesBtn.setTooltipText(releasesUrl ?? "");
    moreBtn.setVisible(
      (installed && !running) || hasChangelog || !!releasesUrl,
    );
    syncSensitivity();
  };

  muteBtn.onToggled(() => {
    if (syncingMute) return;
    const muted = new Set(chef.getMutedUpdates());
    for (const key of muteKeys()) {
      if (muteBtn.getActive()) muted.add(key);
      else muted.delete(key);
    }
    chef.setMutedUpdates([...muted]);
    styleMuteBtn(muteBtn);
  });

  installBtn.onClick(() => void leader()?.install());
  updateBtn.onClick(() =>
    void members.find((m) => m.isInstalled && m.hasUpdate)?.update()
  );
  cancelBtn.onClick(() => members.find((m) => m.isBusy)?.cancel());
  reinstallBtn.onClick(() => {
    morePopover.popdown();
    void leader()?.reinstall();
  });
  removeBtn.onClick(() => {
    morePopover.popdown();
    void leader()?.remove();
  });
  changelogBtn.onClick(() => {
    morePopover.popdown();
    members.find((m) => m.hasChangelog)?.openChangelog();
  });
  releasesBtn.onClick(() => {
    morePopover.popdown();
    if (releasesUrl) openUrl(releasesUrl);
  });

  return {
    row,
    group,
    provider,
    refresh,
    setSensitive: (value: boolean) => {
      sensitive = value;
      syncSensitivity();
    },
    cleanup: () => {
      lifecycleAbortController.abort();
      builder.unref();
    },
  };
}

// Drop the separators inside a package so it reads as one block, keeping the
// ones above its header row and below its last binary
const PACKAGE_CSS = `
  row.package-row, row.package-binary:not(.package-last) {
    border-bottom-width: 0;
  }
  row.package-binary {
    border-top-width: 0;
  }
`;
