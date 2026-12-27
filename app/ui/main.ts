// The window: what is installed, what has updates, what the site offers; a page per program, and the recipe editor.
// The state comes whole from the server each time something changes (src/server.ts); a view redraws what depends on it and
// leaves alone what the user is typing in.

import "./desktop.ts";
import type { Provided } from "../../src/providers.ts";
import type { AppItem, Job, RecipePage, State } from "../../src/server.ts";
import type { Choices } from "../../src/store.ts";
import { dialog, h, icon } from "./dom.ts";
import { codeEditor } from "./editor.ts";
import { highlight } from "./highlight.ts";

type View = { el: HTMLElement; update: () => void; leave?: () => Promise<boolean> };
type Tab = "installed" | "updates" | "discover";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const content = $("content");
const search = $<HTMLInputElement>("search");
let state: State;
let tab: Tab = "installed";
let view: View;
/** The page over the list, if one is open: a program's name. */
let opened: string | undefined;

async function api<T = Record<string, never>>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(`/api/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? `The server answered ${response.status}`);
  return answer;
}

function toast(text: string, kind: "ok" | "bad" = "ok"): void {
  const note = h("div", { class: `toast ${kind}` }, text);
  $("toasts").append(note);
  setTimeout(() => note.remove(), kind === "bad" ? 9000 : 4000);
}

/** For a button: does it, with the button off meanwhile, and says what went wrong. */
const act = (work: () => Promise<unknown>) => async (event: Event) => {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  try {
    await work();
  } catch (error) {
    toast((error as Error).message, "bad");
  } finally {
    button.disabled = false;
  }
};

const find = (name: string) => state.items.find((i) => i.name === name) ?? state.site.find((i) => i.name === name);
const jobOf = (name: string): Job | undefined => state.jobs.findLast((j) => j.name === name && j.kind !== "check");
const recipeWaits = (i: AppItem) => i.siteMoved || (i.origin === "site" && i.recipeChanged);
const outdated = () => state.items.filter((i) => i.installed !== undefined && (i.hasUpdate || recipeWaits(i)));

// ---- parts

function letter(name: string): HTMLElement {
  let hue = 0;
  for (const c of name) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  return h("div", { class: "tile letter", style: `--hue: ${hue}`, "aria-hidden": "true" }, name[0]!.toUpperCase());
}

function picture(item: AppItem): HTMLElement {
  if (item.hasIcon)
    return h("img", {
      class: "tile",
      src: `/api/icon/${encodeURIComponent(item.name)}?v=${encodeURIComponent(item.installed ?? "")}`,
      alt: "",
    });
  return letter(item.name);
}

function badges(item: AppItem): HTMLElement[] {
  const found: HTMLElement[] = [];
  const add = (text: string, kind = "", title = "") => found.push(h("span", { class: `badge ${kind}`, title }, text));
  if (item.verified || (item.installed === undefined && item.siteVerified)) {
    const badge = h(
      "span",
      { class: "badge ok", title: "The site's checks built it twice and got the same files" },
      icon("shield"),
      "Verified",
    );
    found.push(badge);
  }
  if (item.origin === "own") add("Your recipe");
  if (item.pinned !== undefined) add(`Stays at ${item.pinned}`);
  if (recipeWaits(item))
    add("Recipe changed", "warn", "The site has a new version of its recipe: look at it before taking it");
  if (item.origin === "own" && item.recipeChanged) add("Edited since installed", "warn");
  if (onOlderBuild(item)) add("Older build", "warn", "It was made before its recipe changed");
  if (!item.supported) add("Not for this system");
  return found;
}

/** Moves a job's bar; without a total it only shows that something goes on. */
function setBar(bar: HTMLProgressElement, { progress: p }: Job): void {
  if (p && p.total > 0) bar.value = p.done / p.total;
  else bar.removeAttribute("value");
}

function progressText({ progress: p }: Job): string {
  const mb = (n: number) => (n / 1e6).toFixed(1);
  if (!p) return "Working";
  return p.total > 0 ? `${mb(p.done)} of ${mb(p.total)} MB` : `${mb(p.done)} MB`;
}

/** Installs, after saying what isn't known of a stranger's program. */
async function install(item: AppItem, version?: string): Promise<void> {
  if (item.installed === undefined && item.origin === "site") {
    const answer = await dialog(
      `Install ${item.name}?`,
      [
        item.siteVerified
          ? h("p", {}, "Verified: the site's checks built it twice for your system and got the same files.")
          : h(
              "p",
              { class: "warn-text" },
              "Not verified: the site's checks haven't confirmed what its recipe makes for your system.",
            ),
        h(
          "p",
          {},
          "The recipe runs in a sandbox. Once installed, the program itself runs with all your rights, as any other.",
        ),
      ],
      [
        { label: "Cancel", value: "" },
        { label: "Install", value: "yes", class: "primary" },
      ],
    );
    if (!answer) return;
  }
  await api("install", { name: item.name, version });
}

function mainButton(item: AppItem): HTMLElement | undefined {
  const button = (label: string, work: () => Promise<unknown>, primary = false) =>
    h("button", { class: primary ? "primary" : "", onclick: act(work) }, label);
  if (item.installed === undefined) return item.supported ? button("Install", () => install(item), true) : undefined;
  if (recipeWaits(item)) return button("Review", () => Promise.resolve(open(item.name)));
  if (item.hasUpdate) return button("Update", () => install(item), true);
  if (item.origin === "own" && item.recipeChanged) return button("Rebuild", () => install(item));
  return item.opens ? button("Open", () => api("open", { name: item.name })) : undefined;
}

/** On the older of two builds of one version: its recipe changed in between, and the user went back. */
const onOlderBuild = (item: AppItem) => item.previousIsNewer && item.previous === item.installed;

/** The way to the version used before this one, or back from it. */
function otherVersion(item: AppItem): HTMLElement {
  const { name, previous, previousIsNewer: newer } = item;
  const same = previous === item.installed;
  const label = same
    ? newer
      ? "Use the newer build"
      : "Go back to the older build"
    : `${newer ? "Return" : "Go back"} to ${previous}`;
  const title = same
    ? newer
      ? `The ${previous} made with the recipe as it is now`
      : `The ${previous} made before its recipe changed: it can lack what came since, like an icon or a menu entry`
    : newer
      ? ""
      : `Back to ${previous}, and stay there`;
  return h(
    "button",
    {
      title,
      class: same && newer ? "primary" : "",
      onclick: act(async () => {
        const { notes } = await api<{ notes: string[] }>("rollback", { name });
        for (const note of notes) toast(note, "bad");
        toast(`${name} is back at ${same ? `its ${newer ? "newer" : "older"} build of ` : ""}${previous}`);
      }),
    },
    label,
  );
}

/** "1.0", or "1.0 → 1.1" when there is an update. */
const versions = (installed: string, latest: string | undefined, hasUpdate: boolean) =>
  hasUpdate ? `${installed} → ${latest}` : installed;

type Card = {
  picture: HTMLElement;
  name: string;
  verified?: boolean;
  /** Beside the name: its version, and what is particular to it. */
  marks: { text: string; kind?: "warn" | "bad" | undefined }[];
  about: string;
  commands: string[];
  job: Job | undefined;
  open: (event: Event) => void;
  action: HTMLElement | undefined;
};

/** One program in a list: all of it leads to its page, but its button. */
function card({ picture, name, verified, marks, about, commands, job, open, action }: Card): HTMLElement {
  const running = job?.status === "running" ? job : undefined;
  const bar = running && h("progress", { max: 1, "aria-label": `Progress of ${name}` });
  if (bar) {
    bar.dataset.job = String(running.id); // the list moves it (listView)
    setBar(bar, running);
  }
  const names = commands.join("  ");
  return h(
    "li",
    { class: running || action ? "row with-button" : "row" },
    picture,
    h(
      "button",
      { class: "row-text", onclick: open },
      h(
        "span",
        { class: "row-title" },
        h("strong", { title: name }, name),
        verified &&
          h("span", { class: "verified", role: "img", "aria-label": "Verified", title: "Verified" }, icon("shield")),
        ...marks.map((m) => h("span", { class: `mark ${m.kind ?? ""}`, title: m.text }, m.text)),
      ),
      about && h("span", { class: "row-about", title: about }, about),
      // the card's button is at the end of this line (style.css)
      h("span", { class: "row-commands", title: names }, bar ?? names),
    ),
    running
      ? h("button", { class: "plain", onclick: act(() => api("stop", { job: running.id })) }, "Stop")
      : (action ?? false),
  );
}

function row(item: AppItem): HTMLElement {
  const job = jobOf(item.name);
  const marks: Card["marks"] = [];
  if (item.installed !== undefined) marks.push({ text: versions(item.installed, item.latest, item.hasUpdate) });
  if (item.pinned !== undefined) marks.push({ text: "Pinned" });
  if (onOlderBuild(item)) marks.push({ text: "Older build", kind: "warn" });
  if (!item.supported) marks.push({ text: "Not for this system" });
  if (recipeWaits(item)) marks.push({ text: "Recipe changed", kind: "warn" });
  if (item.installed !== undefined && item.origin === "own" && item.recipeChanged)
    marks.push({ text: "Edited", kind: "warn" });
  if (job?.status === "failed") marks.push({ text: "Failed", kind: "bad" });
  return card({
    picture: picture(item),
    name: item.name,
    verified: item.verified || (item.installed === undefined && item.siteVerified),
    marks,
    about: item.description,
    commands: item.commands,
    job,
    open: () => open(item.name),
    action: mainButton(item),
  });
}

/** A package of another package manager. */
function providedRow(item: Provided): HTMLElement {
  const job = jobOf(`${item.provider}/${item.name}`);
  const update = () => api("install", { provider: item.provider, name: item.name });
  const marks: Card["marks"] = [{ text: versions(item.version, item.latest, item.hasUpdate) }];
  if (job?.status === "failed") marks.push({ text: "Failed", kind: "bad" });
  return card({
    picture: letter(item.name),
    name: item.name,
    marks,
    about: item.description,
    commands: item.commands,
    job,
    open: act(() => providedDialog(item, job)),
    action: item.hasUpdate ? h("button", { class: "primary", onclick: act(update) }, "Update") : undefined,
  });
}

/** What there is to know of such a package, and removing it. */
async function providedDialog(item: Provided, job: Job | undefined): Promise<void> {
  const answer = await dialog(
    item.name,
    [
      h("p", { class: "muted" }, `${item.version}, from ${item.provider}`),
      ...(item.description ? [h("p", {}, item.description)] : []),
      ...(item.commands.length > 0
        ? [h("div", { class: "commands" }, ...item.commands.map((c) => h("code", {}, c)))]
        : []),
      ...(job?.status === "failed" ? [h("p", { class: "error" }, job.error ?? "It failed")] : []),
    ],
    [
      { label: "Close", value: "" },
      ...(item.page ? [{ label: "Releases", value: "page" }] : []),
      { label: "Remove", value: "remove", class: "danger" },
    ],
  );
  if (answer === "page") await api("link", { url: item.page });
  if (answer !== "remove") return;
  const sure = await dialog(
    `Remove ${item.name}?`,
    [h("p", {}, `${item.provider} removes it.`)],
    [
      { label: "Cancel", value: "" },
      { label: "Remove", value: "yes", class: "danger" },
    ],
  );
  if (sure) await api("uninstall", { provider: item.provider, name: item.name });
}

function provided(): Provided[] {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  return state.provided.filter((p) => {
    const text = `${p.name} ${p.provider} ${p.description} ${p.commands.join(" ")}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The package managers shown in Chef: what they are, and adding one. */
async function providersDialog(): Promise<void> {
  const close = (e: Event, value: string) => {
    e.preventDefault();
    (e.target as HTMLElement).closest("dialog")!.close(value);
  };
  const field = (label: string, placeholder: string) =>
    h("input", {
      placeholder,
      "aria-label": label,
      spellcheck: false,
      onkeydown: (e: KeyboardEvent) => e.key === "Enter" && close(e, "add"),
    });
  const [name, command] = [field("Name", "Name"), field("Command", "Command, such as rustman --chef")];
  const answer = await dialog(
    "Other package managers",
    [
      h("p", {}, "Their packages are listed and updated here too. Each is a command that knows Chef's --chef option."),
      ...state.providers.map((p) =>
        h(
          "div",
          { class: "provider" },
          h("span", {}, h("strong", {}, p.name), " ", h("code", {}, p.command)),
          h(
            "button",
            { type: "button", class: "plain", onclick: (e: Event) => close(e, `forget:${p.name}`) },
            "Forget",
          ),
        ),
      ),
      h("div", { class: "provider" }, name, command),
    ],
    [
      { label: "Close", value: "" },
      { label: "Add", value: "add", class: "primary" },
    ],
  );
  if (answer?.startsWith("forget:")) await api("remove-provider", { name: answer.slice(7) });
  else if (answer === "add") {
    await api("add-provider", { name: name.value.trim(), command: command.value });
    toast(`${name.value.trim()} is added`);
  }
}

function list(items: AppItem[]): HTMLElement {
  return h("ul", { class: "list" }, ...items.map(row));
}

const empty = (title: string, text: string, ...more: HTMLElement[]) =>
  h("div", { class: "empty" }, h("h2", {}, title), h("p", {}, text), ...more);

function matching(items: AppItem[]): AppItem[] {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((i) => {
    const text = `${i.name} ${i.description} ${i.commands.join(" ")} ${i.group ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

// ---- the lists

function listView(): View {
  const el = h("div", { class: "page lists" });
  let shown = "";
  return {
    el,
    update() {
      // redrawn only when it would differ: a click must not lose its button to a log line, or to a bar that moves
      for (const bar of el.querySelectorAll<HTMLProgressElement>("progress[data-job]")) {
        const job = state.jobs.find((j) => String(j.id) === bar.dataset.job);
        if (job) setBar(bar, job);
      }
      const jobs = state.jobs.map((j) => [j.id, j.status]);
      const key = JSON.stringify([
        tab,
        search.value,
        state.items,
        state.provided,
        tab === "discover" && state.site,
        jobs,
        state.checkedAt,
      ]);
      if (key === shown) return;
      shown = key;
      const focused = el.contains(document.activeElement)
        ? [...el.querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement)
        : -1;
      el.replaceChildren(...LISTS[tab]());
      if (focused >= 0) el.querySelectorAll("button")[focused]?.focus();
    },
  };
}

const LISTS: Record<Tab, () => HTMLElement[]> = {
  installed() {
    const items = matching(state.items);
    const theirs = provided();
    const coming = matching(state.site).filter((i) => {
      const job = i.installed === undefined && !state.items.some((o) => o.name === i.name) && jobOf(i.name);
      return job && job.kind === "install" && job.status !== "done";
    });
    if (state.items.length + state.provided.length + coming.length === 0)
      return [
        empty(
          "Nothing installed yet",
          "Find programs others made recipes for, or write one from a GitHub link.",
          h(
            "div",
            { class: "buttons" },
            h("button", { class: "primary", onclick: () => go("discover") }, "Discover"),
            h("button", { onclick: newRecipe }, "New recipe"),
          ),
        ),
      ];
    if (items.length + theirs.length + coming.length === 0)
      return [empty("Nothing found", `No installed program matches "${search.value}".`)];
    const installed = items.filter((i) => i.installed !== undefined);
    const groups = [...new Set(installed.map((i) => i.group ?? ""))].sort();
    const parts = groups.flatMap((group) => [
      ...(groups.length > 1 ? [h("h2", { class: "section" }, group || "Others")] : []),
      list(installed.filter((i) => (i.group ?? "") === group)),
    ]);
    if (coming.length > 0) parts.unshift(h("h2", { class: "section" }, "On the way"), list(coming));
    const others = items.filter((i) => i.installed === undefined);
    for (const from of new Set(theirs.map((p) => p.provider)))
      parts.push(
        h("h2", { class: "section" }, `From ${from}`),
        h("ul", { class: "list" }, ...theirs.filter((p) => p.provider === from).map(providedRow)),
      );
    if (others.length > 0) parts.push(h("h2", { class: "section" }, "Your recipes, not installed"), list(others));
    return parts;
  },
  updates() {
    const items = matching(outdated());
    const checking = state.jobs.find((j) => j.kind === "check");
    const running = checking?.status === "running";
    const theirs = provided().filter((p) => p.hasUpdate);
    const ready = [...items.filter((i) => i.hasUpdate), ...theirs];
    const when = state.checkedAt
      ? `Checked at ${new Date(state.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
      : "";
    const problems = checking?.result?.notes ?? [];
    return [
      h(
        "div",
        { class: "bar" },
        h("span", { class: "muted" }, running ? "Looking for updates…" : when),
        h("button", { onclick: act(() => api("check")), disabled: running }, "Check now"),
        ready.length > 1 &&
          h("button", { class: "primary", onclick: act(() => api("update-all")) }, `Update all ${ready.length}`),
      ),
      ...(items.length + theirs.length > 0
        ? [h("ul", { class: "list" }, ...items.map(row), ...theirs.map(providedRow))]
        : []),
      ...(items.length + theirs.length === 0 ? [empty(running ? "Looking…" : "Everything is up to date", "")] : []),
      ...(problems.length > 0
        ? [
            h(
              "details",
              { class: "problems" },
              h("summary", {}, `${problems.length} couldn't be checked`),
              h("pre", {}, problems.join("\n")),
            ),
          ]
        : []),
    ];
  },
  discover() {
    const items = matching(state.site);
    if (state.site.length === 0)
      return [
        empty(
          "The recipes' site can't be read",
          "Chef will try again at the next check.",
          h("div", { class: "buttons" }, h("button", { onclick: act(() => api("check")) }, "Try now")),
        ),
      ];
    if (items.length === 0)
      return [
        empty(
          "Nothing found",
          "You can write a recipe for any project with releases on GitHub.",
          h("div", { class: "buttons" }, h("button", { onclick: newRecipe }, "New recipe")),
        ),
      ];
    // what this computer can use first
    return [list([...items.filter((i) => i.supported), ...items.filter((i) => !i.supported)])];
  },
};

// ---- a program's page

function code(text: string): HTMLElement {
  return h("pre", { class: "code", tabIndex: 0 }, text);
}

/**
 * A job's box, in its place on a page. While the job runs, the same box is kept and only what is new is written: a log being
 * read must not close, nor a button go away under a click.
 */
function jobPanel(): { el: HTMLElement; update(job: Job | undefined): void } {
  const el = h("div");
  let shown = "";
  let id: number | undefined; // of the job `follow` is for
  let follow: ((job: Job) => void) | undefined;
  return {
    el,
    update(job) {
      const next = JSON.stringify(job);
      if (next === shown) return;
      shown = next ?? "";
      if (job?.status === "running" && job.id === id && follow) return follow(job);
      const reading = job?.id === id && el.querySelector<HTMLDetailsElement>(".log")?.open === true;
      id = job?.id;
      follow = undefined;
      if (!job) return el.replaceChildren();
      if (job.status === "running") {
        const running = runningBox(job);
        follow = running.follow;
        el.replaceChildren(running.el);
      } else el.replaceChildren(jobBox(job, reading));
    },
  };
}

/** The log, folded; opened, it shows its end, and follows it until the reader scrolls up. */
function logBox(lines: string[], open: boolean): { el: HTMLElement; write(lines: string[]): void } {
  const text = code("");
  const el = h("details", { class: "log", open }, h("summary", {}, "Log"), text);
  let written: string[] = [];
  const toEnd = () => (text.scrollTop = text.scrollHeight);
  const write = (now: string[]) => {
    const atEnd = text.scrollTop + text.clientHeight >= text.scrollHeight - 20;
    const more = now.length >= written.length && written.every((line, i) => line === now[i]);
    // added after what is there, which keeps what the reader selected; the start of a long log is dropped (src/server.ts)
    if (more) text.append(...now.slice(written.length).map((line) => `${line}\n`));
    else text.textContent = now.map((line) => `${line}\n`).join("");
    written = [...now];
    el.hidden = now.length === 0;
    if (atEnd) toEnd();
  };
  write(lines);
  el.addEventListener("toggle", toEnd);
  return { el, write };
}

function runningBox(first: Job): { el: HTMLElement; follow: (job: Job) => void } {
  const doing = {
    install: "Installing",
    test: "Testing",
    draft: "Reading",
    check: "Checking",
    publish: "Testing before publishing",
    provider: "Working",
  }[first.kind];
  const bar = h("progress", { max: 1, "aria-label": `Progress of ${first.name}` });
  const amount = h("span");
  const log = logBox(first.log, false);
  const follow = (job: Job) => {
    setBar(bar, job);
    amount.textContent = progressText(job);
    log.write(job.log);
  };
  follow(first);
  const el = h(
    "section",
    { class: "job running" },
    h("strong", {}, `${doing} ${first.name}`),
    h(
      "div",
      { class: "progress" },
      bar,
      amount,
      h("button", { class: "plain", onclick: act(() => api("stop", { job: first.id })) }, "Stop"),
    ),
    log.el,
  );
  return { el, follow };
}

/** A job that ended; `reading`: its log was open. */
function jobBox(job: Job, reading: boolean): HTMLElement {
  const r = job.result;
  const box = h("section", { class: `job ${job.status}` });
  const done = {
    install: `Installed ${r?.version ?? ""}`,
    test: `The recipe works: ${r?.version ?? ""}`,
    draft: "Read",
    check: "Checked",
    publish: "Ready to publish",
    provider: "Done",
  }[job.kind];
  box.append(
    h(
      "div",
      { class: "job-title" },
      h("strong", {}, job.status === "failed" ? "It failed" : done),
      h("button", { class: "plain", onclick: act(() => api("dismiss", { job: job.id })) }, "Hide"),
    ),
  );
  if (job.error) box.append(h("p", { class: "error" }, job.error));
  for (const note of r?.notes ?? []) box.append(h("p", { class: "warn-text" }, note));
  if (r?.commands && job.kind === "test") box.append(h("p", {}, `Commands: ${r.commands.join(", ")}`));
  if (r?.files) box.append(h("details", {}, h("summary", {}, `${r.files.length} files`), code(r.files.join("\n"))));
  if (r?.url)
    box.append(
      h(
        "p",
        {},
        r.paste
          ? "Its text is copied: paste it over the recipe on GitHub, then propose the change."
          : "GitHub opens with the recipe filled in: propose it there.",
      ),
      h(
        "button",
        {
          class: "primary",
          onclick: act(async () => {
            if (r.paste)
              await navigator.clipboard.writeText((await api<RecipePage>("recipe", { name: job.name })).text);
            await api("link", { url: r.url });
          }),
        },
        "Open GitHub",
      ),
    );
  if (job.log.length > 0) {
    box.append(logBox(job.log, reading || job.status === "failed").el);
  }
  return box;
}

function appView(name: string): View {
  const head = h("section", { class: "app-head" });
  const jobs = jobPanel();
  const change = h("div");
  const settings = h("div");
  const recipe = h(
    "section",
    { class: "recipe" },
    h("h2", { class: "section" }, "Recipe"),
    h("p", { class: "muted" }, "Loading…"),
  );
  const el = h("div", { class: "page" }, head, jobs.el, change, settings, recipe);
  let headKey = "";
  let recipeKey = "";

  function drawHead(item: AppItem): void {
    const facts: (Node | string)[] = [];
    if (item.homepage)
      facts.push(
        h(
          "button",
          { class: "link", onclick: act(() => api("link", { url: item.homepage.replace(/^http:/, "https:") })) },
          item.homepage.replace(/^https?:\/\//, ""),
          icon("link"),
        ),
      );
    head.replaceChildren(
      picture(item),
      h(
        "div",
        { class: "app-about" },
        h("h1", {}, item.name, " ", h("span", { class: "version" }, item.installed ?? "")),
        h("p", {}, item.description),
        h("p", { class: "muted facts" }, ...facts),
        h("p", { class: "badges" }, ...badges(item)),
        h("p", { class: "commands" }, ...item.commands.slice(0, 12).map((c) => h("code", {}, c))),
      ),
      h(
        "div",
        { class: "app-actions" },
        jobOf(name)?.status !== "running" && !(recipeWaits(item) && item.installed) && mainButton(item),
        item.opens &&
          (item.hasUpdate || recipeWaits(item)) &&
          h("button", { onclick: act(() => api("open", { name })) }, "Open"),
        item.previous !== undefined && otherVersion(item),
        item.installed !== undefined &&
          h(
            "button",
            {
              class: "danger",
              onclick: act(async () => {
                const answer = await dialog(
                  `Remove ${name}?`,
                  [h("p", {}, "Its settings, and your recipe if you have one, are kept.")],
                  [
                    { label: "Cancel", value: "" },
                    { label: "Remove", value: "yes", class: "danger" },
                  ],
                );
                if (!answer) return;
                await api("uninstall", { name });
                if (!find(name)) back();
              }),
            },
            "Remove",
          ),
      ),
    );
  }

  function drawChange(item: AppItem, page: RecipePage): void {
    change.replaceChildren();
    if (!page.change || !recipeWaits(item)) return;
    const own = item.origin === "own";
    change.append(
      h(
        "section",
        { class: "change" },
        h("h2", {}, own ? "The site's recipe changed since you made your copy" : "This recipe changed"),
        h(
          "p",
          {},
          own
            ? "This is what changed on the site. Yours is still in use."
            : `Look at what changed before taking it. ${name} stays as it is until you do.`,
        ),
        h(
          "pre",
          { class: "code diff", tabIndex: 0 },
          ...page.change.map((l) =>
            l
              ? h(
                  "span",
                  { class: l.kind },
                  { same: "  ", added: "+ ", removed: "- " }[l.kind],
                  ...highlight(l.text),
                  "\n",
                )
              : h("span", { class: "gap" }, "⋯\n"),
          ),
        ),
        h(
          "div",
          { class: "buttons" },
          own && h("button", { onclick: act(() => api("keep", { name })) }, "Keep mine"),
          h(
            "button",
            {
              class: "primary",
              onclick: act(async () => {
                await api("accept", { name });
                if (item.installed !== undefined) await api("install", { name });
              }),
            },
            own ? "Use the site's instead" : "Accept and update",
          ),
        ),
      ),
    );
  }

  function drawSettings(item: AppItem): void {
    // drawn once per version: typing isn't lost to a redraw
    const c: Choices = item.choices;
    const version = h(
      "select",
      { id: "f-version" },
      h("option", { value: "" }, `Always the latest${item.latest ? ` (${item.latest})` : ""}`),
    );
    const known = [...new Set([c.pinned, item.installed, item.previous].filter((v) => v !== undefined))];
    version.append(...known.map((v) => h("option", { value: v }, v)));
    version.value = c.pinned ?? "";
    const all = h(
      "button",
      {
        type: "button",
        class: "plain",
        onclick: act(async () => {
          const { versions } = await api<{ versions: string[] }>("versions", { name });
          if (versions.length === 0) return toast("This recipe doesn't list its versions");
          const now = version.value;
          version.replaceChildren(
            version.options[0]!,
            ...[...new Set([...known, ...versions])].map((v) => h("option", { value: v }, v)),
          );
          version.value = now;
        }),
      },
      "More versions",
    );
    const args = h(
      "textarea",
      { id: "f-args", rows: 2, spellcheck: false, placeholder: "One per line" },
      (c.args ?? []).join("\n"),
    );
    const env = h(
      "textarea",
      { id: "f-env", rows: 2, spellcheck: false, placeholder: "NAME=value, one per line" },
      Object.entries(c.env ?? {})
        .map(([k, v]) => `${k}=${v}`)
        .join("\n"),
    );
    const menuName = h("input", { id: "f-menu", value: c.menuName ?? "", placeholder: name });
    const group = h("input", { id: "f-group", value: c.group ?? "", placeholder: "None" });
    const field = (label: string, input: HTMLElement, more?: HTMLElement) =>
      h("div", { class: "field" }, h("label", { htmlFor: input.id }, label), input, more);
    const rows = (box: HTMLTextAreaElement) =>
      box.value
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
    settings.replaceChildren(
      h(
        "details",
        { class: "settings", open: (settings.querySelector("details") as HTMLDetailsElement | null)?.open ?? false },
        h("summary", {}, "Settings"),
        field("Version", version, all),
        field("Arguments always passed", args),
        field("Environment variables", env),
        item.opens && field("Name in the menu", menuName),
        field("Group", group),
        h(
          "div",
          { class: "buttons" },
          h(
            "button",
            {
              onclick: act(async () => {
                const pairs = rows(env).map((line) => {
                  const at = line.indexOf("=");
                  if (at < 1) throw new Error(`"${line}" should be NAME=value`);
                  return [line.slice(0, at), line.slice(at + 1)];
                });
                const { notes } = await api<{ notes: string[] }>("choose", {
                  name,
                  change: {
                    pinned: version.value || null,
                    args: rows(args),
                    env: Object.fromEntries(pairs),
                    group: group.value,
                    ...(item.opens && { menuName: menuName.value }),
                  },
                });
                for (const note of notes) toast(note, "bad");
                if (version.value && version.value !== find(name)?.installed) await api("install", { name });
                else toast("Saved");
              }),
            },
            "Save",
          ),
        ),
      ),
    );
  }

  async function drawRecipe(item: AppItem): Promise<void> {
    const page = await api<RecipePage>("recipe", { name });
    drawChange(item, page);
    const own = page.origin === "own";
    recipe.replaceChildren(
      h(
        "div",
        { class: "bar" },
        h("h2", {}, own ? "Your recipe" : "Recipe"),
        // here and not under the program's name: they wrote the recipe, not the program
        h("span", { class: "muted" }, [item.author && `by ${item.author}`, page.path].filter(Boolean).join(" · ")),
        own &&
          item.onSite &&
          h(
            "button",
            {
              class: item.installed === undefined ? "bad" : "",
              onclick: act(async () => {
                const answer = await dialog(
                  item.installed === undefined ? `Delete your copy of "${name}"?` : "Go back to the site's recipe?",
                  [h("p", {}, "Your changes to it are lost. The site's recipe stays in Discover.")],
                  [
                    { label: "Cancel", value: "" },
                    { label: "Delete mine", value: "yes", class: "danger" },
                  ],
                );
                if (answer) await api("discard", { name });
              }),
            },
            item.installed === undefined ? "Delete my copy" : "Use the site's",
          ),
        own &&
          !item.onSite &&
          item.installed === undefined &&
          h(
            "button",
            {
              class: "bad",
              onclick: act(async () => {
                const answer = await dialog(
                  `Delete the recipe "${name}"?`,
                  [h("p", {}, "It is only on this computer.")],
                  [
                    { label: "Cancel", value: "" },
                    { label: "Delete", value: "yes", class: "danger" },
                  ],
                );
                if (!answer) return;
                await api("discard", { name });
                back();
              }),
            },
            "Delete",
          ),
        own && h("button", { onclick: act(() => api("publish", { name })) }, "Publish"),
        h(
          "button",
          {
            onclick: act(async () => {
              if (!own) await api("edit", { name });
              const { text } = own ? page : await api<RecipePage>("recipe", { name });
              await show(editorView(name, text));
            }),
          },
          own ? "Edit" : "Edit a copy",
        ),
      ),
      h("pre", { class: "code", tabIndex: 0 }, ...highlight(page.text)),
    );
  }

  return {
    el,
    update() {
      const item = find(name);
      if (!item) return;
      const job = jobOf(name);
      const nextHead = JSON.stringify([item, job?.status]);
      if (nextHead !== headKey) {
        headKey = nextHead;
        drawHead(item);
        if (item.installed !== undefined && !settings.contains(document.activeElement)) drawSettings(item);
        else if (item.installed === undefined) settings.replaceChildren();
      }
      jobs.update(job);
      const nextRecipe = JSON.stringify([
        item.origin,
        item.recipeChanged,
        item.siteMoved,
        item.installed,
        item.onSite,
        item.author,
      ]);
      if (nextRecipe !== recipeKey) {
        recipeKey = nextRecipe;
        drawRecipe(item).catch((error: Error) =>
          recipe.replaceChildren(h("h2", { class: "section" }, "Recipe"), h("p", { class: "error" }, error.message)),
        );
      }
    },
  };
}

// ---- the recipe editor

function editorView(name: string | undefined, text: string): View {
  // a recipe drafted from a link is to be kept, the empty one isn't
  let saved = name === undefined && text !== EMPTY_RECIPE ? "" : text;
  const title = h("input", {
    class: "recipe-name",
    value: name ?? "my-app",
    "aria-label": "Name",
    readOnly: name !== undefined,
    spellcheck: false,
  });
  const editor = codeEditor(
    text,
    () =>
      void save().then(
        () => toast("Saved"),
        (error: Error) => toast(error.message, "bad"),
      ),
  );
  const jobs = jobPanel();

  /** The name the recipe gives itself is the file's. */
  async function save(): Promise<string> {
    const own = /\bname:\s*["'`]([^"'`]+)["'`]/.exec(editor.text())?.[1] ?? title.value;
    const target = name ?? own;
    if (own !== target) throw new Error(`The recipe must keep its name, "${target}"`);
    if (name === undefined && state.items.some((i) => i.name === target)) {
      const answer = await dialog(
        `You have "${target}" already`,
        [h("p", {}, "Replace its recipe with this one?")],
        [
          { label: "Cancel", value: "" },
          { label: "Replace", value: "yes", class: "primary" },
        ],
      );
      if (!answer) throw new Error("Not saved");
    }
    await api("save", { name: target, text: editor.text() });
    saved = editor.text();
    name = title.value = target;
    title.readOnly = true;
    opened = target;
    return target;
  }

  return {
    el: h(
      "div",
      { class: "page editor-page" },
      h(
        "div",
        { class: "bar" },
        title,
        h(
          "button",
          {
            onclick: act(async () => {
              await save();
              toast("Saved");
            }),
          },
          "Save",
        ),
        h(
          "button",
          {
            title: "Builds it in the sandbox and shows what it makes; installs nothing",
            onclick: act(async () => api("test", { name: await save() })),
          },
          "Test",
        ),
        h("button", { class: "primary", onclick: act(async () => api("install", { name: await save() })) }, "Install"),
      ),
      jobs.el,
      h("div", { class: "code editor-box" }, editor.el),
    ),
    update() {
      jobs.update(name === undefined ? undefined : jobOf(name));
    },
    async leave() {
      if (editor.text() === saved) return true;
      const answer = await dialog(
        "Leave without saving?",
        [h("p", {}, "Your changes to the recipe are lost.")],
        [
          { label: "Stay", value: "" },
          { label: "Leave", value: "yes", class: "danger" },
        ],
      );
      return answer !== undefined;
    },
  };
}

const EMPTY_RECIPE = `import { defineRecipe, fetchAndExtract, github } from "chef";

const repo = "owner/name";

export default defineRecipe({
  name: "my-app",
  description: "",
  bin: ["my-app"],
  version: () => github.latest(repo),
  build: async ({ version, platform, out }) => {
    // put anything in \`out\`: it becomes the installed program
    await fetchAndExtract(github.asset(repo, version, "my-app.tar.gz"), out, { strip: 1 });
  },
});
`;

async function newRecipe(): Promise<void> {
  const link = h("input", {
    type: "text",
    placeholder: "https://github.com/owner/name",
    "aria-label": "GitHub link",
    spellcheck: false,
    autofocus: true,
  });
  const answer = await dialog(
    "New recipe",
    [h("p", {}, "Paste a GitHub project's link. Chef reads its last release and writes a first recipe."), link],
    [
      { label: "Start empty", value: "empty" },
      { label: "Write it", value: "draft", class: "primary" },
    ],
  );
  if (answer === "empty") {
    await show(editorView(undefined, EMPTY_RECIPE));
    return;
  }
  if (answer !== "draft" || !link.value.trim()) return;
  try {
    const { job } = await api<{ job: number }>("draft", { link: link.value.trim() });
    await show(waitView(job));
  } catch (error) {
    toast((error as Error).message, "bad");
  }
}

/** A draft being written: its progress, then the editor. */
function waitView(id: number): View {
  const jobs = jobPanel();
  const el = h("div", { class: "page" }, jobs.el);
  let moved = false;
  return {
    el,
    update() {
      const job = state.jobs.find((j) => j.id === id);
      if (!job || moved) return;
      if (job.status === "done" && job.result?.text !== undefined) {
        moved = true;
        for (const note of job.result.notes ?? []) toast(note, "bad");
        void show(editorView(undefined, job.result.text));
      } else jobs.update(job);
    },
  };
}

// ---- around the pages

/** Shows a page over the lists, unless the one there must be kept. */
async function show(next: View, name?: string): Promise<boolean> {
  if (view?.leave && !(await view.leave())) return false;
  view = next;
  opened = name;
  content.replaceChildren(next.el);
  content.scrollTop = 0;
  draw();
  return true;
}

function open(name: string): void {
  void show(appView(name), name);
}

function back(): void {
  // from the editor to its program's page, from there to the list
  if (view.leave && opened !== undefined && find(opened)) open(opened);
  else void show(listView());
}

async function go(to: Tab): Promise<void> {
  if (!(await show(listView()))) return;
  tab = to;
  view.update();
  drawTabs();
}

function drawTabs(): void {
  const count = outdated().length + state.provided.filter((p) => p.hasUpdate).length;
  const labels: [Tab, string][] = [
    ["installed", "Installed"],
    ["updates", "Updates"],
    ["discover", "Discover"],
  ];
  $("tabs").replaceChildren(
    ...labels.map(([id, label]) =>
      h(
        "button",
        { role: "tab", "aria-selected": String(tab === id), onclick: () => void go(id) },
        label,
        id === "updates" && count > 0 && h("span", { class: "count" }, String(count)),
      ),
    ),
  );
}

let bannerKey = "";
function drawBanners(): void {
  const hidden = localStorage.getItem("hidden-needs") ?? ""; // the PATH one can be waved away
  const key = JSON.stringify([state.needs, state.update, state.before, hidden]);
  if (key === bannerKey) return;
  bannerKey = key;
  const banners: HTMLElement[] = [];
  if (state.update)
    banners.push(
      h(
        "div",
        { class: "banner" },
        h("span", {}, `Chef ${state.update.version} is ${state.update.kind}`),
        h(
          "button",
          {
            onclick: act(() =>
              state.update!.kind === "ready"
                ? api("install-update")
                : api("link", { url: "https://github.com/sigmaSd/Chef/releases/latest" }),
            ),
          },
          state.update.kind === "ready" ? "Restart" : "Download",
        ),
      ),
    );
  const old = state.before;
  if (old && old.programs.length + old.providers.length > 0) {
    const button = (label: string, no: boolean) =>
      h("button", { class: no ? "plain" : "primary", onclick: act(() => api("bring", { no })) }, label);
    banners.push(
      h(
        "div",
        { class: "banner" },
        h(
          "div",
          {},
          h("strong", {}, "Bring over what the Chef before installed?"),
          h(
            "p",
            {},
            `${[...old.programs, ...old.providers].join(", ")}. `,
            "They are installed again, at their latest version; the old files stay on the disk.",
            old.others.length > 0 && ` The site has no recipe for ${old.others.join(", ")}.`,
          ),
        ),
        button("Bring them over", false),
        button("No", true),
      ),
    );
  }
  for (const need of state.needs.filter((n) => n.id !== hidden))
    banners.push(
      h(
        "div",
        { class: "banner warn" },
        h("div", {}, h("strong", {}, need.title), h("p", {}, need.text), need.command && h("code", {}, need.command)),
        need.command &&
          h(
            "button",
            {
              onclick: act(async () => {
                await navigator.clipboard.writeText(need.command!);
                toast("Copied: run it in a terminal");
              }),
            },
            "Copy",
          ),
        h(
          "button",
          { onclick: act(() => (need.button ? api("fix", { id: need.id }) : api("needs"))) },
          need.button ?? "Check again",
        ),
        need.id === "path" &&
          h(
            "button",
            {
              class: "plain",
              onclick: () => {
                localStorage.setItem("hidden-needs", need.id);
                drawBanners();
              },
            },
            "Hide",
          ),
      ),
    );
  $("banners").replaceChildren(...banners);
}

function draw(): void {
  $("version").textContent = state.version;
  const listed = view.el.querySelector(".list, .empty") !== null || view.el.childElementCount === 0;
  $("back").hidden = opened === undefined && listed && !view.leave;
  view.update();
  drawTabs();
  drawBanners();
}

let leaving = false;
/** Ends Chef, the one in the background too. Only unsaved changes to a recipe are asked about. */
async function quit(): Promise<void> {
  if (leaving) return;
  leaving = true;
  try {
    if (!view?.leave || (await view.leave())) await api("quit");
  } finally {
    leaving = false;
  }
}

async function menu(): Promise<void> {
  document.querySelector(".menu")?.remove();
  const item = (label: string, work: () => unknown) =>
    h(
      "button",
      {
        role: "menuitem",
        onclick: async () => {
          box.remove();
          try {
            await work();
          } catch (error) {
            toast((error as Error).message, "bad");
          }
        },
      },
      label,
    );
  const check = (label: string, on: boolean, work: () => unknown) => {
    const button = item(label, work);
    button.setAttribute("role", "menuitemcheckbox");
    button.setAttribute("aria-checked", String(on));
    button.title = "Chef looks for updates every hour and tells you of new ones";
    return button;
  };
  const quitItem = item("Quit", quit);
  quitItem.title = "Ctrl+Q";
  const box = h(
    "div",
    { class: "menu", role: "menu" },
    item("Look for updates", () => api("check").then(() => go("updates"))),
    item("Export my programs…", async () => {
      if ((await api<{ saved: boolean }>("export")).saved) toast("Saved");
    }),
    item("Import programs…", importPrograms),
    item("Other package managers…", providersDialog),
    check("Keep running when closed", state.background, () => api("background", { on: !state.background })),
    item("Report a problem", () => api("link", { url: "https://github.com/sigmaSd/Chef/issues" })),
    quitItem,
  );
  document.body.append(box);
  box.querySelector("button")!.focus();
  const close = (event: Event) => {
    if (event instanceof KeyboardEvent ? event.key !== "Escape" : box.contains(event.target as Node)) return;
    box.remove();
    document.removeEventListener("pointerdown", close, true);
    document.removeEventListener("keydown", close, true);
  };
  document.addEventListener("pointerdown", close, true);
  document.addEventListener("keydown", close, true);
}

async function importPrograms(): Promise<void> {
  const picked = await api<{ text?: string; names?: string[]; own?: string[] }>("import");
  if (!picked.text) return;
  const answer = await dialog(
    `Install ${picked.names!.length} programs?`,
    [
      h("p", {}, picked.names!.join(", ")),
      picked.own!.length > 0 &&
        h(
          "p",
          { class: "warn-text" },
          `The file brings recipes of its own: ${picked.own!.join(", ")}. They build in the sandbox, but the programs they install run with all your rights. Go on only if it's yours.`,
        ),
    ],
    [
      { label: "Cancel", value: "" },
      { label: "Install", value: "yes", class: "primary" },
    ],
  );
  if (answer) await api("import", { text: picked.text });
}

$("back").append(icon("back"));
$("back").addEventListener("click", back);
$("more").append(icon("more"));
$("more").addEventListener("click", () => void menu());
$("new").addEventListener("click", () => void newRecipe());
search.addEventListener("input", () => {
  if (view.el.querySelector(".list, .empty")) view.update();
  else void show(listView());
});
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented) return; // the recipe editor's own
  if (event.key === "f" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    search.focus();
    search.select();
  }
});

// before anything else on the page, the recipe editor included
document.addEventListener(
  "keydown",
  (event) => {
    if (!event.ctrlKey || event.shiftKey || event.altKey) return;
    // by its place on the keyboards without Latin letters
    if (event.key.toLowerCase() !== "q" && !(event.code === "KeyQ" && event.key > "\x7f")) return;
    event.preventDefault();
    event.stopPropagation();
    quit().catch((error: Error) => toast(error.message, "bad"));
  },
  true,
);

// a notification was clicked (shell/electron/main.ts)
const fromAddress = () => {
  if (location.hash !== "#updates") return;
  history.replaceState(null, "", "/");
  void go("updates");
};
addEventListener("hashchange", fromAddress);

const events = new EventSource("/api/events");
events.addEventListener("message", (event) => {
  state = JSON.parse(event.data as string) as State;
  if (!view) void show(listView());
  else draw();
});
