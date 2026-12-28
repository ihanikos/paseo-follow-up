/**
 * Invariant a-paragraph-reads-by-its-letters: which way a paragraph reads. The browser goes by its first letter, so a
 * Hebrew sentence that starts with an English word came out in pieces. Right to left from 30% Hebrew or Arabic letters:
 * they leave out most vowels, so a few English nouns outnumber them. Code and paths don't count. Null: neither, leave it.
 */
export function readsAs(text: string): "rtl" | "ltr" | null {
  const count = (letters: RegExp) => text.replace(/`[^`]*`|\S*\/\S*/g, "").match(letters)?.length ?? 0;
  const own = count(/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/g);
  return own ? own / (own + count(/[a-z]/gi)) >= 0.3 ? "rtl" : "ltr" : null;
}
