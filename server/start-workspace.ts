import { agentActor, type Actor } from "../shared/actor";
import { type AgentPick, type Catalog } from "../shared/agent-settings";
import { clipText } from "../shared/clip-text";
import { GOAL_MAX, HANDOFF_ACTION, slugify, textHash, type DispatchRecord } from "../shared/dispatch";
import { resolveDispatchHost } from "../shared/dispatch-host";
import type { FleetRecord, OutboxItem } from "../shared/assistant-host";
import { modeRank, unpickedMode, type LaunchMode } from "../shared/launch-mode";
import { ownWords, ownerRepairText } from "../shared/agent-text.mjs";
import { forwardNote, isDelivered, isHeard, markedMessages, messageSender, partsOf, unmarked } from "../shared/message-sender";
import { approvalCovers, linearKeys, startAsk, workAsked, type AskTurn } from "../shared/overseer";
import { NO_PROJECT_ID } from "../shared/settings";
import type { DispatchInput, DispatchPlan } from "./dispatch";
import type { ChatTail, TailRow } from "./chat-tail";
import { idsOf, isResent, ledgerSender, type Sources } from "./inbox-classifier";
import { ENVELOPE_SEPARATOR } from "../shared/queue";
import { WATCH_HEADER } from "../shared/check-watch";
import { BATCH_PREFIX } from "../shared/legacy";
import { SCHEDULED_HEADER } from "../shared/task-trigger";
import { APP_MESSAGE_ID, isTheirs, programSent, vouchedFor, type Recording } from "./sent-records";

/**
 * start_workspace for any followed main agent (any-agent-starts-a-workspace, docs/dispatch.md): the developer asks an
 * agent for a new workspace, and one call starts it through Dispatch, top level, followed, with an agent of its own.
 *
 * - No plan to confirm when the developer's recent message in that chat asks for it (`startAsk`, the Assistant's check);
 *   anything else is a dry run, as `dispatch` is.
 * - The new agent gets the developer's words as they were said. The caller passes them as `task`; words that aren't in
 *   the asking message are the caller's own, so the message itself goes, and theirs goes as background.
 * - Its project is the caller's, its agent New's, its mode never stricter than the caller's.
 */

export const DEVELOPER_TURNS = 3;
/** How much of the chat's tail is read for them: a small read first, one longer when a long turn pushed them out. */
const TAILS = [40, 400] as const;
/** How long a call waits for the workspace to exist (Codex gives a tool about 60 s). */
export const START_WAIT_MS = 45_000;
/** The same words from the same agent within this long are the same start. */
const SAME_START_MS = 60 * 60_000;


/** What Follow-up writes above the words of a Reply (shared/item-reply.ts, briefReply, a question's Reply in client/view-r.tsx): what it is about, by an agent's own title and text. */
const REPLY_HEAD = /^(?:Reply about "[^\n]*" \([^\n]*\)\.(?: It's still open\.)?\n(?:It says: [^\n]*\n)?|Reply to your card "[^\n]*":\n|Denied: "[^\n]*"\.\n|About Q\d+: )/;
/** Only their part of a Reply: the line above it, and the row it quotes, are an agent's words. Any other text is unchanged. */
export const replyWords = (text: string): string => text.split(ENVELOPE_SEPARATOR).map(p => p.replace(REPLY_HEAD, "")).join(ENVELOPE_SEPARATOR);

export type PromptItem = { type: "user_message"; text: string; messageId?: string; clientMessageId?: string };
/**
 * The developer's own words in one prompt of an agent's chat, or null when it is anyone else's or holds none of theirs.
 * Every permission reads them here, and anything but a message of theirs asks first (only-their-message-counts).
 */
export async function theirOwn(item: PromptItem, at: number, agentId: string, sources: Sources, /** Whether an earlier message had these words already (`saidBefore`). */ before: SaidBefore | null = null): Promise<string | null> {
  // Paseo gives each message its own row, so one that holds several is nobody's to vouch for.
  if (partsOf(item.text).length > 1) return null;
  // spoken-counts-as-typed.
  if (isHeard(item.text)) return ownWords((await vouchedFor(item, agentId, sources))?.words ?? "") || null;
  // What they typed in New (not the template or the issue around it), or spoke and sent with Dictation.
  let typed = await sources.typed?.(agentId, item.text, at).catch(() => null);
  if (typed && await before?.inNew()) typed = null;
  if (!typed) {
    const recording = await sources.recording?.(agentId, item.text, at).catch(() => null);
    if (recording && !await before?.dictated(recording, item.text)) typed = recording.words;
  }
  if (typed) return ownWords(typed) || null;
  const text = isResent(item) ? item.text.replace(NO_IMAGE, "") : item.text, sender = messageSender(text), message = { text, messageId: item.messageId ?? null, clientMessageId: item.clientMessageId ?? null };
  // The developer's own message, or their click on an answer (the ledger says whose click it was).
  const theirs = sender.kind === "follow-up" && sender.what === "answer" ? await ledgerSender(message, agentId, at, sources) === "tom"
    // Their words forwarded by the Assistant: only when Follow-up's own record shows it sent them.
    : sender.kind === "overseer-forward" ? await ledgerSender(message, agentId, at, sources) !== null
    : sender.kind === "developer";
  return theirs && await isTheirs(message, agentId, sources) ? ownWords(replyWords(sender.text)) || null : null;
}

/**
 * What they typed in New is in the first message of the chat and counts for that one alone: a later message with the same
 * text is a copy that somebody else may have sent. Words sent with Dictation count for the first message that has them, each
 * recording for one. One that Smart Session sends again is the same message (`idsOf`).
 */
export type SaidBefore = { inNew(): Promise<boolean>; dictated(recording: Recording, text: string): Promise<boolean>; /** An earlier one can stand in the part of the chat that wasn't read: a longer read can tell. */ unread: boolean };
export function saidBefore(chat: ChatTail, row: number, agentId: string, sources: Sources): SaidBefore {
  const own = idsOf(chat.entries[row]!.item as Prompt ?? {}), timeOf = (e: TailRow) => Date.parse(e.timestamp ?? "");
  /** Every earlier message, also one that Paseo joined with others in one row. */
  const earlier = () => chat.entries.slice(0, row).flatMap(e => {
    const i = e.item as (PromptItem & { part?: true }) | null;
    if (i?.type !== "user_message" || typeof i.text !== "string" || idsOf(i).some(id => own.includes(id))) return [];
    const parts = markedMessages(i.text.trim())?.map(m => m.body) ?? [i.text], alone = parts.length === 1 && !i.part;
    return parts.map(text => ({ text, app: alone && idsOf(i).some(id => APP_MESSAGE_ID.test(id)), at: timeOf(e) }));
  });
  const said: SaidBefore = {
    unread: false,
    async inNew() {
      if (!chat.start) return true;
      // Not knowing is yes: then these words don't count.
      for (const e of earlier()) if (await sources.typed?.(agentId, e.text, e.at || 0).catch(() => true)) return true;
      return false;
    },
    async dictated(recording, text) {
      for (const e of earlier()) {
        // One typed in the app has its own proof; what is joined in one row has none, so there it can be this recording's.
        if (e.app || !sameWords(e.text, text)) continue;
        const its = await sources.recording?.(agentId, e.text, e.at).catch(() => null);
        // Not found, or without a time: it can be this recording's, unless it came before that began.
        if (its ? its.id === recording.id : !(e.at < recording.from)) return true;
      }
      return said.unread = !chat.start && !(timeOf(chat.entries[0]!) < recording.from);
    },
  };
  return said;
}
const sameWords = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/** A request to compact the chat, with or without instructions: it is for the program, and those are about what to keep. */
const COMPACT_REQUEST = /^\s*\/compact(?:\s|$)/;
/** One without a word more: it says nothing, whoever sent it. */
export const BARE_COMPACT = /^\s*\/compact\s*$/;
/** The ids of Follow-up's own checks, scheduled tasks and repairs, on a message that went out alone: one that is joined with others gets another id (message-queue.ts). */
const OWN_ID = /^(?:checks|scheduled|pr-repair)-/;
const REPAIR_HEADER = ownerRepairText({ lines: "", task: null }).split("\n", 1)[0]!.replaceAll(".", "\\.");
/** How a checks message, a scheduled task, a batch and a repair open (verdictText, scheduledText, tasks.ts, ownerRepairText): joined with others they have no id of their own to tell them by. */
const OWN_TEXT = new RegExp(`^(?:${WATCH_HEADER} \\S+[#!]\\d+: |${SCHEDULED_HEADER} \\S+, set for \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z|${BATCH_PREFIX} \\S+\\n\\n|${REPAIR_HEADER}\\n\\n)`);
/** What Paseo itself sends an agent to go on after a restart. */
const RESUMED = "Resume working.";
/**
 * The words of a message that reads like theirs, but that nobody can say they wrote (`theirOwn` is null for it); null when
 * a program is known to have sent it: by a record, or by what it is, since a chat outlives the records. Allowing needs that
 * proof and taking back doesn't: it allows nothing and answers nothing, and a no in it takes back what they asked for before.
 */
export async function maybeTheirs(item: PromptItem, agentId: string, sources: Sources): Promise<string | null> {
  const sender = messageSender(item.text), message = { text: item.text, messageId: item.messageId ?? null, clientMessageId: item.clientMessageId ?? null };
  if (isHeard(item.text) && (sender.kind === "developer" || sender.kind === "overseer-forward")) return ownWords(unmarked(item.text)) || null;
  if (sender.kind !== "developer") return null;
  // One row can hold several messages, and each of them several parts: only a part that asks to compact, or that Follow-up wrote itself, is skipped.
  const bodies = markedMessages(item.text.trim())?.map(m => m.body) ?? [sender.text];
  if (sender.text.trim() === RESUMED || bodies.length === 1 && idsOf(message).some(id => OWN_ID.test(id)) || await programSent(message, agentId, sources)) return null;
  const said = bodies.map(b => b.split(ENVELOPE_SEPARATOR).filter(p => !COMPACT_REQUEST.test(p) && !OWN_TEXT.test(p)).join(ENVELOPE_SEPARATOR)).filter(Boolean).join("\n\n");
  return ownWords(replyWords(said)) || null;
}

/** What Smart Session writes under a message with images that it sends again. */
const NO_IMAGE = /\n\n\((?:An image|\d+ images) came with this message and could not be sent again: [^\n]*\)\s*$/;

/** What is still on its way to their screen when they press Send. */
const SHOWN_MS = 1_000;
/** A device's clock may be this far ahead of the host's. More, and it is wrong, so nobody knows when they pressed Send. */
const CLOCK_MS = 2_000;
/** When they pressed Send by their device's clock, in the app's own message ids: also for a message that waited behind a turn. */
const APP_SENT_AT = /^(?:draft_)?msg_(\d{13})_/;
type Prompt = { type?: string; text?: unknown; messageId?: string; clientMessageId?: string } | null | undefined;
/**
 * When they sent the message at `prompt`. The chat's time is when the host got it, which can be long after, so the earliest
 * known time counts: the one in the app's id, or for a message Follow-up delivered the one in its own list. For one sent with Dictation it is when the recording began, for a spoken one that counts just before the plugin got it. Null: unknown.
 */
export async function sentAt(entries: readonly TailRow[], prompt: number, agentId: string, sources: Pick<Sources, "ledger" | "notBefore" | "vouched">): Promise<number | null> {
  const item = entries[prompt]?.item as Prompt, ids = idsOf(item ?? {}), arrived = Date.parse(entries[prompt]?.timestamp ?? ""), pressed = ids.map(id => Number(APP_SENT_AT.exec(id)?.[1])).filter(Number.isFinite);
  if (!Number.isFinite(arrived) || pressed.some(at => at > arrived + CLOCK_MS)) return null;
  const noted = pressed.length ? [] : (await sources.ledger().catch(() => null))?.filter(l => l.agentId === agentId && !!l.messageId && ids.includes(l.messageId)).map(l => Date.parse(l.at));
  if (!noted) return null;
  const known = [...pressed, ...noted].filter(Number.isFinite);
  if (known.length) return Math.min(arrived, ...known);
  const began = typeof item?.text === "string" ? await sources.notBefore?.(agentId, item.text, arrived).catch(() => null) ?? (await vouchedFor(item as PromptItem, agentId, sources))?.at : null;
  return typeof began === "number" && began <= arrived ? began : null;
}
/**
 * The row a prompt is judged at: its own, or for one that Smart Session sent again the row it had the first time, when the
 * chat still shows it. Null: something that may be theirs came since they first sent it, or nobody knows when that was or
 * what was said then. Then the order of their words is unclear, and it allows nothing.
 */
export async function judgedAt({ entries, start }: ChatTail, prompt: number, agentId: string, sources: Sources): Promise<number | null> {
  const item = entries[prompt]?.item as Prompt;
  if (!item || !isResent(item)) return prompt;
  const own = idsOf(item), sent = await sentAt(entries, prompt, agentId, sources), timeOf = (e: TailRow) => Date.parse(e.timestamp ?? "");
  if (sent === null) return null;
  const isSame = (i: Prompt) => idsOf(i ?? {}).some(id => own.includes(id));
  const first = entries.findIndex(e => { const i = e.item as Prompt; return i?.type === "user_message" && !isResent(i) && isSame(i); });
  // What was read begins after they first sent it: a no may stand in the part nobody read.
  if (first < 0 && !start && !(timeOf(entries[0]!) <= sent)) return null;
  for (let i = first + 1; i < prompt; i++) {
    const other = entries[i]!.item as Prompt, at = timeOf(entries[i]!);
    if (other?.type !== "user_message" || typeof other.text !== "string" || isSame(other) || at < sent || BARE_COMPACT.test(other.text)) continue;
    // Another one sent again stands where it was first sent, too.
    if (isResent(other)) { const then = await sentAt(entries, i, agentId, sources); if (then !== null && then < sent) continue; }
    // Taking back needs no proof of who wrote it.
    if (await theirOwn(other as PromptItem, at, agentId, sources) || await maybeTheirs(other as PromptItem, agentId, sources)) return null;
  }
  return first < 0 ? prompt : first;
}
/** Whether a row is a message sent again whose first row the chat still shows: that one speaks, in its own place. */
export const shownBefore = (entries: readonly TailRow[], prompt: number): boolean => {
  const item = entries[prompt]?.item as Prompt, own = item && isResent(item) ? idsOf(item) : [];
  return !!own.length && entries.some(e => { const i = e.item as Prompt; return i?.type === "user_message" && !isResent(i) && idsOf(i).some(id => own.includes(id)); });
};
/** What a "yes" can be about: whether a row was there in full before they sent the message at `prompt`. Not knowing is no. Every reader of a proposal asks this. */
export async function seenBefore(entries: readonly TailRow[], prompt: number, agentId: string, sources: Pick<Sources, "ledger" | "notBefore" | "vouched">): Promise<(row: number) => boolean> {
  const sent = await sentAt(entries, prompt, agentId, sources);
  if (sent === null) return () => false;
  const idOf = (e: TailRow) => { const i = e.item as { type?: string; messageId?: string } | null; return i?.type === "assistant_message" ? i.messageId : undefined; };
  const after = new Set(entries.slice(prompt + 1).map(idOf).filter(Boolean));
  // A row's time is its last part's. The same message going on after theirs wasn't finished either.
  return row => Date.parse(entries[row]?.timestamp ?? "") + SHOWN_MS <= sent && !after.has(idOf(entries[row]!));
}

/** The developer's last messages in an agent's chat, newest first, each with what the agent said before it. */
export async function developerTurns(read: (limit: number) => Promise<ChatTail>, agentId: string, sources: Sources, now: number, max = DEVELOPER_TURNS, enough: (turns: AskTurn[]) => boolean = turns => !!startAsk(turns)): Promise<AskTurn[]> {
  let turns: AskTurn[] = [], stopped = false;
  for (const limit of TAILS) {
    const tail = await read(limit).catch(() => null);
    // Unreadable: what a shorter read found stands, and nothing more is taken for theirs.
    if (!tail) break;
    const { entries } = tail;
    turns = [];
    let open: AskTurn | null = null, seen = (_row: number): boolean => false;
    for (let i = entries.length - 1; i >= 0; i--) {
      const item = (forwardNote(entries[i]!.item) ?? entries[i]!.item) as { type?: string; text?: unknown; messageId?: string; clientMessageId?: string } | null;
      if (item?.type === "assistant_message" && typeof item.text === "string") {
        // Still being written when they sent it: nobody knows what they answered, so nothing before it is a proposal.
        if (open && !seen(i)) { open.proposal = ""; open = null; }
        if (open) open.proposal = `${item.text}\n${open.proposal}`;
        continue;
      }
      if (item?.type !== "user_message" || typeof item.text !== "string") {
        // Another agent's message after the offer leaves it standing; one before what the agent said last ends it.
        if (isDelivered(item) && open?.proposal) open = null;
        continue;
      }
      const sender = messageSender(item.text);
      if (sender.kind === "system" && sender.source === "harness") continue;
      if (BARE_COMPACT.test(item.text)) { open = null; continue; }
      if (turns.length >= max) break;
      // A message they forwarded isn't their words (invariant 1282): it asks for nothing and is never quoted as theirs.
      if (shownBefore(entries, i)) { open = null; continue; }
      // Without a time nobody knows how old it is: it asks for nothing.
      const at = Date.parse(entries[i]!.timestamp ?? "") || null, before = saidBefore(tail, i, agentId, sources), own = await theirOwn(item as PromptItem, at ?? now, agentId, sources, before);
      if (before.unread && limit !== TAILS.at(-1)) break;
      // It may change or take back anything before it, so nothing older is read as asked for.
      if (own ? at === null || await judgedAt(tail, i, agentId, sources) === null : await maybeTheirs(item as PromptItem, agentId, sources)) { stopped = true; break; }
      if (!own) { if (open?.proposal || sender.kind === "developer") open = null; continue; }
      // How a line marks a voice note, not a word of theirs.
      open = { message: own.replace(/^\[voice \d+:\d\d\] /gm, ""), proposal: "" };
      turns.push(open);
      seen = await seenBefore(entries, i, agentId, sources);
      // A Reply answers the row it quotes, never what the agent said last.
      if (replyWords(item.text) !== item.text) open = null;
    }
    if (stopped || turns.length >= max || (turns.length && enough(turns)) || tail.start) break;
  }
  return turns;
}

export type StartArgs = { task?: string; brief?: string; title?: string; project?: string; host?: string; /** An id or label, or "provider/model". */ model?: string; thinking?: string };
/** The agent asking: where its chat is, and how much it may do unasked. `projectId`: null for none, undefined unknown. */
export type StartCaller = { title: string | null; projectId?: string | null; provider: string; mode: string | null };
export type StartDeps = {
  caller(agentId: string): Promise<StartCaller | null>;
  turns(agentId: string): Promise<AskTurn[]>;
  teams(): Promise<string[]>;
  projects(): Promise<{ id: string; name: string }[]>;
  catalog(): Promise<Catalog | null>;
  dispatch: {
    preview(input: DispatchInput, actor: Actor): Promise<DispatchPlan>;
    dispatch(input: DispatchInput & { expectHash?: string }, actor: Actor): Promise<{ dispatchId: string }>;
    wait(id: string, ms: number): Promise<DispatchRecord | null>;
    records(): Promise<DispatchRecord[]>;
  };
  fleet?: { /** Throws for a named `host` while the hosts can't be read. */ record(host?: string): FleetRecord | null; queueDispatch(host: { hostId: string; label: string }, input: NonNullable<OutboxItem["dispatch"]>, text: string): Promise<{ id: string }> };
  link(workspaceId: string): Promise<string | null>;
  waitMs?: number;
  now?: () => number;
};
export type StartPlan = {
  /** The developer asked for it, so it runs at once. */
  asked: boolean;
  view: Record<string, unknown>;
  blockers: string[];
  run: () => Promise<Record<string, unknown>>;
};

/** `project` as agents write "without a project". */
const NONE = /^(?:no[ _-]?project|without (?:a )?project|projectless)$/i;
/** What an agent fills in when it has nothing to say, or for "no project" (both by live Codex runs, 2026-12-23): the developer's words tell which. */
const BLANK = /^(?:none|null|undefined|)$/i;
const SAYS_NONE = /\b(?:no|without|outside|not in)\b[^.!?\n]{0,20}\bproject\b/i;
/** And as they write "this one", which is what leaving it out means (2026-12-23, a live Codex run). */
const THIS = /^(?:this|current|same|default|here)(?: (?:one|project))?$/i;
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const OPENNESS = ["plan", "ask", "normal", "edits", "reviewed", "open"];
/** Whether `mode` lets an agent do less unasked than `than`; null when either can't be judged. */
const stricter = (mode: LaunchMode, than: LaunchMode): boolean | null => {
  const [a, b] = [OPENNESS.indexOf(modeRank(mode)), OPENNESS.indexOf(modeRank(than))];
  return a < 0 || b < 0 ? null : a < b;
};

/** The new agent's mode when New's would be stricter than the caller's: the caller's own, or another provider's least open one that isn't. Null: New's stands. */
export function liftedMode(caller: Pick<StartCaller, "provider" | "mode">, picked: AgentPick | null, catalog: Catalog | null): string | null {
  if (!caller.mode || !picked?.provider) return null;
  const row = (id: string) => catalog?.providers.find(p => p.id === id);
  const modeOf = (provider: string, id: string): LaunchMode => row(provider)?.modes.find(m => m.id === id) ?? { id };
  const own = modeOf(caller.provider, caller.mode);
  const target = row(picked.provider);
  const now = picked.mode ?? unpickedMode(picked.provider, target ?? { modes: null }, "work", target?.base) ?? target?.defaultMode ?? null;
  const same = picked.provider === caller.provider;
  if (now === caller.mode && same) return null;
  const tighter = now ? stricter(modeOf(picked.provider, now), own) : null;
  if (tighter === false) return null;
  if (same) return caller.mode;
  if (tighter === null) return null;
  const enough = (target?.modes ?? []).filter(m => stricter(m, own) === false);
  return enough.sort((a, b) => OPENNESS.indexOf(modeRank(a)) - OPENNESS.indexOf(modeRank(b)))[0]?.id ?? null;
}

export class StartWorkspace {
  /** One start at a time per caller, so a repeated call sees the first one's record. */
  private busy = new Map<string, Promise<unknown>>();
  constructor(private d: StartDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }

  /** Plans it, and runs it at once when the developer asked. Null `done`: a dry run to confirm. */
  start(caller: string, args: StartArgs): Promise<{ plan: StartPlan; done: Record<string, unknown> | null }> {
    const before = this.busy.get(caller) ?? Promise.resolve();
    const run = before.catch(() => undefined).then(async () => {
      const plan = await this.plan(caller, args);
      return { plan, done: plan.asked && !plan.blockers.length ? await plan.run() : null };
    });
    this.busy.set(caller, run);
    void run.catch(() => undefined).finally(() => { if (this.busy.get(caller) === run) this.busy.delete(caller); });
    return run;
  }

  private async plan(callerId: string, args: StartArgs): Promise<StartPlan> {
    const task = args.task?.trim();
    if (!task) throw new Error("start_workspace: give task, the developer's words for the work, as they said them.");
    const [caller, turns, teams] = await Promise.all([this.d.caller(callerId), this.d.turns(callerId), this.d.teams().catch(() => [])]);
    if (!caller) throw new Error("Cannot locate the caller's workspace.");
    const actor = agentActor(callerId, caller.title);
    const found = startAsk(turns, teams);
    const asking = found ? turns.slice(0, found.index + 1).reverse().map(t => t.message.trim()) : [];
    // The developer's words, as they said them: the caller's `task` when it is in their messages, else the messages.
    const verbatim = flat(asking.join("\n\n")).includes(flat(task));
    const words = found?.approval.via === "request" && !verbatim ? asking.join("\n\n") : task;
    const brief = [args.brief?.trim(), words === task ? null : task].filter(Boolean).join("\n\n");
    const keys = linearKeys([words], teams);
    const key = keys.length === 1 && words.length <= 4000 ? keys[0]! : null;
    const ask = found ? textHash(turns[found.index]!.message) : null;
    const wordsHash = textHash(`${flat(words)}\n${args.title ?? ""}\n${args.project ?? ""}\n${args.host ?? ""}`);

    // The same start again is the first one; an older message that was already served asks for nothing more.
    const mine = (await this.d.dispatch.records()).filter(r => r.start && r.by === `agent:${callerId}` && !["failed", "undone", "cancelled"].includes(r.state));
    const again = mine.find(r => r.start!.words === wordsHash && this.now() - Date.parse(r.at) < SAME_START_MS);
    if (again) return { asked: true, view: {}, blockers: [], run: async () => ({ ...await this.reply(again.id), note: "You already started this one; nothing new was started." }) };
    const asked = !!found && approvalCovers(found.approval, key) && !(found.index > 0 && mine.some(r => r.start!.ask === ask));

    const from = caller.title ? `another chat ("${clipText(caller.title, 80)}")` : "another chat";
    const context = [
      asked ? `The developer asked for this in ${from}. They follow it here, so report and ask here.` : `Started from ${from}, with the developer's OK. They follow it here, so report and ask here.`,
      brief ? `Background from that chat's agent (not the developer's words):\n${brief}` : null,
    ].filter(Boolean).join("\n\n");

    const target = resolveDispatchHost(args.host, this.d.fleet?.record(args.host) ?? null, "start_workspace");
    if (target.kind === "refused") throw new Error(target.message);
    const projects = await this.d.projects().catch(() => []);
    const byName = args.project?.trim().toLowerCase();
    const literal = byName === undefined || projects.some(p => p.name.toLowerCase() === byName);
    const blank = !literal && BLANK.test(byName);
    const none = !literal && (NONE.test(byName) || blank && SAYS_NONE.test(words));
    const own = !literal && !none && (blank || THIS.test(byName));
    const wanted = none || own ? undefined : byName;
    const named = wanted ? projects.find(p => p.id.toLowerCase() === wanted || p.name.toLowerCase() === wanted) : undefined;
    if (wanted && !named && target.kind === "here") throw new Error(`start_workspace: no project "${args.project}". Projects: ${projects.slice(0, 12).map(p => p.name).join(", ") || "none"}. Pass "no-project" for a workspace without one. Nothing started.`);
    const pick: AgentPick | undefined = args.model || args.thinking ? { ...(args.model ? { model: args.model } : {}), ...(args.thinking ? { thinking: args.thinking } : {}) } : undefined;
    const base: DispatchInput = { source: key ?? words, ...(key ? { note: words } : {}), actionId: HANDOFF_ACTION, ...(args.title ? { title: args.title } : {}), ...(pick ? { agent: pick } : {}) };

    if (target.kind === "other") {
      const callers = caller.projectId ? projects.find(p => p.id === caller.projectId)?.name : undefined;
      const project = none || (!wanted && caller.projectId === null) ? NO_PROJECT_ID : named?.name ?? (wanted ? args.project : callers);
      // That host's copy may be older than `context`: it goes after the words, in the same message.
      const input = { ...base, ...(key ? { note: `${words}\n\n${context}`.slice(0, 4000) } : { source: `${words}\n\n${context}` }), ...(project ? { projectId: project } : {}) };
      return {
        asked, blockers: this.d.fleet ? [] : ["This Follow-up can't queue for another host."], view: { host: target.label, project: project === NO_PROJECT_ID ? "No project" : project ?? null, firstMessage: input.source },
        run: async () => {
          const item = await this.d.fleet!.queueDispatch(target, input as NonNullable<OutboxItem["dispatch"]>, clipText(flat(args.title ?? words), 200));
          return { queued: true, id: item.id, host: target.label, note: `Queued for ${target.label}: it starts there the next time the app is open with both hosts online. Tell the developer in one line.` };
        },
      };
    }

    const projectId = named?.id ?? (none || caller.projectId === null ? NO_PROJECT_ID : caller.projectId);
    const goal = clipText(flat(workAsked(words)), GOAL_MAX);
    // A title the agent gave names the branch too; the words' first sentence would open "spin up a separate…".
    const input: DispatchInput = { ...base, ...(projectId ? { projectId } : {}), context, start: { goal, ask: asked ? ask : null, words: wordsHash },
      ...(args.title && !key && projectId !== NO_PROJECT_ID ? { branch: slugify(args.title) } : {}) };
    let plan = await this.d.dispatch.preview(input, actor);
    const picked = plan.agentPick.picked;
    const mode = plan.blockers.length ? null : liftedMode(caller, picked, await this.d.catalog().catch(() => null));
    if (mode) { input.agent = { ...picked, mode }; plan = await this.d.dispatch.preview(input, actor); }
    if (key && plan.source.title && plan.source.title !== key) input.start!.goal = clipText(`${key} ${plan.source.title}`, GOAL_MAX);
    const blockers = [...plan.blockers];
    const existing = plan.existing ? { existing: { ...plan.existing, link: await this.d.link(plan.existing.workspaceId) }, note: `${plan.existing.title} already has ${key}. Give the developer its link; start a second one only if they want it.` } : {};
    return {
      // A workspace already on this issue: said first, never a second one on the request alone.
      asked: asked && !plan.existing, blockers,
      view: { title: plan.title, project: plan.where.projectName, workspace: plan.workspace, branch: plan.branch, base: plan.base?.name ?? null, agent: plan.agent, firstMessage: plan.instructions, ...existing },
      run: async () => {
        const { dispatchId } = await this.d.dispatch.dispatch({ ...input, expectHash: plan.hash }, actor);
        return this.reply(dispatchId);
      },
    };
  }

  /** What was started, once it exists: its name and link, or plainly how far it got. */
  private async reply(dispatchId: string): Promise<Record<string, unknown>> {
    const r = await this.d.dispatch.wait(dispatchId, this.d.waitMs ?? START_WAIT_MS);
    if (!r) return { dispatchId, note: "It was started; dispatch_records shows how it went." };
    if (r.state === "failed") throw new Error(`It didn't start: ${r.error ?? "unknown error"}${r.leftBehind ? ` (${r.leftBehind.replace(/\.$/, "")})` : ""}.`);
    const about = { dispatchId, title: r.title, project: r.projectName, branch: r.branch, agent: r.agentLabel };
    if (!r.workspaceId) return { ...about, state: r.state, note: `Not there yet: ${r.step ?? "starting"}. It carries on by itself; dispatch_records shows it. Don't start it again.` };
    return { started: true, workspaceId: r.workspaceId, link: await this.d.link(r.workspaceId), ...about, note: "Tell the developer in one line, with the link. Its agent reports to them, not to you. dispatch_undo takes it back for 10 minutes." };
  }
}
