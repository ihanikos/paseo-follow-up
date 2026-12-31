import type { Store } from "./store";
import type { State, Workspace } from "../shared/model";
import { automaticHold, holdOnTurnEnd, holdSuperseded, liftHold } from "../shared/status";
import { applyHistory, extractHistory } from "./discovery";
import { turnPrompt, type Message, type Sources } from "./inbox-classifier";
import { isTheirs } from "./sent-records";
import { messageSender, wordsIn, isHeard, partsOf } from "../shared/message-sender";
import { conversationGone } from "./agent-load";
import { answeredInChat, anyAnsweredInChat } from "../shared/questions";

/**
 * The writes an agent's turn makes, each to the one workspace the turn is about (a-send-never-clones-the-whole-state).
 * The workspaces are found on the frozen snapshot and written with Store.mutateWorkspace, so a turn copies one
 * workspace and the next save validates only it. 2026-11-13: these handlers copied the whole 2 MB state on every turn
 * start and end, and the start handler walked every workspace for a superseded hold.
 */
type TurnOutcome = { kind: "completed" } | { kind: "failed"; error: { message: string } } | { kind: "canceled"; reason: string };

const tracksAgent = (w: Workspace, agentId: string) => w.enable_tracking && (w.mainAgentId === agentId || !!w.contributorAgentIds?.includes(agentId));

/** The tracked workspace an agent works in (main or contributor), if any. */
export function agentTrackedWorkspace(state: State, agentId: string): Workspace | undefined {
  return state.workspaces.find(w => tracksAgent(w, agentId));
}

/**
 * A turn started: a newer main-agent turn lifts the stopped turn's automatic hold (holdSuperseded), a turn in an owned
 * workspace ends its Done, the main agent's turn reopens its archived workspace, and a turn in a dormant workspace
 * makes it active again. Returns the workspaces to nudge.
 */
export async function turnStarted(store: Store, agent: { id: string; workspaceId: string | null }, turnId: string | null): Promise<{ lifted: string[]; owned: string | null; woken: string | null; reopened: string | null }> {
  const saved = await store.snapshot();
  const turn = { agentId: agent.id, turnId };
  const owned = agentTrackedWorkspace(saved, agent.id);
  const waking = saved.workspaces.find(w => w.dormant && w.id === agent.workspaceId);
  // A main agent leads one workspace; its own is the only one whose hold its turn can supersede.
  const held = saved.workspaces.filter(w => w.enable_tracking && w.mainAgentId === agent.id && holdSuperseded(w, turn));
  const lifted: string[] = [];
  for (const w of held) await store.mutateWorkspace(w.id, current => { if (current.enable_tracking && holdSuperseded(current, turn)) { liftHold(current); lifted.push(current.id); } });
  if (owned && (owned.completion || owned.declaration)) await store.mutateWorkspace(owned.id, w => { w.completion = null; w.declaration = null; });
  // A turn runs only on an agent Paseo unarchived (a prompt unarchives it, and Paseo sends no event for that): the main
  // agent's turn reopens the workspace Follow-up read as archived (invariant 111, shared/reopen.ts).
  const reopened = owned?.archived && owned.mainAgentId === agent.id ? owned.id : null;
  if (reopened) await store.mutateWorkspace(reopened, w => { if (w.archived && w.mainAgentId === agent.id) { w.archived = false; w.updatedAt = new Date().toISOString(); } });
  if (waking) await store.mutateWorkspace(waking.id, w => { delete w.dormant; });
  return { lifted, owned: owned?.id ?? null, woken: waking?.id ?? null, reopened };
}

/**
 * A turn ended: record the history its tail shows, and a developer's Stop or a failed turn on the main agent holds (or
 * marks the conversation gone). `items` is the bounded tail read outside the state lock; null when it couldn't be read.
 * `newerTurn` is asked as the hold is written and once after: the turn that took this one's place can start in between,
 * and its own start then found no hold to lift (a-stopped-prompt-is-not-a-failed-turn).
 */
export async function turnEnded(store: Store, agentId: string, outcome: TurnOutcome, turnId: string | null, items: unknown[] | null, o: { interruption: { turnId: string | null; at: string; kind: string } | null; guarded: boolean; newerTurn?: () => boolean; compaction?: boolean; ourSend?: boolean; sources: Sources }): Promise<string | null> {
  const w = agentTrackedWorkspace(await store.snapshot(), agentId);
  if (!w) return null;
  if (items) await store.mutateWorkspace(w.id, current => {
    if (tracksAgent(current, agentId)) applyHistory(current, extractHistory(items, current.inventory?.historyComplete ?? false, current.inventory?.historyError ?? null), null);
  });
  if (items) await settlePicks(store, agentId, items, o.sources);
  const interruption = o.interruption;
  if ((outcome.kind === "canceled" || outcome.kind === "failed") && !o.guarded && interruption && w.mainAgentId === agentId) {
    const prompt = items ? turnPrompt(items).message?.text ?? null : null;
    await store.mutateWorkspace(w.id, current => {
      if (!tracksAgent(current, agentId) || current.mainAgentId !== agentId) return;
      // The provider lost the conversation: every later send fails the same way, so stop sending instead of holding.
      if (outcome.kind === "failed" && conversationGone(outcome.error.message)) { current.goneAgent = { agentId, at: interruption.at, reason: outcome.error.message }; current.completion = null; current.declaration = null; return; }
      holdOnTurnEnd(current, { agentId, turnId: interruption.turnId, at: interruption.at, outcome, prompt, newerTurn: !!o.newerTurn?.(), compaction: !!o.compaction, ourSend: !!o.ourSend });
    });
    if (interruption.turnId && o.newerTurn?.()) await store.mutateWorkspace(w.id, current => { if (current.interruption?.turnId === interruption.turnId && automaticHold(current)) liftHold(current); });
  }
  return w.id;
}

/**
 * Invariant 292: a message the developer sent that carries a question's pick (Put in chat or Copy, then sent, edited or
 * not) answers it, from the turn just read (`items`). No read of its own; the turn start does the same when the inbox reads.
 * Only from a message that is theirs (only-their-message-counts); who sent it is looked up only when one carries a pick.
 * Both readers of a turn's end call it, and the second one finds nothing left to settle.
 */
export async function settlePicks(store: Store, agentId: string, items: readonly unknown[], sources: Sources): Promise<void> {
  const w = agentTrackedWorkspace(await store.snapshot(), agentId);
  if (!w || !anyAnsweredInChat(w.questions, userTexts([...items]))) return;
  const theirs = await Promise.all(items.map(async i => userTexts([i]).length > 0 && await isTheirs(i as Message, agentId, sources)));
  const sent = userTexts(items.filter((_, n) => theirs[n]));
  if (anyAnsweredInChat(w.questions, sent)) await settleFromChat(store, w.id, agentId, sent);
}

/** Records the picks `texts` (the developer's messages to `agentId`) carry on the workspace's open questions (invariant 292). */
export async function settleFromChat(store: Store, workspaceId: string, agentId: string, texts: readonly string[]): Promise<void> {
  await store.mutateWorkspace(workspaceId, current => { if (tracksAgent(current, agentId)) answeredInChat(current.questions, agentId, texts, new Date().toISOString()); });
}

/** The developer's own words in every message of theirs in a timeline tail, an answer Follow-up sent for them included; never an agent's, nor a message they forwarded (invariant 1282). */
export function userTexts(items: unknown[]): string[] {
  const texts: string[] = [];
  for (const item of items) {
    const i = item as { type?: string; text?: unknown } | null;
    if (i && i.type === "user_message" && typeof i.text === "string") {
      // heard-words-allow-nothing: words that were only heard pick nothing, nor does a prompt that holds several messages.
      if (isHeard(i.text) || partsOf(i.text).length > 1) continue;
      const s = messageSender(i.text), words = s.kind === "developer" || s.kind === "overseer-forward" || s.kind === "follow-up" && s.what === "answer" ? wordsIn(i.text) : "";
      if (words) texts.push(words);
    }
  }
  return texts;
}
