import { runsNow } from "./questions";
import { memberItems } from "./needs-group";
import { COMMAND_ASKS } from "./terminal-run";
import { answeredThereText, isOutsideId, runOpen, runWork, type OutsideRun } from "./outside-run";
import { questionMetaLine } from "./question-title";
import { sendButton } from "./send-words";
import type { NeedItem } from "./attention";
import { FINISH_ASK, FINISH_WORD } from "./status";
import { briefAsks, briefCardShown, NO_ASK_LINE, OFFLINE_FINISH, reviewersBriefPr, type BriefKind } from "./brief";
import { age, displayReason, reasonRank, type InboxRow, type Reason, type ReasonEntry } from "./inbox";
import { prRef, REF_SOURCE, refsIn, parsePrKey } from "./forge";

/**
 * One precedence for "what does this agent need from you", shared by the composer pill, the brief card's
 * header and the Needs-you rows, so the three never disagree.
 *
 * The agent's own flag (the Needs-you inbox entry and its open brief) always decides the headline. Workspace
 * items (PRs to merge, repairs to send, questions) only headline when the agent isn't flagged; otherwise they
 * sit inside the popover. A failed CI check is never the headline on its own: Paseo's own checks chip already
 * shows it, so it only surfaces as "Send N repairs" when Follow-up has repairs ready to send.
 */
export const HEADLINE_KEYS = ["permission", "error", "paused", "blocked", "decision", "question", "action", "repairs", "finish", "merge", "reviewers", "review", "finished", "flagged", "pr_closed", "pr_merged"] as const;
export type HeadlineKey = typeof HEADLINE_KEYS[number];
export type HeadlineTone = "danger" | "warning" | "accent" | "merged" | "muted";

/** The decisive word each key leads with. The pill, the card header and the row all read it from here. */
export const HEADLINE_WORD: Record<HeadlineKey, string> = {
  permission: "Permission", error: "Error", paused: "Paused", blocked: "Blocked", decision: "Decision", question: "Question", action: "Action",
  repairs: "Send", finish: FINISH_WORD, merge: "Merge", reviewers: "Add reviewers", review: "Review", finished: "Finished", flagged: "Flagged", pr_closed: "PR closed", pr_merged: "Merged",
};
export const HEADLINE_ICON: Record<HeadlineKey, string> = {
  permission: "ShieldQuestion", error: "CircleX", paused: "CirclePause", blocked: "OctagonAlert", decision: "MessageCircleQuestion", question: "MessageCircleQuestion",
  action: "Hand", repairs: "Send", finish: "ListChecks", merge: "GitMerge", reviewers: "UserPlus", review: "GitPullRequest", finished: "Flag", flagged: "Flag", pr_closed: "GitPullRequestClosed", pr_merged: "GitMerge",
};
export const HEADLINE_TONE: Record<HeadlineKey, HeadlineTone> = {
  permission: "warning", error: "danger", paused: "warning", blocked: "danger", decision: "warning", question: "warning", action: "warning",
  repairs: "warning", finish: "warning", merge: "merged", reviewers: "warning", review: "warning", finished: "accent", flagged: "warning", pr_closed: "muted", pr_merged: "merged",
};

/** The brief card's kind, as a headline key. */
export function briefKey(kind: BriefKind): HeadlineKey {
  switch (kind) {
    case "decision": return "decision";
    case "action": return "action";
    case "review": return "review";
    case "permission": return "permission";
    case "paused": return "paused";
    case "error": return "error";
    case "reviewers": return "reviewers";
    case "done": case "unknown": return "finished";
  }
}

const REASON_KEY: Record<Reason, HeadlineKey> = { permission: "permission", error: "error", paused: "paused", ci: "flagged", review: "review", reviewers: "reviewers", finished: "finished", pr_closed: "pr_closed", pr_merged: "pr_merged" };

export type Headline = {
  key: HeadlineKey;
  /** The pill label: the decisive word first, then a short detail ("Decision 4m", "Merge #812", "2 questions"). */
  label: string;
  /** One line for the popover and tooltips: what is asked, or why the agent is flagged. */
  line: string;
  /** Where the headline came from: the agent's own flag or its workspace's items. */
  source: "flag" | "workspace";
  /**
   * The row's word when the key's own word says less than the ask (`rowWord`): a person item reads who it waits on
   * ("Reviewer"), never the generic "Blocked" (2026-11-29: "Blocked - Part of the review feedback").
   */
  word?: string;
  /**
   * The line is the agent's own words (its brief's ask, a question's title or detail, a decision): a row shows it as
   * written, never with a PR ref cut out (rowLine). 2026-12-03: "Check the reminder emails after #12 ships" read
   * "Check the reminder emails after ships" beside the #12 chip.
   */
  agentWords?: boolean;
};

/** The word a row leads with: the headline's own word, else its key's. */
export const rowWord = (h: Pick<Headline, "key" | "word">) => h.word ?? HEADLINE_WORD[h.key];

/** Flags that report news rather than ask anything: any ask the agent or its workspace has outranks them. */
export const FYI_KEYS: ReadonlySet<HeadlineKey> = new Set(["finished", "pr_merged", "pr_closed"]);
/** Workspace items that are an ask of the developer: an open question. */
export const isAsk = (i: NeedItem) => i.kind === "question";
/**
 * news-is-not-an-ask (invariant 281) with every-item-counts (262): a flag that only reports news is an update only
 * while its workspace holds no live Needs-you item. One rule for Home, the sidebar, Catch up (all from buildHome) and
 * the workspace view (updateEntry): another plugin's row about the workspace keeps it in Needs you everywhere.
 */
export const isNewsOnly = <H extends Pick<Headline, "key">>(h: H | null, workspaceItems: readonly unknown[]): h is H => !!h && FYI_KEYS.has(h.key) && !workspaceItems.length;

/** A flag's headline whether or not it is put off with Later. */
export const rowHeadline = (row: Pick<InboxRow, "needs" | "brief">, now: number): Headline | null => flagHeadline({ ...row, snooze: null }, now);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The reason that headlines a flag: the first by urgency, skipping a CI failure while anything else is flagged. */
function headReason(needs: InboxRow["needs"]): ReasonEntry | null {
  const top = displayReason(needs);
  if (!top || top.reason !== "ci") return top;
  const rest = [...needs!.reasons].filter(r => r.reason !== "ci").sort((a, b) => reasonRank(a.reason) - reasonRank(b.reason) || a.at.localeCompare(b.at));
  return rest[0] ?? top;
}

/**
 * When the event the flag's word names happened (invariant 337, a-word-s-age-is-its-event-s): the headline's reason's own time, never
 * the row's first flag (`needs.since`, kept across re-flags). The pill's age reads it, so it agrees with the card that
 * came with that event (the brief's `at`): 2026-12-08, a card under a finished turn read "Finished - now" over a pill
 * reading "Finished 5m".
 */
export function flagAt(row: Pick<InboxRow, "needs">): string | null {
  return row.needs ? headReason(row.needs)?.at ?? row.needs.since : null;
}

/**
 * The flag's headline, for the pill, the row and the card. With an open brief, its kind replaces "finished"
 * (and agrees with permission, pause and error, which the brief mirrors).
 */
/** `doneLine`: the workspace's settled Done check (doneCheckLine), which a finish that states no ask reads instead. */
export function flagHeadline(row: Pick<InboxRow, "needs" | "snooze" | "brief">, now: number, items: NeedItem[] = [], run?: OutsideRun | null, doneLine?: string | null): Headline | null {
  if (!row.needs || row.snooze) return null;
  const top = headReason(row.needs);
  if (!top) return null;
  let key = REASON_KEY[top.reason];
  // a-done-brief-is-never-an-ask: "Nothing needed" never speaks for a flag raised by something else (a merged PR).
  const brief = row.brief?.state === "open" && !runsNow(row.brief) && (row.brief.kind !== "done" || top.reason === "finished") ? row.brief : null;
  // pr-label-matches-state: a flag stored before pr_merged existed ("#37 merged" under pr_closed) still reads Merged.
  if (key === "pr_closed" && / merged$/.test(top.detail)) key = "pr_merged";
  if (brief && (top.reason === "finished" || briefKey(brief.kind) === key)) key = briefKey(brief.kind);
  // an-ask-outranks-a-pr-flag: a merged or closed PR is news, not an ask. The agent's own ask (an asking brief) or the
  // workspace's (an open question, a decision) headlines over it, so the row's word, the pill
  // and the popover lead with what the developer has to do (2026-11-29 audit: "Merged 34m" over an open Q1).
  if (FYI_KEYS.has(key) && brief && briefAsks(brief, row)) key = briefKey(brief.kind);
  const since = age(top.at, now);
  // "Finished - No ask stated" or "Merged" while the workspace has an open question, or an answer the developer
  // hasn't sent yet, tells them to skip it; that is the ask.
  if (FYI_KEYS.has(key) && (!brief || brief.source === "none" || !briefAsks(brief, row))) {
    const asked = workspaceHeadline(items.filter(isAsk));
    if (asked) return { ...asked, source: "flag" };
    // A turn that asked through another plugin's run, or finished it, never reads "No ask stated": an ask answered in
    // the owner's UI says where it went ("Q1 answered in Progress"); a finished run says so once, since the row's word
    // is already Finished ("Finished - Progress run - 4 of 4 done").
    const there = runOpen(run) ? run.asks.find(a => a.answeredThere) : undefined;
    const word = since ? `${HEADLINE_WORD[key]} ${since}` : HEADLINE_WORD[key];
    if (there) return { key, label: word, line: answeredThereText(run!.plugin, there.id), source: "flag" };
    if (run?.finished) return { key, label: word, line: runWork(run, false), source: "flag" };
  }
  // Only Follow-up's own PR news yields to the repair that fixes it; the agent's own Review ask stays the row's ask, as
  // it leads the workspace's Needs you list everywhere else (one-ask-reads-the-same-everywhere).
  if ((key === "flagged" || key === "review") && brief?.source === "agent" && briefAsks(brief, row)) items = items.filter(i => i.kind !== "send" && i.kind !== "person");
  // A failed check or review thread headlines as the developer's action: tasks ready to send.
  const send = items.find((i): i is Extract<NeedItem, { kind: "send" }> => i.kind === "send");
  // A person item ahead of it (the part only a person can move) headlines like any other Needs-you item.
  const person = items.find(i => i.kind === "person" || i === send);
  if ((key === "flagged" || key === "review") && person?.kind === "person") return { ...workspaceHeadline([person])!, source: "flag" };
  if ((key === "flagged" || key === "review") && send) return { key: "repairs", label: sendButton(send.what), line: send.title, source: "flag" };
  // "Add reviewers #111": the PR number is the detail, so the pill names which PR. The line is only what's new:
  // whom Follow-up suggests, else the PR's title (a-headline-says-only-what-is-new).
  if (key === "reviewers") {
    const label = `${HEADLINE_WORD.reviewers} ${top.detail}`.trim();
    // A PR folded into a group (alike-asks-are-one-row) still names its own reviewers.
    const item = memberItems(items).find((i): i is Extract<NeedItem, { kind: "reviewers" }> => i.kind === "reviewers" && `${prRef(i.prKey)}` === top.detail);
    // Without the workspace's items (the inbox list), Follow-up's own reviewers brief names whom it suggests.
    // An agent's own ask in other words stays its ask.
    const asks = !!brief && briefAsks(brief, row);
    const named = asks ? new RegExp(`^Add reviewers to ${REF_SOURCE}: (.+)$`, "i").exec(brief!.ask)?.[1] : undefined;
    const line = item ? reviewersLine(item) : named ? `Suggested: ${named.split(" and ").join(", ")}`
      : asks && !new RegExp(`^(?:Add reviewers to )?${REF_SOURCE}`, "i").test(brief!.ask) ? brief!.ask : top.title || "No reviewers yet";
    return { key, label, line, source: "flag" };
  }
  // say-it-once: a PR-state flag's detail ("#240 merged") is the PR chip's text, so the line names the PR by its title.
  const fact = (key === "pr_merged" || key === "pr_closed") && top.title ? top.title : top.detail;
  // a-brief-without-an-ask-never-sits-beside-needs-you: a brief that asks nothing ("No ask stated", "Nothing needed")
  // speaks only where its card would draw (briefCardShown) and only for the finish it came with. Beside drawn Needs-you
  // items the top item is the line; for another flag (a merged PR) the flag's own fact is (2026-11-13: Billing's row
  // read "Merged - No ask stated" over "1 repair ready" and "#143 is approved").
  const speaks = !!brief && briefCardShown(brief, row, items.length) && (briefAsks(brief, row) || key === "finished");
  // a-settled-done-check-is-not-queued-again: a finish after a Done check that declared nothing says so, with its
  // reason, never "No ask stated".
  const line = key === "finished" && doneLine && !items.length && (!brief || brief.source === "none") ? doneLine
    // A turn that stated nothing reads the agent's own last line (the finish flag's detail), else NO_ASK_LINE. Follow-up's
    // own offline note is not the agent's line.
    : speaks ? (brief!.source === "none" ? (key === "finished" && fact && fact !== OFFLINE_FINISH ? fact : NO_ASK_LINE) : `${brief!.asks ? COMMAND_ASKS : ""}${brief!.ask}`)
    : brief && items.length ? items[0].title
    : flagFact(key, fact) || HEADLINE_WORD[key];
  const own = line !== doneLine && (speaks ? brief!.source !== "none" || line === fact : !!brief && items.length > 0 && items[0].kind === "question");
  return { key, label: since ? `${HEADLINE_WORD[key]} ${since}` : HEADLINE_WORD[key], line, source: "flag", ...(own ? { agentWords: true } : {}) };
}

/** A row's line: the headline's, without the PR refs the row already shows (sayNew), unless it is the agent's own words. */
export const rowLine = (h: Pick<Headline, "line" | "agentWords">, shown: { label?: string | null; chip?: string | null }): string => h.agentWords ? h.line : sayNew(h.line, shown);

/**
 * a-headline-says-only-what-is-new: what a headline's line repeats from the row it sits in, or null. The row already
 * shows its word ("Add reviewers"), the pill label ("Add reviewers #246") and the PR chip ("#246 running"), so a line
 * that contains any of those words, or names a PR ref one of them shows, says it twice. Normalised: case-insensitive,
 * punctuation ignored, an age ("4m") on the label ignored.
 */
export function repeatsRow(line: string, shown: { word?: string | null; label?: string | null; chip?: string | null; title?: string | null }): string | null {
  // A hyphenated word stays one word: "auto-send" doesn't repeat "Send".
  const norm = (x: string) => ` ${x.toLowerCase().replace(/[^\p{L}\p{N}#-]+/gu, " ").replace(/(^| )-+|-+( |$)/g, " ").trim()} `;
  const said = norm(line);
  for (const text of [shown.word, shown.label]) {
    if (!text) continue;
    const words = norm(text).trim().split(" ").filter(w => !/^\d+[smhdw]$/.test(w)).join(" ");
    if (words && said.includes(` ${words} `)) return `repeats "${words}"`;
  }
  const refs = new Set([shown.label, shown.chip, shown.title].flatMap(x => refsIn(x).map(r => r.ref)));
  for (const ref of refs) if (new RegExp(`${ref}(?!\\d)`).test(line)) return `repeats ${ref}`;
  return null;
}

/** A reviewers ask's new information: whom Follow-up suggests, else the PR's title. */
const reviewersLine = (i: Extract<NeedItem, { kind: "reviewers" }>) => i.suggested.length ? `Suggested: ${i.suggested.join(", ")}` : i.detail || "No reviewers yet";
/**
 * A PR flag's fact without what the row already says: the word ("Review" over "2 review threads") and a failing-checks
 * flag's PR ref ("#240 test, lint" reads "Failing: test, lint" beside the #240 chip). Home also drops any ref its chip
 * shows (sayNew).
 */
function flagFact(key: HeadlineKey, fact: string): string {
  if (key === "flagged") { const m = new RegExp(`^(${REF_SOURCE}) (.+)$`).exec(fact); if (m) return `${m[1]} failing: ${m[2]}`; }
  if (key === "review") return fact.replace(/\breview (threads?)\b/i, "$1");
  return fact;
}

/**
 * The line without the PR refs its row already shows (the pill label's "#246", the chip's "#240"), with the word that
 * tied them on ("on #240", "to #246:"): "Merge conflict to fix on #240" beside a #240 chip reads "Merge conflict to fix".
 * A ref the row doesn't show stays: it's how the line says which PR.
 */
export function sayNew(line: string, shown: { label?: string | null; chip?: string | null }): string {
  const refs = new Set([shown.label, shown.chip].flatMap(x => refsIn(x).map(r => r.ref)));
  let out = line;
  for (const ref of refs) out = out.replace(new RegExp(`(?:\\s+(?:on|to|for|in|of))?\\s*${ref}(?!\\d):?`, "gi"), " ");
  out = out.replace(/\s+/g, " ").trim().replace(/^[,:\u00b7-]\s*/, "");
  return out === line ? line : out ? out[0].toUpperCase() + out.slice(1) : line;
}

/** What a person item is about, by its task's kind: "the conflicts on #12". */
const PERSON_WHAT: Record<string, string> = { conflict: "the conflicts on", checks: "the failing checks on", review: "the review feedback on", restack: "the restack of" };
/**
 * say-it-once: a person item's headline line. The label already says whom it waits on ("Waits on a person"), so the
 * line names what: "Part of the conflicts on #12", and on Home beside the #12 chip "Part of the conflicts". 2026-11-29:
 * "Part of #12 waits on a person" under the "Waits on a person" label, 105 times in the live diagnostics.
 */
function personLine(top: Extract<NeedItem, { kind: "person" }>): string {
  const kind = top.taskKey.slice(0, top.taskKey.indexOf(":"));
  const target = top.taskKey.slice(top.taskKey.indexOf(":") + 1);
  const ref = parsePrKey(target) ? prRef(target) : null;
  const what = PERSON_WHAT[kind];
  if (what && ref) return top.part ? `Part of ${what} ${ref}` : `${what[0].toUpperCase()}${what.slice(1)} ${ref}`;
  return top.title.replace(/:? waits on (a person|its reviewer)(, not the agent)?$/, "");
}

/** The workspace's top item, used only when the agent itself isn't flagged. */
export function workspaceHeadline(items: NeedItem[]): Headline | null {
  if (!items.length) return null;
  const questions = items.filter((i): i is Extract<NeedItem, { kind: "question" }> => i.kind === "question");
  const top = items[0];
  // needsYou() already orders by urgency; questions read as a count when there are several.
  if (top.kind === "question") {
    const stopped = top.state === "stopped";
    if (questions.length > 1) return { key: "question", label: plural(questions.length, "question"), line: stopped ? `The main agent stopped until you answer ${top.questionId}` : questionMetaLine(top), source: "workspace", ...(stopped ? {} : { agentWords: true }) };
    // An outside ask keeps "Progress Q1 - title" on a row with one ask too: its id says whose question it is. The line
    // names it, so the label doesn't again (say-it-once: not "Question Progress Q1 / Progress Q1 - title").
    if (isOutsideId(top.questionId)) return { key: "question", label: "Question", line: questionMetaLine(top), source: "workspace", agentWords: true };
    return { key: "question", label: `Question ${top.questionId}`, line: top.detail || top.title, source: "workspace", agentWords: true };
  }
  switch (top.kind) {
    case "hold": return { key: "blocked", label: "On hold", line: top.detail || top.title, source: "workspace" };
    case "retry": return { key: "blocked", label: "Repairs stuck", line: top.title, source: "workspace" };
    case "capped": return { key: "blocked", label: "Repair unchanged", line: top.title, source: "workspace" };
    case "person": return { key: "blocked", label: top.review ? "Waits on reviewer" : "Waits on a person", word: top.review ? "Reviewer" : "Person", line: personLine(top), source: "workspace" };
    case "check": return { key: "blocked", label: "Check PR", line: top.title, source: "workspace" };
    case "message": return { key: "blocked", label: top.stopped ? "Message not run" : "Message not sent", line: top.title, source: "workspace" };
    // Another plugin's item reads as the plugin wrote it: its title is the word, its detail (or why the button failed) the line.
    // Another plugin's item: critical reads "Urgent" (danger), a warning "Action"; the line is the plugin's own title.
    case "alert": return top.severity === "critical"
      ? { key: "blocked", word: "Urgent", label: "Urgent", line: top.title, source: "workspace", agentWords: true }
      : { key: "action", label: "Action", line: top.title, source: "workspace", agentWords: true };
    case "stuck": return { key: "blocked", label: "Stuck", line: top.title.replace(/^Stuck \u00b7 /, "") || top.detail, source: "workspace" };
    case "answer": return { key: "blocked", label: "Check answer", line: top.title, source: "workspace" };
    case "finish": return { key: "finish", label: FINISH_WORD, line: FINISH_ASK[0].toUpperCase() + FINISH_ASK.slice(1), source: "workspace" };
    case "send": return { key: "repairs", label: sendButton(top.what), line: top.title, source: "workspace" };
    // a-headline-says-only-what-is-new: the label names the PR, so the line is the PR's title or whom to ask.
    case "merge": return { key: "merge", label: `Merge ${prRef(top.prKey)}`, line: top.detail || top.title, source: "workspace" };
    case "reviewers": return { key: "reviewers", label: `Add reviewers ${prRef(top.prKey)}`, line: reviewersLine(top), source: "workspace" };
    // alike-asks-are-one-row: the group says how many and, for reviewers, whom.
    case "group": {
      const first = top.members[0]!;
      if (first.kind === "reviewers") return { key: "reviewers", label: `Add reviewers · ${top.members.length} PRs`, line: `${reviewersLine(first)} · ${top.members.length} PRs`, source: "workspace" };
      return { ...workspaceHeadline([first])!, line: top.title };
    }
  }
}

/** Question ids the agent's open brief already asks. The popover shows that decision once, as the brief's ask. */
export function briefQuestionIds(row: Pick<InboxRow, "brief"> | null): Set<string> {
  return new Set(row?.brief?.state === "open" ? row.brief.questionIds ?? [] : []);
}
/** The workspace's items minus the questions the open brief already asks (decision 3: no repeat in the popover). */
export function withoutBriefQuestions(items: NeedItem[], row: Pick<InboxRow, "brief"> | null): NeedItem[] {
  const asked = briefQuestionIds(row);
  return asked.size ? items.filter(i => !(i.kind === "question" && asked.has(i.questionId))) : items;
}

/**
 * say-it-once: the to-dos under a headline that only say the headline again ("Add reviewers to #246: Ravi" above and
 * as the one row under it). Such a row drops its title and keeps its controls. A reviewers row repeats a reviewers
 * headline for its PR even when the wording differs ("Add reviewers to #246" over "Add reviewers to #246: Ravi").
 */
export function echoedItems(items: readonly NeedItem[], headline: Pick<Headline, "key" | "label" | "line"> | null, row: Pick<InboxRow, "brief"> | null): Set<string> {
  if (!headline) return new Set();
  const n = (x: string | null | undefined) => (x ?? "").trim().replace(/[.!?…:;,\s]+$/u, "").replace(/\s+/g, " ").toLowerCase();
  const said = n(headline.line);
  const brief = row?.brief?.state === "open" ? row.brief : null;
  const briefPr = brief ? reviewersBriefPr(brief) : null;
  const names = (i: Extract<NeedItem, { kind: "reviewers" }>) => briefPr ? briefPr === i.prKey
    : new RegExp(`${prRef(i.prKey)}(?!\\d)`).test(`${headline.label} ${headline.line}`);
  return new Set(items.filter(i => (!!said && n(i.title) === said) || (headline.key === "reviewers" && i.kind === "reviewers" && names(i))).map(i => i.key));
}

/**
 * say-it-once: where the popover says "N to do". Once: in the section header over the workspace's items when that
 * section shows, else on the meta line under the headline. Never in the pill's title, which phones show as the
 * sheet's title right above both (2026-11-13 render: "1 to do in this workspace" three times on one sheet).
 */
export const todoLine = (o: { flagged: boolean; todo: number; section: boolean; askFirst?: boolean }): { meta: boolean; section: boolean } =>
  // askFirst: the ask leads the popover right under the header, so the count rides the header and no section line repeats it.
  o.askFirst ? { meta: o.flagged, section: false } : ({ meta: o.flagged && o.todo > 0 && !o.section, section: o.flagged && o.section });

/** "3 to do": the workspace count shown inside the popover. Never on the pill, where it read like a count of agents. */
export const todoLabel = (items: NeedItem[]) => items.length ? `${items.length} to do` : "";

export type PillState =
  | { mode: "flag"; headline: Headline; todo: number }
  | { mode: "workspace"; headline: Headline; todo: number }
  | { mode: "undo"; label: string }
  | null;

export const UNDO_MS = 6_000;

/**
 * The single Follow-up pill for one agent. Flagged → its flag; just marked read → "Marked read" (Undo inside its popover) for 6 s;
 * otherwise the workspace's items when this is the workspace's main agent; else nothing.
 */
export function pillState(input: {
  row: Pick<InboxRow, "agentId" | "needs" | "snooze" | "brief"> | null;
  /** needsYou() for the workspace, only when this agent is its main agent. */
  items: NeedItem[];
  /** The workspace's outside run, only when this agent is its main agent: a finish that asked through it or ended it. */
  run?: OutsideRun | null;
  /** The store's last sign-off or Later ("later"); no kind is a sign-off. */
  recent: { agentIds: string[]; at: number; kind?: "sign_off" | "later" | "later_ws" } | null;
  /** This agent has a Done waiting on its Undo toast (client/done-windows.ts). */
  done?: boolean;
  /** The workspace's Done-check line (shared/status.ts finishLine), only when this agent is its main agent. */
  doneLine?: string | null;
  now: number;
}): PillState {
  const { row, recent, now } = input;
  const items = withoutBriefQuestions(input.items, row);
  // Done waits on its toast, so the Action brief is still open on the daemon: the developer's move owns the pill for
  // as long as the toast does (the store clears it when the toast ends), not a fixed 6 s.
  if (row && input.done) return { mode: "undo", label: "Done" };
  const flag = row ? flagHeadline(row, now, items, input.run, input.doneLine) : null;
  if (flag) return { mode: "flag", headline: flag, todo: items.length };
  if (row && recent && recent.agentIds.includes(row.agentId) && now - recent.at < UNDO_MS) return { mode: "undo", label: recent.kind === "later" ? "Later" : "Marked read" };
  const work = workspaceHeadline(items);
  return work ? { mode: "workspace", headline: work, todo: items.length } : null;
}
