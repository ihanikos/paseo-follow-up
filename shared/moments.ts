import { z } from "zod";
import { followCall, followTimelineItem, json, type MomentLedger, type TimelineToolCall, type ToolRow } from "./chat";
import { featuresOff } from "./agent-text.mjs";
import { answerLine, questionLine } from "./your-questions";
import { givenAnswer } from "./questions";
import type { ContextRequest } from "./catch-up";
import type { ListQuestion } from "./list";
import type { SettledQuestion } from "./lite-list";
import { lazySchema } from "./lazy-schema";
import { prsBlockInput, type PrsBlock } from "./cards";

/**
 * Follow-up's own moments in an agent's chat, as compact cards like the created card (shared/created.ts): a card the
 * agent showed, a question it asked the developer (ask_question), and a question the developer asked in chat that went
 * on Your questions (note_question). Each opens the thing in Follow-up and reads its state live from the stores the
 * client already keeps (no RPC of its own). Parsing is pure; client/moments.tsx draws them. Invariant 195.
 */
export const MOMENT_KIND = "follow-moment";
export const MOMENT_VERSION = 1;

export const momentCardSchema = lazySchema(() => z.discriminatedUnion("kind", [
  /** show_card: the first show of each card in a chat. */
  /**
   * `prs`: the card's blocks of Follow-up objects (references only, docs/assistant-cards.md), which the chat draws in
   * place, live; a card without one stays the link to the workspace view.
   */
  z.object({ kind: z.literal("card"), workspaceId: z.string().nullable(), id: z.string(), title: z.string(), prs: z.array(z.object({ id: z.string().optional(), keys: z.array(z.string()), more: z.array(z.string()).optional(), action: z.string().optional(), all: z.string().optional() })).optional() }),
  /** ask_question: the question the agent asked the developer. */
  z.object({ kind: z.literal("question"), workspaceId: z.string().nullable(), id: z.string(), title: z.string() }),
  /** note_question: the developer's chat question, kept on Your questions with its answer. */
  z.object({ kind: z.literal("chat-question"), requestId: z.string(), question: z.string() }),
]));
export type MomentCard = z.infer<typeof momentCardSchema>;

/** The tools whose finished call is a moment card, and the Display switch that turns each one's card off (#457). */
export const CARD_TOOLS = ["show_card", "ask_question", "note_question"] as const;

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : null;

/** Remember a moment's first call; a later call for the same thing (a re-shown card, a repeated note) draws nothing. */
function first(ledger: MomentLedger, key: string, callId: string): boolean {
  const seen = ledger.get(key);
  if (seen !== undefined) return seen === callId;
  if (ledger.size >= 500) ledger.delete(ledger.keys().next().value!);
  ledger.set(key, callId);
  return true;
}

/** A show_card call's `prs` blocks as the agent sent them (checked again here: the chat never draws an unchecked key). */
export function objectBlocks(blocks: unknown): PrsBlock[] {
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap(b => { const r = prsBlockInput.safeParse(b); return r.success ? [r.data] : []; });
}

/** The moment card for one finished call, or null (not a card tool, unfinished, refused, switched off, or a repeat). */
export function momentCard(item: TimelineToolCall, ledger: MomentLedger, display: Record<string, unknown> | null = null): MomentCard | null {
  const call = followCall(item);
  if (!call || !(CARD_TOOLS as readonly string[]).includes(call.tool) || item.status !== "completed" || call.isError) return null;
  if ((featuresOff(display) as string[]).includes(call.tool)) return null;
  const { tool, input } = call;
  const result = json(call.output);
  if (tool === "show_card") {
    // Removing a card, or a show Follow-up refused, is the agent's bookkeeping: it stays in Paseo's group.
    const id = str(result?.id) ?? str(input.id);
    if (input.remove === true || result?.shown === false || !id) return null;
    const workspaceId = str(result?.workspaceId);
    const prs = objectBlocks(input.blocks);
    return first(ledger, `card\0${workspaceId}\0${id}`, item.callId) ? { kind: "card", workspaceId, id, title: str(input.title) ?? id, ...(prs.length ? { prs } : {}) } : null;
  }
  if (tool === "ask_question") {
    const q = record(result?.question) ? result!.question as Record<string, unknown> : null;
    const id = str(q?.id);
    if (!id) return null;
    const workspaceId = str(result?.workspaceId);
    return first(ledger, `question\0${workspaceId}\0${id}`, item.callId) ? { kind: "question", workspaceId, id, title: str(q?.title) ?? str(input.title) ?? id } : null;
  }
  const requestId = str(result?.requestId);
  const question = str(input.question);
  if (!requestId || !question) return null;
  return first(ledger, `ask\0${requestId}`, item.callId) ? { kind: "chat-question", requestId, question } : null;
}

/**
 * A finished follow-on call to a moment this chat already drew: a drawn card shown again or removed, a question asked
 * again, answered from chat or withdrawn, a chat question noted again or answered (context_reply). The card's live state
 * already says what the call did, so the call folds into it: one item per moment. A call for a moment no card stands
 * for (never drawn here, or its switch was off) stays Paseo's grouped call; so does a failed or refused one.
 */
export function foldsIntoMoment(item: TimelineToolCall, ledger: MomentLedger): boolean {
  const call = followCall(item);
  if (!call || item.status !== "completed" || call.isError) return false;
  const { tool, input } = call;
  const result = json(call.output);
  const drawn = (key: string) => { const seen = ledger.get(key); return seen !== undefined && seen !== item.callId; };
  const workspaceId = str(result?.workspaceId);
  if (tool === "show_card") return drawn(`card\0${workspaceId}\0${str(result?.id) ?? str(input.id)}`);
  if (tool === "ask_question" || tool === "record_answer" || tool === "withdraw_question") {
    const q = record(result?.question) ? result!.question as Record<string, unknown> : null;
    return drawn(`question\0${workspaceId}\0${str(q?.id) ?? str(input.id)}`);
  }
  if (tool === "note_question") return drawn(`ask\0${str(result?.requestId)}`);
  if (tool === "context_reply") return result?.ok !== false && drawn(`ask\0${str(input.requestId)}`);
  return false;
}

/**
 * What the tool_call transform draws for a Follow-up call: a moment card, the Done card or a moment row, a fold (the
 * call drops out of the chat: its moment's card already says it), else nothing (Paseo's own grouped call).
 */
export type ChatItem = { kind: "moment"; data: MomentCard } | { kind: "row"; data: ToolRow } | { kind: "fold" };
export function followChatItem(item: TimelineToolCall, ledger: MomentLedger, display: Record<string, unknown> | null = null): ChatItem | undefined {
  const call = followCall(item);
  if (call && (CARD_TOOLS as readonly string[]).includes(call.tool)) {
    const card = momentCard(item, ledger, display);
    if (card) return { kind: "moment", data: card };
  }
  if (foldsIntoMoment(item, ledger)) return { kind: "fold" };
  if (call && (CARD_TOOLS as readonly string[]).includes(call.tool)) return undefined;
  const row = followTimelineItem(item, ledger);
  return row ? { kind: "row", data: row } : undefined;
}

/** What a moment card says right now. `opens` is what a tap does; null: words only. */
export type MomentView = {
  title: string; meta: string;
  /** The status word beside the title ("Waiting for you", "Answered"), and its tone. */
  word: string; tone: "warning" | "success" | "muted";
  /** "answer": a chat question's kept answer, which a tap opens in place (no host API scrolls a chat to a message). */
  opens: "card" | "question" | "questions" | "answer" | null;
  /** The answer's first line, under the meta (a chat question's kept answer, an answered question's words). */
  answer: string | null;
};

/** What a question card reads: the list's question, or a settled one's link form. */
type MomentQuestion = { title: string; options?: readonly { letter: string; label: string }[]; answer: { choice: string; by: string; agentTitle?: string | null; words?: string } | null;
  closed: { reason: string; dismissed?: boolean } | null };
/** Live facts: the workspace's list form from the live store, and Your questions' requests. Undefined: not read yet. */
export type MomentLive = {
  workspace?: { shownCards?: { id: string; title: string }[] | null; questions: Pick<ListQuestion, "id" | "title" | "answer" | "closed" | "options">[];
    /** The questions the list carries only in link form (shared/lite-list.ts): how each ended, without a read. */
    settledQuestions?: readonly SettledQuestion[] } | null;
  request?: Pick<ContextRequest, "state" | "answer" | "workspaceId" | "via"> | null;
  /** The new workspace view (Display enable_workspace_view_beta on): its reader has no Your questions, so a chat question opens nothing there and its line never names it. */
  newView?: boolean;
};

const firstLine = (text: string | null | undefined) => text ? questionLine(text, 160) : "";

export function momentView(card: MomentCard, live: MomentLive): MomentView {
  if (card.kind === "card") {
    const w = live.workspace;
    const shown = w?.shownCards?.find(c => c.id === card.id);
    // Not in the store yet (or an untracked workspace): words only. In the store without it: removed since.
    if (!w) return { title: card.title, meta: "Agent card", word: "", tone: "muted", opens: null, answer: null };
    if (!shown) return { title: card.title, meta: "Agent card · removed from Follow-up", word: "", tone: "muted", opens: null, answer: null };
    return { title: shown.title || card.title, meta: "Agent card · in Follow-up", word: "", tone: "muted", opens: "card", answer: null };
  }
  if (card.kind === "question") {
    const q: MomentQuestion | undefined = live.workspace?.questions.find(x => x.id === card.id) ?? live.workspace?.settledQuestions?.find(x => x.id === card.id);
    // "Q4" alone while waiting: the status word says the rest.
    const meta = card.id;
    if (!q) return { title: card.title, meta, word: "", tone: "muted", opens: null, answer: null };
    if (q.answer) {
      const given = givenAnswer(q, q.answer.choice, q.answer.words);
      const label = q.options?.find(o => o.letter === given.choice)?.label;
      const choice = [given.choice, label].filter(Boolean).join(" · ");
      const agent = q.answer.by === "agent" && q.answer.agentTitle ? q.answer.agentTitle : null;
      return { title: q.title || card.title, meta: agent ? `${card.id} · ${agent} answered ${choice}` : `${card.id} · ${choice}`, word: "Answered", tone: "success", opens: null, answer: firstLine(given.words) || null };
    }
    if (q.closed) return { title: q.title || card.title, meta: `${card.id} · ${firstLine(q.closed.reason) || "No longer asked"}`, word: q.closed.dismissed ? "Dismissed" : "Withdrawn", tone: "muted", opens: null, answer: null };
    return { title: q.title || card.title, meta, word: "Waiting for you", tone: "warning", opens: "question", answer: null };
  }
  const r = live.request;
  const title = firstLine(card.question);
  if (!r) return { title, meta: "Your question", word: "", tone: "muted", opens: null, answer: null };
  const opens = r.workspaceId && !live.newView ? "questions" as const : null;
  // The new view has no Your questions: its lines name only what is true there (the answer is in this chat).
  const on = !!live.newView;
  if (r.state === "asking") return { title, meta: on ? "Your question" : "Your question · its answer will be kept in Your questions", word: "Asking", tone: "muted", opens, answer: null };
  if (r.state === "withdrawn") return { title, meta: on ? "Your question · withdrawn" : "Your question · removed from Your questions", word: "", tone: "muted", opens: null, answer: null };
  if (r.state === "failed") return { title, meta: "Your question · couldn't be kept", word: "", tone: "muted", opens, answer: null };
  // A kept answer: its first line under the question, so where the answer is never needs hunting; a tap opens it whole.
  if (r.answer) return { title, meta: on ? "Your question" : "Your question · kept in Your questions", word: "Answered", tone: "success", opens: "answer", answer: answerLine(r.answer) };
  return { title, meta: "Your question · answered below in this chat", word: "Answered", tone: "success", opens, answer: null };
}

/** The card's accessibility label: everything it says, in reading order. */
export const momentLabel = (v: MomentView) => [v.title, v.word, v.meta, v.answer ?? ""].filter(Boolean).join(". ");
