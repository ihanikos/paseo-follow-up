// Your questions (docs/needs-you.md#your-questions): what the developer asked an agent, kept 30 days with what came of
// it. One request type with Catch up's More context (`contextRequestSchema`, shared/catch-up.ts): a More context ask is
// a question about a card, a free question has `cardKey: null`. Pure, so the worker, the client and the tests agree.
import { filterWithLayouts, layoutHint } from "./layout-swap/index.mjs";
import { agentNoteId, isAgentNote, messageSender, workItems } from "./message-sender";
import { ago } from "./attention";
import { CHANNEL_NAMES } from "./channel-id";
import { CONTEXT_ANSWER_MAX, CONTEXT_VERSION, contextFileSchema, plainAnswer, type ContextFile, type ContextRequest } from "./catch-up";

/** What the developer (or an agent, with `question_action`) can do with a question. */
/**
 * `read` is the developer's Read (a-read-only-item-has-one-read): closes the answer and marks it read. `done` is its
 * older name, kept as an alias for agents and old clients.
 */
export const QUESTION_ACTIONS = ["read", "done", "reply", "task", "withdraw"] as const;
export type QuestionAction = typeof QUESTION_ACTIONS[number];

/** The tool an asked agent replies with (native tools carry the follow_ prefix; the stdio bridge doesn't). */
const REPLY_TOOL = "context_reply";
/** The first words of a free question's message: the chat's renderer and the capture both find it by them. */
export const QUESTION_PREFIX = "Your question";

/** Settled with something to read (an answer, "answered in its chat", a failure), and the developer hasn't yet. */
export const unreadAnswer = (r: Pick<ContextRequest, "state" | "readAt">) => (r.state === "answered" || r.state === "chat" || r.state === "failed") && !r.readAt;
export const askingNow = (r: Pick<ContextRequest, "state">) => r.state === "asking";
/**
 * The one selector for "an answer waits for you to read it" (one-needs-you-count, invariant 224): a workspace's unread
 * answers, newest first. Home's Answer row (questionsByWorkspace) and the workspace view's Needs-you answer entries
 * (shared/view-r.ts needsEntries) both read this, so the sidebar and the view can't disagree. `workspaceId` omitted: the
 * caller already passes one workspace's questions.
 */
export function unreadAnswers<R extends Pick<ContextRequest, "state" | "readAt"> & { workspaceId?: string | null }>(requests: readonly R[], workspaceId?: string): R[] {
  const out: R[] = [];
  // Unsettled and not asking (questionSettled, the one settled rule): an answer still to read.
  for (let i = requests.length - 1; i >= 0; i--) { const r = requests[i]!; if ((workspaceId === undefined || r.workspaceId === workspaceId) && !questionSettled(r) && !askingNow(r)) out.push(r); }
  return out;
}
/**
 * Settled: nothing about it waits for the developer (invariant 259). Unsettled while asking, or answered (or failed) and
 * not yet opened; opening the answer anywhere (the chat card, the view's reader, Done) settles it. Every list that shows
 * "unsettled only + Show all" folds a question by this rule, so the chat, Home and the workspace view agree.
 */
export const questionSettled = (r: Pick<ContextRequest, "state" | "readAt">) => !askingNow(r) && !unreadAnswer(r);
/** An answer as one line under its question: its first non-empty line, plain (no Markdown marks), cut for a row. */
export const answerLine = (answer: string, max = 160): string => questionLine(answer.split("\n").find(l => l.trim()) ?? "", max).replace(/^(?:[#>*-]+\s+|\d+[.)]\s+)/, "").replace(/\*\*|__|`/g, "");
/**
 * A chat question's answer that landed while its agent's chat was on screen: the client saw the row asking (`was`) and
 * now sees it answered while that chat is the focused one (`onScreen`), so the developer saw it land and it counts as
 * read at once (`seen`). No clocks: the client's own before and after. Otherwise D3: unread until the developer writes
 * again in that chat. Only chat questions; a /ask or field answer was asked away from the chat and waits for Done.
 */
export const landedOnScreen = (was: ContextRequest["state"] | undefined, r: Pick<ContextRequest, "via" | "state" | "readAt">, onScreen: boolean) =>
  onScreen && was === "asking" && r.via === "chat" && unreadAnswer(r);
/** A chat question's kept answer on the card: its first ANSWER_LINES lines, "Read all" for the rest (its chat has it whole). */
export const ANSWER_LINES = 3;
export const clampsAnswer = (r: Pick<ContextRequest, "via" | "answer">) => r.via === "chat" && !!r.answer;
/** How a question ended, in a word, for the history list and `context_requests`. */
export function questionOutcome(r: Pick<ContextRequest, "state" | "answer" | "done" | "task"> & Partial<Pick<ContextRequest, "via" | "late">>): string {
  if (r.task) return "Made a task";
  if (r.state === "asking") return "Asking";
  if (r.state === "withdrawn") return r.via === "chat" ? "Removed" : "Withdrawn";
  if (r.state === "failed") return "Couldn't ask";
  const how = r.late ? "Answered · corrected" : r.state === "chat" ? r.answer ? "Answered · from its chat" : "Answered in its chat" : "Answered";
  return r.done ? `${how} · done` : how;
}

/**
 * v1 → v2, on load. v1 had only More context asks, each kept a day on its card: the settled ones become history rows
 * the developer has already seen (they were on the card), so the move never floods Needs you. An open one stays open.
 */
export function migrateContext(raw: unknown): { file: ContextFile; migrated: boolean } {
  const file = contextFileSchema.parse(raw);
  if (file.version === CONTEXT_VERSION) return { file, migrated: false };
  return { file: { version: CONTEXT_VERSION, notes: file.notes, requests: file.requests.map(r => r.state === "asking" || r.readAt ? r : { ...r, readAt: r.settledAt ?? r.askedAt }) }, migrated: true };
}

/** Where the question's own message is in these items, -1 when it isn't. Sent by an agent, it is a note, not a user message. */
export function questionAt(items: readonly unknown[], requestId: string): number {
  const own = mentionsId(requestId);
  return items.findLastIndex(i => {
    if (agentNoteId(i) === requestId) return true;
    const m = i as { type?: unknown; text?: unknown; agentMessage?: { text?: unknown } } | null;
    const text = m?.type === "user_message" ? m.text : isAgentNote(i) ? m?.agentMessage?.text : null;
    return typeof text === "string" && own.test(text);
  });
}
/**
 * Turn-end capture: the agent's answer when it ended its turn without `context_reply`. The last assistant message after
 * the question's own message in the turn's items (the items the worker already read for the turn end; no read of its
 * own). Follow-up's hook bookkeeping (workItems) never counts. Null when the question isn't in the items or nothing
 * was said after it: the question then reads "answered in its chat" with Open chat.
 */
export function capturedAnswer(items: readonly unknown[] | null, requestId: string): string | null {
  if (!items) return null;
  const work = workItems(items) as { type?: unknown; text?: unknown }[];
  const at = questionAt(work, requestId);
  if (at < 0) return null;
  const text = plainAnswer(finalMessage(work.slice(at + 1))).slice(0, CONTEXT_ANSWER_MAX);
  return text || null;
}

/** Paseo's line between a Codex turn's messages: every Codex message after the first starts with it in the timeline. */
const CODEX_MESSAGE_BOUNDARY = "\n\n---\n\n";
type Said = { type?: unknown; text?: unknown };
const said = (i: Said): i is { type: "assistant_message"; text: string } => i?.type === "assistant_message" && typeof i.text === "string" && !!i.text.trim();
/**
 * The agent's final message: its last message, joined with the Codex pieces right before it (Codex sends one reply as
 * several messages, each after the first led by Paseo's boundary, with no work between), each without that boundary.
 * Messages before the turn's last tool call are progress, not the answer; other providers' last message stands alone.
 */
export function finalMessage(items: readonly Said[]): string {
  const end = items.findLastIndex(said);
  if (end < 0) return "";
  let start = end;
  // A piece that starts with the boundary continues the message before it; without one it is a message of its own.
  while (start > 0 && items[start - 1]?.type === "assistant_message" && String(items[start]?.text ?? "").startsWith(CODEX_MESSAGE_BOUNDARY)) start--;
  return items.slice(start, end + 1).filter(said)
    .map(i => (i.text.startsWith(CODEX_MESSAGE_BOUNDARY) ? i.text.slice(CODEX_MESSAGE_BOUNDARY.length) : i.text).trim())
    .join("\n\n");
}

/** The tool an agent records the developer's chat question with (native: follow_note_question). */
const NOTE_TOOL = /(?:^|[._/:]|__)(?:follow_)?note_question$/;
const developerSaid = (i: { type?: unknown; text?: unknown }) => i?.type === "user_message" && typeof i.text === "string" && (() => { const k = messageSender(i.text).kind; return k === "developer" || k === "overseer-forward"; })();

/**
 * Turn-end capture for a question the developer typed in the agent's chat (`via: "chat"`): no id to find, so the
 * anchor is the developer's message before the agent's note_question call (the message it recorded), or the turn's
 * last developer message when the call isn't in the items. The answer is the agent's final message after it (`finalMessage`), as
 * for every question; Follow-up's own messages and hook bookkeeping never anchor or answer.
 */
export function capturedChatAnswer(items: readonly unknown[] | null): string | null {
  if (!items) return null;
  const work = workItems(items) as { type?: unknown; text?: unknown; name?: unknown }[];
  const call = work.findLastIndex(i => i?.type === "tool_call" && typeof i.name === "string" && NOTE_TOOL.test(i.name));
  const at = (call >= 0 ? work.slice(0, call) : work).findLastIndex(developerSaid);
  if (at < 0) return null;
  const text = plainAnswer(finalMessage(work.slice(at + 1))).slice(0, CONTEXT_ANSWER_MAX);
  return text || null;
}
/** The developer wrote in this chat (their own message or one the Assistant forwarded): an answer there was read. */
export const developerWrote = (items: readonly unknown[] | null) => !!items && (workItems(items) as { type?: unknown; text?: unknown }[]).some(developerSaid);

/**
 * A chat question as the card shows it: the developer's words without a leading "Also," or similar that only tied it
 * to the chat around it (an agent may keep it; note_question asks it not to). Only a word followed by a comma or a
 * colon, or "also"/"and" right before a question word, so the question itself never loses a word.
 */
const LEAD_FILLER = /^(?:(?:and also|also|and|oh|so|plus|btw|by the way|one more thing|one more question|quick question)\s*[,:]\s*|(?:and also|also|and)\s+(?=(?:why|what|how|when|where|who|which|whose|is|are|was|were|do|does|did|can|could|should|would|will|has|have)\b))/i;
export function plainQuestion(text: string): string {
  const t = text.trim();
  const rest = t.replace(LEAD_FILLER, "");
  return rest && rest !== t ? rest[0].toUpperCase() + rest.slice(1) : t;
}

/**
 * What note_question's reply tells the agent (said where it acts, not in every session's tool list): hand in just the
 * answer with context_reply before the turn ends. Turn-end capture keeps the last message, which in the harness was a
 * status report around the answer (3/3 mixed turns) or a closer pointing back at it ("My recommendation is above").
 */
export const noteQuestionNext = (id: string) => `Answer in chat as usual, then before you end the turn call context_reply {requestId: "${id}", text} with just the answer to this question, in plain words.`;

/**
 * A question still asking, one line: a chat question "Asking · in chat · just now" (never queued: it was typed there);
 * a sent one "Asking · sent 2m ago", plus "· the agent is mid-turn" while Paseo says the workspace is running.
 */
export function askingLine(r: Pick<ContextRequest, "via" | "askedAt" | "deliveredAt">, now: number, busy: boolean): string {
  if (r.via === "chat") return `Asking · in chat · ${ago(r.askedAt, now)}`;
  return `Asking · ${r.deliveredAt ? `sent ${ago(r.deliveredAt, now)}` : `queued ${ago(r.askedAt, now)}`}${busy ? " · the agent is mid-turn" : ""}`;
}

/**
 * The id as a whole word: a short id (`ctx-3f9a2b1c`) never matches inside an older, longer one (`ctx-3f9a2b1c-…`).
 */
const mentionsId = (id: string) => new RegExp(`${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);

/** A new request id: short enough to read in a chat (`ctx-` and 8 hex), never one the file already has. */
export function newQuestionId(taken: (id: string) => boolean, random: () => string): string {
  for (;;) { const id = `ctx-${random()}`; if (!taken(id)) return id; }
}

/**
 * The message a free question (the field, `/ask`, an agent's ask, a Reply) puts in the asked agent's chat: human-first
 * and short, since the developer reads it in that chat too. One line with the id and the tool, then the question.
 * How to answer (plain words, short, a question is not a task) lives in `context_reply`'s description, not here.
 */
export function agentQuestionPrompt(r: Pick<ContextRequest, "id" | "ask" | "by" | "parentId">, parent?: Pick<ContextRequest, "ask" | "answer"> | null): string {
  const from = r.by === "developer" ? "" : ` · asked by agent ${r.by.replace(/^agent:/, "")} for the developer`;
  return [
    `${QUESTION_PREFIX} (${r.id})${from} · answer with ${REPLY_TOOL}:`,
    r.ask,
    ...(parent ? [`(Following up "${questionLine(parent.ask, 160)}"${parent.answer ? `, you answered "${questionLine(parent.answer, 240)}"` : ""}.)`] : []),
  ].join("\n");
}

/** A question as one line ("Why does the retry use a fixed gap?"): its first line, trimmed for a row. */
export const questionLine = (ask: string, max = 120): string => { const l = ask.split("\n")[0].trim(); return l.length > max ? `${l.slice(0, max - 1)}…` : l; };

/** Make a task: the obligation's title and its note (the Q&A, so whoever works it has both). */
export function questionTask(r: Pick<ContextRequest, "ask" | "answer">): { title: string; note: string } {
  return { title: questionLine(r.ask, 160), note: [`Q: ${r.ask}`, `A: ${r.answer ?? "(answered in its chat)"}`].join("\n").slice(0, 2000) };
}

/** The per-workspace view Home, the panel and Catch up read: unread answers and questions still asking, newest first. */
export type WorkspaceQuestions = { unread: ContextRequest[]; asking: ContextRequest[] };
export function questionsByWorkspace(requests: readonly ContextRequest[]): Map<string, WorkspaceQuestions> {
  const byWs = new Map<string, ContextRequest[]>();
  for (const r of requests) if (r.workspaceId) byWs.set(r.workspaceId, [...(byWs.get(r.workspaceId) ?? []), r]);
  const out = new Map<string, WorkspaceQuestions>();
  for (const [id, mine] of byWs) {
    // Unread: the one selector the view's Needs you reads too (unreadAnswers).
    const q = { unread: unreadAnswers(mine), asking: [...mine].reverse().filter(askingNow) };
    if (q.unread.length || q.asking.length) out.set(id, q);
  }
  return out;
}

/** The card header's counts ("1 answer · 1 asking"). */
export function questionCounts(q: WorkspaceQuestions | undefined): string {
  if (!q) return "";
  const parts = [q.unread.length ? `${q.unread.length} answer${q.unread.length === 1 ? "" : "s"}` : "", q.asking.length ? `${q.asking.length} asking` : ""];
  return parts.filter(Boolean).join(" · ");
}

/** History search: question and answer text, any word order, case-insensitive. */
export function matchesQuestion(r: Pick<ContextRequest, "ask" | "answer" | "card">, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = `${r.ask}\n${r.answer ?? ""}\n${r.card}`.toLowerCase();
  return words.every(w => hay.includes(w));
}
export const HISTORY_FILTERS = ["all", "open", "tasks"] as const;
export type HistoryFilter = typeof HISTORY_FILTERS[number];
type HistoryQuery = { workspaceId?: string | null; filter?: HistoryFilter; query?: string; physical?: string | null };
/** The history list: newest first, filtered (Open: asking or unread; Tasks: made a task) and searched. */
export function questionHistory(requests: readonly ContextRequest[], o: HistoryQuery = {}): ContextRequest[] {
  return searchQuestionHistory(requests, o).rows;
}
/**
 * The history list and, when the words typed on another keyboard layout found more, the query they meant (the quiet
 * "Showing results for" line; invariant 283).
 */
export function searchQuestionHistory(requests: readonly ContextRequest[], o: HistoryQuery = {}): { rows: ContextRequest[]; layoutHint: string | null } {
  const listed = requests.filter(r => (o.workspaceId === undefined || r.workspaceId === o.workspaceId)
    && (o.filter === "open" ? askingNow(r) || unreadAnswer(r) : o.filter === "tasks" ? !!r.task : true));
  if (!o.query?.trim()) return { rows: listed.reverse(), layoutHint: null };
  const found = filterWithLayouts(listed, matchesQuestion, o.query, o.physical);
  return { rows: found.map(f => f.hit).reverse(), layoutHint: layoutHint(found) };
}

/** Where a question came from, for its history row ("from Catch up on Q12", "with /ask"). Empty for the field. */
export function questionSource(r: Pick<ContextRequest, "via" | "card" | "by" | "parentId"> & { origin?: ContextRequest["origin"] }): string {
  if (r.parentId) return "a reply";
  // Relayed by the Assistant (shared/relay.ts): where the developer asked it.
  if (r.via === "assistant") return r.origin ? `asked on ${CHANNEL_NAMES[r.origin.channel]}` : "through the Assistant";
  if (r.via === "more") return r.card ? `from Catch up on ${r.card.split(" · ")[0]}` : "from Catch up";
  if (r.via === "slash") return "with /ask";
  if (r.via === "chat") return "asked in chat";
  if (r.via === "tool" || r.by.startsWith("agent:")) return "asked by an agent";
  return "";
}

/**
 * Reads on their way (a-read-only-item-has-one-read): the answer reads as read from the click, before the request, so
 * it leaves every list at once; the entry goes once the server's copy has its readAt, or on a refusal (the answer is
 * back). Returns the same array when nothing applies, so readers keyed by identity keep working. Pure.
 */
export function withPendingReads<R extends { id: string; readAt?: string | null }>(requests: readonly R[], pending: ReadonlyMap<string, string>): readonly R[] {
  if (!pending.size || !requests.some(r => !r.readAt && pending.has(r.id))) return requests;
  return requests.map(r => !r.readAt && pending.has(r.id) ? { ...r, readAt: pending.get(r.id)! } : r);
}
