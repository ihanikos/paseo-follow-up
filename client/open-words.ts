import type { useText } from "./i18n";
import { keptKeys, readKept } from "./kept";
import { askLine } from "./thread-keys";
import { pushToast } from "./toast-store";
import { BOX, NOTE } from "../shared/line-notes";
import type { CodeLine, ReviewView } from "../shared/pr-review";

/** What the developer typed on a PR's code that nobody has yet. On its own: the box (line-notes.tsx) and both places a verdict is pressed read it. */
export type Mine = ReviewView["comments"][number];
/** The open box: on which lines, and the comment it edits. That one's lines are the comment's own, wherever a push takes them, until the developer chose others here (`own`). */
export type Box = { line: CodeLine; id?: string; own?: boolean };
/** What is typed in one. `code`: the lines as they should be; null: no change is suggested. */
export type Draft = { words: string; code: string | null };
export const EMPTY: Draft = { words: "", code: null };
export const draftKey = (k: string, b: Box) => b.id ? `pr-review:edit-line:${b.id}` : `pr-review:${k}:line:${b.line.path}|${b.line.side}|${b.line.line}`;
export const typedIn = (k: string, b: Box | null) => { const d = b && readKept<Draft | null>(draftKey(k, b), null); return !!d && (!!d.words.trim() || d.code !== null); };
/**
 * What the developer is writing on this PR's code or in its threads, whether it is drawn now or not: where, and the words
 * nobody has yet. A letter pressed beside it is no key, and no verdict goes out past those words unasked.
 */
export function openBox(k: string, comments: readonly Mine[]): { at: string; words: string } | null {
  const b = readKept<Box | null>(`pr-review:${k}:line-box`, null), pre = `prs:${k}:`, out: { at: string; words: string }[] = [];
  if (b && (!b.id || comments.some(c => c.id === b.id))) out.push({ at: b.id ? NOTE + b.id : BOX, words: typedIn(k, b) || b.own ? JSON.stringify([b.line, readKept(draftKey(k, b), EMPTY)]) : "" });
  for (const c of comments) if (c.reply && readKept(editing(c.id), false)) { const w = readKept(`pr-review:edit:${c.id}`, c.body); out.push({ at: c.reply, words: w === c.body ? "" : w || " " }); }
  for (const x of keptKeys(pre)) { const m = /^(.*):(line-)?replying$/.exec(x.slice(pre.length)); if (m && readKept(x, false)) out.push({ at: m[1]!, words: readKept(`${pre}${m[1]}:${m[2] ?? ""}reply`, "").trim() }); }
  return out.find(x => x.words) ?? out[0] ?? null;
}
let told = "";
/** A verdict with words still in an open box: the first press goes to them and says so, the next one leaves them here. */
export function unadded(k: string, comments: readonly Mine[], tr: ReturnType<typeof useText>): boolean {
  const w = openBox(k, comments), now = w?.words ? [k, w.at, w.words].join() : ""; if (!w || !now || now === told) return false;
  told = now; askLine(k, w.at, true); pushToast("info", tr("prs.lines.unadded")); return true;
}
export const editing = (id: string) => `pr-review:editing:${id}`;
