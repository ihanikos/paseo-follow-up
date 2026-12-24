import { promptNeverChecked } from "./stopped-prompt";
import { checkedText } from "./ask-text";
import { clipText } from "./clip-text";
import { realPrError } from "./pr-error";
import { joinedAsks, joinedAskError, QUESTIONS_CONTEXT_ERROR, QUESTIONS_LINKS_ERROR } from "./one-ask";
import { CHECKS_NOT_STARTED, checksState } from "./pr-status";
import { prLink } from "./presentation";
import { z } from "zod";
import type { ListPr as Pr, ListWorkspace as Workspace } from "./list";
import { agentMergesKey } from "./pr-workflow";
import { reviewersAsk } from "./reviewers";
import { CLOSED_BY_FOLLOW_UP, closedByFollowUpLine, ANSWER_PREFIX, CONTINUE_LINES, NOT_AN_OPTION, OTHER_LABEL, answerLabel, answerTitle, answerWords, isArchivedAsk, isOther, quietSchema, repeatsTitle, runsNow, type Question, type Quiet } from "./questions";
import { imageRefSchema } from "./images";
import { numberOfKey, prRef, refsIn } from "./forge";
import { lazySchema } from "./lazy-schema";
import { checkedCommand, commandFromContext } from "./terminal-command";

/**
 * The brief: "what you need to do", appended as one card at the end of an agent's timeline when it needs
 * the developer. Everything here is pure: the precedence function picks the content from the sources that
 * exist (design section 5.2) and the lifecycle function moves a stored brief between states (design section 6).
 * It never invents an ask: with no stated or structured source, the card says so.
 */

export const BRIEF_KINDS = ["decision", "action", "review", "reviewers", "permission", "paused", "error", "done", "unknown"] as const;
export type BriefKind = typeof BRIEF_KINDS[number];
export const BRIEF_SOURCES = ["permission", "paused", "error", "agent", "followup", "extracted", "none"] as const;
export type BriefSource = typeof BRIEF_SOURCES[number];
export const BRIEF_STATES = ["open", "answered", "signed", "superseded"] as const;

export const briefOptionSchema = lazySchema(() => z.object({ letter: z.string(), label: z.string(), consequence: z.string().nullable().default(null) }));
export const briefDecisionSchema = lazySchema(() => z.object({
  /** The Follow-up question id (Q1...) when it was stored as one, else a local D1... */
  id: z.string(),
  question: z.string(),
  options: z.array(briefOptionSchema).default([]),
  recommend: z.string().nullable().default(null),
  /** A letter, or "other" (Something else) with the developer's own answer in `words`. */
  chosen: z.string().nullable().default(null),
  words: z.string().nullable().default(null),
}));
export const briefFactSchema = lazySchema(() => z.object({ icon: z.string(), label: z.string(), tone: z.enum(["ok", "warn", "bad", "muted"]).default("muted") }));
export const briefLinkSchema = lazySchema(() => z.object({ label: z.string(), url: z.string().nullable().default(null), path: z.string().nullable().default(null), pr: z.string().nullable().default(null), /** A shown card (show_card), drawn as its row. */ card: z.string().optional() }));
export const MOVES = ["merge", "open_pr", "sign_off_next", "retry", "copy_error", "open_subagent", "add_reviewers", "done"] as const;
export const briefMoveSchema = lazySchema(() => z.object({ kind: z.enum(MOVES), label: z.string(), prKey: z.string().nullable().default(null), url: z.string().nullable().default(null), agentId: z.string().nullable().default(null) }));

/** Provenance-only lines earlier versions saved: they said nothing the card didn't, so they read back as none. */
const SOURCE_ONLY = new Set(["Stated by the agent.", "Stated by the agent. PR, CI and review state from Follow-up.", "From the failed turn.",
  "From Follow-up's PR state.", "No brief stated by the agent; nothing is guessed."]);
/** A saved source line as the card shows it: provenance-only lines (and their leading "From ..." sentence) dropped. */
function sourceLineOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t || SOURCE_ONLY.has(t)) return null;
  for (const lead of ["From Follow-up's PR state. ", "From the permission request. ", "From the subagent's permission request. "]) if (t.startsWith(lead)) return t.slice(lead.length);
  return t.startsWith("From Session Guard. Its automatic switch") ? `Session Guard's automatic switch${t.slice("From Session Guard. Its automatic switch".length)}` : t;
}

/** Stored on the inbox entry (additive; the store's `version` stays 1) and appended as the timeline row's data. */
export const briefSchema = lazySchema(() => z.object({
  /** Timeline row id, "brief:<turnId>". Re-appending the same id replaces the row in place. */
  id: z.string(),
  turnId: z.string().nullable().default(null),
  source: z.enum(BRIEF_SOURCES),
  kind: z.enum(BRIEF_KINDS),
  /** <= 140 chars. The one-liner on the card, the inbox row and the composer tooltip. */
  ask: z.string(),
  state: z.enum(BRIEF_STATES).default("open"),
  /** Old, so it is asked about in Still needed? instead of Needs you (shared/outdated-closes.ts), with what is known about it. */
  quiet: quietSchema.optional(),
  /** Decisions stored as Follow-up questions (tracked workspaces only). */
  questionIds: z.array(z.string()).default([]),
  at: z.string(),
  /** When the agent's needs_you call behind this brief was made (`pr-linked-asks-expire`); absent on other briefs. */
  askedAt: z.string().optional(),
  /** The inbox entry's seq when this brief was made, so a stale click is refused. */
  seq: z.number().int().default(0),
  /** False for a brief shown without a flag (Don't flag finishes, a delegated agent, a muted turn). */
  flagged: z.boolean().default(true),
  /** One 40 px line: a permission (Paseo's prompt is right below) or the honest fallback. */
  slim: z.boolean().default(false),
  decisions: z.array(briefDecisionSchema).default([]),
  context: z.string().nullable().default(null),
  mono: z.string().nullable().default(null),
  /** An Action's one-line command the developer runs (`ask-to-run-shows-the-command`): Copy and Open in terminal. */
  command: z.string().nullable().default(null),
  /** Its command ran in the tab Open in terminal opened and failed (`a-typed-command-reports-its-end`). */
  ran: z.object({ code: z.number().nullable(), ms: z.number(), at: z.string(), signIn: z.boolean().optional() }).optional(),
  /** Its command runs now, from the card's Run (`run-on-the-card`). */
  running: z.object({ terminal: z.string(), at: z.string(), asks: z.boolean().optional() }).optional(),
  /** What the developer sends or pastes, whole (an-ask-carries-its-text): drawn with Copy. */
  text: z.string().nullable().optional(),
  facts: z.array(briefFactSchema).default([]),
  /** The PR whose state `facts` shows: one the brief references (its review's PR or a PR it links). Null: no PR facts. */
  factsPr: z.string().nullable().default(null),
  links: z.array(briefLinkSchema).default([]),
  moves: z.array(briefMoveSchema).default([]),
  /** What the agent stated with needs_you when a blocking state took the headline (section 5.2 rule 1). */
  also: z.object({ ask: z.string(), context: z.string().nullable().default(null) }).nullable().default(null),
  /**
   * What the card can't say itself: where to act, or why Follow-up couldn't act (`a-source-line-says-something`).
   * Null when it would only name where the card came from; then there is no (i) and no footer. Lines saved before
   * 2.6 that only named a source read back as null (`sourceLineOf`).
   */
  sourceLine: z.preprocess(v => sourceLineOf(v), z.string().nullable()),
  /** Collapsed states: "You picked A - Per-tenant buckets", "You replied", "Signed off", "The agent kept going". */
  outcome: z.string().nullable().default(null),
  outcomeAt: z.string().nullable().default(null),
  /** Who answered the card (shared/actor.ts ledgerBy): "developer", or "agent:<id>" for an agent's brief_action. */
  answeredBy: z.string().optional(),
  /** The answering agent's title, for "Release captain's answer" on the collapsed card. */
  answeredByTitle: z.string().nullable().optional(),
  /** The images the answer was sent with (server/image-store.ts `keep`): the answered card shows them. */
  answerImages: z.array(imageRefSchema).optional(),
  /** For the card's PR moves: the tracked workspace, when there is one. */
  workspaceId: z.string().nullable().default(null),
  /**
   * The answer's id: the client makes one per Send and reuses it on Retry, so a retried or double-clicked answer is
   * recognised and never sent twice. Absent on briefs answered before 1.4.0-beta.65.
   */
  answerId: z.string().nullable().optional(),
  /**
   * Getting the answer to the agent, after the card already recorded it (server/inbox.ts AnswerOutbox): "sending"
   * until Paseo confirms, "failed" with the reason once every retry failed. Absent once delivered, and on old briefs.
   */
  /** The answer's delivery while the message queue has it (shared/queue.ts deliveryOf); null once sent. */
  delivery: z.object({ state: z.enum(["queued", "sending", "retrying", "failed", "cancelled"]), error: z.string().nullable().default(null), nextAt: z.string().optional() }).nullable().optional(),
  /** The turn failed because the conversation is full (a-full-conversation-is-compacted-never-retried): Retry compacts it. `tried`: that failed too. */
  full: z.object({ canCompact: z.boolean(), tried: z.boolean().optional() }).optional(),
  /** The card's items as this ask closed (shared/card-items.ts): its card stays while one is open, and none that came later joins it. */
  beside: z.array(z.string()).optional(),
}));
export type Brief = z.infer<typeof briefSchema>;
/**
 * A brief with every list it draws from, whatever shape it arrived in (one-row-never-blanks-the-view, invariant 266).
 * A brief that reaches a card without going through briefSchema (a reply the host didn't parse, a record from an older
 * version) can lack `decisions`, `facts`, `links`, `moves` or `questionIds`, or a decision its `options`; 2026-12-05,
 * an answered decision brief with no facts or links threw "Cannot read property 'length' of undefined" on a phone.
 * The card and shownBrief read briefs through this, so a missing list reads as empty.
 */
export function wholeBrief<B extends Brief>(b: B): B {
  const x = b as Partial<Brief> & B;
  return { ...x, decisions: (x.decisions ?? []).map(d => ({ ...d, options: d.options ?? [] })), facts: x.facts ?? [], links: x.links ?? [], moves: x.moves ?? [], questionIds: x.questionIds ?? [] };
}
export type BriefDecision = z.infer<typeof briefDecisionSchema>;
export type BriefFact = z.infer<typeof briefFactSchema>;
export type BriefMove = z.infer<typeof briefMoveSchema>;
export const BRIEF_KIND = "brief";
export const BRIEF_VERSION = 1;

// ---------- needs_you ----------

export const NEEDS_YOU_KINDS = ["decision", "action", "review", "done"] as const;
export type NeedsYouCall = {
  ask: string; kind: typeof NEEDS_YOU_KINDS[number];
  decisions?: { question: string; options?: { label: string; consequence?: string; approves?: string[] }[]; recommend?: number }[];
  /** Open questions (Q18) this ask is about, instead of restating them as decisions. */
  questions?: string[];
  /** Open questions this ask takes the place of (asks-say-what-they-replace): they close when it is made. */
  replaces?: string[];
  context?: string;
  links?: { label: string; url?: string; path?: string; pr?: string; card?: string }[];
  /** kind action only: the one line the developer runs (shared/terminal-command.ts). */
  command?: string;
  /** What the developer sends or pastes, whole. */
  text?: string;
};
/** What the bridge records after a valid call; the turn end reads the newest one for the turn. */
export type NeedsYouRecord = { at: number; turnId: string | null; call: NeedsYouCall; questionIds?: string[];
  /** The questions this call created (the rest it pointed at or matched). Only these are replaced by a later call in the same turn. */
  createdIds?: string[] };


/**
 * Validates a needs_you call the way ask_question is validated (section 7.1). Throws with a message the agent can act on.
 * `resolvePr` maps a PR reference to a registered PR key, or throws.
 */
/** The longest ask a Needs-you item shows: one line. */
export const ASK_MAX = 120;
/**
 * needs-you-done-ask-is-cut: a kind=done ask asks nothing of the developer, so one over ASK_MAX is cut at a word and
 * marked with "...", never refused. Agents wrote "Nothing needed. <a summary>" at 140-160 characters, and the schema's
 * refusal (with its whole input schema) cost a retry of about 6k weighted tokens a session.
 */
export function cutAsk(ask: string): string {
  if (ask.length <= ASK_MAX) return ask;
  const head = ask.slice(0, ASK_MAX - 1);
  const space = head.lastIndexOf(" ");
  return `${(space > ASK_MAX / 2 ? head.slice(0, space) : head).replace(/[\s,.;:\u2013-]+$/, "")}…`;
}

export function validateNeedsYou(input: NeedsYouCall, resolvePr: (ref: string) => string): NeedsYouCall {
  const said = input.ask?.trim() ?? "";
  if (!said) throw new Error("ask is required: one line with what the developer does next.");
  if (!NEEDS_YOU_KINDS.includes(input.kind)) throw new Error(`kind must be one of ${NEEDS_YOU_KINDS.join(", ")}.`);
  // The schema takes up to 1000 so a long ask never comes back with the schema; only a done ask is cut (cutAsk).
  if (said.length > ASK_MAX && input.kind !== "done") throw new Error(`Keep ask to one line of at most ${ASK_MAX} characters.`);
  const ask = input.kind === "done" ? cutAsk(said) : said;
  // one-needs-you-item-per-ask: one ask per call; every other thing the developer must do is its own item.
  const asks = joinedAsks(ask, input.kind);
  if (asks.length > 1) throw new Error(joinedAskError(asks));
  const decisions = input.decisions ?? [];
  if (decisions.length && input.kind !== "decision") throw new Error("decisions are only for kind \"decision\".");
  const questions = input.questions ?? [];
  // one-request-one-item: an action points at its blocked task's Done card the same way (needsYouQuestions checks the card is one).
  if (questions.length && input.kind !== "decision" && input.kind !== "action") throw new Error("questions are only for kind \"decision\" (open questions) or \"action\" (a blocked task's Done card).");
  for (const id of questions) if (!/^Q\d+$/.test(id)) throw new Error(`questions lists open question ids like "Q18", not ${JSON.stringify(id)}.`);
  if (decisions.length + new Set(questions).size > 3) throw new Error("Give at most 3 decisions and questions together; anything bigger belongs in the chat.");
  for (const [i, d] of decisions.entries()) {
    if (!d.question?.trim() || d.question.length > 200) throw new Error(`decisions[${i}].question needs 1–200 characters.`);
    const options = d.options ?? [];
    if (options.length && (options.length < 2 || options.length > 5)) throw new Error(`decisions[${i}] needs 2–5 options, or none for a free answer.`);
    for (const [j, o] of options.entries()) {
      if (!o.label?.trim() || o.label.length > 60) throw new Error(`decisions[${i}].options[${j}].label needs 1–60 characters.`);
      if ((o.consequence?.length ?? 0) > 160) throw new Error(`decisions[${i}].options[${j}].consequence is over 160 characters.`);
    }
    if (options.length && d.recommend === undefined) throw new Error(`Recommend one option in decisions[${i}] with recommend=<index>.`);
    if (options.length && (!Number.isInteger(d.recommend) || d.recommend! < 0 || d.recommend! >= options.length)) throw new Error(`decisions[${i}].recommend must be an index from 0 to ${options.length - 1}.`);
    if (!options.length && d.recommend !== undefined) throw new Error(`decisions[${i}] has no options to recommend.`);
  }
  if (input.replaces?.length && input.kind === "done") throw new Error("replaces is for a new ask that takes another's place, and a done turn asks nothing. Close a question that no longer matters with withdraw_question, and one they answered with record_answer.");
  if (questions.length && input.context?.trim()) throw new Error(QUESTIONS_CONTEXT_ERROR);
  // ask-links-reach-the-card: with only questions, a url or path link would be on no card.
  if (questions.length && !(input.decisions ?? []).length && (input.links ?? []).some(l => l.url || l.path || l.card)) throw new Error(QUESTIONS_LINKS_ERROR);
  // ask-to-run-shows-the-command: one line, refused otherwise; an older ```sh block in context still becomes one.
  if (input.command !== undefined && input.kind !== "action") throw new Error("command is only for kind \"action\": a command the developer runs.");
  let command = input.command !== undefined ? checkedCommand(input.command) : undefined;
  let context = input.context;
  if (command === undefined && input.kind === "action") { const found = commandFromContext(context); if (found) { command = found.command; context = found.context ?? undefined; } }
  // an-ask-carries-its-text: on a question's own card, never on a call that only points at one.
  const text = checkedText(input.text);
  if (text && input.kind === "done") throw new Error("text is for an ask: something the developer sends or pastes. A done turn asks nothing.");
  // One text, one card: on two it would show, and go to Telegram or Slack, twice.
  if (text && decisions.length > 1) throw new Error("text goes with one decision, and this call has " + decisions.length + ". Ask the one it belongs to with ask_question and text, then point at it here: questions=[\"Q…\"], with the others in decisions.");
  if (text && questions.length && !decisions.length) throw new Error("questions show each question's own card, so this call's text would show nowhere. Put it on the question: ask_question with text and replaces=[\"Q…\"], or update_obligation with text for a task's card.");
  if ((input.context?.length ?? 0) > 400) throw new Error("Keep context to 400 characters: only what's needed to decide or act. A text they send or paste goes in text.");
  const links = input.links ?? [];
  if (links.length > 4) throw new Error("Give at most 4 links.");
  const checked = links.map((l, i) => {
    if (!l.label?.trim()) throw new Error(`links[${i}].label is required.`);
    const given = [l.url, l.path, l.pr, l.card].filter(v => v !== undefined).length;
    if (given !== 1) throw new Error(`links[${i}] needs exactly one of url, path, pr or card.`);
    if (l.url !== undefined && !/^https?:\/\//i.test(l.url)) throw new Error(`links[${i}].url must be an http(s) link.`);
    return l.pr !== undefined ? { ...l, pr: resolvePr(l.pr) } : l;
  });
  return { ask, kind: input.kind, ...(decisions.length ? { decisions } : {}), ...(questions.length ? { questions: [...new Set(questions)] } : {}), ...(input.replaces?.length ? { replaces: [...new Set(input.replaces)] } : {}), ...(context?.trim() ? { context: context.trim() } : {}), ...(input.links ? { links: checked } : {}), ...(command ? { command } : {}), ...(text ? { text } : {}) };
}

// ---------- sources and precedence (section 5) ----------

export type PrState = { key: string; number: number; url: string | null; title: string; facts: BriefFact[]; mergeable: boolean;
  /** Set when Follow-up just saw CI go red or review threads arrive (an S5 headline). */
  event: string | null };
export type BriefSources = {
  permission?: { title: string; subagent: { id: string; title: string | null } | null } | null;
  /** Only Session Guard's `attention` phase: a self-resuming pause isn't a flag. */
  paused?: { note: string | null; resetsAt: string | null } | null;
  /** `full`: the conversation is full; `again`: the developer's Retry just failed with the same error. */
  error?: { message: string; full?: { canCompact: boolean; tried?: boolean }; again?: boolean } | null;
  agent?: NeedsYouCall | null;
  /** When that call was made (NeedsYouRecord.at). */
  askedAt?: string;
  /** The agent's newest open PR: a review brief that links no PR is about it, and S5 events are about it. */
  pr?: PrState | null;
  /** Every readable open PR in the agent's workspace, so a brief that links one shows that PR's own state. */
  prs?: PrState[] | null;
  /** A PR with nobody asked to review it. `names` are the developer's saved reviewers for `repo` (may be empty). */
  reviewers?: { prKey: string; repo?: string; number: number; url: string | null; names: string[] } | null;
  /** S6 extraction is out of scope (Phase 2); kept so the precedence reads like the design. */
  extracted?: null;
};
export type BriefContent = Pick<Brief, "source" | "kind" | "ask" | "askedAt" | "slim" | "decisions" | "context" | "mono" | "command" | "text" | "facts" | "factsPr" | "links" | "moves" | "also" | "sourceLine">;

const line = (text: string, max = 140) => { const t = text.replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const letter = (i: number) => String.fromCharCode(65 + i);
const move = (kind: BriefMove["kind"], label: string, extra: Partial<BriefMove> = {}): BriefMove => ({ kind, label, prKey: null, url: null, agentId: null, ...extra });
/** A turn that ended without saying what it needs: the chat's card, right under the agent's reply. Plain words, no term of Follow-up's own. */
export const FALLBACK_ASK = "It didn't say what it needs from you. Its last message is right above.";
/** The same turn's one-line reason where its own last line isn't known (an update row, the inbox's reason line). */
export const NO_ASK_LINE = "See its last message";
/** The finish detail Follow-up writes for a turn that ended while it was offline: its own note, never the agent's words. */
export const OFFLINE_FINISH = "Finished while Follow-up was offline";

function fromAgent(call: NeedsYouCall): Pick<BriefContent, "kind" | "ask" | "decisions" | "context" | "links" | "command" | "text"> {
  return {
    kind: call.kind, ask: line(call.ask), context: call.context ?? null, command: call.kind === "action" ? call.command ?? null : null, ...(call.text ? { text: call.text } : {}),
    decisions: (call.decisions ?? []).map((d, i) => ({ id: `D${i + 1}`, question: d.question, options: (d.options ?? []).map((o, j) => ({ letter: letter(j), label: o.label, consequence: o.consequence ?? null })), recommend: d.recommend !== undefined && d.options?.length ? letter(d.recommend) : null, chosen: null, words: null })),
    links: (call.links ?? []).map(l => ({ label: l.label, url: l.url ?? null, path: l.path ?? null, pr: l.pr ?? null, ...(l.card ? { card: l.card } : {}) })),
  };
}

/**
 * The PR a brief is about, or null. A brief that links PRs is about the first one Follow-up can read (never the lead PR
 * instead); a review that links none is about the agent's own PR. Anything else is about no PR: an Action to rotate a
 * key shows no CI state just because a PR is in flight (`brief-pr-facts-referenced`).
 */
function subjectPr(s: BriefSources, kind: BriefContent["kind"], links: { pr: string | null }[]): PrState | null {
  const linked = links.flatMap(l => l.pr ? [l.pr] : []);
  if (linked.length) {
    const known = [...(s.prs ?? []), ...(s.pr ? [s.pr] : [])];
    for (const key of linked) { const p = known.find(p => p.key === key); if (p) return p; }
    return null;
  }
  return kind === "review" ? s.pr ?? null : null;
}

/**
 * Whether an agent's open Review or Action ask is moot (`pr-linked-asks-expire`): it links PRs, every one has merged
 * or closed (`ended`, shared/inbox.ts endedPrs), and at least one did so, by GitHub's time, after the agent asked. An
 * ask about PRs that had already ended stays. Decisions and asks with questions settle through their own lifecycle.
 */
export function askExpired(brief: Pick<Brief, "state" | "source" | "kind" | "questionIds" | "links" | "at" | "askedAt"> & { ask?: string }, ended: ReadonlyMap<string, number>,
  /** The asking workspace's PRs by number: an ask that links none but names them in its words ("Merge PR #12") counts them (finish flow, 2026-12-21). */
  refs?: ReadonlyMap<number, string>): boolean {
  if (brief.state !== "open" || brief.source !== "agent" || (brief.kind !== "review" && brief.kind !== "action") || brief.questionIds.length) return false;
  const prs = brief.links.flatMap(l => l.pr ? [l.pr] : []);
  if (!prs.length && refs && brief.ask) {
    const named = [...new Set(refsIn(brief.ask).map(r => Number(r.number)))];
    // Every number must be one of the workspace's PRs: a ref Follow-up can't place keeps the ask.
    if (named.length && named.every(n => refs.has(n))) prs.push(...named.map(n => refs.get(n)!));
  }
  const asked = Date.parse(brief.askedAt ?? brief.at);
  return prs.length > 0 && prs.every(key => ended.has(key)) && prs.some(key => ended.get(key)! > asked);
}

/**
 * section 5.2: blocking states win the headline (permission > paused > error) and keep the agent's statement below a divider;
 * otherwise the agent's needs_you, with the facts of the PR it references (subjectPr); a PR event headlines on its own
 * when nothing else exists; otherwise the honest fallback. Never invents an ask.
 */
/** A full conversation's card whose advice is to start a new agent: Follow-up has no button for that, so none leads. */
export const adviceOnly = (b: Pick<Brief, "full" | "moves">): boolean => !!b.full && b.moves[0]?.kind === "copy_error";

export function pickBrief(s: BriefSources): BriefContent & Pick<Brief, "full"> {
  const base = { decisions: [], context: null, mono: null, command: null, facts: [], factsPr: null, links: [], moves: [], also: null } satisfies Partial<BriefContent>;
  const also = s.agent ? { ask: line(s.agent.ask), context: s.agent.context ?? null } : null;
  if (s.permission) {
    const sub = s.permission.subagent;
    return { ...base, also, source: "permission", kind: "permission", slim: true,
      ask: line(sub ? `${sub.title ? `Subagent ${sub.title}` : "A subagent"} asks: ${s.permission.title}` : `Accept or deny: ${s.permission.title}`),
      sourceLine: sub ? "Answer it in the subagent's view." : "Answer it in Paseo's prompt just below.",
      moves: sub ? [move("open_subagent", "Open subagent", { agentId: sub.id })] : [] };
  }
  if (s.paused) {
    return { ...base, also, source: "paused", kind: "paused", slim: false, ask: "Hit the usage limit. Pick an account to continue on.",
      context: s.paused.note ? line(s.paused.note, 400) : null, facts: s.paused.resetsAt ? [{ icon: "Gauge", label: `At its limit until ${s.paused.resetsAt}`, tone: "warn" }] : [],
      sourceLine: "Session Guard's automatic switch found no account it was allowed to use." };
  }
  if (s.error?.full) {
    // a-full-conversation-is-compacted-never-retried: the same prompt fails the same way, so Retry isn't on this card.
    const { canCompact, tried } = s.error.full; const mono = line(s.error.message, 400);
    const compact = (label: string) => move("retry", label);
    return { ...base, also, source: "error", kind: "error", slim: false, mono, full: s.error.full, sourceLine: null,
      ask: tried ? "The conversation is full, and compacting it failed." : "The conversation is full, so the agent can't read new messages.",
      context: canCompact && !tried ? "Compacting shortens it to a summary. Messages the agent couldn't read are then sent again." : `${tried ? "" : "This agent can't compact its conversation. "}Start a new agent in this workspace and ask it to carry on from this chat.`,
      moves: !canCompact ? [move("copy_error", "Copy error")] : tried ? [move("copy_error", "Copy error"), compact("Compact again")] : [compact("Compact and continue"), move("copy_error", "Copy error")] };
  }
  if (s.error?.again) {
    const message = line(s.error.message.trim() || "Turn failed", 400);
    return { ...base, also, source: "error", kind: "error", slim: false, ask: line(`Failed again after Retry: ${message}`), mono: message,
      context: "The same error came back, so another retry is unlikely to help.", moves: [move("copy_error", "Copy error"), move("retry", "Retry anyway")], sourceLine: null };
  }
  if (s.error) {
    const message = s.error.message.trim() || "Turn failed";
    // No PR facts: a failed turn is about the turn. CI state beside an API error reads as its cause, even when the
    // agent has one PR in flight; the agent's own statement (`also`) still names what it was doing.
    return { ...base, also, source: "error", kind: "error", slim: false, ask: line(`The turn failed: ${message}`), mono: line(message, 400),
      moves: [move("retry", "Retry the turn"), move("copy_error", "Copy error")], sourceLine: null };
  }
  if (s.agent) {
    const openPr = (pr: { key: string; url?: string | null } | null) => pr?.url ? [move("open_pr", "Open PR", { url: pr.url, prKey: pr.key })] : [];
    const a = fromAgent(s.agent);
    // F7: "Nothing needed" doesn't flag, so it has nothing to sign off, and shows no PR state.
    const pr = a.kind === "done" ? null : subjectPr(s, a.kind, a.links);
    const facts = (pr?.facts ?? []).slice(0, 3);
    const moves: BriefMove[] = a.kind === "done" ? []
      : a.kind === "review" && pr ? [...(pr.mergeable ? [move("merge", `Squash & merge ${prRef(pr.key)}`, { prKey: pr.key })] : []), ...(pr.url ? [move("open_pr", "Open PR", { url: pr.url, prKey: pr.key })] : [])]
      // An Action is something the developer does elsewhere; Done tells the agent in one tap ("Done: <ask>").
      : a.kind === "action" ? [move("done", "Done"), ...openPr(pr)]
      // A decision or question about a PR still opens it in one click (a-row-that-names-a-pr-opens-it-in-one-click).
      : openPr(pr);
    return { ...base, ...a, source: "agent", slim: false, facts, factsPr: facts.length ? pr!.key : null, moves,
      ...(s.askedAt ? { askedAt: s.askedAt } : {}), sourceLine: null };
  }
  if (s.reviewers) {
    const r = s.reviewers;
    const named = r.names.length ? r.names.join(" and ") : null;
    return { ...base, source: "followup", kind: "reviewers", slim: false,
      ask: line(reviewersAsk(prRef(r.prKey), r.names, `${prRef(r.prKey)} has no reviewers yet`)),
      ...(() => { const facts = (s.pr?.key === r.prKey ? s.pr.facts : []).slice(0, 3); return { facts, factsPr: facts.length ? r.prKey : null }; })(),
      // With nobody set, Add reviewers opens the picker; it never asks anyone without a click.
      moves: [move("add_reviewers", "Add reviewers", { prKey: r.prKey }), ...(r.url ? [move("open_pr", "Open PR", { url: r.url, prKey: r.prKey })] : [])],
      sourceLine: named ? "Open review threads go to the agent; reviewers are yours." : `No reviewers set for ${r.repo ?? "this repository"}; Add reviewers lets you pick.` };
  }
  if (s.pr?.event) {
    const pr = s.pr;
    const facts = pr.facts.slice(0, 3);
    return { ...base, source: "followup", kind: "review", slim: false, ask: line(pr.event!), facts, factsPr: facts.length ? pr.key : null,
      moves: pr.url ? [move("open_pr", "Open PR", { url: pr.url, prKey: pr.key })] : [], sourceLine: null };
  }
  return { ...base, source: "none", kind: "unknown", slim: true, ask: FALLBACK_ASK, sourceLine: null };
}

/** How each flagged brief's content was sourced, for the adoption share (R2). */
export type BriefOrigin = "tool" | "structured" | "extraction" | "fallback";
export function briefOrigin(source: BriefSource): BriefOrigin {
  if (source === "agent") return "tool";
  if (source === "extracted") return "extraction";
  if (source === "none") return "fallback";
  return "structured";
}

/** The inbox row's reason line for an open brief: "Decision - Pick how...". The fallback reads NO_ASK_LINE. */
export function briefLine(b: Pick<Brief, "source" | "ask" | "state">): string | null {
  if (b.state !== "open") return null;
  return b.source === "none" ? NO_ASK_LINE : b.ask;
}

/**
 * R1: on a phone, or a window too short for the whole card, the card must still show the header, the ask, the options
 * and its move above the composer. Consequences then sit behind a tap on each option, and context and facts behind Details.
 * The estimate is deliberately simple (rows x typical heights) so the layout doesn't jump while it renders.
 */
export function isTight(b: Pick<Brief, "decisions" | "context" | "facts" | "mono" | "moves">, compact: boolean, windowHeight: number): boolean {
  if (compact) return true;
  const options = b.decisions.reduce((n, d) => n + d.options.length, 0);
  const estimate = 150 + b.decisions.length * 52 + options * 66 + (b.context ? 60 : 0) + (b.facts.length ? 36 : 0) + (b.mono ? 44 : 0) + (b.moves.length ? 44 : 0);
  // About 340 px of the window belong to the header, the composer and its controls.
  return estimate > windowHeight - 340;
}

/**
 * R1, second step: with consequences already behind a tap, context and facts still show inline when the card fits.
 * "Details" only appears when they would push the options or the move under the composer.
 */
export function extrasFit(b: Pick<Brief, "decisions" | "context" | "facts" | "mono" | "moves">, windowHeight: number): boolean {
  const options = b.decisions.reduce((n, d) => n + d.options.length, 0);
  const contextLines = b.context ? Math.min(4, Math.ceil(b.context.length / 45)) : 0;
  const estimate = 150 + b.decisions.length * 52 + options * 50 + contextLines * 19 + (b.facts.length ? 36 : 0) + (b.mono ? 64 : 0) + (b.moves.length ? 56 : 0);
  return estimate <= windowHeight - 340;
}

/** One muted line for a collapsed brief: what was asked and what happened to it. */
/** Why a card stopped being open without the developer answering it: Follow-up's words, shown as the card's line. */
export const RESOLVED = {
  replaced: "Replaced by a newer card",
  movedOn: "No longer needed · the agent moved on",
  withdrawn: "The agent withdrew this question",
  takenBack: "The agent took this back",
  dismissed: "You dismissed this question",
  archived: "The workspace was archived",
  factEnded: "No longer needed · the PR moved on",
  reviewersRequested: "Reviewers requested",
} as const;
/** A card whose ask Follow-up closed on a fact; only such a card takes its Undo. */
export const closedByFollowUp = (b: Pick<Brief, "id" | "state" | "outcome"> | null | undefined, briefId: string): boolean => b?.id === briefId && b.state === "superseded" && !!b.outcome?.startsWith(CLOSED_BY_FOLLOW_UP);
/** Allowed or denied in Paseo's own prompt, which doesn't say which: never "the agent kept going". */
const PERMISSION_ANSWERED = "Permission answered";
const OWN_OUTCOMES: readonly string[] = Object.values(RESOLVED);

/**
 * The agent's ask as a resolved card's line. An agent sometimes writes the card's status into its ask ("Still open:
 * Q35, which plugin..."); once the card is resolved that contradicts it, so the status framing goes.
 */
export function pastAsk(ask: string): string {
  // Only a status word followed by punctuation or a question id: "Open the PR when CI is green" is an ask, not a status.
  const t = ask.replace(/^\s*(still open|open|pending|waiting on|needs you|blocked)(\s*[:,\u00b7-]\s*|\s+(?=Q\d+\b))(Q\d+\s*[:,\u00b7-]?\s*)?/i, "").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : ask;
}

/**
 * A resolved card's outcome as the developer reads it. The stored word stays (a developer's Dismiss is recorded as
 * "Dismissed", which agents and older records read); the screen says "Removed", the same word as the x's Remove and its
 * toast (armed-dismiss-shows-remove-and-keep).
 */
export const outcomeLabel = (outcome: string | null): string | null => outcome === "Dismissed" ? "Removed" : outcome;

/** A failed-turn card saved over a prompt that was stopped before it was checked: no turn failed, so nothing draws it (a-stopped-prompt-is-not-a-failed-turn). */
export const reportsStoppedPrompt = (b: Pick<Brief, "source" | "ask"> & { mono?: string | null }): boolean => b.source === "error" && (promptNeverChecked(b.mono) || promptNeverChecked(b.ask));

export function collapsedLine(b: Pick<Brief, "state" | "source" | "outcome" | "ask">): string {
  if (b.state === "superseded" && b.outcome && (OWN_OUTCOMES.includes(b.outcome) || b.outcome.startsWith(`${RESOLVED.takenBack} \u00b7 `))) return outcomeLabel(b.outcome)!;
  if (b.outcome === PERMISSION_ANSWERED) return `${PERMISSION_ANSWERED} · ${pastAsk(b.ask).replace(/^Accept or deny: /, "")}`;
  if (b.state === "superseded") return b.source === "none" ? "No ask was stated · the agent kept going" : `Earlier ask, the agent kept going: ${pastAsk(b.ask)}`;
  return `${outcomeLabel(b.outcome)} · ${pastAsk(b.ask)}`;
}

// ---------- PR facts (S5) ----------

/** Facts for the agent's newest open PR in a tracked workspace. No PR, no facts. */
export function prState(w: Pick<Workspace, "prs" | "mainAgentId"> | null | undefined, agentId: string, event: string | null = null): PrState | null {
  if (!w) return null;
  const owned = w.prs.filter(p => (p.registeredAgentId ?? w.mainAgentId) === agentId && p.snapshot?.complete && !realPrError(p.error));
  // An event that names its PR ("Merge conflict to fix on #7307", "!49" on GitLab) shows that PR's facts, never the newest one's.
  const n = refsIn(event)[0]?.number;
  const named = n ? w.prs.find(p => p.number === Number(n) && p.snapshot?.complete && !realPrError(p.error) && p.snapshot.state === "OPEN") : undefined;
  const pr: Pr | undefined = named ?? owned.filter(p => p.snapshot!.state === "OPEN").at(-1);
  return pr ? prFactsOf(pr, event) : null;
}

/** Every readable open PR in the workspace with its own facts, for briefs that link one (`BriefSources.prs`). */
export function prStates(w: Pick<Workspace, "prs"> | null | undefined): PrState[] {
  return (w?.prs ?? []).filter(p => p.snapshot?.complete && !realPrError(p.error) && p.snapshot.state === "OPEN").map(p => prFactsOf(p, null));
}

function prFactsOf(pr: Pr, event: string | null): PrState {
  const s = pr.snapshot!;
  const facts: BriefFact[] = [];
  if (s.failedChecks?.length) facts.push({ icon: "CircleX", label: `Checks failed · ${s.failedChecks.slice(0, 2).join(", ")}`, tone: "bad" });
  else if (checksState(s) === "running") facts.push({ icon: "Clock", label: "Checks running", tone: "muted" });
  else if (s.checksPending) facts.push({ icon: "Clock", label: CHECKS_NOT_STARTED, tone: "muted" });
  else facts.push({ icon: "CircleCheck", label: "Required checks pass", tone: "ok" });
  const approved = s.reviewDecision === "APPROVED";
  facts.push(s.conflict ? { icon: "TriangleAlert", label: "Conflicts with its base", tone: "warn" }
    : s.threads?.length ? { icon: "MessageSquare", label: `${s.threads?.length} open thread${s.threads?.length === 1 ? "" : "s"}`, tone: "warn" }
    : { icon: approved ? "UserCheck" : "User", label: approved ? "Approved · no conflicts" : "Review required", tone: approved ? "ok" : "muted" });
  if (s.draft) facts.push({ icon: "FilePen", label: "Draft", tone: "muted" });
  // The chips lead with what is wrong (a failed check, a conflict, open threads): why the card is there.
  const rank = (f: BriefFact) => f.tone === "bad" ? 0 : f.tone === "warn" ? 1 : 2;
  facts.sort((a, b) => rank(a) - rank(b));
  const mergeable = !s.draft && !s.conflict && !s.failedChecks?.length && !s.checksPending && approved && !s.threads?.length;
  return { key: pr.key, number: pr.number, url: prLink(pr).url, title: s.title, facts, mergeable, event };
}

// ---------- lifecycle (section 6) ----------

export type BriefEvent =
  | { type: "create"; id: string; turnId: string | null; content: BriefContent; flagged: boolean; seq: number; questionIds?: string[]; workspaceId?: string | null }
  | { type: "turn_start" }
  | { type: "message"; text: string | null }
  /** The developer's Retry on a failed turn's card. */
  | { type: "retry"; outcome?: string }
  /** Invariant 280: the card's Reply sent, or the agent's record_answer saying the developer's chat message answered it. */
  | { type: "reply" }
  | { type: "option"; decisionId: string; choice: string; words?: string }
  /** Several decisions answered together (1.4.0): every pick at once; the rest were skipped on purpose. */
  | { type: "options"; picks: { decisionId: string; choice: string; words?: string }[] }
  /** `dismissed`: the developer's Dismiss (a sign-off that sends nothing and remembers the ask): the card reads Dismissed. */
  | { type: "sign_off"; dismissed?: boolean }
  /** The developer did an Action brief's ask and said so with Done; the server already sent "Done: <ask>". */
  | { type: "done" }
  | { type: "undo" }
  | { type: "permission_resolved" }
  /** A PR's new state: lands only on the open brief whose facts are about that PR. */
  | { type: "facts"; prKey: string; facts: BriefFact[] }
  /** Every question the brief points at is settled, by any path (briefQuestionsEvent): an answer, or null if withdrawn. */
  | { type: "questions"; answers: Record<string, { choice: string; words: string | null } | null>; /** Every unanswered one was dismissed by the developer. */ dismissed?: boolean; /** Every one closed with its workspace. */ archived?: boolean }
  /** The PR facts a Follow-up card reported no longer hold (shared/inbox.ts FACT_REASONS): its card of these kinds closes. */
  | { type: "fact_ended"; kinds: BriefKind[]; /** PRs a review request went out for: an Add reviewers card on one ends "Reviewers requested". */ requested?: string[] }
  /** Every PR the agent's open Review or Action links has ended (askExpired): that ask closes. */
  | { type: "ask_ended"; briefId: string; /** Why Follow-up closed it on a fact (shared/outdated-closes.ts), as its card says it. */ why?: string; /** Its agent took it back (withdraw_question "card"), and why. */ withdrawn?: string }
  /** Undo on an ask Follow-up closed that way: the same card, open again. */
  | { type: "ask_back"; briefId: string }
  /** Still needed? takes the ask over, or gives it back (null). */
  | { type: "ask_quiet"; briefId: string; quiet: Quiet | null }
  /** A delegated child's later turn left its ask behind (shared/inbox.ts `moved`), with no newer card to replace it. */
  | { type: "moved_on" };


/**
 * One lifecycle step. Returns the brief to store and every version to (re-)append, oldest first.
 * A new brief supersedes an open one; the same id re-appended replaces the row in place.
 */
export function briefStep(prev: Brief | null, event: BriefEvent, now: string): { brief: Brief | null; appends: Brief[] } {
  const keep = { brief: prev, appends: [] as Brief[] };
  const collapse = (b: Brief, state: Brief["state"], outcome: string): Brief => ({ ...b, state, outcome, outcomeAt: now });
  switch (event.type) {
    case "create": {
      const appends: Brief[] = [];
      if (prev?.state === "open" && prev.id !== event.id) appends.push(collapse(prev, "superseded", "The agent kept going"));
      const brief: Brief = briefSchema.parse({ ...event.content, id: event.id, turnId: event.turnId, state: "open", at: now, seq: event.seq, flagged: event.flagged,
        questionIds: event.questionIds ?? [], workspaceId: event.workspaceId ?? null,
        decisions: event.content.decisions.map((d, i) => event.questionIds?.[i] ? { ...d, id: event.questionIds[i] } : d) });
      appends.push(brief);
      return { brief, appends };
    }
    // A turn the developer didn't start (another agent, Follow-up, a continuation, a schedule) leaves the card open:
    // only the developer answers it, and only a newer brief from the same agent supersedes it.
    case "turn_start":
      // A card that only reported the last turn's failure or pause is history once a new turn starts: the agent is
      // running again (RUN_STATE_REASONS in shared/inbox.ts). A card with open questions stays, as above.
      if (prev?.state === "open" && (prev.kind === "error" || prev.kind === "paused") && !prev.questionIds.length) {
        const b = collapse(prev, "superseded", "The agent started a new turn");
        return { brief: b, appends: [b] };
      }
      return keep;
    case "message": {
      // A done brief asked nothing, so a message doesn't answer it (a-done-card-is-never-answered).
      if (prev?.state !== "open" || prev.kind === "done") return keep;
      // A card that only reported the last turn's failure or pause is history once the developer starts a new turn,
      // as with any turn start (above).
      if ((prev.kind === "error" || prev.kind === "paused") && !prev.questionIds.length) {
        const b = collapse(prev, "superseded", "The agent started a new turn");
        return { brief: b, appends: [b] };
      }
      // Invariant 280 (a-card-never-says-answered-while-its-question-is-open): a message never settles a card by itself,
      // whatever its kind (Action, Review, decision, question), not even a bare option letter. A card settles only on
      // its Done, its Reply sent, a pick on the card, or the agent recording that the message answered it
      // (record_answer: a question's id, or "card"); the turn-end check names a card left open after free text.
      return keep;
    }
    case "reply":
      if (prev?.state !== "open" || prev.kind === "done" || prev.questionIds.length) return keep;
      { const b = collapse(prev, "answered", "You replied"); return { brief: b, appends: [b] }; }
    case "retry":
      // The developer's Retry on a failed turn's card (briefAction): it sends the retry, so the card is answered.
      if (prev?.state !== "open" || prev.kind !== "error") return keep;
      { const b = collapse(prev, "answered", event.outcome ?? "You replied"); return { brief: b, appends: [b] }; }
    case "option": {
      if (prev?.state !== "open") return keep;
      const d = prev.decisions.find(d => d.id === event.decisionId);
      if (!d || !validPick(d, event.choice, event.words)) return keep;
      const decisions = prev.decisions.map(x => x.id === d.id ? { ...x, chosen: event.choice, words: event.words?.trim() || null } : x);
      const b = { ...collapse(prev, "answered", answeredOutcome(decisions)), decisions };
      return { brief: b, appends: [b] };
    }
    case "options": {
      if (prev?.state !== "open") return keep;
      const chosen = new Map(event.picks.map(p => [p.decisionId, p]));
      const decisions = prev.decisions.map(d => { const p = chosen.get(d.id); return p && validPick(d, p.choice, p.words) ? { ...d, chosen: p.choice, words: p.words?.trim() || null } : d; });
      if (!decisions.some(d => d.chosen)) return keep;
      const b = { ...collapse(prev, "answered", answeredOutcome(decisions)), decisions };
      return { brief: b, appends: [b] };
    }
    case "done":
      if (prev?.state !== "open" || prev.kind !== "action") return keep;
      { const b = collapse(prev, "answered", "Done"); return { brief: b, appends: [b] }; }
    case "sign_off":
      if (prev?.state !== "open") return keep;
      { const b = collapse(prev, "signed", event.dismissed ? "Dismissed" : "Read"); return { brief: b, appends: [b] }; }
    case "undo":
      if (prev?.state !== "signed") return keep;
      { const { beside: _closed, ...open } = prev; const b: Brief = { ...open, state: "open", outcome: null, outcomeAt: null }; return { brief: b, appends: [b] }; }
    case "permission_resolved":
      if (prev?.state !== "open" || prev.source !== "permission") return keep;
      { const b = collapse(prev, "superseded", PERMISSION_ANSWERED); return { brief: b, appends: [b] }; }
    case "questions": {
      // briefQuestionsEvent leaves out ids the workspace never stored, so one stored answer or close is enough here.
      if (prev?.state !== "open" || !prev.questionIds.length || !prev.questionIds.some(id => id in event.answers)) return keep;
      const decisions = prev.decisions.map(d => { const a = event.answers[d.id]; return a && !d.chosen ? { ...d, chosen: a.choice, words: a.words?.trim() || null } : d; });
      const answered = prev.questionIds.some(id => event.answers[id]);
      const b = answered ? { ...collapse(prev, "answered", answeredOutcome(decisions)), decisions } : collapse(prev, "superseded", event.dismissed ? RESOLVED.dismissed : event.archived ? RESOLVED.archived : RESOLVED.withdrawn);
      return { brief: b, appends: [b] };
    }
    case "fact_ended":
      // Only Follow-up's own PR card: an agent's ask, or a card with questions, waits for the developer.
      if (prev?.state !== "open" || prev.source !== "followup" || prev.questionIds.length || !event.kinds.includes(prev.kind)) return keep;
      {
        // The card's own Add reviewers (or any request on its PR) is why the fact ended: say so, not "moved on".
        const asked = prev.kind === "reviewers" && prev.moves.some(m => m.kind === "add_reviewers" && !!m.prKey && !!event.requested?.includes(m.prKey));
        const b = collapse(prev, "superseded", asked ? RESOLVED.reviewersRequested : RESOLVED.factEnded); return { brief: b, appends: [b] };
      }
    case "moved_on":
      if (prev?.state !== "open" || prev.questionIds.length) return keep;
      { const b = collapse(prev, "superseded", "The agent kept going"); return { brief: b, appends: [b] }; }
    case "ask_ended": {
      if (prev?.state !== "open" || prev.id !== event.briefId || prev.questionIds.length) return keep;
      const b = collapse(prev, "superseded", event.withdrawn ? `${RESOLVED.takenBack} · ${event.withdrawn.replace(/\.$/, "")}` : event.why ? closedByFollowUpLine(event.why) : RESOLVED.factEnded);
      return { brief: b, appends: [b] };
    }
    case "ask_back": {
      if (!closedByFollowUp(prev, event.briefId)) return keep;
      const { beside: _closed, quiet: _old, ...was } = prev!; const b: Brief = { ...was, state: "open", outcome: null, outcomeAt: null };
      return { brief: b, appends: [b] };
    }
    case "ask_quiet": {
      if (prev?.state !== "open" || prev.id !== event.briefId) return keep;
      const { quiet: _was, ...rest } = prev;
      return { brief: event.quiet ? { ...rest, quiet: event.quiet } : rest, appends: [] };
    }
    case "facts":
      if (prev?.state !== "open" || prev.factsPr !== event.prKey || JSON.stringify(prev.facts) === JSON.stringify(event.facts.slice(0, 3))) return keep;
      { const b = { ...prev, facts: event.facts.slice(0, 3) }; return { brief: b, appends: [b] }; }
  }
}

/** A pick on a decision: one of its letters, or Something else with words. The server and the lifecycle share it. */
export const validPick = (d: Pick<BriefDecision, "options">, choice: string, words?: string | null) => isOther(choice) ? d.options.length > 0 && !!words?.trim() : d.options.some(o => o.letter === choice);
/** What a decision's pick reads as: "B - label", or `Something else - "words"`. */
export const pickLabel = (d: Pick<BriefDecision, "options" | "chosen" | "words">) => d.chosen ? answerLabel(d, d.chosen, d.words) : null;

/** Decisions that have options to pick: the ones a multi-decision card sends together. */
export const askedDecisions = (b: Pick<Brief, "decisions">): BriefDecision[] => b.decisions.filter(d => d.options.length > 0);
/** Whether tapping an option only selects it (several decisions, sent together) instead of sending it (one decision). */
export const selectsFirst = (b: Pick<Brief, "decisions">) => askedDecisions(b).length > 1;
/** The send bar for a multi-decision card: all picked, some picked (names what's skipped), or nothing yet. */
export function sendBar(b: Pick<Brief, "decisions">, picks: Record<string, string>): { label: string; skipped: string | null; ready: boolean; partial: boolean } {
  const asked = askedDecisions(b);
  const numbered = asked.map((d, i) => ({ d, n: i + 1 }));
  const done = numbered.filter(x => picks[x.d.id]);
  const left = numbered.filter(x => !picks[x.d.id]);
  if (!done.length) return { label: "Send answers", skipped: null, ready: false, partial: false };
  if (!left.length) return { label: "Send answers", skipped: null, ready: true, partial: false };
  const names = left.map(x => String(x.n));
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return { label: `Send ${done.length} of ${asked.length}`, skipped: `${left.length === 1 ? "Question" : "Questions"} ${list} ${left.length === 1 ? "stays" : "stay"} open; the agent is told so.`, ready: true, partial: true };
}

/**
 * an-answered-question-leaves-the-card (invariant in invariants/): what an open card still asks. A decision with a
 * recorded answer (its question answered by a partial Send, another surface, the chat or an agent) leaves the open
 * card at once, so its count, its Send bar and its options cover only the rest; one left reads as a one-question card.
 * The brief keeps every decision for its answered form (pastRows, answeredOutcome) once the last one is answered.
 */
export function stillAsked<B extends Pick<Brief, "state" | "decisions">>(b: B): B {
  return b.state !== "open" || !b.decisions.some(d => d.chosen) ? b : { ...b, decisions: b.decisions.filter(d => !d.chosen) };
}
/** How many asked decisions have a pick, for the card's "1 of 3 picked". */
export const pickedCount = (b: Pick<Brief, "decisions">, picks: Record<string, string>) => askedDecisions(b).filter(d => picks[d.id]).length;
/**
 * A decision's question under its card's title: numbered (`n`) when there are several, null when a lone one only says
 * the title again (a-question-never-repeats-its-title, invariant 1160). The title is the ask, or pastAsk's once resolved.
 */
export function decisionLine(b: Pick<Brief, "ask">, d: { question: string }, n: number | null): string | null {
  if (n !== null) return `${n}. ${d.question}`;
  return repeatsTitle(d.question, b.ask) || repeatsTitle(d.question, pastAsk(b.ask)) ? null : d.question;
}
/** The answered card's summary (1.4.0): each asked decision's question (numbered when there are several) and the pick. */
/**
 * A past card's check: green once its outcome has landed on the daemon. A Done still waiting on its toast's Undo
 * window (or its send) is muted: nothing has happened yet, and green would claim it had.
 */
export function pastTone(state: Brief["state"], pending: boolean): "success" | "muted" {
  return state === "superseded" || pending ? "muted" : "success";
}

export function pastRows(b: Pick<Brief, "decisions" | "ask">): { id: string; question: string | null; answer: string | null }[] {
  const asked = askedDecisions(b); const numbered = asked.length > 1;
  return asked.map((d, i) => ({ id: d.id, question: decisionLine(b, d, numbered ? i + 1 : null), answer: pickLabel(d) }));
}
/** Whether a past card has more than its one line to show behind "Show full question" / "Show original". */
export const hasOriginal = (b: Pick<Brief, "decisions" | "context" | "mono" | "facts" | "links">) => b.decisions.length > 0 || !!b.context || !!b.mono || b.facts.length > 0 || b.links.length > 0;

/** "You picked 1. A - 2. B - 3. skipped" for a multi-decision answer; one decision reads as before. */
export function answeredOutcome(decisions: BriefDecision[]): string {
  const asked = decisions.filter(d => d.options.length);
  if (asked.length <= 1) { const d = asked.find(d => d.chosen); if (!d) return "You replied"; return isOther(d.chosen) ? `You answered ${pickLabel(d)}` : `You picked ${pickLabel(d)}`; }
  return `You picked ${asked.map((d, i) => `${i + 1}. ${isOther(d.chosen) ? OTHER_LABEL : d.chosen ?? "skipped"}`).join(" · ")}`;
}

/**
 * a-done-card-is-never-answered: an agent's own done brief (not flagged) is the one muted "Nothing needed" line in every
 * state. It asked nothing, so it never reads "You replied", "Answered" or "The agent kept going", even a version stored
 * before a message stopped answering it.
 */
export const quietDone = (b: Pick<Brief, "kind" | "source" | "flagged">): boolean => b.kind === "done" && b.source === "agent" && !b.flagged;

/** F7: the one muted timeline line for a "Nothing needed" turn: "Nothing needed - <what was finished>". */
export function nothingNeededLine(ask: string): string {
  const rest = ask.replace(/^\s*nothing(?: is)? needed(?: from you)?\s*[.:\u00b7\u2014\u2013-]?\s*/i, "").trim();
  return rest ? `Nothing needed · ${rest}` : "Nothing needed";
}

// ---------- one source of truth: the card follows its questions (1.4.0-beta.25) ----------

/**
 * Whether an agent's current brief (the newest) must be shown open: it links questions that are still open on the
 * server, and nothing the developer did on the card closed it. Before 1.4.0-beta.25 a turn started by another agent (or
 * Follow-up, a continuation, a schedule) superseded it, or answered it with the developer's previous message.
 * "You replied" is never a close for such a card (invariant 280): before 2.7 any message collapsed it, related or
 * not, while its question stayed open on the server. A pick ("You picked ...", partial picks included), Done and a
 * sign-off are the developer's own clicks and stand.
 */
export function shouldReopen(b: Pick<Brief, "state" | "outcome" | "questionIds">, openQuestionIds: ReadonlySet<string>): boolean {
  if (b.state === "open" || !b.questionIds.some(id => openQuestionIds.has(id))) return false;
  if (b.state === "superseded") return true;
  return b.state === "answered" && b.outcome === "You replied";
}

/** An answer's id, made once per Send (no crypto needed: phones run Hermes). */
export const newAnswerId = (): string => `a${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12).padEnd(10, "0")}`;

/**
 * What a brief card shows, from the server's live brief rather than the timeline row it was rendered from. The row is a
 * snapshot that the server re-appends when the brief changes, but that write is best-effort, so the row's own `state`
 * is never trusted on its own. A card is actionable only when the live brief is this exact brief and open.
 *  - `live` undefined: not loaded yet. The card shows its row but isn't actionable.
 *  - the live brief is another one (or none): this card is history. If its questions were answered, it says so
 *    ("You picked B - ..."); otherwise "Replaced by a newer update".
 *  - every question it points at is answered: answered, even if the stored brief hasn't caught up.
 * Decisions backed by a stored question show that question's live, full text and its recorded answer.
 */
export function shownBrief(row: Brief, live: { brief: Brief | null } | undefined, questions: readonly (Pick<Question, "id" | "question" | "options" | "answer"> & { closed?: Question["closed"] })[] = [],
  /** The questions the list carries only in link form (shared/lite-list.ts): read for how each ended, never for its options. */
  settled: readonly { id: string; answer: unknown; closed: unknown }[] = []): { brief: Brief; actionable: boolean } {
  const mine = wholeBrief(live?.brief?.id === row.id ? live.brief! : row);
  const byId = new Map(questions.map(q => [q.id, q]));
  // Invariant 292 with 392: a pick sent from the message box settles the question, but the developer's message seals the
  // card's row and the turn ends with a newer card, so this row is still stored open. How it ended comes from the
  // question: its pick (a link-form one carries the choice and words, never its options; the card has its own) and when.
  const linkForm = (id: string) => settled.find(q => q.id === id)?.answer as { choice?: string; words?: string; at?: string } | null | undefined;
  const decisions = mine.decisions.map(d => {
    const q = byId.get(d.id);
    if (!q) { const a = linkForm(d.id); return a?.choice && !d.chosen ? { ...d, chosen: a.choice, words: d.words ?? a.words ?? null } : d; }
    const options = q.options?.length ? q.options.map(o => ({ letter: o.letter, label: o.label, consequence: o.consequence ?? null })) : d.options;
    const chosen = d.chosen ?? q.answer?.choice ?? null;
    return { ...d, question: q.question, options, chosen, words: d.words ?? (chosen ? q.answer?.words ?? null : null) };
  });
  let brief: Brief = { ...mine, decisions };
  // Invariant 280: a card stored as "You replied" while a question it links is still open reads open (the one-time
  // repair reopens it on the server too); it is actionable only once the live brief is open again.
  const openLinked = new Set(brief.questionIds.filter(id => { const q = byId.get(id); return !!q && !q.answer && !q.closed; }));
  if (brief.state === "answered" && shouldReopen(brief, openLinked)) brief = { ...brief, state: "open", outcome: null, outcomeAt: null };
  if (brief.state === "open") {
    const settledById = new Map(settled.map(q => [q.id, q]));
    const ended = (id: string) => byId.get(id) ?? settledById.get(id);
    const linked = brief.questionIds.filter(id => !!ended(id));
    const allAnswered = linked.length > 0 && linked.length === brief.questionIds.length && linked.every(id => !!ended(id)!.answer);
    const elsewhere = !!live && live.brief?.id !== row.id;
    // Answered when the last of them was, so the corner reads "Answered <time>" as on a card that settled live.
    const answeredAt = () => linked.map(id => (byId.get(id)?.answer as { at?: string } | null | undefined)?.at ?? linkForm(id)?.at ?? "").sort().at(-1) || null;
    if (allAnswered) brief = { ...brief, state: "answered", outcome: answeredOutcome(decisions), outcomeAt: brief.outcomeAt ?? answeredAt() };
    else if (elsewhere) brief = { ...brief, state: "superseded", outcome: live!.brief ? RESOLVED.replaced : RESOLVED.movedOn, outcomeAt: brief.outcomeAt ?? null };
  }
  return { brief, actionable: !!live && live.brief?.id === row.id && live.brief.state === "open" && brief.state === "open" };
}

/**
 * The server-side rule: when every question an open brief points at is answered or withdrawn, by any path (the question
 * card, the brief card, follow_record_answer, follow_answer_question, follow_withdraw_question), the brief resolves and
 * keeps the recorded answers. Null while any is still open, or while none is a stored question. An id the workspace
 * never stored (a decision `needs_you` named that matched no question) doesn't hold it open: the deck never deals such
 * a brief beside its stored questions, so it would stay open for ever, and a screen whose bounded history no longer
 * held the settled one dealt its old options again (#570, invariant 300). Run on every state write (store.onChanged).
 */
export function briefQuestionsEvent(b: Brief, questions: readonly Question[]): Extract<BriefEvent, { type: "questions" }> | null {
  if (b.state !== "open" || !b.questionIds.length) return null;
  const answers: Record<string, { choice: string; words: string | null } | null> = {};
  let dismissed = true, archived = true;
  for (const id of b.questionIds) {
    const q = questions.find(q => q.id === id);
    if (!q) continue;
    if (q.answer) answers[id] = { choice: q.answer.choice, words: q.answer.words ?? null };
    else if (q.closed) { answers[id] = null; dismissed &&= !!q.closed.dismissed; archived &&= isArchivedAsk(q); }
    else return null;
  }
  if (!Object.keys(answers).length) return null;
  const closed = Object.values(answers).some(a => a === null);
  return { type: "questions", answers, ...(dismissed && closed ? { dismissed: true } : archived && closed ? { archived: true } : {}) };
}

/** The card's Reply (invariant 280): the developer's words, tied to the card they answer. */
export function briefReply(ask: string, words: string): string {
  const about = ask.trim().replace(/\s+/g, " ");
  return `Reply to your card "${about.length > 160 ? `${about.slice(0, 159)}…` : about}":\n${words.trim()}`;
}

/** The developer's option click, in the existing answer format so Follow-up's answer card renders it. */
export function briefAnswer(id: string, question: string, letter: string, label: string, words?: string): string {
  const title = clipText(answerTitle(question), 80);
  if (isOther(letter)) return `${ANSWER_PREFIX} ${id} (${title}): ${OTHER_LABEL} — "${answerWords(words ?? "")}"\n${NOT_AN_OPTION}`;
  const note = words?.trim() ? `\nThe developer added: ${answerWords(words)}` : "";
  return `${ANSWER_PREFIX} ${id} (${title}): ${letter} — ${answerWords(label)}${note}\n${CONTINUE_LINES[4]}`;
}
/**
 * Several decisions answered together (1.4.0): one message, a summary line the developer reads at a glance, then one
 * line per decision the agent can act on. Skipped decisions are named, so the agent knows they're still open.
 */
export function briefAnswers(ask: string, decisions: { id: string; question: string; options: { letter: string; label: string }[] }[], picks: Record<string, string>, words: Record<string, string> = {}): string {
  const clean = (t: string) => answerTitle(t).slice(0, 80);
  const asked = decisions.filter(d => d.options.length);
  // Something else stays on its decision's one line: the developer's words with line breaks folded to spaces.
  const other = (d: typeof asked[number]) => isOther(picks[d.id]) && words[d.id]?.trim() ? `${OTHER_LABEL} — "${words[d.id].replace(/\s+/g, " ").trim()}"` : null;
  const picked = (d: typeof asked[number]) => { const o = d.options.find(o => o.letter === picks[d.id]); return other(d) ?? (o ? `${o.letter} — ${o.label.replace(/\s+/g, " ").trim()}` : null); };
  const summary = asked.map((d, i) => { const p = picked(d); return `${i + 1}. ${other(d) ? OTHER_LABEL : p ?? "skipped"}`; }).join(" · ");
  const lines = [`${ANSWER_PREFIX} ${asked.map(d => d.id).join(", ")} (${clean(ask)}): ${summary}`];
  for (const d of asked) {
    const p = picked(d);
    lines.push(p ? `${d.id} (${clean(d.question)}): ${p}` : `${d.id} (${clean(d.question)}): skipped — not answered yet; ask again if it still matters.`);
    // A note on a letter pick: its own line under the decision, folded to one line like Something else's words.
    if (p && !isOther(picks[d.id]) && words[d.id]?.trim()) lines.push(`${d.id} note: ${words[d.id].replace(/\s+/g, " ").trim()}`);
  }
  const skipped = asked.filter(d => !picked(d));
  lines.push(skipped.length ? `Continue with the answered ones; ${skipped.map(d => d.id).join(" and ")} ${skipped.length === 1 ? "is" : "are"} still open. The answers are already recorded.` : "Continue with these choices. The answers are already recorded.");
  return lines.join("\n");
}

/**
 * The picks a card sends (a-pick-note-reaches-the-agent): Something else carries its words, a letter carries the
 * developer's note when there is one. The client's Send and the tests share it.
 */
export function cardPicks(picks: Record<string, string>, words: Record<string, string>, notes: Record<string, string>): { decisionId: string; choice: string; words?: string }[] {
  return Object.entries(picks).map(([decisionId, choice]) => {
    const text = (isOther(choice) ? words[decisionId] : notes[decisionId])?.trim();
    return { decisionId, choice, ...(text ? { words: text } : {}) };
  });
}
/** How many of the picks go with a note: "1 with a note" beside a multi-decision card's Send. */
export const notedCount = (picks: Record<string, string>, notes: Record<string, string>) => Object.entries(picks).filter(([id, c]) => !isOther(c) && !!notes[id]?.trim()).length;
/**
 * a-done-brief-is-never-an-ask: whether the agent's open brief is an ask in Needs you (the panel's and Home's block,
 * counted there). The row must be flagged; "No ask stated" (source none) only repeats the chat; and kind "done" says
 * nothing is needed, so a row flagged for something else (a merged PR) shows that reason, never "Nothing needed" as 1.
 * A card whose command runs keeps its place without a flag (a-running-command-needs-nobody): drawn, never counted.
 */
export function briefAsks<B extends Pick<Brief, "state" | "kind" | "source">>(brief: B | null | undefined, row: { needs?: unknown; brief?: object | null } | null | undefined): brief is B {
  // The row says it first: the stored card is read again a moment after its command starts.
  return (!!row?.needs || runsNow(brief) || runsNow(row?.brief)) && !!liveBrief(brief) && brief!.source !== "none" && brief!.kind !== "done";
}

/**
 * Invariant 280: whether the agent's open card keeps its Needs-you row through a developer message. A card that asks
 * (an agent's decision, action or review, or Follow-up's own card) settles only on Done, its Reply or record_answer,
 * so a chat message never clears its row on Home, the side panel, the sidebar or the badge; while the agent works on
 * that message the row stays, with its running mark. A failed or paused turn's card, a permission (Paseo's prompt is
 * the control), a done card and the honest fallback ("No ask stated") don't hold it.
 */
export function cardHoldsRow<B extends Pick<Brief, "state" | "kind" | "source">>(brief: B | null | undefined): boolean {
  const b = liveBrief(brief);
  return !!b && b.source !== "none" && b.source !== "permission" && !["done", "unknown", "error", "paused", "permission"].includes(b.kind);
}

/**
 * a-brief-without-an-ask-never-sits-beside-needs-you: whether a surface draws the agent's open brief as a card. A real
 * ask always draws (`briefAsks`). One that isn't ("No ask stated", or a done brief's "Nothing needed") draws only while
 * nothing in Needs you speaks for the row: beside a drawn item (a question, an answer waiting to be sent) it would say
 * "nothing to do" right above what there is to do. Home draws through it; the panel draws only real asks (`briefAsks`, which
 * this implies); the pill draws no brief card, only the flag headline (shared/headline.ts), which defers to Needs you.
 */
export function briefCardShown<B extends Pick<Brief, "state" | "kind" | "source">>(brief: B | null | undefined, row: { needs?: unknown } | null | undefined, drawnNeeds: number): brief is B {
  const b = liveBrief(brief);
  return !!b && (briefAsks(b, row) || drawnNeeds === 0);
}

/**
 * What a brief card says, on every surface that draws one (the chat's card included): the brief's ask when
 * `briefCardShown` lets it draw, else what Needs you holds, so "No ask stated" or "Nothing needed" never sits beside
 * an ask (a-brief-without-an-ask-never-sits-beside-needs-you). Only an open brief points away; an answered or
 * closed one keeps its own words as history. 2026-11-22: the chat's card read "Finished - No ask stated" beside a
 * Needs you of "Send 7 tasks" and "Merge 3 PRs"; it checked only for open questions, on its own.
 */
export function briefCardAsk<B extends Pick<Brief, "state" | "kind" | "source" | "ask">>(brief: B, row: { needs?: unknown } | null | undefined, drawn: readonly { kind: string; title: string; questionId?: string }[]): string {
  if (!liveBrief(brief) || briefCardShown(brief, row, drawn.length)) return brief.ask;
  const questions = drawn.flatMap(i => i.kind === "question" && i.questionId ? [i.questionId] : []);
  if (questions.length === drawn.length) return `Waiting on your answer to ${questions.join(", ")}`;
  // "and N more" in words, unbreakable: "+1 more" after a title with its own " - " read as part of its last clause, and
  // wrapped "more" alone onto a phone's second line.
  return `Needs you: ${drawn[0]!.title}${drawn.length > 1 ? `, and\u00a0${drawn.length - 1}\u00a0more` : ""}`;
}

/** The PR an add-reviewers brief asks about: its Add reviewers move's PR. Null for every other kind. */
/**
 * Follow-up's own PR-event brief (a conflict, review threads, a failing check: `source` followup, kind review): a test
 * for the PR keys it is about (its facts' PR, its Open PR move, else a "#N" its ask names). Null for any other brief.
 * Its repair rides a Send row, which it folds into (shared/needs-block.ts).
 */
export function repairBriefPrs(b: { kind?: string; source?: string; factsPr?: string | null; ask?: string; moves?: readonly { kind: string; prKey?: string | null }[] }): ((prKey: string) => boolean) | null {
  if (b.kind !== "review" || b.source !== "followup") return null;
  const keys = [b.factsPr, ...(b.moves ?? []).map(m => m.prKey)].filter((k): k is string => !!k);
  const numbers = keys.length ? [] : refsIn(b.ask).map(r => r.number);
  return key => keys.includes(key) || numbers.includes(numberOfKey(key) ?? key);
}
export function reviewersBriefPr(b: { kind: string; moves?: readonly { kind: string; prKey?: string | null }[]; prKey?: string }): string | null {
  if (b.kind !== "reviewers") return null;
  return b.prKey ?? b.moves?.find(m => m.kind === "add_reviewers")?.prKey ?? null;
}
/**
 * An open add-reviewers brief whose PR the agent merges itself (`agentMergesKey`): not an ask, so no surface draws it.
 * Invariant a-no-review-repo-never-asks-for-review-or-merge.
 */
export const reviewersBriefWithdrawn = (b: { kind: string; state: string; moves?: readonly { kind: string; prKey?: string | null }[]; prKey?: string }): boolean => {
  const pr = b.state === "open" ? reviewersBriefPr(b) : null;
  return !!pr && agentMergesKey(pr);
};
/**
 * The agent's brief as the client may draw it: open, and not an add-reviewers ask the agent's own merge withdrew
 * (`reviewersBriefWithdrawn`). The one place that check composes; `briefAsks` builds on it, and every client read of
 * the daemon's brief goes through it (tests/review-mode.test.ts scans).
 */
export function liveBrief<B extends { kind: string; state: string }>(brief: B | null | undefined): B | null {
  return brief?.state === "open" && !reviewersBriefWithdrawn(brief as Parameters<typeof reviewersBriefWithdrawn>[0]) ? brief : null;
}

/**
 * The tracked question a brief's decision is (one-answer-flow-for-every-question): a decision whose id the brief points
 * at and the workspace holds. The card draws that question's own context (its note, links, PR, task, More context)
 * under the decision, as QuestionBody does, so a question reads the same in the chat as on the panel.
 */
export function decisionQuestion<Q extends { id: string }>(b: Pick<Brief, "questionIds">, decisionId: string, questions: readonly Q[] | undefined): Q | null {
  if (!questions || !b.questionIds.includes(decisionId)) return null;
  return questions.find(q => q.id === decisionId) ?? null;
}

/**
 * Invariant 392 (a-brief-row-never-spans-turns): `briefStep` plus the seal. Once a later turn starts (`turn_start`, the
 * developer's `message`, or `moved_on`, which only a later turn sends) the brief then stored is sealed and its row is
 * never re-appended. Paseo replaces a
 * re-appended id in place but keeps the row's first position, so the row would cover the later turn; covered turns join
 * into one span, and every whole-turn page Paseo reads (its agent tab, `<AgentChat>`) then holds the whole history.
 * `sealed` is the id a later turn sealed, kept by the caller in memory (the Inbox), never in the brief: the stored brief
 * and what the card shows don't change, and sealing costs no store write. The card shows a sealed brief's later state
 * from the live brief (`shownBrief`), never from its row.
 */
export function sealedStep(prev: Brief | null, event: BriefEvent, now: string, sealed: string | null): { brief: Brief | null; appends: Brief[]; sealed: string | null } {
  const seal = ["turn_start", "message", "moved_on"].includes(event.type) && prev ? prev.id : sealed;
  const result = briefStep(prev, event, now);
  return { ...result, appends: result.appends.filter(b => b.id !== seal), sealed: seal };
}

/**
 * a-re-sent-ask-keeps-its-draft: the placeholder for a surface that re-reads an agent's brief on every change to its
 * inbox row (the query key carries the row's seq: Home's pane, the panel, the Overseer's pane). Until the new read lands
 * the agent's last brief stays on screen, so the card never unmounts and mounts again on each event (the field typed in
 * lost its focus, and the card blinked out and back while the agent worked). Another agent's brief never stands in.
 */
export const keepAgentBrief = (agentId: string | null | undefined) => <T>(prev: T | undefined, prevQuery?: { queryKey: readonly unknown[] }): T | undefined =>
  agentId && prevQuery?.queryKey[2] === agentId ? prev : undefined;
