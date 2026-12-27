// Colours a recipe's TypeScript, the same way in the editor (editor.ts) and where code is only read. The colours of the
// classes are in style.css.

import { typescriptLanguage } from "@codemirror/lang-javascript";
import { highlightCode, tagHighlighter, tags as t } from "@lezer/highlight";

export const colours = tagHighlighter([
  { tag: t.comment, class: "t-comment" },
  { tag: [t.string, t.special(t.string), t.regexp, t.escape], class: "t-string" },
  { tag: [t.keyword, t.modifier, t.operatorKeyword], class: "t-keyword" },
  { tag: [t.number, t.bool, t.null, t.atom], class: "t-number" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], class: "t-call" },
  { tag: [t.definition(t.propertyName), t.typeName, t.className], class: "t-name" },
]);

/** Cuts code into pieces, each with its class or none; together they are the code, unchanged. */
export function pieces(code: string): { text: string; class: string }[] {
  const out: { text: string; class: string }[] = [];
  highlightCode(
    code,
    typescriptLanguage.parser.parse(code),
    colours,
    (text, classes) => out.push({ text, class: classes }),
    () => out.push({ text: "\n", class: "" }),
  );
  return out;
}

/** The code as coloured nodes. */
export function highlight(code: string): (Node | string)[] {
  return pieces(code).map((piece) => {
    if (!piece.class) return piece.text;
    const span = document.createElement("span");
    span.className = piece.class;
    span.textContent = piece.text;
    return span;
  });
}
