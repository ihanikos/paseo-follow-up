import { onBehalfOf } from "./actor";
import { conversationFull, refusesNothing } from "./full-words";
import { isUnproven } from "./channel";
import { ASSISTANT_PREFIXES, agentNoteId, forwardNote, isAgentNote, messageSender } from "./message-sender";
import { isCompactCommand } from "./status";

/** What the card's Retry sends. It names no work of its own, so it is never sent again after a compaction. */
export const RETRY_TEXT = "Retry the turn that failed. Pick up from the last step that finished.";
/** Sent after a compaction when no message was refused: the turn ran out of room in the middle of its work. */
export const RESUME_TEXT = "The conversation was compacted. Pick up from the last step that finished.";

const NOTICE = "Follow-up notice: ";
/** An agent's message sent again when Paseo can't show that agent as its sender: never the developer's words. */
export const sentAgainFor = (from: string, title: string | null, text: string) => `${NOTICE}${(title ?? "another agent").replace(/[\n()]/g, " ")} (agent ${from}) sent this before the conversation was compacted.\n\n${text}`;
const SENT_AGAIN = /^Follow-up notice: .+ \(agent ([\w-]+)\) sent this before the conversation was compacted\.\n\n/;
export const REFUSED_NOTICE = (o: { title: string | null; reason: string; text: string; next: "again" | "person" | "check" }) => {
  const words = o.text.replace(/\s+/g, " ").trim();
  return `${NOTICE}your message to ${o.title ? `"${o.title}"` : "another agent"} wasn't read. Its turn failed before it did anything: ${o.reason}\nYour message: "${words.length > 150 ? `${words.slice(0, 149)}…` : words}"\n`
    + (o.next === "again" ? "The conversation is full and is being compacted first. Your message is sent again once that has worked. Don't send it again."
      : o.next === "person" ? "The conversation is full. Once the developer has it compacted from Follow-up's card, your message is sent again. Don't send it again."
      : "Look at that agent before you send it again: the developer may retry the turn, and your message is still in its chat.");
};

export type RowEntry = { item: unknown; turnId?: string | null };
type Item = { type?: string; text?: unknown; messageId?: unknown; clientMessageId?: unknown; callId?: unknown; images?: unknown; pluginId?: unknown; status?: unknown; agentMessage?: { event?: unknown; text?: unknown; sender?: { id?: unknown } }; detail?: { text?: unknown } };
const itemOf = (e: RowEntry) => (e.item ?? {}) as Item;
const isPrompt = (item: Item) => item.type === "user_message" || isAgentNote(item);
/** How a provider says a /compact failed when its turn ends as if nothing did: Claude Code's own words, Codex, Pi and OMP (a leading "[Error]" or tag aside). */
const COMPACT_SAID = /^\s*(?:<[^>]+>|\[error\])?\W*(?:error during compaction|compaction (?:failed|error)|(?:failed|could not|unable) to compact|could not compact|conversation too long|(?:no|not enough) messages to compact)\b/i;
/** An error Paseo itself put in the chat: its "[System Error] …" row. */
const isSystemError = (item: Item) => !isStoppedNote(item) && (item.type === "error" || item.type === "assistant_message" && typeof item.text === "string" && /^\s*\[System Error\]/.test(item.text));
/** The provider's own reply that only says it is full or couldn't compact. Claude Code can repeat one from an earlier try. */
const onlySaysSo = (item: Item) => item.type === "assistant_message" && typeof item.text === "string" && item.text.length < 300 && !/^\s*\[System Error\]/.test(item.text) && (conversationFull(item.text) || COMPACT_SAID.test(item.text));
/** What a failed turn leaves behind. */
export const isErrorRow = (item: Item) => isSystemError(item) || onlySaysSo(item);
/** a-stopped-prompt-is-not-a-failed-turn: this row is about an earlier message, and the turn it stands in goes on. */
const isStoppedNote = (item: Item) => (item.type === "error" || item.type === "assistant_message" && typeof item.text === "string" && /^\s*\[System Error\]/.test(item.text)) && refusesNothing(String(item.text ?? ""));
/** A turn that did nothing but fail to compact, though it may end as completed: the agent finished nothing. */
export function compactionFailed(items: readonly unknown[]): boolean {
  const own = (items as readonly Item[]).filter(i => i && !isPrompt(i));
  return own.some(i => typeof i.text === "string" && COMPACT_SAID.test(i.text)) && own.every(i => isQuiet(i) || i.type === "compaction");
}
/**
 * Claude Code can repeat its answer to an earlier failed /compact behind one that worked. In a turn that did nothing but
 * compact, these words behind the completed compaction aren't the agent's; behind anybody's message they are its failure.
 */
export function earlierCompactWords(items: readonly unknown[], at: number): boolean {
  const all = items as readonly (Item | null)[], item = all[at];
  if (item?.type !== "assistant_message" || typeof item.text !== "string" || item.text.length >= 300 || !COMPACT_SAID.test(item.text)) return false;
  return all.slice(0, at).some(i => i?.type === "compaction" && i.status === "completed") && all.every(i => !i || !isPrompt(i) || i.type === "user_message" && typeof i.text === "string" && isCompactCommand(i.text));
}
/** Rows that say nothing about whether the agent did something: errors and other plugins' cards. */
const isQuiet = (item: Item) => isErrorRow(item) || isStoppedNote(item) || item.type === "plugin" || typeof item.pluginId === "string";

/**
 * What came of the compaction at `at`. Codex shows a failed one as completed too, with the error right behind it, so
 * with nothing behind it yet it isn't sure. Only an error row counts there: the provider's words alone can be an earlier
 * try's answer, repeated.
 */
function compactionAt(items: readonly Item[], at: number): "running" | "unsure" | "done" | "failed" {
  if (items[at]!.status === "loading") return "running";
  const next = items.slice(at + 1).find(i => i.type !== "plugin" && typeof i.pluginId !== "string" && !isStoppedNote(i) && !onlySaysSo(i));
  return !next ? "unsure" : isSystemError(next) ? "failed" : "done";
}

/** `id`: the message's own id, stable across reads. `from`: the agent that wrote it; `by`: the ledger's sender. */
export type RefusedMessage = { id: string; text: string; from: string | null; by: string; images: number };

/** The message a prompt row holds, or null when nobody waits for it: a schedule, a hook, a /compact, Follow-up's own batch (it comes back by itself) and its Retry. */
function refused(raw: Item): RefusedMessage | null {
  const item = (forwardNote(raw) ?? raw) as Item;
  const ids = [item.messageId, item.clientMessageId, raw.callId].filter((v): v is string => typeof v === "string" && !!v);
  if (!ids[0]) return null;
  const base = { id: ids[0], images: Array.isArray(item.images) ? item.images.length : 0 };
  if (isAgentNote(item)) {
    const from = item.agentMessage?.sender?.id, text = item.agentMessage?.text ?? item.detail?.text;
    if ((item.agentMessage?.event ?? "message") !== "message" || typeof text !== "string" || !text.trim() || typeof from !== "string" || !from) return null;
    return { ...base, text, from, by: `agent:${from}` };
  }
  if (typeof item.text !== "string" || !item.text.trim()) return null;
  const again = SENT_AGAIN.exec(item.text);
  if (again) return { ...base, text: item.text, from: null, by: `agent:${again[1]}` };
  const s = messageSender(item.text);
  // The Assistant's own, from where Paseo couldn't name it (ASSISTANT_PREFIXES): it goes again as it was, never as the developer's.
  if (s.kind === "agent" && !s.agentId && ASSISTANT_PREFIXES.some(p => s.text.startsWith(p))) return { ...base, text: s.text, from: null, by: "follow-up" };
  if (s.kind === "agent") return s.event === "message" && s.agentId && s.text.trim() ? { ...base, text: s.text, from: s.agentId, by: `agent:${s.agentId}` } : null;
  if (s.kind === "developer") return !s.text.trim() || isCompactCommand(s.text) || s.text.startsWith(RETRY_TEXT) || s.text.startsWith(RESUME_TEXT) ? null : { ...base, text: s.text, from: null, by: isUnproven(s.text) ? "follow-up" : "developer" };
  // An answer another agent gave for the developer stays that agent's.
  if (s.kind === "overseer-forward" || s.kind === "follow-up" && s.what === "answer") { const agent = onBehalfOf(item.text); return { ...base, text: item.text, from: null, by: agent ? `agent:${agent.agentId}` : "developer" }; }
  return null;
}

/**
 * The messages the agent never read, oldest first: every prompt after the last thing it did. A failed turn adds no work,
 * so this reaches back over any number of them to the last good turn; a message sent into a turn that then failed counts
 * only when nothing came after it.
 */
export function refusedMessages(entries: readonly RowEntry[]): RefusedMessage[] {
  const out = new Map<string, RefusedMessage>(), items = entries.map(itemOf);
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    // A compaction that failed, or never ended, read nothing.
    if (item.type === "compaction" && ["running", "failed"].includes(compactionAt(items, i))) continue;
    if (!isPrompt(item)) { if (isQuiet(item)) continue; break; }
    const m = refused(item);
    if (m && !out.has(m.id)) out.set(m.id, m);
  }
  return [...out.values()].reverse();
}

/** Where the chat shows a message sent under one of these ids, or -1. */
export const rowOf = (entries: readonly RowEntry[], ids: readonly string[]): number => entries.findIndex(e => {
  const item = itemOf(e);
  return [item.messageId, item.clientMessageId, agentNoteId(item)].some(id => typeof id === "string" && ids.includes(id));
});
/** Whether nothing but errors came of a message since it was shown: the ones after it wait for it. */
export function failedOn(entries: readonly RowEntry[], ids: readonly string[]): boolean {
  const at = rowOf(entries, ids), after = at < 0 ? [] : entries.slice(at + 1).map(itemOf).filter(i => !isPrompt(i));
  return after.some(isErrorRow) && after.every(isQuiet);
}

/**
 * What became of the /compact sent under `ids`, or, without them, of the newest one. Codex runs one outside any turn, so
 * only its rows tell. "none": the chat doesn't show it. Not `sure`: its error may still follow.
 */
export function compactionResult(entries: readonly RowEntry[], ids?: readonly string[]): { state: "none" | "running" } | { state: "done"; sure: boolean } | { state: "failed"; reason: string } {
  let at = ids ? rowOf(entries, ids) : -1;
  if (!ids) entries.forEach((e, i) => { const item = itemOf(e); if (item.type === "user_message" && typeof item.text === "string" && isCompactCommand(item.text)) at = i; });
  const after = (at < 0 ? [] : entries.slice(at + 1)).map(itemOf);
  if (at < 0) return { state: "none" };
  const ended = after.findIndex(i => i.type === "compaction" && i.status !== "loading"), how = ended < 0 ? null : compactionAt(after, ended);
  if (how === "done" || how === "unsure") return { state: "done", sure: how === "done" };
  // A later message's error is its own.
  const next = after.findIndex(isPrompt), said = how === "failed" ? after.slice(ended + 1).find(isSystemError) : (next < 0 ? after : after.slice(0, next)).find(isErrorRow);
  if (said) return { state: "failed", reason: String(said.text ?? "The provider refused it.").replace(/^\s*\[System Error\]\s*/, "").trim().slice(0, 300) };
  return { state: "running" };
}

/** An agent whose full conversation is being compacted (shared/inbox.ts Entry.compacting). */
export const COMPACTING_LINE = "Compacting…";
/** Smart Session writes its record as the turn ends; without one after this long, the card asks the developer. */
export const SMART_GRACE_MS = 15_000;
/** A compaction that says nothing for this long didn't work. */
export const COMPACT_MAX_MS = 15 * 60_000;

/** Smart Session's queue file: whether it compacts this provider's full conversations by itself, and its record for one agent since `since`. */
export type SmartCompaction = { state: "working" | "done" } | { state: "failed"; reason: string } | null;
export function smartHandles(raw: unknown, provider: string): boolean {
  const f = raw as { version?: unknown; handlesFull?: unknown; handlesFullFor?: unknown } | null;
  return f?.version === 1 && f.handlesFull === true && Array.isArray(f.handlesFullFor) && f.handlesFullFor.includes(provider);
}
export function smartCompaction(raw: unknown, agentId: string, since: number): SmartCompaction {
  const items = (raw as { version?: unknown; items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  // Its record can be written a moment before this side stamps the failed turn.
  const mine = items.filter(i => i?.agentId === agentId && i.origin === "full" && Date.parse(i.createdAt) >= since - 5_000).at(-1);
  if (!mine) return null;
  // Confirmed: it compacted. A message it couldn't send again after that is told in the chat, not on a card.
  if (typeof mine.confirmedAt === "string") return { state: "done" };
  if (mine.state === "failed" || mine.state === "cancelled") return { state: "failed", reason: typeof mine.error === "string" && mine.error.trim() ? mine.error.trim().slice(0, 300) : "Smart Session couldn't compact it." };
  return { state: "working" };
}

/** A live turn that shows its prompt or any work can take another message; before that Paseo may drop the prompt that is starting. */
export const turnShows = (entries: readonly RowEntry[], turnId: string | null): boolean => !!turnId && entries.some(e => e.turnId === turnId && !(itemOf(e).type === "plugin" || typeof itemOf(e).pluginId === "string"));
