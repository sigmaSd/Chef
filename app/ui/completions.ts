// What the editor offers while a recipe is typed: the module "chef" (src/api.ts) and a recipe's fields (src/recipe.ts).

import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  snippetCompletion,
} from "@codemirror/autocomplete";

const call = (template: string, detail: string): Completion =>
  snippetCompletion(template, { label: template.slice(0, template.indexOf("(")), detail, type: "function" });
const field = (template: string, detail: string): Completion =>
  snippetCompletion(template, { label: template.slice(0, template.indexOf(":")), detail, type: "property" });

/** The functions of "chef". */
export const FUNCTIONS: Completion[] = [
  call("defineRecipe({\n\t${}\n})", "what the file exports"),
  call('pick(platform, {\n\t"linux-x64": ${},\n})', "the value for this system"),
  call("currentPlatform()", "such as linux-x64"),
  call("download(${url}, ${file})", "one file"),
  call("fetchAndExtract(${url}, out)", "an archive, unpacked"),
  call("extract(${archive}, out)", "unpacks a file already there"),
];

/** The members of "chef"'s objects. */
export const MEMBERS: Record<string, Completion[]> = {
  github: [
    call("project(${repo})", "page, versions and their notes, to spread"),
    call("latest(${repo})", "the latest release's tag"),
    call("releases(${repo})", "tags, newest first"),
    call("assets(${repo}, version)", "a release's files"),
    call("asset(${repo}, version, ${file})", "the address of a release's file"),
    call("about(${repo})", "what the project says it is"),
  ],
  npm: [call("latest(${name})", "the latest version")],
};

/** A recipe's own fields. */
export const FIELDS: Completion[] = [
  field('name: "${}",', "the file's name too"),
  field('description: "${}",', "one line"),
  field('homepage: "${}",', "the project's page"),
  field('bin: ["${}"],', "the commands"),
  field('platforms: ["linux-x64"${}],', "where it can be installed"),
  field("version: async () => ${},", "the latest version"),
  field("versions: async ({ page }) => ${},", "older ones, newest first"),
  field("changelog: (version) => ${},", "the page of a version's notes"),
  field("build: async ({ version, platform, out }) => {\n\t${}\n},", "fills the folder out"),
  field('desktop: { name: "${}", icon: "${}" },', "its entry in the menu"),
  field('args: ["${}"],', "always given to it"),
  field('env: { ${NAME}: "${}" },', "always set for it"),
];

export function complete(context: CompletionContext): CompletionResult | null {
  const member = context.matchBefore(/\b\w+\.\w*/);
  if (member) {
    const [object, typed] = member.text.split(".") as [string, string];
    const options = Object.hasOwn(MEMBERS, object) ? MEMBERS[object] : undefined;
    return options ? { from: member.to - typed.length, options, validFor: /^\w*$/ } : null;
  }
  const word = context.matchBefore(/\w+/);
  if (!word && !context.explicit) return null;
  const from = word?.from ?? context.pos;
  const line = context.state.doc.lineAt(from);
  // a field is the first thing on its line, right inside defineRecipe({
  const atField = /^ {2}$/.test(context.state.sliceDoc(line.from, from));
  const objects = Object.keys(MEMBERS).map((label) => ({ label, type: "namespace" }));
  return { from, options: [...(atField ? FIELDS : []), ...FUNCTIONS, ...objects], validFor: /^\w*$/ };
}
