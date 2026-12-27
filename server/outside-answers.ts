import { ourLine, wordsOrImages, type ImageRef } from "../shared/images";
import { randomUUID } from "node:crypto";
import type { Workspace } from "../shared/model";
import { outsideAskId, outsideQuestions, parseOutsideId, runOpen, type OutsideAnswer, type OutsideQuestion, type OutsideRun } from "../shared/outside-run";
import { progressAnswerText } from "../shared/progress-run.mjs";
import { deliveryOf, leftAt, type NewQueueItem, type QueueItem } from "../shared/queue";
import type { Resolution } from "./message-queue";
import { answeredBy, type Actor } from "../shared/actor";
import type { AnswerAction } from "./questions";

/**
 * Answers to an outside run's asks ("Progress Q1", docs/outside-runs.md#answers). The developer's Send queues the owner's
 * own message ("Q1 A", "Q1: words") through Follow-up's queue (a-message-is-saved-before-sent-and-arrives-once), to the
 * agent that asked; the owner closes the ask when that agent records it. Pure helpers here; the engine wires them.
 *
 * - Right before it goes, the queue re-reads the owner's file and its answers (`resolveOutside`): an answer given in the
 *   owner's own UI, or one the agent already recorded, drops the send ("Answered in Progress"), so one decision is never
 *   answered twice. With an answers file of a shape the reader doesn't know, only that check is off.
 * - Once delivered, the ask leaves Needs you. If the agent's next turn ends and the file still shows it open, it comes
 *   back once for that delivery (`comebacks`): "Your Progress Q1 answer was sent; Progress still shows it open".
 * - Remove hides it in Follow-up only (dismissPrint keys it by its askedAt, so a re-ask comes back) and sends nothing.
 */
export const ANSWERED_THERE_REASON = "Answered in Progress";

export const outsideItemId = (workspaceId: string, questionId: string, messageId: string) => `answer:${workspaceId}:${questionId}:${messageId}`;

/** The run as the tick read it, written onto the workspace; answers whose ask left the run are done and dropped. */
export function applyOutsideRun(w: Workspace, run: OutsideRun | null): void {
  if (run || w.outsideRun) w.outsideRun = run;
  if (!w.outsideAnswers?.length) return;
  const open = runOpen(run) ? new Set(run.asks.map(a => `${outsideAskId(run, a)}|${a.askedAt}`)) : new Set<string>();
  const kept = w.outsideAnswers.filter(a => open.has(`${a.questionId}|${a.askedAt}`));
  if (kept.length !== w.outsideAnswers.length) w.outsideAnswers = kept.length ? kept : undefined;
}

/** The open ask a question id names in this run, as its question record; null when the run doesn't show it open. */
export function outsideAsk(w: Workspace, run: OutsideRun | null | undefined, questionId: string): OutsideQuestion | null {
  return outsideQuestions({ ...w, outsideRun: run ?? null }).find(q => q.id === questionId) ?? null;
}

/**
 * Records the developer's answer to an outside ask and returns the queue item to send (null for a resend whose item
 * the queue already holds). Copy and Put in chat never come here (invariant 292). Throws a plain sentence on a refusal.
 * `images`: the pictures that go with it; on a resend, those of the recorded answer that are still kept.
 */
export function recordOutsideAnswer(w: Workspace, run: OutsideRun | null | undefined, questionId: string, choice: string, words: string | undefined, action: AnswerAction, actor: Actor, now: number, images: readonly ImageRef[] = []): NewQueueItem | null {
  const id = parseOutsideId(questionId);
  if (!id) throw new Error(`${questionId} isn't an outside question.`);
  const q = outsideAsk(w, run, questionId);
  if (!q) throw new Error(`${id.plugin} no longer shows ${id.ownId} open, so nothing was sent.`);
  if (q.outside.answeredThere) throw new Error(`${questionId} was answered in ${id.plugin}, so nothing was sent.`);
  // Agents act on others, not themselves: an agent never answers its own ask, nor one from its own workspace's main role.
  if (actor.kind === "agent" && (actor.agentId === q.askedBy || actor.agentId === w.mainAgentId)) throw new Error(`${questionId} is your own workspace's ask: the developer answers it.`);
  const prior = w.outsideAnswers?.find(a => a.questionId === questionId && a.askedAt === q.askedAt);
  const at = new Date(now).toISOString();
  if (action === "resend") {
    const d = prior?.answer.delivery;
    if (!prior || !d?.messageId || !(["queued", "retrying", "failed"].includes(d.state) || (d.state === "sent" && prior.comeback === d.messageId))) throw new Error(`${questionId} has nothing waiting to be resent.`);
    // Send again after "Progress still shows it open": a new delivery, which may come back once more.
    if (d.state !== "sent") return null;
    choice = prior.answer.choice; words = prior.answer.words;
    // Our line stands for the pictures, so it never goes without one (an-image-alone-is-enough).
    if (ourLine(words, prior.answer.images)) {
      if (!images.length) throw new Error(`The picture in your ${questionId} answer is no longer kept, so nothing was sent. Tell the agent in its chat.`);
      words = wordsOrImages(null, images.length, "answer");
    }
  } else if (prior) throw new Error(`${questionId} is already answered.`);
  const text = progressAnswerText({ id: id.ownId, options: q.options }, { choice, words });
  if (!text) throw new Error(q.options.length ? `Pick one of ${q.options.map(o => o.letter).join(", ")}, or write your own answer.` : `${questionId} needs your answer in words.`);
  const messageId = randomUUID();
  const record: OutsideAnswer = {
    questionId, askedAt: q.askedAt, comeback: null,
    answer: { choice: /^[A-Z]$/.test(choice) ? choice : "other", ...(words?.trim() ? { words: words.trim() } : {}), ...(images.length ? { images: [...images] } : {}), at, ...(actor.kind === "agent" ? { by: "agent" as const, agentId: actor.agentId, agentTitle: actor.title } : { by: "developer" as const }),
      delivery: { state: "sending", to: null, messageId, at, reason: null } },
  };
  w.outsideAnswers = [...(w.outsideAnswers ?? []).filter(a => !(a.questionId === questionId && a.askedAt === q.askedAt)), record];
  return { id: outsideItemId(w.id, questionId, messageId), kind: "answer", key: w.id, ref: { workspaceId: w.id, questionId, askedAt: q.askedAt }, messageId, text, by: answeredBy(record.answer), ...(images.length ? { images: [...images] } : {}), priority: "now", state: "queued", ...(action === "resend" ? { nextAt: at } : {}) };
}

/**
 * Where an outside answer goes, decided right before it goes (Channel.resolve). `fresh` is the run read now (null:
 * none; undefined: the reader is off, so the developer's Send still goes).
 */
export function resolveOutside(w: Workspace | undefined, item: QueueItem, fresh: OutsideRun | null | undefined): Resolution {
  if (!w) return { cancel: "The workspace is gone, so the answer wasn't sent." };
  if (w.archived) return { cancel: "The workspace was archived, so the answer wasn't sent." };
  if (!w.enable_tracking) return { cancel: "Follow-up stopped following this workspace, so the answer wasn't sent." };
  const record = w.outsideAnswers?.find(a => a.questionId === item.ref.questionId && a.askedAt === item.ref.askedAt);
  if (record && record.answer.delivery.messageId !== item.messageId) return { settled: "cancelled", reason: "The answer was replaced." };
  if (fresh !== undefined) {
    const q = outsideAsk(w, fresh, item.ref.questionId!);
    const asked = q ?? null;
    // The agent recorded an answer (typed in chat, or Progress's own sent one): the ask left the run.
    if (!asked || asked.askedAt !== item.ref.askedAt) return { settled: "cancelled", reason: ANSWERED_THERE_REASON };
    if (asked.outside.answeredThere) return { settled: "cancelled", reason: ANSWERED_THERE_REASON };
    return { target: { workspaceId: w.id, recipients: [...new Set([asked.askedBy, w.mainAgentId].filter((x): x is string => !!x))] } };
  }
  const asker = (w.outsideRun?.asks ?? []).find(a => `${w.outsideRun!.plugin} ${a.id}` === item.ref.questionId)?.askedBy;
  return { target: { workspaceId: w.id, recipients: [...new Set([asker, w.mainAgentId].filter((x): x is string => !!x))] } };
}

/** Writes the queue item's state onto its outside answer (Channel.project); false when nothing changes. */
export function projectOutside(w: Workspace, item: QueueItem, now: number): boolean {
  const a = w.outsideAnswers?.find(x => x.questionId === item.ref.questionId && x.askedAt === item.ref.askedAt);
  if (!a || a.answer.delivery.messageId !== item.messageId) return false;
  const state = deliveryOf(item);
  const d = a.answer.delivery;
  const to = item.to ?? item.envelope?.to ?? d.to;
  if (d.state === state && d.reason === item.reason && (d.nextAt ?? null) === item.nextAt && d.to === to) return false;
  a.answer.delivery = { ...d, state, to, reason: item.reason, nextAt: item.nextAt, at: d.state === state ? d.at : state === "sent" && leftAt(item) || new Date(now).toISOString() };
  return true;
}

/**
 * The comeback rule, at the end of `agentId`'s turn: a delivered answer whose ask the file still shows open, with no
 * answer given in the owner's UI, comes back once for that delivery. Only a turn that started once the answer had left
 * counts (a-turn-answers-only-what-it-had: one Paseo held until the running turn ended, or one the answer itself started); a turn the answer was
 * steered into is judged at the next turn's end. Returns whether anything came back.
 */
export function comebacks(w: Workspace, agentId: string, turnStartedAt: number | null): boolean {
  let changed = false;
  for (const a of w.outsideAnswers ?? []) {
    const d = a.answer.delivery;
    if (d.state !== "sent" || !d.messageId || a.comeback === d.messageId || (d.to && d.to !== agentId) || turnStartedAt === null || turnStartedAt <= Date.parse(d.at)) continue;
    const q = outsideAsk(w, w.outsideRun, a.questionId);
    if (!q || q.askedAt !== a.askedAt || q.outside.answeredThere) continue;
    a.comeback = d.messageId;
    changed = true;
  }
  return changed;
}
