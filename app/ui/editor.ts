// The recipe editor: CodeMirror, with the app's colours. Tab indents; Escape then Tab leaves the field.

import { indentWithTab } from "@codemirror/commands";
import { javascript, typescriptLanguage } from "@codemirror/lang-javascript";
import { syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { basicSetup, EditorView } from "codemirror";
import { complete } from "./completions.ts";
import { colours } from "./highlight.ts";

const mono = "ui-monospace, monospace";
const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--text)", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: mono, fontSize: "12.5px", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--text)", padding: "10px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--muted)", border: "none" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "color-mix(in srgb, var(--text) 5%, transparent)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": {
    backgroundColor: "color-mix(in srgb, var(--accent) 30%, transparent)",
  },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--accent) 18%, transparent)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--accent) 30%, transparent)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--chip)", color: "var(--muted)", border: "none" },
  ".cm-tooltip, .cm-panels": {
    backgroundColor: "var(--panel)",
    color: "var(--text)",
    border: "1px solid var(--line)",
    borderRadius: "8px",
  },
  ".cm-tooltip": { overflow: "hidden" },
  ".cm-panels": { borderRadius: "0", borderWidth: "1px 0 0" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: mono, fontSize: "12.5px" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    backgroundColor: "color-mix(in srgb, var(--accent) 30%, transparent)",
    color: "var(--text)",
  },
  ".cm-completionDetail": { color: "var(--muted)", fontStyle: "normal" },
  ".cm-textfield": { backgroundColor: "transparent", border: "1px solid var(--line)" },
  ".cm-button": { backgroundImage: "none", backgroundColor: "transparent", border: "1px solid var(--line)" },
});

export type Editor = { el: HTMLElement; text: () => string };

export function codeEditor(text: string, onSave: () => void): Editor {
  const view = new EditorView({
    state: EditorState.create({
      doc: text,
      extensions: [
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              onSave();
              return true;
            },
          },
        ]),
        basicSetup,
        keymap.of([indentWithTab]),
        javascript({ typescript: true }),
        typescriptLanguage.data.of({ autocomplete: complete }),
        syntaxHighlighting(colours),
        EditorView.contentAttributes.of({ "aria-label": "Recipe" }),
        theme,
      ],
    }),
  });
  return { el: view.dom, text: () => view.state.doc.toString() };
}
