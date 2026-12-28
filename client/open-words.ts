import type { useText } from "./i18n";
import { keptKeys, readKept } from "./kept";
import { askLine } from "./thread-keys";
import { pushToast } from "./toast-store";
import { BOX, NOTE } from "../shared/line-notes";
import type { CodeLine, ReviewView } from "../shared/pr-review";

/** What the developer typed on a PR's code that nobody has yet. On its own: the box (line-notes.tsx) and both places a verdict is pressed read it. */
export type Mine = ReviewView["comments"][number];
/** The open box: on which lines, and the comment it edits. That one's lines are the comment's own, wherever a push takes them, until the developer chose others here (`own`). */
export type Box = { line: CodeLine; id?: string; own?: boolean; /** Which of several texts on these very lines: two are never put together unasked. */ n?: number };
/** What is typed in one. `code`: the lines as they should be; null: no change is suggested. */
export type Draft = { words: string; code: string | null; /** The box it was typed in, for when that is put away. */ line?: CodeLine; n?: number; /** The comment it becomes: the same one when Add is pressed again. */ id?: string };
export const EMPTY: Draft = { words: "", code: null };
/** Where a comment's or a reply's changed words are until they are saved. */
export const editKey = (k: string, c: { id: string; reply?: string }) => `pr-review:${k}:edit-${c.reply ? "reply" : "line"}:${c.id}`;
/** By commit too: after a push another line has that number. */
export const draftKey = (k: string, b: Box) => b.id ? editKey(k, { id: b.id }) : `pr-review:${k}:line:${b.line.path}|${b.line.side}|${b.line.line}|${b.line.head}${b.n ? `|${b.n}` : ""}`;
export const typedIn = (k: string, b: Box | null) => { const d = b && readKept<Draft | null>(draftKey(k, b), null); return !!d && (!!d.words.trim() || d.code !== null); };
/** The texts whose box is put away. */
export const putAway = (k: string, open: Box | null) => [...keptKeys(`pr-review:${k}:line:`), ...keptKeys(editKey(k, { id: "" }))].flatMap((key): { key: string; box: Box }[] => {
  const { line, n } = readKept(key, EMPTY), of = editKey(k, { id: "" }), box = line && { line, ...(n ? { n } : {}), ...(key.startsWith(of) ? { id: key.slice(of.length) } : {}) };
  return box && !(open && key === draftKey(k, open)) ? [{ key, box }] : [];
});
/** A reply's changed words. `thread`: where they belong once that reply went out or was deleted elsewhere. */
export type ReplyDraft = { words: string; thread: string };
/** Those whose reply isn't waiting any more: each is a new reply in its thread, drawn like one that waits. */
export const leftReplies = (k: string, comments: readonly Mine[]): (Mine & { reply: string })[] => { const of = editKey(k, { id: "", reply: "x" }); return keptKeys(of).flatMap(key => { const d = readKept<ReplyDraft | null>(key, null), id = key.slice(of.length); return d && !comments.some(c => c.id === id) ? [{ id, reply: d.thread, body: "", at: 0, by: "", found: true }] : []; }); };
const replyWords = (k: string, c: Mine) => readKept<ReplyDraft | null>(editKey(k, c as { id: string; reply: string }), null)?.words ?? c.body;
/**
 * What the developer is writing on this PR's code or in its threads, whether it is drawn now or not: where, and the words
 * nobody has yet. A letter pressed beside it is no key, and no verdict goes out past those words unasked.
 */
export function openBox(k: string, comments: readonly Mine[]): { at: string; words: string; put?: undefined } | null {
  const b = readKept<Box | null>(`pr-review:${k}:line-box`, null), pre = `prs:${k}:`, out: { at: string; words: string }[] = [];
  if (b && (!b.id || comments.some(c => c.id === b.id))) out.push({ at: b.id ? NOTE + b.id : BOX, words: typedIn(k, b) || b.own ? JSON.stringify([b.line, readKept(draftKey(k, b), EMPTY)]) : "" });
  for (const c of comments) if (c.reply && readKept(editing(c.id), false)) { const w = replyWords(k, c); out.push({ at: c.reply, words: w === c.body ? "" : w || " " }); }
  for (const c of leftReplies(k, comments)) out.push({ at: c.reply, words: replyWords(k, c) });
  for (const x of keptKeys(pre)) { const m = /^(.*):(line-)?replying$/.exec(x.slice(pre.length)); if (m && readKept(x, false)) out.push({ at: m[1]!, words: readKept(`${pre}${m[1]}:${m[2] ?? ""}reply`, "").trim() }); }
  return out.find(x => x.words) ?? out[0] ?? null;
}
const shut = (k: string) => { const x = putAway(k, readKept<Box | null>(`pr-review:${k}:line-box`, null)).find(p => typedIn(k, p.box)); return x && { at: x.box.id ? NOTE + x.box.id : BOX, words: JSON.stringify([x.box.line, readKept(x.key, EMPTY)]), put: x.box }; };
let told = "";
/** A verdict with words still in a box, open or put away: the first press goes to them and says so, the next one leaves them here. */
export function unadded(k: string, comments: readonly Mine[], tr: ReturnType<typeof useText>): boolean {
  const open = openBox(k, comments), w = open?.words ? open : shut(k), now = w?.words ? [k, w.at, w.words].join() : ""; if (!w || !now || now === told) return false;
  told = now; askLine(k, w.at, true, w.put); pushToast("info", tr("prs.lines.unadded")); return true;
}
export const editing = (id: string) => `pr-review:editing:${id}`;
