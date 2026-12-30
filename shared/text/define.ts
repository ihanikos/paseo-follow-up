/**
 * How an area of Follow-up's UI text is written (docs/translations.md): each key is `[English, note]`, the note
 * telling a translator where the text shows and what it does. shared/i18n.ts splits every area into `EN` (the SDK's
 * resource shape: nested strings) and `CONTEXT` (one note per key). Keeping the English and its note side by side, one
 * file per area, lets each area's conversion land without touching another's file.
 */
export type TextDef = { readonly [key: string]: readonly [text: string, note: string] | TextDef };
/** An area's English, in the SDK's resource shape. */
export type TextOf<D> = { readonly [K in keyof D]: D[K] extends readonly [string, string] ? string : TextOf<D[K]> };

/**
 * Declares an area's text, typed so its keys type-check. The table is built on first use, never when the module loads
 * (`text-tables-load-on-first-use`, invariant 2): the worker bundles these files through the few strings it can show,
 * and 2026-12-15 evaluating every table at its start moved test:scale's judged peak ~10 MB (#798, #806).
 */
export function texts<const D extends TextDef>(def: () => D): () => D {
  let built: D | undefined;
  return () => built ??= (tablesBuilt++, def());
}
/** How many areas' tables have been built in this process (tests: importing a module that reads text builds none). */
let tablesBuilt = 0;
export const builtTables = (): number => tablesBuilt;

/** The English of a definition, nested like it. In the packed client a leaf is its English alone (`stripTranslatorNotes`). */
export function textOf<D extends TextDef>(def: D): TextOf<D> {
  return Object.fromEntries(Object.entries(def).map(([key, value]) => [key, typeof value === "string" ? value : isLeaf(value) ? value[0] : textOf(value)])) as TextOf<D>;
}

/** Every key's note, flattened ("moves.signOff" → note). */
export function notesOf(def: TextDef, prefix = ""): Record<string, string> {
  return Object.fromEntries(Object.entries(def).flatMap(([key, value]) =>
    isLeaf(value) ? [[`${prefix}${key}`, value[1]]] : Object.entries(notesOf(value, `${prefix}${key}.`))));
}

function isLeaf(value: TextDef[string]): value is readonly [string, string] {
  return Array.isArray(value);
}
