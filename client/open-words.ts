import type { useText } from "./i18n";
import { keptKeys, readKept } from "./kept";
import { askLine } from "./thread-keys";
import { randomId } from "./dictation-kit/session";
import { pushToast } from "./toast-store";
import { BOX, NOTE, withSuggestion } from "../shared/line-notes";
import type { CodeLine, ReviewView } from "../shared/pr-review";

/** What the developer typed on a PR's code that nobody has yet. On its own: the box (line-notes.tsx) and both places a verdict is pressed read it. */
export type Mine = ReviewView["comments"][number];
/** The open box: on which lines, and the comment it edits. That one's lines are the comment's own, wherever a push takes them, until the developer chose others here (`own`). */
export type Box = { line: CodeLine; id?: string; own?: boolean; /** Which of several texts on these very lines: two are never put together unasked. */ n?: number };
/** A new comment's name. It ends in the computer it is first tried on, so nothing about it is ever asked of another. */
export const newId = (v?: { host?: string | undefined }) => randomId().slice(0, 18) + (v?.host ? `@${v.host}` : "");
/** What is typed in one. `code`: the lines as they should be; null: no change is suggested. `was`: the comment as it was when its change was begun. */
export type Draft = { words: string; code: string | null; was?: string; /** The box it was typed in, for when that is put away. */ line?: CodeLine; /** Those lines were picked for it. */ own?: boolean; n?: number; /** The comment it becomes: the same one when Add is pressed again. */ id?: string };
export const EMPTY: Draft = { words: "", code: null };
/** The comment a box makes. */
export const bodyOf = (d: Draft, l: CodeLine | undefined = d.line) => d.code === null || d.code === l?.code.join("\n") ? d.words.trim() : withSuggestion(d.words, d.code);
/** Where a comment's or a reply's changed words are until they are saved. */
export const editKey = (k: string, c: { id: string; reply?: string }) => `pr-review:${k}:edit-${c.reply ? "reply" : "line"}:${c.id}`;
/** By commit too: after a push another line has that number. */
export const draftKey = (k: string, b: Box) => b.id ? editKey(k, { id: b.id }) : `pr-review:${k}:line:${b.line.path}|${b.line.side}|${b.line.line}|${b.line.head}${b.n ? `|${b.n}` : ""}`;
export const typedIn = (k: string, b: Box | null) => { const d = b && readKept<Draft | null>(draftKey(k, b), null); return !!d && (!!d.words.trim() || d.code !== null); };
/** The texts whose box is put away. */
export const putAway = (k: string, open: Box | null) => [...keptKeys(`pr-review:${k}:line:`), ...keptKeys(editKey(k, { id: "" }))].flatMap((key): { key: string; box: Box }[] => {
  const { line, n, own } = readKept(key, EMPTY), of = editKey(k, { id: "" }), box = line && { line, ...(n ? { n } : {}), ...(own ? { own } : {}), ...(key.startsWith(of) ? { id: key.slice(of.length) } : {}) };
  return box && !(open && key === draftKey(k, open)) ? [{ key, box }] : [];
});
/** A comment's or a reply's changed words, and those they were made from. `thread`: where a reply's belong. `left`: that one went out or was deleted, so these are a new one's, whose name is `id` once it was tried. */
export type ReplyDraft = { words: string; was: string; thread?: string | undefined; left?: true; id?: string | undefined };
/** Those whose reply isn't waiting any more, each drawn in its thread like one that waits. */
export const leftReplies = (k: string, comments: readonly Mine[]): (Mine & { reply: string })[] => { const of = editKey(k, { id: "", reply: "x" }); return keptKeys(of).flatMap(key => { const d = readKept<ReplyDraft | null>(key, null), id = key.slice(of.length); return d && !comments.some(c => c.id === id) ? [{ id, reply: d.thread!, body: "", at: 0, by: "", found: true }] : []; }); };
/** Kept words the page has no place for: their file or thread left the PR, or it takes no reviews any more. */
export type Stray = { key: string; words: string; line?: CodeLine; code?: string | null };
/** What the page can draw on a PR's code, as it last knew. */
type Page = { /** It takes comments. */ on: boolean; has: (path: string) => boolean; /** Every thread there is; null: not all read. */ threads: ReadonlySet<string> | null };
const pages = new Map<string, Page>();
export const pageHas = (k: string, p: Page) => { pages.set(k, p); };
export const STRAYS = "strays";
/** Those of a PR: listed over its files, to copy or delete, and no letter is held back for them (`kept-words-can-be-seen`). */
export function strays(k: string): Stray[] {
  const p = pages.get(k), out: Stray[] = []; if (!p) return out;
  const none = (id?: string) => !!p.threads && !p.threads.has(id!), pre = `prs:${k}:`;
  for (const { key, box } of putAway(k, null)) if (!p.on || !p.has(box.line.path) && !box.id) { const { words, code } = readKept(key, EMPTY); out.push({ key, line: box.line, words, code }); }
  for (const key of keptKeys(editKey(k, { id: "", reply: "x" }))) { const d = readKept<ReplyDraft | null>(key, null); if (d && (!p.on || none(d.thread))) out.push({ key, words: d.words }); }
  for (const key of keptKeys(pre)) { const m = /^(.*):(?:line-)?reply$/.exec(key.slice(pre.length)); if (m && none(m[1])) out.push({ key, words: readKept(key, "") }); }
  return out.filter(x => x.words.trim() || x.code != null);
}
const replyWords = (k: string, c: Mine) => readKept<ReplyDraft | null>(editKey(k, c as { id: string; reply: string }), null)?.words ?? c.body;
/**
 * What the developer is writing on this PR's code or in its threads, whether it is drawn now or not: where, and the words
 * nobody has yet. A letter pressed beside it is no key, and no verdict goes out past those words unasked.
 */
export function openBox(k: string, comments: readonly Mine[]): { at: string; words: string; put?: undefined } | null {
  const b = readKept<Box | null>(`pr-review:${k}:line-box`, null), pre = `prs:${k}:`, out: { at: string; words: string }[] = [], p = pages.get(k), on = p?.on !== false, there = (id: string) => !p?.threads || p.threads.has(id);
  if (b && on && (b.id ? comments.some(c => c.id === b.id) || typedIn(k, b) : !p || p.has(b.line.path))) out.push({ at: b.id ? NOTE + b.id : BOX, words: typedIn(k, b) || b.id && b.own ? JSON.stringify([b.line, readKept(draftKey(k, b), EMPTY)]) : "" });
  if (on) for (const c of comments) if (c.reply && there(c.reply) && readKept(editing(c.id), false)) { const w = replyWords(k, c); out.push({ at: c.reply, words: w === c.body ? "" : w || " " }); }
  if (on) for (const c of leftReplies(k, comments)) if (there(c.reply)) out.push({ at: c.reply, words: replyWords(k, c) });
  for (const x of keptKeys(pre)) { const m = /^(.*):(line-)?replying$/.exec(x.slice(pre.length)); if (m && there(m[1]!) && readKept(x, false)) out.push({ at: m[1]!, words: readKept(`${pre}${m[1]}:${m[2] ?? ""}reply`, "").trim() }); }
  return out.find(x => x.words) ?? out[0] ?? null;
}
const shut = (k: string) => { const x = putAway(k, readKept<Box | null>(`pr-review:${k}:line-box`, null)).find(p => typedIn(k, p.box)); return x && { at: x.box.id ? NOTE + x.box.id : BOX, words: JSON.stringify([x.box.line, readKept(x.key, EMPTY)]), put: x.box }; };
let told = "";
/** A verdict with words still in a box, open or put away: the first press goes to them and says so, the next one leaves them here. */
export function unadded(k: string, comments: readonly Mine[], tr: ReturnType<typeof useText>): boolean {
  const open = openBox(k, comments), lost = strays(k), w = open?.words ? open : lost.length ? { at: STRAYS, words: JSON.stringify(lost), put: undefined } : shut(k), now = w?.words ? [k, w.at, w.words].join() : ""; if (!w || !now || now === told) return false;
  told = now; askLine(k, w.at, true, w.put); pushToast("info", tr("prs.lines.unadded")); return true;
}
export const editing = (id: string) => `pr-review:editing:${id}`;
