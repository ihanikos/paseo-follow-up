import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { messageSender, forwardNote, isAgentNote, isDelivered, isHeard, markedMessages, partsOf, UNCHECKED_PREFIX, UNPROVEN_PREFIX } from "../shared/message-sender";
import { clipText } from "../shared/clip-text";
import { ASSISTANT_KEY, type Workspace } from "../shared/model";
import { answersOf } from "../shared/overseer";
import { closeAsk, isOpen, nextQuestionId, QUESTION_ASK_TITLE_MAX, questionTitle, TASK_DONE, typedAnswer, type Question, type QuestionMode } from "../shared/questions";
import { bareRef } from "../shared/forge";
import { THREAD_MARK } from "../shared/agent-text.mjs";
import { isUnproven } from "../shared/channel";
import { TEXT_MAX } from "../shared/ask-text";
import { ENVELOPE_SEPARATOR } from "../shared/queue";
import { writeFileAtomic } from "./atomic-write";
import { agentDid, idsOf, type Sources } from "./inbox-classifier";
import type { ChatTail, TailRow } from "./chat-tail";
import { BARE_COMPACT, judgedAt, maybeTheirs, replyWords, saidBefore, seenBefore, sentAt, shownBefore, theirOwn, type PromptItem } from "./start-workspace";
import { coveredBy, saidNoSince, type Act, type Cover, type Known, type Said, type Target, type Verb } from "./their-word";

/**
 * the-assistant-acts-on-their-word (docs/overseer.md): right before one of Follow-up's own tools merges, posts, closes
 * or archives for the Assistant, this reads the developer's messages of the turn from the chat itself. An act they asked
 * for uses their words up and runs. Any other becomes a card in Needs you with the thing to press, and nothing runs.
 */
export const WORDS_FILE = "assistant-word.json";
/** A used message is remembered this long, and an older message allows nothing, so what was used never counts again. */
const USED_KEPT_MS = 30 * 86_400_000;
const PASS_GAP_MS = 5 * 60_000;
/** A small read of the chat first, and a longer one when the turn began before it. */
const TAILS = [60, 400] as const;
/** What an agent was asked for counts until it is done, so only a chat whose newest rows don't allow it is read this far back. */
const FAR = 1_200;
/** How long a word to an agent counts for the agents it started. */
const PASSED_ON_MS = 7 * 86_400_000;
const CARDS_LINKS_MAX = 10;

type Entry = TailRow;
/** The turn an agent is in; null when this worker hasn't seen it start. */
export type TurnNow = { id: string | null; at: number | null } | null;
type Used = { message: string; verb: Verb; target: string; at: string; /** It named no pull request: used up for all of them. */ loose?: true };
/** An agent above another one. `own`: its workspace's open pull requests. */
export type Above = { agent: string; own: readonly string[]; /** Known.ended */ ended?: Known["ended"] };
/** An agent that isn't the Assistant (a-pr-step-needs-permission): `own` is its workspace's open pull requests, and its words count until it is done. */
export type WordAs = { own: readonly string[] | null; /** Known.ended */ ended?: Known["ended"]; /** The agents above it, by Paseo's parent link: a word to them is one to it, about their own pull requests. */ family?: readonly Above[]; refuse(covers: readonly Cover[]): Promise<unknown> };

/** What an answer in one agent's chat was given on, by its number. Numbers repeat: every workspace counts its own Q1, Q2. */
type Asked = {
  /**
   * What was asked, without a draft that goes to somebody else. Null when it isn't exactly one of this agent's: the title
   * in the answer itself then says what was asked.
   */
  text(id: string): string | null;
  /** Whether they typed this on a question without options. */
  typed(id: string, words: string): boolean;
};
/** A title gets a capital first letter (`questionTitle`). */
const sameWords = (title: string, question: string) => questionTitle(title.replace(/\s+/g, " ")) === questionTitle(question.replace(/\s+/g, " "));
/** `assistant`: the running Assistant's chat, which also has the questions of the one before it. */
function askedIn(state: { assistant?: Workspace; workspaces?: readonly Workspace[] }, agent: string, assistant: boolean): Asked {
  const only = (id: string) => {
    const [q, more] = [state.assistant, ...state.workspaces ?? []].flatMap(w => w?.questions.filter(q => q.id === id && (q.answer || !q.closed) && (q.askedBy === agent || q.answer?.delivery.to === agent || (assistant && w === state.assistant))) ?? []);
    return q && !more ? q : null;
  };
  return {
    // A step's card has the same words as title and question: they were asked once.
    text: id => { const q = only(id); return !q ? null : sameWords(q.title, q.question) ? q.question : [q.title, q.question].filter(Boolean).join("\n"); },
    typed: (id, words) => { const q = only(id); return !!q && typedAnswer(q, words); },
  };
}

/** `first`: nobody can say they wrote it, and nothing stands before it in the whole chat. */
export type Read = Said & { first?: true };
/**
 * The developer's messages since the Assistant's last finished answer, oldest first: every one of this turn, and the ones
 * still unanswered when it began. Not knowing when the turn began, only the chat's newest prompt can count.
 */
export async function theirMessages(read: (limit: number) => Promise<ChatTail>, agentId: string, sources: Sources, turn: TurnNow, now: number, questionOf: Asked["text"] = () => null, /** Not only this turn's: what an agent was asked for holds until it is done. */ all: boolean | number = false, tails: readonly number[] = TAILS, typedOn: Asked["typed"] = () => false): Promise<Read[]> {
  let entries: Entry[] = [], from = 0, start = false;
  let last = 0;
  for (const limit of typeof all === "number" ? [all] : all ? tails.slice(-1) : tails) {
    const tail = await read(last = limit);
    entries = tail.entries.flatMap(apart); start = tail.start;
    if (all) break;
    const earlier = (e: Entry) => turn!.id && e.turnId ? e.turnId !== turn!.id : turn!.at === null || !(Date.parse(e.timestamp ?? "") >= turn!.at);
    from = turn && (turn.id || turn.at !== null) ? entries.findLastIndex(e => agentDid(e.item) && earlier(e)) + 1 : entries.findLastIndex(e => isPrompt(e.item));
    if (from > 0 || tail.start) break;
  }
  // A prompt of this turn can stand before the last line of the answer before it. The id is this turn's only while the
  // chat's newest entry has it: a turn that began without one leaves the last turn's here.
  const running = turn?.id && entries.at(-1)?.turnId === turn.id ? turn.id : null;
  const out: Read[] = [], again = new Set<number>();
  // One Smart Session sent again speaks from its first row, with what stood before it there.
  // When nobody can tell the order of their words any more it allows nothing, and a no in it still counts.
  const speaks = async (i: number): Promise<boolean | "maybe"> => { if (again.has(i)) return true; if (all && shownBefore(entries, i)) return false; const at = await judgedAt({ entries, start }, i, agentId, sources); return at === null ? "maybe" : at === i; };
  if (!all) for (const [i, e] of entries.entries()) if (isPrompt(e.item) && (i >= from || running && e.turnId === running)) { const at = await judgedAt({ entries, start }, i, agentId, sources); if (at !== null && at !== i) again.add(at); }
  // A row Paseo joined from several messages can hold one of theirs, so it isn't only the prompt it was started with.
  const opens = (i: number, text: string) => start && (markedMessages(text.trim())?.length ?? 1) === 1 && !entries.slice(0, i).some(e => isDelivered(e.item) || agentDid(e.item));
  let said = "", talking = false, lines: number[] = [];
  for (const [i, e] of entries.entries()) {
    const item = e.item as { type?: string; text?: unknown; messageId?: string; clientMessageId?: string } | null;
    if (item?.type === "assistant_message" && typeof item.text === "string") { said = talking ? `${said}\n${item.text}` : item.text; lines = talking ? [...lines, i] : [i]; talking = true; continue; }
    talking = false;
    // A bare /compact is for the program, and says nothing about what they asked for.
    if (!isPrompt(item) || BARE_COMPACT.test(String(item!.text)) || i < from && !(running && e.turnId === running) && !again.has(i)) continue;
    const how = await speaks(i);
    if (!how) continue;
    const arrived = Date.parse(e.timestamp ?? "") || undefined, sent = await sentAt(entries, i, agentId, sources), at = sent ?? arrived;
    // Past what `claim` remembers: it may have been used already.
    if (at !== undefined && now - at >= USED_KEPT_MS) continue;
    // Nobody knows how old it is, so it may have been used too: it allows nothing, and a no in it, or on a card, still takes back.
    const unsure = how === "maybe" || arrived === undefined;
    const before = saidBefore({ entries, start }, i, agentId, sources), own = (item as { part?: true }).part ? null : await theirOwn(item as PromptItem, arrived ?? now, agentId, sources, before);
    // Only a longer read can tell whether an earlier message had this recording.
    if (before.unread && !all && last !== tails.at(-1)) return theirMessages(read, agentId, sources, turn, now, questionOf, all, tails.slice(-1), typedOn);
    const text = own ?? await maybeTheirs(item as PromptItem, agentId, sources), when = { ...(at === undefined ? {} : { at }), ...(sent === null ? {} : { sent }) };
    const raw = (item as { text: string }).text, unproven = isUnproven(raw);
    if (!text && !unproven) continue;
    const reply = replyWords(raw) !== raw;
    const id = idsOf(item!)[0] ?? `seq-${e.seqStart}`, answers = own ? answersOf(own) : null;
    if (!answers) {
      const about = reply || aboutAnother(raw) ? "" : said, seen = !about || lines.every(await seenBefore(entries, i, agentId, sources));
      out.push({ id, text: (text ?? "").replace(/^\[voice \d+:\d\d\] /gm, ""), before: seen ? about : "", ...(seen ? {} : { unseen: about }), ...(own && !unsure && !unproven ? {} : { maybe: true as const }), ...(isHeard(raw) && !own ? { heard: true as const } : {}), ...(unproven ? { unproven: true as const } : {}), ...(!own && !isHeard(raw) && !unproven && !(item as { part?: true }).part && opens(i, raw) ? { first: true as const } : {}), ...when });
      continue;
    }
    // A pick isn't their words, so it allows nothing; one that says no still takes back what they said before it.
    for (const a of answers) {
      const typed = a.typed ?? (a.either && typedOn(a.id, a.either) ? a.either : null);
      const asked = questionOf(a.id);
      out.push(typed ? { id: `${id}:${a.id}`, text: typed, before: asked ?? a.question, ...(asked === null ? {} : { card: true as const }), ...(unsure ? { maybe: true as const } : {}), ...when } : { id: `${id}:${a.id}`, text: a.picked, before: "", picked: true, ...when });
    }
  }
  return out;
}
/**
 * Whether the developer's last message was one that somebody else could have written, also when Follow-up's notices came
 * after it: what the Assistant does on an agent's answer still comes from there. One of theirs that counts ends it. Throws
 * when the chat can't be read.
 */
export const lastUnproven = async (read: (limit: number) => Promise<ChatTail>, agentId: string, sources: Sources, now: number): Promise<boolean> =>
  !!(await theirMessages(read, agentId, sources, null, now, undefined, true)).findLast(m => !m.maybe || m.unproven)?.unproven;
/**
 * Joined messages one by one, and what the Assistant passed on of words that were heard: never more than a no. Only a
 * row's own id says whose it is, so a part has none, and no record of its words makes it count.
 */
function apart(e: Entry): Entry[] {
  const note = forwardNote(e.item), item = (note && isHeard(note.text) ? note : e.item) as { type?: string; text?: unknown } | null, parts = item?.type === "user_message" && typeof item.text === "string" ? partsOf(item.text) : [];
  return parts.length > 1 ? parts.map(p => ({ ...e, item: { type: "user_message", text: p.text, part: true } })) : [item === e.item ? e : { ...e, item }];
}
/**
 * heard-words-allow-nothing: whether all the developer said to this agent after `since` was only heard, so no answer can be
 * recorded from it. Nothing said, or anything of theirs that counts: false. Throws when the chat can't be read.
 */
export const onlyHeard = async (...of: Parameters<typeof nothingCounts>): Promise<boolean> => (await nothingCounts(...of)).some(m => m.heard);
/** Something said since that is nobody's answer: the developer's that doesn't count, or what the Assistant passed on without knowing whose it is. */
type NoAnswer = Pick<Said, "heard" | "unproven"> & { unchecked?: true };
/** All they said to it after `since`, when none of it counts; else nothing. Throws `TooFar` when the chat isn't kept back to `since`. */
async function nothingCounts(read: (limit: number) => Promise<ChatTail>, agentId: string, sources: Sources, since: number, now: number): Promise<NoAnswer[]> {
  let said: Said[] = [], passed: NoAnswer[] = [], whole = false;
  for (const limit of [...TAILS, FAR]) {
    said = (await theirMessages(async n => {
      const tail = await read(n);
      whole = tail.start || Date.parse(tail.entries[0]?.timestamp ?? "") <= since;
      // Only here: to every other reader these are the Assistant's own message.
      passed = tail.entries.flatMap(e => (Date.parse(e.timestamp ?? "") || now) > since ? nobodysWords(e.item) ?? [] : []);
      return tail;
    }, agentId, sources, null, now, undefined, limit)).filter(m => (m.at ?? now) > since);
    if (whole || said.some(m => !m.maybe)) break;
  }
  if (!said.every(m => m.maybe)) return [];
  const none: NoAnswer[] = [...said, ...passed];
  // A message of nobody's known (a program's) doesn't say what stood before it.
  if (!whole && !none.some(m => m.heard || m.unproven || m.unchecked)) throw new TooFar();
  return none;
}
/** The question stands further back in the chat than Follow-up reads, so nobody looked at all that was said since. */
class TooFar extends Error {}
/** What the Assistant passed on without knowing whose words it is (`ASSISTANT_PREFIXES`), in each shape Paseo shows a message; null for anything else. */
function nobodysWords(item: unknown): NoAnswer | null {
  const i = item as { type?: string; text?: unknown; agentMessage?: { text?: unknown }; detail?: { text?: unknown } } | null;
  const text = isAgentNote(i) ? i!.agentMessage?.text ?? i!.detail?.text : i?.type === "user_message" ? i.text : null;
  if (typeof text !== "string") return null;
  const bodies = (markedMessages(text.trim())?.map(m => m.body) ?? [text]).flatMap(b => b.split(ENVELOPE_SEPARATOR)).map(b => b.trim());
  return bodies.some(b => b.startsWith(UNPROVEN_PREFIX)) ? { unproven: true } : bodies.some(b => b.startsWith(UNCHECKED_PREFIX)) ? { unchecked: true } : null;
}
/** record_answer's own check. */
export async function requireAnswerNotHeard(read: (limit: number) => Promise<ChatTail>, agentId: string, sources: Sources, since: number, now: number, id: string): Promise<void> {
  const open = `Nothing was recorded, and ${id === "card" ? "your card" : id} is still open:`;
  const said = await nothingCounts(read, agentId, sources, since, now).catch(error => { throw new Error(error instanceof TooFar ? `${open} it stands too far back in your chat to see what the developer said since. Ask it again, or they answer it on the card.` : "Nothing was recorded: Follow-up couldn't read your chat to see what the developer said. Try again."); });
  if (said.some(m => m.unproven)) throw new Error(`${open} since you asked, the developer only wrote through a Slack app that somebody else runs, so nobody can say that they wrote it. Tell them in one line what you understood, and that they answer it in Paseo.`);
  if (said.some(m => m.unchecked)) throw new Error(`${open} the Assistant passed on something since you asked, and Follow-up couldn't check whether the developer wrote it. Tell them in one line what you understood, and that they answer it in Paseo.`);
  if (said.some(m => m.heard)) throw new Error(`${open} since you asked, the developer only spoke, and spoken words can be misheard. Tell them in one line what you understood, and that they can press it on the card or type it.`);
}
/** On a line, under another agent's message or quoting an older one: "yes" and "it" are about that, not the Assistant's last message. */
export const aboutAnother = (raw: string): boolean => raw.split("\n").some(l => l.startsWith(THREAD_MARK) && /^A reply to: |\(agent [^)]*\) sent the developer this/.test(l.slice(THREAD_MARK.length)));
const isPrompt = (item: unknown): boolean => {
  const i = item as { type?: string; text?: unknown } | null;
  if (i?.type !== "user_message" || typeof i.text !== "string") return false;
  const sender = messageSender(i.text);
  return !(sender.kind === "system" && sender.source === "harness");
};

const DO: Record<Verb, string> = { merge: "Merge", "merge-when-ready": "Merge when ready:", "fast-track": "Fast-track", approve: "Approve", unapprove: "Take back your approval of", review: "Send your review of", "request-changes": "Request changes on", reply: "Reply on", close: "Close", archive: "Archive", report: "File",
  open: "Open", ready: "Mark ready for review:", draft: "Turn back into a draft:", "ask-review": "Ask for a review on", "unask-review": "Take back a review request on", label: "Add a label to", unlabel: "Remove a label from", assign: "Assign", unassign: "Unassign", retarget: "Change the base branch of", resolve: "Resolve a thread on", reopen: "Reopen", comment: "Comment on", update: "Update" };
const WHAT: Record<Target["kind"], [string, string]> = { pr: ["pull request", "pull requests"], issue: ["issue", "issues"], workspace: ["workspace", "workspaces"], report: ["report", "reports"] };
const REASON = { completed: "as completed", not_planned: "as not planned", duplicate: "as a duplicate" } as const;
/** "Merge acme/app#12", "Archive 3 workspaces". */
export function actTitle(act: Act): string {
  const [first] = act.targets, n = act.targets.length;
  return `${DO[act.verb]} ${n === 1 ? first!.name : `${n} ${WHAT[first!.kind][1]}`}${act.reason ? ` ${REASON[act.reason]}${act.of ? ` of ${bareRef(act.of)}` : ""}` : ""}`;
}
/** Which ones their words don't cover, and why, in one line. */
export function whyLine(act: Act, covers: readonly Cover[]): string {
  const missing = covers.filter(c => !c.by), whys = [...new Set(missing.map(c => c.why))];
  if (whys.length === 1 && missing.length === act.targets.length) return whys[0]!;
  const names = (cs: readonly Cover[]) => cs.length > 4 ? `${cs.slice(0, 3).map(c => c.target.name).join(", ")} and ${cs.length - 3} more` : cs.map(c => c.target.name).join(", ");
  return whys.map(w => `${names(missing.filter(c => c.why === w))}: ${w}`).join(" ");
}
const awaitsOf = (act: Act) => ({ verb: act.verb, targets: act.targets.map(t => t.key), ...(act.reason ? { reason: act.reason } : {}), ...(act.of ? { of: act.of } : {}) });
const textOf = (act: Act) => act.texts?.length ? act.texts.join("\n\n---\n\n") : null;
const waits = (q: Question, act: Act) => q.awaits?.verb === act.verb && q.awaits.reason === act.reason && q.awaits.of === act.of && (q.text ?? null) === cut(textOf(act));
const cut = (t: string | null) => t === null ? null : clipText(t, TEXT_MAX);

/** Whether each target is over: a merged or closed pull request, a closed issue, an archived workspace. Null: not known now. */
export type OverReader = (kind: "pr" | "issue" | "workspace", keys: readonly string[]) => Promise<ReadonlyMap<string, string>>;
export type WordDeps = {
  directory: string;
  /** Whether this caller is the Assistant that runs now; an earlier one is refused by throwing. */
  applies(caller: string): Promise<boolean>;
  read(agentId: string, limit: number): Promise<ChatTail>;
  turn(agentId: string): TurnNow;
  sources: Sources;
  known(): Promise<Known>;
  holder(agentId: string): Promise<Workspace>;
  store: { mutateWorkspace<T>(id: string, work: (w: Workspace) => T): Promise<T>; snapshot(): Promise<{ assistant?: Workspace; workspaces?: readonly Workspace[] }> };
  mode(): Promise<QuestionMode>;
  /** What became of what the open cards wait for: `key -> why it is over`. */
  over: OverReader;
  now?: () => number;
};

const messageOf = (e: unknown) => e instanceof Error ? e.message : String(e);
/** Others may see it although no answer came, so their words are never used for it twice. */
const POSTS = new Set<Verb>(["approve", "unapprove", "review", "request-changes", "reply", "report"]);
/** What a run's own answer says of each target: it went, it didn't, or nobody can tell. */
function wentOf(out: unknown, act: Act): Map<string, "went" | "failed" | "unknown"> {
  const said = (state: unknown) => state === "failed" ? "failed" as const : state === "uncertain" || state === "running" ? "unknown" as const : "went" as const;
  const o = (out ?? {}) as { filed?: unknown; alreadyFiled?: unknown; state?: unknown; results?: unknown; refused?: unknown; outcomes?: unknown }, each = new Map<string, "went" | "failed" | "unknown">(), rows = (x: unknown) => (Array.isArray(x) ? x : []) as Record<string, unknown>[];
  // A report's answer: not filed, unless GitHub had it already.
  if (o.filed === false && !o.alreadyFiled) return new Map(act.targets.map(t => [t.key, "failed"]));
  for (const r of rows(o.refused)) each.set(String(r.key).toLowerCase(), "failed");
  for (const r of rows(o.results)) each.set(String(r.key).toLowerCase(), said(r.state));
  for (const r of rows(o.outcomes)) each.set(String(r.workspaceId).toLowerCase(), r.outcome === "archived" ? "went" : "failed");
  const listed = Array.isArray(o.results) || Array.isArray(o.outcomes);
  return new Map(act.targets.map(t => [t.key, each.get(t.key.toLowerCase()) ?? (listed ? "unknown" : said(o.state))]));
}

export class TheirWord {
  private used: Used[] | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private lastPass = -Infinity;
  private readonly path: string;
  constructor(private d: WordDeps) { this.path = join(d.directory, WORDS_FILE); }
  private now() { return this.d.now?.() ?? Date.now(); }
  applies(caller: string): Promise<boolean> { return this.d.applies(caller); }

  /**
   * Runs `work` when the developer said so, each of their messages once per target; otherwise a card, and nothing runs.
   * `saw`: the run's own answer, when what it returns is a shorter one.
   */
  async run(caller: string, act: Act, work: (saw: (answer: unknown) => void) => Promise<unknown>, as?: WordAs): Promise<unknown> {
    const refuse = async (covers: readonly Cover[]) => await as?.refuse(covers) ?? this.refuse(caller, act, covers);
    let covers: Cover[];
    try {
      const known = await this.d.known(), judge = async (all: boolean | number) => {
        const { said, cut } = await this.messages(caller, all, as?.family ?? [], !as), covers = coveredBy(said, act, as?.own ? { ...known, own: as.own, ended: as.ended ?? [] } : known);
        // A later no can stand in the rows of another chat that weren't read, unless their word is newer than all of those.
        const sure = (id: string) => said.filter(m => m.id === id).every(m => [...cut].every(([chat, from]) => chat === (m.chat ?? caller) || (m.at !== undefined && m.at > from)));
        return { cut: cut.size > 0, covers: as?.own ? covers.map(c => c.by && !sure(c.by) ? { ...c, by: null, why: "Follow-up couldn't read the whole chat to see whether you took it back." } : c) : covers };
      };
      const near = await judge(!!as?.own);
      covers = as?.own && near.cut && near.covers.some(c => !c.by) ? (await judge(FAR)).covers : near.covers;
    } catch (error) {
      console.warn(`[follow-up] couldn't read what the developer said before ${act.verb}: ${messageOf(error)}`);
      return refuse(act.targets.map(target => ({ target, by: null, why: "Follow-up couldn't read the chat just now to see whether you said so." })));
    }
    if (covers.some(c => !c.by)) return refuse(covers);
    const claimed = await this.claim(act, covers).catch((error): Cover[] => {
      console.warn(`[follow-up] couldn't save that the developer's words are used: ${messageOf(error)}`);
      return covers.map(c => ({ ...c, by: null, why: "Follow-up couldn't save just now that this runs once." }));
    });
    if (claimed.some(c => !c.by)) return refuse(claimed);
    let out: unknown, answer: { is: unknown } | null = null;
    try { out = await work(is => { answer = { is }; }); } catch (error) {
      // What was posted may be there all the same, so those words are never used twice, unless it is known that nothing was.
      if (!POSTS.has(act.verb) || (error as { posted?: unknown } | null)?.posted === false) await this.giveBack(covers, act).catch(() => undefined);
      throw error;
    }
    const went = wentOf(answer ? (answer as { is: unknown }).is : out, act), only = (as: string) => act.targets.map(t => t.key).filter(k => went.get(k) === as), failed = only("failed");
    if (failed.length && (!act.texts?.length || act.verb === "report")) await this.giveBack(covers.filter(c => failed.includes(c.target.key)), act).catch(() => undefined);
    await this.settle(act, only("went")).catch(() => undefined);
    return out;
  }

  /**
   * a-later-no-ends-a-press: the targets they said no to, to this agent or one above it, after `since` of each. A chat that
   * can't be read back that far may hold one, so it counts as a no; one that can't be read at all throws.
   */
  async saidNo(caller: string, targets: readonly Target[], since: ReadonlyMap<string, number>, as: Pick<WordAs, "own" | "ended" | "family">): Promise<string[]> {
    const known = { ...await this.d.known(), own: as.own ?? [], ended: as.ended ?? [] }, oldest = Math.min(...since.values()), from = (t: Target) => since.get(t.key.toLowerCase()) ?? -Infinity;
    for (const limit of [...TAILS, FAR]) {
      const { said, cut } = await this.messages(caller, limit, as.family ?? [], false);
      if (limit === FAR || [...cut.values()].every(at => at <= oldest)) return targets.filter(t => [...cut.values()].some(at => at > from(t)) || saidNoSince(said, t, from(t), known)).map(t => t.key.toLowerCase());
    }
    return targets.map(t => t.key.toLowerCase());
  }

  /** Theirs to this agent, and with `family` to the agents above it, in the order they wrote them: a later no takes back what an earlier one allowed. `cut`: the chats with rows before these that weren't read, and when the oldest one that was is from. */
  private async messages(caller: string, all: boolean | number, family: readonly Above[], assistant: boolean): Promise<{ said: Said[]; cut: ReadonlyMap<string, number> }> {
    const cut = new Map<string, number>(), state = await this.d.store.snapshot();
    const of = (agent: string, asked = askedIn(state, agent, assistant && agent === caller)) => theirMessages(async limit => { const tail = await this.d.read(agent, limit); const from = Date.parse(tail.entries[0]?.timestamp ?? ""); if (tail.start) cut.delete(agent); else cut.set(agent, Number.isFinite(from) ? from : Infinity); return tail; }, agent, this.d.sources, this.d.turn(agent), this.now(), asked.text, all, TAILS, asked.typed);
    // What another agent started one with isn't the developer's: it takes nothing back that they allowed the agents above.
    const started = (said: readonly Read[], by: Above | undefined): Said[] => said.map(({ first, ...m }) => first && by ? { ...m, brief: true as const } : m);
    const own = started(await of(caller), family[0]), since = this.now() - PASSED_ON_MS;
    const above = await Promise.all(family.map(async (f, i) => started(await of(f.agent), family[i + 1]).map((m): Said => ({ ...m, chat: f.agent, ...(f.own.length ? { own: f.own } : {}), ...(f.ended?.length ? { ended: f.ended } : {}),
      // Without its own id it can't be used up for both of them, and without a time, or after so long, nobody knows that it still holds: it only takes back.
      ...(m.id.startsWith("seq-") || m.at === undefined || m.at < since ? { maybe: true as const } : {}) }))));
    if (!above.some(a => a.length)) return { cut, said: own };
    // One without a time stands as late as it can: just before the next one of its own chat, else last.
    const placed = [...above, own].flatMap(chat => { let next = Infinity; return [...chat].reverse().map(m => ({ m, at: next = m.at ?? next })).reverse(); });
    return { cut, said: placed.map((x, i) => ({ ...x, i })).sort((a, b) => a.at === b.at ? a.i - b.i : a.at - b.at).map(x => x.m) };
  }
  private turnOf<T>(work: () => Promise<T>): Promise<T> { const next = this.tail.then(work); this.tail = next.catch(() => undefined); return next; }
  private async load(): Promise<Used[]> {
    if (this.used) return this.used;
    // Only a missing file is an empty one: anything else throws, and what can't be read is never taken for unused.
    const text = await readFile(this.path, "utf8").catch(e => { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; });
    const file = text === null ? { used: [] } : JSON.parse(text) as { used?: unknown };
    if (!Array.isArray(file.used)) throw new Error(`${WORDS_FILE} isn't in the expected form`);
    return this.used = file.used as Used[];
  }
  private async save(used: Used[]): Promise<void> {
    await writeFileAtomic(this.path, JSON.stringify({ version: 1, used }), { mode: 0o600, mkdir: true });
    this.used = used;
  }
  /** Every target's words are used up in one write, or none are. */
  private claim(act: Act, covers: readonly Cover[]): Promise<Cover[]> {
    return this.turnOf(async () => {
      const key = (c: Cover) => act.part ? `${c.target.key} ${act.part}` : c.target.key;
      const now = this.now(), used = (await this.load()).filter(u => now - Date.parse(u.at) < USED_KEPT_MS);
      // A part is one act by itself, whichever of its words allowed it: "answer them" and "resolve them" resolve a thread once.
      // Before 2.12 beta 13 "resolve them" was kept under the thread alone, without " resolve".
      const taken = (c: Cover) => used.some(u => u.message === c.by && (act.part ? u.target === key(c) || u.verb === "resolve" && `${u.target} resolve` === key(c) : u.verb === act.verb && (c.loose || u.loose || u.target === key(c))));
      if (covers.some(taken)) return covers.map(c => taken(c) ? { ...c, by: null, why: "You said it once, and it was done then." } : c);
      await this.save([...used, ...covers.map(c => ({ message: c.by!, verb: act.verb, target: key(c), at: new Date(now).toISOString(), ...(c.loose ? { loose: true as const } : {}) }))]);
      return [...covers];
    });
  }
  private giveBack(covers: readonly Cover[], act: Act): Promise<void> {
    return this.turnOf(async () => this.save((await this.load()).filter(u => !covers.some(c => u.message === c.by && u.verb === act.verb && u.target === (act.part ? `${c.target.key} ${act.part}` : c.target.key)))));
  }

  /** The refusal: a card in Needs you that opens what it is about. The one already open for it is kept, and one for a part of it is replaced. */
  private async refuse(caller: string, act: Act, covers: readonly Cover[]): Promise<Record<string, unknown>> {
    await this.d.holder(caller);
    const mode = await this.d.mode(), keys = act.targets.map(t => t.key), at = new Date(this.now()).toISOString(), why = whyLine(act, covers);
    const id = await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => {
      const open = w.questions.filter(q => isOpen(q) && waits(q, act));
      const same = open.find(q => keys.every(k => q.awaits!.targets.includes(k)));
      if (same) return same.id;
      const q = wordCard(act, covers, { id: nextQuestionId(w.questions), askedBy: caller, at, mode });
      for (const old of open) if (old.awaits!.targets.every(k => keys.includes(k))) closeAsk(old, { at, reason: `${q.id} asks about all of it.`, by: null });
      w.questions.push(q);
      return q.id;
    });
    return { ran: false, card: id, why, next: `Nothing ran. ${id} is in Needs you with it, and the developer does it from there with a press. Tell them in one line that the card is there. Don't ask them to say or type it again, and don't call this again for it.` };
  }

  /** It went: the cards that waited for exactly that, with the same text and reason, close. */
  private async settle(act: Act, done: readonly string[]): Promise<void> {
    if (!done.length || !(await this.d.store.snapshot()).assistant?.questions.some(q => isOpen(q) && q.awaits)) return;
    const at = new Date(this.now()).toISOString();
    await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => { for (const q of w.questions) if (isOpen(q) && waits(q, act) && q.awaits!.targets.every(k => done.includes(k))) closeAsk(q, { at, reason: "Done on your word.", by: null, auto: "word" }); });
  }

  /** After an engine pass, every few minutes: a card closes once everything it waits for is over. Never holds the engine. */
  evaluate(): void {
    if (this.now() - this.lastPass < PASS_GAP_MS) return;
    this.lastPass = this.now();
    void this.pass().catch(error => console.warn(`[follow-up] the Assistant's cards weren't checked: ${messageOf(error)}`));
  }
  async pass(): Promise<void> {
    const open = ((await this.d.store.snapshot()).assistant?.questions ?? []).filter(q => isOpen(q) && q.awaits);
    if (!open.length) return;
    const over = new Map<string, string>();
    for (const kind of ["pr", "issue", "workspace"] as const) {
      const keys = [...new Set(open.filter(q => kindOf(q.awaits!.verb) === kind).flatMap(q => q.awaits!.targets))];
      if (keys.length) for (const [k, why] of await this.d.over(kind, keys).catch(() => new Map<string, string>())) over.set(k, why);
    }
    const ended = (q: Question) => q.awaits!.targets.every(k => over.has(k));
    if (!open.some(ended)) return;
    const at = new Date(this.now()).toISOString();
    await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => {
      for (const q of w.questions) if (isOpen(q) && q.awaits && ended(q)) closeAsk(q, { at, reason: [...new Set(q.awaits.targets.map(k => over.get(k)!))].slice(0, 3).join(", "), by: null, auto: "word" });
    });
  }
}
const kindOf = (verb: string): "pr" | "issue" | "workspace" | "report" => verb === "archive" ? "workspace" : verb === "close" ? "issue" : verb === "report" ? "report" : "pr";

function wordCard(act: Act, covers: readonly Cover[], at: { id: string; askedBy: string; at: string; mode: QuestionMode }): Question {
  const n = act.targets.length, names = act.targets.map(t => t.name), text = cut(textOf(act));
  const list = names.slice(0, 5).join(", ") + (n > 5 ? ` and ${n - 5} more` : "");
  const more = n > 5 ? `All of them: ${names.join(", ")}` : null, title = questionTitle(clipText(actTitle(act), QUESTION_ASK_TITLE_MAX));
  const said = [n > 1 ? `${list}.` : null, whyLine(act, covers), act.where ? `It goes to ${act.where}.` : null, `Open ${n === 1 ? "it" : "each"} to do it.`].filter(Boolean).join(" ");
  return {
    // What every row and message shows beside Done is what it is about; why it asks stands under it (`background`).
    id: at.id, title, question: title,
    options: [{ ...TASK_DONE }], recommend: null, big: null, background: clipText([said, more].filter(Boolean).join("\n\n"), 3900),
    links: act.targets.flatMap(t => t.url ? [{ url: t.url, label: clipText(`Open ${t.name}`, 200) }] : []).slice(0, CARDS_LINKS_MAX),
    prKey: null, taskId: null, taskRevision: null, askedBy: at.askedBy, askedAt: at.at, mode: at.mode, answer: null, closed: null, via: "needs_you", need: "action",
    ...(text ? { text } : {}), awaits: awaitsOf(act),
  };
}
