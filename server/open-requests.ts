import { join } from "node:path";
import { z } from "zod";
import { JsonFileStore } from "./json-file-store";
import { textHash } from "../shared/dispatch";
import { linearKeyMatches } from "../shared/about";
import { ownWords } from "../shared/agent-text.mjs";
import {
  answeredDecisions, approvalCovers, asksForWork, clauses, decisionStart, endsRequest, holds, offers, offersWorkspace, plainlyAsks, sameStart, saysNo,
  startApproval, startKeyOf, type AskTurn, type PressCard, type Since, type Teams,
} from "../shared/overseer";

/**
 * a-request-counts-until-it-is-done (docs/ai-roles.md): which of the developer's own messages asked for a start of the
 * Assistant's, and which of them a start has used up. Their newest message counts as it always did while nobody wrote
 * after it. Any other counts while nothing took it back, no start used it, and it is about this very work: it names the
 * issue, or it shares its words with the task. When that can't be told, it doesn't count and the start goes on a card.
 */

/** Words that say nothing about which work is meant. */
const FILLER = new Set(("a an the this that these those it its them they and or but so then also of for to in on at by from with into about as is are was be do does did done go get got let me my i we us our you your "
  + "please pls can could would will should shall want need like just now today asap ok okay yes yeah sure hey hi thanks start create open make begin launch spin kick set up off out give have has put run work works working job task thing things stuff "
  + "new separate own another other fresh dedicated extra workspace worktree agent one two three all any some each both here there new not no don't").split(" "));
const word = (w: string) => w.replace(/['\u2019]s$/, "").replace(/^(\p{L}{3,})s$/u, "$1");
/** What a text is about, as words to compare. */
export function workWords(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]+(?:['\u2019][\p{L}]+)?/gu) ?? []).filter(w => !FILLER.has(w)).map(word).filter(w => w.length > 1 && !FILLER.has(w)))];
}
/** "Workspaces for these", "one for the docs and another for the tests": one message that asks for more than one start. */
const SEVERAL = /\bwork(?:space|tree)s\b|\bagents\b|\b(?:both|each)\b|\band (?:another|a (?:second|separate|new)|one (?:for|to))\b/i;
const several = (message: string) => SEVERAL.test(message) || clauses(message).filter(plainlyAsks).length > 1;
/** Letters alone tell a language apart: links, code, issues, digits and emoji have none that count. */
const NO_LANGUAGE = /```[\s\S]*?(?:```|$)|`[^`\n]*`|<?\bhttps?:\/\/\S+/g;
/**
 * Whether a message is written in another script (Hebrew, Cyrillic): most of its letters aren't Latin, or it begins that
 * way with English terms in it. The grammar here reads English, so nobody can tell whether it takes a request back. One
 * in another language with Latin letters isn't seen.
 */
function otherScript(message: string): boolean {
  const said = message.replace(NO_LANGUAGE, " "), plain = linearKeyMatches(said).reduce((text, m) => text.slice(0, m.at) + " ".repeat(m.length) + text.slice(m.at + m.length), said);
  const letters = plain.match(/\p{L}/gu) ?? [], other = letters.filter(l => !/\p{Script=Latin}/u.test(l)).length;
  return other > 0 && (other * 2 > letters.length || !/\p{Script=Latin}/u.test(letters[0]!));
}
/** The Assistant's last question before a "yes": what the yes is about. */
const lastQuestion = (proposal: string) => proposal.match(/[^.?!\n]+\?/g)?.at(-1) ?? "";

/** What one start took from a message: the issue ("" without one), and the message's words it was about. */
export type Took = { key: string; words: readonly string[]; /** When that start was made. */ at: number };
export type Asked =
  | { kind: "open"; turn: AskTurn; index: number; /** It names this issue itself. */ named: boolean; words: string[]; /** It asks for one start. */ alone: boolean }
  | { kind: "used" } | { kind: "unclear"; /** They wrote something since that can't be read here. */ unread?: true } | { kind: "ended"; since: Since };
export type AskedFor = {
  /** The task and title of this start. Never the developer's note: their own words would always fit. */
  work: string;
  /** The Assistant's handoff: any instruction of theirs asks for it. */
  handoff: boolean;
  /** What starts took from this message already. */
  took: (t: AskTurn) => readonly Took[];
  /** Since when starts are remembered. Null: they aren't, so only their newest message counts. */
  since: number | null;
  cards: readonly PressCard[];
  teams?: Teams;
};

/** The developer's message this start stands on (`key` null: work without an issue), or why there is none. `turns`: theirs alone, newest first. */
export function requestFor(turns: readonly AskTurn[], key: string | null, o: AskedFor): Asked | null {
  type Seen = { turn: AskTurn; index: number; words: string[]; shared: number; fits: boolean; plain: boolean; alone: boolean; /** They wrote something since that can't be read here. */ unread: boolean };
  const k = key ? startKeyOf(key) : null, work = new Set(workWords(o.work)), open: Seen[] = [], used: Seen[] = [];
  const about = (text: string) => { const words = workWords(text), shared = words.filter(w => work.has(w)); return { words: shared, shared: shared.length, fits: shared.length > 0 && shared.length >= Math.min(2, words.length), all: words.length }; };
  const card = (id: string) => o.cards.find(c => c.id === id) ?? null;
  let since: Since | null = null, wrote = false;
  for (const [index, turn] of turns.entries()) {
    // From before starts were remembered, or at no known time: nobody can tell whether it was served.
    if (index && (o.since === null || !turn.at || turn.at < o.since)) break;
    const message = ownWords(turn.message.trim()), answers = answeredDecisions(message, true), unread = wrote;
    wrote ||= otherScript(answers ? answers.map(d => d.words ?? "").join("\n") : message);
    if (answers) {
      // A pick on a card about this work: the press decides (a-press-is-remembered), and nothing older does.
      const mine = answers.filter(d => {
        const keys = decisionStart(d, o.teams, card(d.id)?.asks);
        if (k) return !!keys && holds(keys, k) || !!d.plan && !!card(d.id)?.plans.some(p => p.letter === d.choice && holds(p.keys, k));
        return (!!keys || !!d.plan) && about(`${d.question} ${card(d.id)?.asks ?? ""} ${d.label ?? ""}`).fits;
      });
      if (mine.length) return used.length || !open.length ? { kind: "used" } : pick();
      const no = answers.map(d => ({ d, no: saysNo(d, k, card(d.id), o.teams) })).find(x => x.no && (k || "wrote" in x.no || about(`${x.d.question} ${card(x.d.id)?.asks ?? ""}`).fits));
      if (no) { since = no.no; break; }
      continue;
    }
    // A card that offered this and was dismissed after they asked.
    const dropped = o.cards.find(c => c.dismissedAt !== null && !!turn.at && c.dismissedAt > turn.at && offers(c, k, o.teams) && (k || about(c.asks).fits));
    if (dropped) { since = { dismissed: dropped.id }; break; }
    const a = startApproval(message, turn.proposal, o.teams), covers = !!a && approvalCovers(a, k);
    const named = covers && !!k && !!a!.keys?.some(x => sameStart(x, k)), offered = a?.via === "yes" && offersWorkspace(turn.proposal);
    if (named) return o.took(turn).some(u => u.key ? sameStart(u.key, k!) : a!.keys!.length === 1 && !several(message)) ? { kind: "used" } : unread ? { kind: "unclear", unread } : { kind: "open", turn, index, named, words: [], alone: false };
    // "Forget it" is an instruction too, and asks for nothing.
    const left = clauses(message, true).filter(c => !endsRequest(c, k, o.teams)).join(". ");
    if (k ? covers && !a!.keys : o.handoff ? asksForWork(message) && asksForWork(left) || offered : covers) {
      const plain = plainlyAsks(message) || offered, { words, shared, fits, all } = about(offered || !workWords(message).length ? `${message} ${lastQuestion(turn.proposal)}` : message);
      const took = o.took(turn), more = several(message);
      // One message that asks for several starts: each of them once.
      const spent = took.length > 0 && !(more && (k ? took.every(u => u.key && !sameStart(u.key, k)) : words.some(w => took.every(u => !u.words.includes(w)))));
      (spent ? used : open).push({ turn, index, words, shared, fits: fits && (plain || all > 1), plain, alone: !more, unread });
    }
    if (endsRequest(message, k, o.teams)) { since = { wrote: message }; break; }
  }
  return pick();

  function pick(): Asked | null {
    const it = (s: Seen): Asked => ({ kind: "open", turn: s.turn, index: s.index, named: false, words: s.words, alone: s.alone });
    // Written before the start that used the other one; written after it, it is a new request.
    const before = (s: Seen, spent: Seen) => !s.turn.at || o.took(spent.turn).some(u => s.turn.at! <= u.at);
    const newest = open.find(s => !s.index), best = open.filter(s => s.fits).sort((a, b) => Number(a.unread) - Number(b.unread) || b.shared - a.shared || a.index - b.index)[0];
    if (best) {
      // Asked twice, and a start took one of them: the other is no second request.
      if (used.some(s => s.shared >= best.shared && before(best, s))) return { kind: "used" };
      // One in another script that names this work takes the older request back, or asks again: the same doubt.
      if (best.unread || otherScript(ownWords(best.turn.message.trim())) && open.some(s => s.unread && s.fits)) return { kind: "unclear", unread: true };
      const same = open.filter(s => s.fits && !s.unread && s.shared === best.shared && s !== best && (s.plain || !best.plain));
      return same.every(s => s.words.join(" ") === best.words.join(" ")) ? it(best) : { kind: "unclear" };
    }
    if (newest) {
      // Somebody else wrote since, maybe about work of their own: theirs has to say that it is this one.
      if (newest.turn.followed) return used.some(s => s.fits && before(newest, s)) ? { kind: "used" } : { kind: "unclear" };
      if (used.some(s => s.fits && before(newest, s))) return { kind: "used" };
      return open.some(s => s.index && s.plain && s.shared >= newest.shared) ? { kind: "unclear" } : it(newest);
    }
    return used.some(s => !s.index || s.fits) ? { kind: "used" } : since ? { kind: "ended", since } : null;
  }
}

// ---------- what was started on them ----------

export const ASKED_FILE = "asked-starts.json";
const KEPT = 200;
/** A request a start stands on. */
export type RequestUse = { id: string | null; hash: string; key: string; words: string[]; /** It asks for one start. */ alone: boolean };
const useSchema = z.object({ by: z.string(), id: z.string().nullable(), hash: z.string(), at: z.number(), key: z.string(), words: z.array(z.string()), open: z.literal(true).optional() });
const fileSchema = z.object({ version: z.literal(1), since: z.number().nullable(), uses: z.array(useSchema) });
type AskedFile = z.infer<typeof fileSchema>;
export const useOf = (a: Extract<Asked, { kind: "open" }>, key: string | null): RequestUse => ({ id: a.turn.id ?? null, hash: textHash(a.turn.message), key: key ? startKeyOf(key) : "", words: a.words, alone: a.alone });
export const REQUEST_USED = "What the developer asked for here was started already, and one request counts for one start. Nothing more started. If they want another one, put it on a card.";

/**
 * `asked-starts.json`: which requests a start used up, by the message's id, or its words' hash up to that start, so the
 * same words written again later are a new request. A start that failed gives its request back.
 */
export class AskedStarts {
  private store: JsonFileStore<AskedFile>;
  constructor(private d: { directory: string; now?: () => number }) {
    this.store = new JsonFileStore({ path: join(d.directory, ASKED_FILE), schema: fileSchema as z.ZodType<AskedFile>, empty: (): AskedFile => ({ version: 1, since: null, uses: [] }) });
  }
  private now() { return this.d.now?.() ?? Date.now(); }
  /** Remembers from now on, once. An unreadable file starts over: nothing older than that counts. */
  async begin(): Promise<void> { if ((await this.store.read()).since === null) await this.store.mutate(f => { f.since ??= this.now(); }); }
  async read(): Promise<{ since: number | null; took: (t: AskTurn) => Took[] }> {
    const { since, uses } = await this.store.read();
    return { since, took: t => uses.filter(u => hits(u, t.id ?? null, textHash(t.message), t.at ?? null)) };
  }
  /** Used up by this start, in one write with the check: of two starts on one request the second is refused. */
  async use(by: string, requests: readonly RequestUse[]): Promise<void> {
    if (requests.length) await this.store.mutate(f => {
      const others = f.uses.filter(u => u.by !== by);
      if (requests.some(r => others.some(u => hits(u, r.id, r.hash, null, true) && (r.alone || u.key === r.key && r.words.every(w => u.words.includes(w)))))) throw new Error(REQUEST_USED);
      f.uses = [...others, ...requests.map(({ alone: _alone, ...r }) => ({ by, ...r, at: this.now(), open: true as const }))].slice(-KEPT);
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
/** Whether a use is of this message. `strict`: only by its id when both have one. */
function hits(u: { id: string | null; hash: string; at: number }, id: string | null, hash: string, at: number | null, strict = false): boolean {
  if (u.id && u.id === id) return true;
  return u.hash === hash && !(strict && u.id && id) && (at === null || at <= u.at);
}
