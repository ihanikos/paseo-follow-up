/**
 * decisions-a-person-can-read (docs/channels.md#decisions): how one decision looks on Slack and Telegram. Its words,
 * then its options, each with its letter, then short buttons. Pure: server/telegram-decisions.ts and the texts of both
 * lines use it.
 */

/** A button's label is at most this long; a longer one is its letter alone, never cut. */
export const BUTTON_MAX = 24;

/** Letters, marks and quotes at a line's start that aren't its words: `*A.* CSV`, `> A. CSV`, `<b>A.</b> CSV`. */
const bare = (words: string) => words.replace(/<\/?[a-z][^<>]*>/gi, "").replace(/[*_~`]/g, "");
/**
 * Whether the words say what a letter stands for: a line that starts with it ("A. CSV", "A - CSV"), or "(A)" or "A)"
 * anywhere. In doubt no: then Follow-up writes the line, and one line too many is better than a button without a meaning.
 */
export function namesOption(words: string, letter: string): boolean {
  const text = bare(words);
  return new RegExp(`(^|\\n)[ \\t]*(?:(?:>|&gt;|-|\\u2022)[ \\t]*)*${letter}(?:[.:)][ \\t]+|[ \\t]+[-\\u2013\\u2014][ \\t]+)\\S`).test(text) || new RegExp(`(^|[\\s(])${letter}\\)`).test(text);
}

/** What a button says: its letter with the label when that is short, else the letter, which has its line above. */
export function buttonLabel(o: { letter: string; label: string }): string {
  const all = `${o.letter}. ${o.label}`;
  return all.length <= BUTTON_MAX ? all : o.letter;
}

/** What one row holds on a phone, where every button of a row is as wide as the widest. */
const ROW_ROOM = 34, ROW_BUTTONS = 5;
/** Buttons side by side, as many as stay readable. */
export function sideBySide<B extends { text: string }>(buttons: readonly B[]): B[][] {
  const rows: B[][] = [];
  for (const b of buttons) {
    const row = rows.at(-1), widest = Math.max(b.text.length, ...(row ?? []).map(x => x.text.length));
    if (row && row.length < ROW_BUTTONS && (widest + 2) * (row.length + 1) <= ROW_ROOM) row.push(b); else rows.push([b]);
  }
  return rows;
}

/** A long text in messages of at most `max` characters: at a line's end, else at a space. Nothing is left out. */
export function parts(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const line = rest.lastIndexOf("\n", max), space = rest.lastIndexOf(" ", max), at = line > 0 ? line : space;
    // Never between the two halves of one character (an emoji).
    const cut = at > 0 ? at : /[\uD800-\uDBFF]/.test(rest[max - 1]!) ? max - 1 : max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(at > 0 ? cut + 1 : cut);
  }
  return [...out, rest].filter(p => p.trim());
}

/** What the buttons that show something say and answer, the same on both lines. */
export const SHOWS = {
  showText: "Show the text",
  /** `letter`: only when two options start work. */
  showTold: (letter: string | null) => letter ? `Show what ${letter} is told` : "Show what it is told",
  textLine: (title: string, hidden: boolean) => `The text to send or paste, for "${title}"${hidden ? ". Part of it is hidden here, so copy it from the card in Paseo" : ""}:`,
  toldLine: (letter: string, title: string, hidden: boolean) => `What is told if you pick ${letter}, for "${title}"${hidden ? ". Part of it is hidden here, so read it on the card in Paseo" : ""}:`,
  shownAlready: "That is here already, further up.",
  showAnswered: "Already answered. It is on its card in Paseo.",
  showClosed: "That question is closed. It is on its card in Paseo.",
  showChanged: "That card has changed since, so this isn't shown here. Open it in Paseo.",
  /** It can't go on this line: too long for one message, or the line's rules hold it back. */
  showRefused: "That can't be shown here. Open its card in Paseo.",
  showFailed: "That couldn't be sent. Press the button again, or open the card in Paseo.",
} as const;
