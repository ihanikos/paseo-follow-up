import { join } from "node:path";
import { z } from "zod";
import { JsonFileStore } from "./json-file-store";
import type { ChatTail, TailRow } from "./chat-tail";
import { idsOf, isResent, type Sources } from "./inbox-classifier";
import { judgedAt, maybeTheirs, replyWords, saidBefore, seenBefore, sentAt, shownBefore, theirOwn, type PromptItem } from "./start-workspace";
import { aboutAnother } from "./their-word-gate";
import { textHash } from "../shared/dispatch";
import { ownWords } from "../shared/agent-text.mjs";
import { forwardNote, isDelivered, messageSender } from "../shared/message-sender";
import { ANSWER_PREFIX } from "../shared/questions";
import { answersOf, sameStart, startKeyOf, startKeys, type Teams } from "../shared/overseer";
import { issueLink } from "../shared/issue-workspace";

/**
 * a-true-quote-starts-it (docs/ai-roles.md): the Assistant says which words of the developer's ask for a start, and this
 * checks one thing: that they stand in a message the developer wrote to it. Where words stand, never what they mean:
 * whether it was asked, and whether it was taken back since, is the Assistant's to read. What was started on which words
 * is remembered, so the same words never start the same work twice.
 */

/** A quote shorter than this counts only as a whole message, and then only as an answer or for the issue it names. */
const WORDS_MIN = 4;
/** How far back the chat is read for a quote, and by how many rows at a time (the first page is a recent quote's only one). */
export const QUOTE_ROWS = 4000, QUOTE_BACK_MS = 14 * 86_400_000;
const PAGE = [40, 200] as const;

// ---------- words in a row ----------

type Word = { word: string; from: number; to: number; /** It begins a word of the text: "12" in "ACME-12" doesn't. */ begins: boolean };
/** Scripts written without spaces: each sign is a word here, and three of them count as one. */
const SIGN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}]/u;
/** The words of a text, without what a chat line, a keyboard or a copy changes: case, spaces, quote marks, `*bold*`, `&amp;`. */
function wordsIn(text: string): Word[] {
  const out: Word[] = [];
  let end = 0;
  for (const m of text.matchAll(/&(?:amp|lt|gt|quot|nbsp|#39);|[\p{L}\p{N}\p{M}'\u2019\u02bc\u200b-\u200d\u2060\ufeff]+/gu)) {
    if (m[0].startsWith("&")) continue;
    const at = m.index, begins = !out.length || /\s/.test(text.slice(end, at));
    const parts = SIGN.test(m[0]) ? [...m[0].matchAll(new RegExp(`${SIGN.source}|(?:(?!${SIGN.source}).)+`, "gsu"))] : [{ 0: m[0], index: 0 }];
    for (const [i, p] of parts.entries()) {
      const word = p[0].normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, "");
      if (word) out.push({ word, from: at + p.index!, to: at + p.index! + p[0].length, begins: begins && !i });
    }
    end = at + m[0].length;
  }
  return out;
}
const size = (words: readonly Word[]) => { const signs = words.filter(w => SIGN.test(w.word)).length; return words.filter(w => w.begins && !SIGN.test(w.word)).length + Math.floor(signs / 3); };
/** Every place where `quote` stands in `words`, word for word. */
function* places(words: readonly Word[], quote: readonly Word[]): Generator<number> {
  for (let i = 0; quote.length && i + quote.length <= words.length; i++) if (quote.every((q, j) => words[i + j]!.word === q.word)) yield i;
}

// ---------- the developer's words in one message ----------

/** Words that were pasted from somewhere else, marked so; the block ends at its own mark, whatever it holds. */
const PASTED = /<pasted_content\b([^>]*)>/i;
function withoutPasted(text: string): string {
  let out = text;
  for (let m = PASTED.exec(out); m; m = PASTED.exec(out)) {
    const id = /\bid="([^"]*)"/.exec(m[1]!)?.[1], rest = out.slice(m.index + m[0].length);
    const ends = [...rest.matchAll(/<\/pasted_content\b([^>]*)>/gi)].filter(e => !id || e[1]!.includes(id)), end = id ? ends[0] : ends.at(-1);
    out = `${out.slice(0, m.index)}\n> \n${end ? rest.slice(end.index + end[0].length) : ""}`;
  }
  return out;
}
/** Somebody else's line that `ownWords` leaves in: one they quoted, or an image's name. */
const QUOTED = /^\s*(?:>|&gt;|\[image\])/;
type Stretch = { text: string; /** The question on the card these words answer. */ asked?: string };
/** Their own words in a message, each stretch that nothing of anybody else's stands in: a quote never runs across. */
function stretches(raw: string): Stretch[] {
  const text = messageSender(raw).text.trim();
  // An answer to a card holds the card's words too: only what they typed on it is theirs.
  if (text.startsWith(ANSWER_PREFIX)) return (answersOf(text) ?? []).flatMap(a => ownStretches(a.typed ?? a.note ?? "").map(s => ({ ...s, asked: a.question })));
  return ownStretches(text);
}
function ownStretches(text: string): Stretch[] {
  const out: string[][] = [[]];
  for (const line of withoutPasted(text).split("\n")) {
    if (line.trim() && (QUOTED.test(line) || !ownWords(line).trim())) out.push([]);
    else out.at(-1)!.push(line.replace(/^\[voice \d+:\d\d\] /, ""));
  }
  return out.map(l => ({ text: l.join("\n").trim() })).filter(s => s.text);
}

type Hit = { /** The quote as they wrote it. */ said: string; /** All of their own words in that message. */ text: string; from: number; to: number; /** The quote is all they wrote. */ whole: boolean; asked?: string; /** What stands in quote marks around it: maybe not theirs. */ inMarks: string | null };
const MARKS = /"[^"\n]+"|\u201c[^\u201d\n]+\u201d|`[^`\n]+`|\u00ab[^\u00bb\n]+\u00bb/g;
const LETTER = /[\p{L}\p{N}]/u;
/**
 * What stands in quote marks: where, and its text. A single mark can be an apostrophe: it opens only before a word and
 * closes only after one ("don't" does neither). "agents\u2019" can still be either, so a stretch goes on past it. One walk.
 */
function* inQuotes(text: string): Generator<[number, number]> {
  for (const m of text.matchAll(MARKS)) yield [m.index, m.index + m[0].length];
  let open = -1;
  for (const { 0: mark, index: i } of text.matchAll(/['\u2018\u2019\n]/g)) {
    if (mark === "\n") { open = -1; continue; }
    const before = text[i - 1] ?? " ", after = text[i + 1] ?? " ";
    if (LETTER.test(after)) { if (mark !== "\u2019" && !LETTER.test(before)) open = i; }
    else if (open >= 0 && mark !== "\u2018" && /\S/.test(before)) yield [open, i + 1];
  }
}
function* hitsIn(raw: string, quote: readonly Word[]): Generator<Hit> {
  const all = stretches(raw).map(s => ({ ...s, words: wordsIn(s.text) })), total = all.reduce((n, s) => n + s.words.length, 0), text = all.map(s => s.text).join("\n\n");
  let before = 0;
  for (const s of all) {
    const marks = [...inQuotes(s.text)];
    for (const i of places(s.words, quote)) {
      const from = s.words[i]!.from, to = s.words[i + quote.length - 1]!.to;
      yield { said: s.text.slice(from, to), text, from: before + i, to: before + i + quote.length, whole: quote.length === total, ...(s.asked ? { asked: s.asked } : {}),
        inMarks: s.text.slice(...marks.find(([a, b]) => a <= from && to <= b) ?? [0, 0]) || null };
    }
    before += s.words.length;
  }
}

// ---------- in the chat ----------

export type Quote = Omit<Hit, "inMarks" | "asked"> & { /** The whole prompt it stands in, with its line's first line. */ prompt: string; id: string | null; hash: string; at: number | null; /** Too short to stand alone: the question it answers, and what the Assistant said with it. */ short: { question: string | null; proposal: string } | null };
export type Found = { kind: "found"; quote: Quote }
  /** Not in any message of theirs that was read. `back`: since when it was read; null: the whole chat. */
  | { kind: "none"; back: number | null }
  /** Only in a message, or a part of one, that isn't theirs. */
  | { kind: "others" }
  /** In a message that reads like theirs, and nobody can tell who sent all of it, or when: that allows nothing (only-their-message-counts). */
  | { kind: "unsure" }
  | { kind: "unread" };
/** One of the Assistant's chats, read back page by page (`chatPages`). */
export type Chat = { agentId: string; pages: (want: () => number) => AsyncIterable<ChatTail> };

const itemOf = (row: TailRow) => (forwardNote(row.item) ?? row.item) as { type?: string; text?: unknown; name?: string; detail?: unknown; input?: unknown; messageId?: string; clientMessageId?: string } | null;
const timeOf = (row: TailRow) => Date.parse(row.timestamp ?? "") || null;
const ASKS = /(?:needs_you|ask_question)$/;
/** The last thing the Assistant asked in a text. */
export function lastQuestion(text: string): string | null {
  let from = 0, last: string | null = null;
  // One walk over the sentence ends ("acme.ts" has none): a long text without a question costs no more than its length.
  for (const { 0: end, index } of text.matchAll(/[?!\n]|\.(?!\S)/g)) {
    if (end === "?") last = text.slice(from, index).trim() ? text.slice(from, index + 1).trim() : last;
    from = index + 1;
  }
  return last;
}

/** Finds the newest message of theirs that holds these words. A page that can't be read ends it: nothing is guessed. */
export async function findQuote(asked: string, chats: readonly Chat[], sources: Sources, now: number): Promise<Found> {
  const quote = wordsIn(asked);
  let others = false, unsure = false, back: number | null = null;
  const nothing = (since: number | null): Found => unsure ? { kind: "unsure" } : others ? { kind: "others" } : { kind: "none", back: since };
  if (!quote.length) return { kind: "none", back };
  let left = QUOTE_ROWS;
  for (const chat of chats) {
    const rows: TailRow[] = [];
    let start = false;
    const saidAt = (i: number) => saidBefore({ entries: rows, start }, i, chat.agentId, sources);
    const own = (i: number, earlier = saidAt(i)) => theirOwn(itemOf(rows[i]!) as PromptItem, timeOf(rows[i]!) ?? now, chat.agentId, sources, earlier);
    /** What the Assistant said right before a row, up to the message before it. `whole`: that was reached. */
    const before = async (i: number): Promise<{ said: string; whole: boolean }> => {
      const answer = (rows[i]!.item as { text?: unknown } | null)?.text;
      // A Reply answers the row it quotes, and one on a line the message it is about, never what the Assistant said last.
      if (typeof answer === "string" && (replyWords(answer) !== answer || aboutAnother(answer))) return { said: "", whole: true };
      const seen = await seenBefore(rows, i, chat.agentId, sources);
      let said = "";
      for (let j = i - 1; j >= 0; j--) {
        const item = itemOf(rows[j]!);
        if (item?.type === "assistant_message" && typeof item.text === "string") {
          // Still being written when they sent it: nobody knows what they answered.
          if (!seen(j)) return { said: "", whole: true };
          said = `${item.text}\n${said}`;
        }
        else if (item?.type === "tool_call" && !isDelivered(item)) { if (seen(j) && ASKS.test(item.name ?? "")) said = `${JSON.stringify(item.detail ?? item.input ?? "").replace(/\\n/g, "\n")}\n${said}`; }
        else if (item?.type === "user_message" && typeof item.text === "string") {
          const sender = messageSender(item.text);
          if (sender.kind === "system" && sender.source === "harness") continue;
          // Somebody else's message after what it said leaves that standing; one of theirs, or that may be, answered it already.
          if (said || sender.kind === "developer" || await own(j)) return { said, whole: true };
        }
      }
      return { said, whole: false };
    };
    let waits: { i: number; hit: Hit } | null = null, seen = 0;
    const found = async (last: boolean): Promise<Found | null> => {
      if (waits) {
        const { i, hit } = waits, at = i + rows.length, row = rows[at]!, item = itemOf(row)!, enough = last || size(quote) >= WORDS_MIN && !hit.inMarks;
        // One Smart Session sent again speaks from its first row; when nobody can tell what they wrote in between, not at all.
        const again = shownBefore(rows, at), stands = again || await judgedAt({ entries: rows, start }, at, chat.agentId, sources) !== null;
        if (!stands && !last && isResent(item)) return null;
        // Words of the Assistant's own that they put in quote marks are still the Assistant's, however far back it said them.
        const marked = hit.inMarks && wordsIn(hit.inMarks), copied = marked && rows.slice(0, at).some(r => { const x = itemOf(r); return x?.type === "assistant_message" && typeof x.text === "string" && !places(wordsIn(x.text), marked).next().done; });
        if (again || !stands) { waits = null; unsure ||= !stands; }
        else if (copied) { waits = null; others = true; }
        else {
          const { said, whole } = marked && !enough ? { said: "", whole: false } : await before(at);
          if (!whole && !enough) return null;
          waits = null;
          const { inMarks: _marks, asked: card, ...rest } = hit;
          return { kind: "found", quote: { ...rest, prompt: item.text as string, id: idsOf(item)[0] ?? null, hash: textHash(hit.text), at: await sentAt(rows, at, chat.agentId, sources) ?? timeOf(row), short: size(quote) < WORDS_MIN ? { question: card ?? lastQuestion(said), proposal: card ?? said } : null } };
        }
      }
      for (let i = rows.length - 1 - seen; i >= 0; i--) {
        seen++;
        const item = itemOf(rows[i]!);
        // The same limit wherever a page happens to end.
        if (now - (timeOf(rows[i]!) ?? now) > QUOTE_BACK_MS) { seen = rows.length; back = now - QUOTE_BACK_MS; break; }
        if (item?.type !== "user_message" || typeof item.text !== "string" || places(wordsIn(item.text), quote).next().done) continue;
        const earlier = saidAt(i), theirs = await own(i, earlier);
        // An earlier message can have this recording: the page before this one tells.
        if (earlier.unread && !last) { seen--; return null; }
        // What nobody can tell is theirs is "can't be checked", not "isn't theirs": sent with Dictation while more stood in the box, too.
        if (!theirs && !hitsIn(item.text, quote).next().done && await maybeTheirs(item as PromptItem, chat.agentId, sources)) { unsure = true; continue; }
        // Only a part of it can be theirs: what they typed in New.
        const hits = theirs ? [...hitsIn(theirs === ownWords(messageSender(item.text).text) ? item.text : theirs, quote)] : [];
        const hit = hits.find(h => !h.inMarks) ?? hits[0];
        if (!hit || size(quote) < WORDS_MIN && !hit.whole) { others ||= !hit; continue; }
        // Nobody knows how old it is, so it may have been used already.
        if (timeOf(rows[i]!) === null) { unsure = true; continue; }
        waits = { i: i - rows.length, hit };
        return found(last);
      }
      return null;
    };
    try {
      // Who sent a message is read from these (only-their-message-counts). Unreadable, it is nobody's, and that isn't "not theirs".
      await sources.ledger(); await sources.sent?.(chat.agentId);
      let first = true, whole = false;
      for await (const page of chat.pages(() => left > 0 ? Math.min(left, PAGE[first ? 0 : 1]) : 0)) {
        first = false; whole = start = page.start; left -= Math.max(page.entries.length, 1);
        rows.unshift(...page.entries.sort((a, b) => a.seqStart - b.seqStart));
        const oldest = page.entries.map(timeOf).find(t => t !== null) ?? null, far = left <= 0 || oldest !== null && now - oldest > QUOTE_BACK_MS;
        const is = await found(page.start || far);
        if (is) return is;
        if (far && !page.start) return nothing(oldest ?? now);
      }
      // Paseo said there is more and gave no way to it.
      if (!whole) return { kind: "unread" };
    } catch { return { kind: "unread" }; }
  }
  return nothing(back);
}

/** Why these words start nothing, and what to do. */
export const noQuoteLine = (f: Exclude<Found, { kind: "found" }>): string => f.kind === "unread" ? "Nothing started: Follow-up couldn't read the whole chat with the developer, so it can't check these words. That says nothing about whether they asked. Put it on a card."
  : f.kind === "unsure" ? "Nothing started: these words are in the chat, but Follow-up can't tell who wrote all of that message, or when, so it can't start on it by itself. That says nothing about whether the developer asked. Put it on a card."
  : f.kind === "others" ? "Nothing started: these words are in the chat, but only in a message or a part of one that isn't the developer's own (forwarded, pasted, quoted, or sent by an agent or a program). Quote what the developer wrote, or put it on a card."
  : `Nothing started: these words aren't in any message the developer wrote here${f.back === null ? "" : ` since ${new Date(f.back).toISOString()}, and older ones aren't read`}. Quote their words exactly as they wrote them, or put it on a card.`;

/** Why a quote that is theirs doesn't cover this start (`key` null: work without an issue), or null when it does. */
export function shortFor(q: Quote, key: string | null, teams?: Teams): string | null {
  if (!q.short) return null;
  const has = (text: string) => startKeys([text], teams).some(k => sameStart(k, startKeyOf(key!)));
  if (key && has(q.said)) return null;
  const { question, proposal } = q.short, names = question ? startKeys([question], teams) : [];
  if (!question) return `"${q.said}" counts only as the answer to a question that stood in your message right before they sent it, and there is none.`;
  if (key ? has(question) || !names.length && has(proposal) : !names.length) return null;
  return `"${q.said}" answers a question about ${(names.length ? names : startKeys([proposal ?? ""], teams)).join(", ") || "other work"}, not ${key ?? "this work"}.`;
}

// ---------- what was started on them ----------

export const ASKED_FILE = "asked-starts.json";
const KEPT = 400;
/** What a start stands on: the words' message and their place in it, the issue ("" without one), and the work. `id` and `hash` empty: the Assistant's own idea. */
export type RequestUse = { id: string | null; hash: string; from: number; to: number; /** When the message was written. */ sent: number | null; key: string; /** Whose issue the key is, when the start's link says so. */ org?: string; task: string };
// `words` is from before `from` and `to`: such a use took the whole message. Beta 8 to 11 refuse the file without it, so an empty list is still written.
const useSchema = z.object({ by: z.string(), id: z.string().nullable(), hash: z.string(), at: z.number(), key: z.string(), org: z.string().optional(), words: z.array(z.string()).optional(), from: z.number().optional(), to: z.number().optional(), task: z.string().optional(), open: z.literal(true).optional() });
type Use = z.infer<typeof useSchema>;
const fileSchema = z.object({ version: z.literal(1), since: z.number().nullable(), uses: z.array(useSchema) });
type AskedFile = z.infer<typeof fileSchema>;
export const useOf = (q: Quote | null, key: string | null, work: string, /** The start's own link. */ url?: string | null): RequestUse => ({ id: q?.id ?? null, hash: q?.hash ?? "", from: q?.from ?? 0, to: q?.to ?? 0, sent: q?.at ?? null, key: key ? startKeyOf(key) : "", ...(key && issueLink(url)?.key === startKeyOf(key) ? { org: issueLink(url)!.org } : {}), task: textHash(wordsIn(work).map(w => w.word).join(" ")) });
export const REQUEST_USED = "This was started already on what the developer asked for, and the same words start the same work once. Nothing more started. If they want another one, put it on a card.";

/**
 * Whether that start used up what this one stands on. A message written after it is a new request. An issue starts once
 * on what was written before; several issues can stand on one quote, two organizations' with one key too. Work without one: the same task, or words of the
 * message that a start stands on already.
 */
function spent(u: Use, r: RequestUse): boolean {
  const same = !!r.hash && (u.id && r.id ? u.id === r.id : u.hash === r.hash), before = same || r.sent === null || r.sent <= u.at;
  if (r.key) return before && !!u.key && sameStart(u.key, r.key) && !(u.org && r.org && u.org !== r.org);
  return before && !!u.task && u.task === r.task || same && (u.from === undefined || u.from < r.to && r.from < u.to!);
}

/** `asked-starts.json`: which words a start stands on, by the message and the place in it. A start that failed gives them back. */
export class AskedStarts {
  private store: JsonFileStore<AskedFile>;
  constructor(private d: { directory: string; now?: () => number }) {
    this.store = new JsonFileStore({ path: join(d.directory, ASKED_FILE), schema: fileSchema as z.ZodType<AskedFile>, empty: (): AskedFile => ({ version: 1, since: null, uses: [] }) });
  }
  private now() { return this.d.now?.() ?? Date.now(); }
  /** Remembers from now on, once. An unreadable file starts over: nothing older than that counts. */
  async begin(): Promise<void> { if ((await this.store.read()).since === null) await this.store.mutate(f => { f.since ??= this.now(); }); }
  /** The start that used this up (`by`), "before" when starts weren't remembered yet when it was written, or null. */
  async taken(r: RequestUse): Promise<{ by: string } | "before" | null> {
    const { since, uses } = await this.store.read(), u = uses.findLast(u => spent(u, r));
    return u ? { by: u.by } : r.sent !== null && (since === null || r.sent < since) ? "before" : null;
  }
  /** Used up by this start, in one write with the check: of two starts on the same words the second is refused. */
  async use(by: string, requests: readonly RequestUse[]): Promise<void> {
    if (requests.length) await this.store.mutate(f => {
      const others = f.uses.filter(u => u.by !== by);
      if (requests.some(r => others.some(u => spent(u, r)))) throw new Error(REQUEST_USED);
      f.uses = [...others, ...requests.map(({ sent: _sent, ...r }) => ({ by, ...r, words: [], at: this.now(), open: true as const }))].slice(-KEPT);
    });
  }
  /** The starts that can still fail. */
  async open(): Promise<string[]> { return [...new Set((await this.store.read()).uses.flatMap(u => u.open ? [u.by] : []))]; }
  async settled(by: string): Promise<void> { if ((await this.open()).includes(by)) await this.store.mutate(f => { for (const u of f.uses) if (u.by === by) delete u.open; }); }
  async giveBack(by: string): Promise<boolean> {
    if (!(await this.store.read()).uses.some(u => u.by === by)) return false;
    await this.store.mutate(f => { f.uses = f.uses.filter(u => u.by !== by); });
    return true;
  }
}
