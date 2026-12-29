/**
 * decisions-a-person-can-read (docs/channels.md#decisions): how one decision looks on Slack and Telegram. Its words,
 * then its options, each with its letter, then short buttons. Pure: server/telegram-decisions.ts and the texts of both
 * lines use it.
 */

/** A button's label is at most this long. With a longer one all of the decision's buttons are letters, never cut. */
export const BUTTON_MAX = 24;

/** Letters, marks and quotes at a line's start that aren't its words: `*A.* CSV`, `> A. CSV`, `<b>A.</b> CSV`. */
const bare = (words: string) => words.replace(/<\/?[a-z][^<>]*>/gi, "").replace(/[*_~`]/g, "");
/**
 * Whether the words say what a letter stands for: a line that starts with it ("A. CSV", "A - CSV"), or "(A)" or "A)"
 * with words beside it. In doubt no: then Follow-up writes the line, and one line too many is better than a button without a meaning.
 */
export function namesOption(words: string, letter: string): boolean {
  const text = bare(words);
  return new RegExp(`(^|\\n)[ \\t]*(?:(?:>|&gt;|-|\\u2022)[ \\t]*)*${letter}(?:[.:)][ \\t]+|[ \\t]+[-\\u2013\\u2014][ \\t]+)(?!\\(?[A-Z]\\))\\S`).test(text)
    || text.split("\n").some(line => [...line.matchAll(new RegExp(`(^|[\\s(])${letter}\\)`, "g"))].some(m =>
      says(line.slice(m.index + m[0].length).split(MARKER)[0]!) || m[1] === "(" && says(line.slice(0, m.index).split(MARKER).at(-1)!)));
}
/** Any option's "(A)" or "A)", and whether there are words. */
const MARKER = /(?:^|[\s(])[A-Z]\)/, says = (t: string) => /[\p{L}\p{N}]/u.test(t);

/** Whether a line is this option's own ("B. Tonight"), and no other option stands in it. */
function ownLine(line: string, letter: string, letters: readonly string[]): boolean {
  const text = bare(line).replace(/^(?:&gt;|\u2022|[\s>(-])+/, "");
  return new RegExp(`^${letter}(?:[.:)][ \\t]+|[ \\t]+[-\\u2013\\u2014][ \\t]+)\\S`).test(text)
    && !letters.some(l => l !== letter && new RegExp(`(^|[\\s(])${l}(?:\\)|[.:](?:\\s|$))`).test(text));
}
/** Whether an option has a line of its own in the words. */
export const hasLine = (words: string, letter: string, letters: readonly string[]) => words.split("\n").some(l => ownLine(l, letter, letters));
/** The words with an empty line between what explains and the first option's line. */
export function optionsApart(words: string, letters: readonly string[]): string {
  const lines = words.split("\n"), i = lines.findIndex(l => letters.some(letter => ownLine(l, letter, letters)));
  if (i > 0 && lines[i - 1]!.trim()) lines.splice(i, 0, "");
  return lines.join("\n");
}
/** The words with "(Recommended)" at the end of that option's own line, once; null when it has none. */
export function recommendedIn(words: string, letter: string, letters: readonly string[]): string | null {
  const lines = words.split("\n"), i = lines.findIndex(l => ownLine(l, letter, letters));
  if (i < 0) return null;
  // Inside what the line's own markup closes there, so `<blockquote>B. Tonight</blockquote>` stays one line.
  if (!/(?<!not )\brecommended\b/i.test(bare(lines[i]!))) lines[i] = lines[i]!.replace(/((?:\s*<\/[a-z]+>)*)\s*$/i, " (Recommended)$1");
  return lines.join("\n");
}

/** Whether the words begin with the title as a phrase of its own ("The old logo is still there" doesn't say "The old logo"). `words` as they are read. */
export function startsWithTitle(words: string, title: string): boolean {
  const flat = (t: string) => bare(t).replace(/\s+/g, " ").trim().toLowerCase(), t = flat(title).replace(/[\s?!.:]+$/, "");
  const first = flat(words.trim().split("\n")[0]!);
  return !t || first.startsWith(t) && /^\s*(?:[?!.:]|$)/.test(first.slice(t.length));
}

/** What a decision's buttons say: each letter with its label when all of them are short, else the letters alone, which have their lines above. */
export function buttonLabels(options: readonly { letter: string; label: string }[]): string[] {
  const all = options.map(o => `${o.letter}. ${o.label}`);
  return all.every(l => l.length <= BUTTON_MAX) ? all : options.map(o => o.letter);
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
  showText: "Show the text to copy",
  /** `letter`: only when two options start work. */
  showTold: (letter: string | null) => letter ? `Show ${letter}'s instructions` : "Show its instructions",
  textLine: (title: string, hidden: boolean) => `The text to copy, for "${title}"${hidden ? ". Part of it is hidden here, so copy it from the card in Paseo" : ""}:`,
  toldLine: (letter: string, title: string, hidden: boolean) => `The instructions if you pick ${letter}, for "${title}"${hidden ? ". Part of it is hidden here, so read it on the card in Paseo" : ""}:`,
  shownAlready: "That is here already, further up.",
  showAnswered: "Already answered. It is on its card in Paseo.",
  showClosed: "That question is closed. It is on its card in Paseo.",
  showChanged: "That card has changed since, so this isn't shown here. Open it in Paseo.",
  /** It can't go on this line: too long for one message, or the line's rules hold it back. */
  showRefused: "That can't be shown here. Open its card in Paseo.",
  showFailed: "That couldn't be sent. Press the button again, or open the card in Paseo.",
} as const;

/** Decisions put to the developer at once: each a message with its own buttons. */
export const SENT_DECISIONS_MAX = 3;
/** Room under the words for the options and how it ends, within Telegram's 4096 characters. */
export const SENT_TEXT_MAX = 3_000;
/** The one way to send them, for every call that isn't it. */
const HOW_THEY_GO = `One decision: text is its words, and decisions is [{ workspaceId, questionId }]; two or ${SENT_DECISIONS_MAX}, the most at once: decisions is [{ workspaceId, questionId, text }, ...], each with its own words, and the text on top is an optional opening line.`;
/**
 * Why telegram_send or slack_send can't send this, a dry run too, in the words every refused argument has; null: it can.
 * Checked in the worker before anything else, not in shared/contracts.ts, which the app loads.
 */
export function sendRefused(tool: "telegram_send" | "slack_send", i: { text?: string; images?: readonly unknown[]; decisions?: readonly { workspaceId: string; questionId: string; text?: string }[] }): string | null {
  const { text, decisions: of } = i, images = !!i.images?.length, long = of?.findIndex(d => (d.text?.length ?? 0) > SENT_TEXT_MAX) ?? -1;
  const why = !of ? text || images ? null : tool === "slack_send" ? "arguments Send text." : "arguments Send text, images or both."
    : !of.length || of.length > SENT_DECISIONS_MAX || (of.length === 1 ? !text || !!of[0]!.text : of.some(d => !d.text)) ? `arguments ${HOW_THEY_GO}`
    : long >= 0 ? `decisions.${long}.text One decision's text is at most ${SENT_TEXT_MAX} characters.`
    : images || (text?.length ?? 0) > SENT_TEXT_MAX ? `arguments With decisions, send text of at most ${SENT_TEXT_MAX} characters and no images: their cards' pictures go with them.` : null;
  return why && `${tool}: ${why}`;
}
