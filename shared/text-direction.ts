/**
 * Invariant a-paragraph-reads-by-its-letters: which way a paragraph reads. The browser goes by its first letter, so a
 * Hebrew sentence that starts with an English word came out in pieces. Right to left from 30% Hebrew or Arabic letters:
 * they leave out most vowels, so a few English nouns outnumber them. Code and paths don't count. Null: neither, leave it.
 * It runs on every draw: a text without those letters leaves at once, and a path is looked for word by word (one regular
 * expression for both took seconds on a long run without a space).
 */
export function readsAs(text: string): "rtl" | "ltr" | null {
  const letters = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/g;
  if (text.search(letters) < 0) return null;
  const words = text.replace(/`[^`]*`/g, "").split(/\s+/).filter(word => !word.includes("/")).join(" ");
  const own = words.match(letters)?.length ?? 0;
  return own ? own / (own + (words.match(/[a-z]/gi)?.length ?? 0)) >= 0.3 ? "rtl" : "ltr" : null;
}

/** A text's lines, each with its line break: joined they are the text again. Only "\n" ends one ("." stops at "\r" and U+2028 too, and lost words). */
export const linesIn = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+/g) ?? [];
