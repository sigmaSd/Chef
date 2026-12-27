// Elements in one line. Text is always set as text: much of it comes from recipes and the internet.

type Child = Node | string | undefined | null | false;
type Props = Record<string, unknown> & { class?: string };

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key === "class") el.className = String(value);
    else if (key.startsWith("on") && typeof value === "function")
      el.addEventListener(key.slice(2), value as EventListener);
    else if (key in el && !key.startsWith("aria")) (el as unknown as Record<string, unknown>)[key] = value;
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  el.append(...children.filter((c): c is Node | string => c !== undefined && c !== null && c !== false));
  return el;
}

const PATHS = {
  back: "M15 5l-7 7 7 7",
  more: "M12 5h.01M12 12h.01M12 19h.01",
  check: "M5 13l4 4L19 7",
  shield: "M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6zM9 12l2 2 4-4",
  link: "M14 5h5v5M19 5l-8 8M17 14v5H5V7h5",
} as const;

/** A line icon, in the text's colour. */
export function icon(name: keyof typeof PATHS): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", `icon ${name}`);
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}

/** A dialog; gives the value of the button pressed, undefined when it was closed. */
export function dialog(
  title: string,
  body: Child[],
  buttons: { label: string; value: string; class?: string }[],
): Promise<string | undefined> {
  return new Promise((done) => {
    const box = h(
      "dialog",
      { "aria-label": title },
      h(
        "form",
        { method: "dialog" },
        h("h2", {}, title),
        ...body,
        h(
          "div",
          { class: "buttons" },
          ...buttons.map((b) => h("button", { value: b.value, class: b.class ?? "" }, b.label)),
        ),
      ),
    );
    box.addEventListener("close", () => {
      box.remove();
      done(box.returnValue || undefined);
    });
    document.body.append(box);
    box.showModal();
  });
}
