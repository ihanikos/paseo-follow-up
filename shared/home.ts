import { finished as finishState, FINISHED_WORD } from "./finish";
import { finishLine, perSnapshot, steadyNow } from "./status";
import { prLinkOf } from "./pr-link";
import { isOpenDraft } from "./pr-glyph";
import { CHECKS_NOT_STARTED, PR_CHECKING_WORD, checksState } from "./pr-status";
import { finishedTask } from "./finished";
import { threadsToCount } from "./pr-ownership";
import type { ArchiveFacts } from "./row-menu";
import { sendingOf, type Sending } from "./sending";
import { activeNeeds, liveLine, workspaceNeeds, needsYou, sendAsk, stackOrder, workspaceSnoozed, type NeedItem } from "./attention";
import { prTone, type PrTone } from "./pr-tone";
import { activity, type Activity } from "./activity";
import { followUpObligations, recoveryBatch } from "./follow-up";
import { rowLine, rowWord, rowHeadline, flagAt, flagHeadline, FYI_KEYS, isNewsOnly, HEADLINE_ICON, HEADLINE_TONE, HEADLINE_WORD, workspaceHeadline, withoutBriefQuestions, type Headline, type HeadlineKey, type HeadlineTone } from "./headline";
import { agentRunning, flagFate, quietFinish, rowTitle, sectionOf, withoutQuietAsk, type InboxRow } from "./inbox";
import { settled, summary } from "./model";
import { prTotal } from "./lite-list";
import type { ListPr as Pr, ListWorkspace as Workspace } from "./list";
import { isOpen as questionOpen, deferredNow, commandRunning, runningLine, runsNow } from "./questions";
import { withSettledBrief } from "./optimistic-answers";
import { taskSchedule } from "./task-trigger";
import { agentFacts, lowerLead, nowOf, positionText, type NowWorkspace } from "./now";
import { freshPriorities, priorityRow, type Priority, type PrioritySourceKind } from "./priorities";
import { DEFAULT_SORT, sortItems, type SortMode } from "./sort";
import { connectedLine } from "./connected-note";
import { forwardNote, isAgentNote, messageSender, notificationText, senderLabel, workItems } from "./message-sender";
import { ANSWER_TIER, type ContextRequest } from "./catch-up";
import { answerLine, questionLine, questionsByWorkspace } from "./your-questions";
import { chipsSig, rowChips, type RowChips } from "./row-chips";
import { prLink } from "./presentation";
import { refOf, changeNoun, leadingRef } from "./forge";
import { english, type Tr } from "./i18n";
import { dateText } from "./kept-intl";

/**
 * Home (design §3): every workstream in one list, grouped by what it needs from the developer. Pure, so the
 * grouping and the order inside Needs you are tested without a host. A workstream is a workspace with its root
 * agent; a workspace with several flagged root agents shows one row per agent.
 */

export const HOME_GROUPS = ["needs", "updates", "older", "sending", "running", "waiting", "later", "quiet"] as const;
export type HomeGroupId = typeof HOME_GROUPS[number];
export const GROUP_TITLE: Record<HomeGroupId, string> = {
  needs: "Needs you", updates: "Updates", older: "Older", sending: "Sending", running: "Working", waiting: "Waiting on others", later: "Later", quiet: "Quiet",
};

/**
 * Inside Needs you: blocking asks first, then decisions only the developer makes, then finished turns to sign off, then
 * answers to the developer's own questions (`ANSWER_TIER`, Your questions: something to read, never a blocker).
 */
export type Tier = 0 | 1 | 2 | 3;
export { ANSWER_TIER };
const TIER: Record<HeadlineKey, Tier> = {
  permission: 0, error: 0, paused: 0, blocked: 0, decision: 0, question: 0,
  action: 1, repairs: 1, finish: 1, merge: 1, reviewers: 1, review: 1, flagged: 1,
  finished: 2, pr_closed: 2, pr_merged: 2,
};
export const tierOf = (key: HeadlineKey): Tier => TIER[key];

/**
 * the-blocking-bar-is-per-row: the rows that wear the amber edge: Needs-you rows of tier 0 (the agent stopped until
 * the developer acts). One rule for every list that draws Home's rows (Home, the sidebar view, phones).
 */
export const blocksOn = (s: Pick<Workstream, "group" | "tier">): boolean => s.group === "needs" && s.tier === 0;

/**
 * the-line-wins-the-width: how much of a desktop row's line holds its place before the chip rail yields: its own width
 * (12 px text measured 5.45 px a character in the 1280 render; 5.6 keeps a hair of slack) up to LINE_KEEPS, about 46
 * characters. An overestimate reserves empty room beside a line and truncates chips that fit ("Mer…"). A short line never takes chips' room
 * it doesn't use; a long one keeps 40 characters, then grows into whatever the rail leaves.
 */
export const LINE_KEEPS = 260;
const CHAR_PX = 5.6;
/**
 * Every width estimate here assumes Paseo's default text size; `ratio` is the type scale's (client/type-scale.tsx,
 * invariant 479), 1 at the default, where each estimate is exactly what it was.
 */
export const lineBasis = (text: string, ratio = 1): number => Math.min(Math.round(LINE_KEEPS * ratio), Math.ceil(text.length * CHAR_PX * ratio));
/**
 * The most a line grows to: its whole text (plus a character of slack), so leftover room goes to the chip rail. Not
 * wider: at 6.5 px a character the line kept blank room the rail's second chip needed (r7, 1440).
 * A short line is counted by its letters: the average cut "Compacting" and its ellipsis short beside an empty rail.
 */
export const lineWidth = (text: string, ratio = 1): number => Math.ceil(Math.max((text.length + 1) * CHAR_PX, text.length <= SHORT_LINE ? lettersPx(text) : 0) * ratio);
const SHORT_LINE = 20;
/** The widths at 12 px of the letters a sans font draws narrow, wide and as capitals; the rest are 6.7. */
const lettersPx = (text: string): number => [...text].reduce((px, ch) => px + (/[\sfijlrtI.,:;'|!\u00b7]/.test(ch) ? 4 : /[mwMW@%\u2026]/.test(ch) ? 12 : /[A-Z]/.test(ch) ? 8.7 : 6.7), 0);
export type BadgeTone = "warning" | "danger" | "success" | "merged" | "muted";
export type Badge = { text: string; tone: BadgeTone };
/**
 * The newest change of main agent within a day, when an agent or Follow-up made it (the developer knows their own).
 * Home badges it; the panel shows "Main agent changed: A → B" with Undo.
 */
export function recentMainChange(w: Pick<Workspace, "mainHistory" | "mainAgentId">, now: number): NonNullable<Workspace["mainHistory"]>[number] | null {
  const last = w.mainHistory?.at(-1);
  return last && last.by !== "developer" && last.to === w.mainAgentId && now - Date.parse(last.at) < 24 * 60 * 60_000 ? last : null;
}
/** `checks.spoken`: what a screen reader says for `text` when the glyph alone would be ambiguous ("4 PRs with failed checks"). */
/** `draft`: the PR the chip names is an open draft, drawn with the draft glyph and a muted "Draft" (invariant 485). */
export type PrChip = { label: string; tone: PrTone; checks: { text: string; tone: BadgeTone; spoken?: string } | null; url: string | null; draft?: boolean };
/** A Paseo workspace as Home needs it. Untracked workspaces still get a row, in Quiet. */
export type PaseoWorkspaceLite = {
  id: string; name: string; project: string | null; activityAt: string | null;
  /** Paseo's project id, for its project icon (invariant 480). Absent on a row kept by an older client. */
  projectId?: string | null;
  /** The row's host, on a row from another host in the merged list; this client's own rows leave it out. */
  hostId?: string;
  /** From the descriptor's git runtime (0.15.x); refreshed by Paseo, never by spawning git here. */
  branch?: string | null;
  /** The descriptor's own PR, when Paseo's GitHub runtime knows one. */
  pr?: { number: number | null; title: string } | null;
  /** What archiving would touch, from the same descriptor (row menu's Archive confirm). */
  archive?: ArchiveFacts;
  /** Paseo's pin (0.17+, shared with Paseo's sidebar): an ISO time, null when unpinned, absent when the host has no pins. */
  pinnedAt?: string | null;
  /** Paseo's workspace labels. */
  labels?: string[];
  /** The host's label, on a row from another host in the merged sidebar list (a-host-label-names-only-the-others). */
  host?: string;
  /** Every row's host label, the main host's too, while more than one host is drawn: what Display's Host filter tests (invariant 414). */
  hostName?: string;
  /** Its host can't be reached: the row is as last seen, muted (one-list-covers-every-host). */
  offline?: true;
  /** A workspace an agent or plugin started in the background; hidden unless Show background is on. */
  background?: boolean;
};

export type Workstream = {
  /** Stable list key: `agent:<id>` for an agent row, `ws:<id>` for a workspace row. */
  key: string;
  agentId: string | null;
  workspaceId: string | null;
  title: string;
  /** "› Agent" when the workspace has more than one root agent. */
  agent: string | null;
  project: string | null;
  group: HomeGroupId;
  tier: Tier | null;
  icon: string;
  tone: HeadlineTone | "running" | "success";
  /** Muted second part: the ask, the last action, or why it waits. */
  line: string;
  /** Invariant 494: the quiet Smart Session line under a provider-quota row (it opens nothing when installed; Paseo opens only a plugin's own settings). */
  quotaHint?: "settings" | "readme";
  /** A finished row's own words from the agent's Done, without the row's "Finished": what other surfaces quote, never cut out of `line`. */
  doneNote?: string;
  /** The decisive word for the line ("Permission", "Merge"), when there is one. */
  word: string | null;
  /**
   * What the row's agent is working on (shared/now.ts), drawn before the line in the title's colour, with its place
   * when the agent listed its steps ("2 of 4"). Absent when nothing is known: the line alone, never a placeholder.
   */
  lead?: { text: string; position: string | null } | null;
  badges: Badge[];
  pr: PrChip | null;
  /** The age shown on the right. */
  at: string | null;
  /** Later rows: when it comes back (an ISO time, "next-event" or "pr:<repo#n>"); the time column shows this instead of the age. */
  wakeAt?: string | null;
  readyToArchive: boolean;
  /**
   * A workspace whose only ask is the backlog Auto-send found when it turned on: how many repairs wait for its Send.
   * Needs you draws every such row behind one line ("12 repairs waiting for your OK") that counts once (needsLines).
   */
  backlog?: number;
  /** Latest activity anywhere on the workstream, for the Recent sort. */
  activityAt?: string | null;
  /**
   * The newest thing a person or an agent did here (an agent's turn, a message to it, Paseo's own workspace activity),
   * without Follow-up's own bookkeeping (a PR poll moves `updatedAt`): what Display's Active filter reads (invariant 294).
   */
  activeAt?: string | null;
  /** Existing importance data: a big open question. */
  urgent?: boolean;
  /**
   * The developer marked the row's workspace important (`Workspace.important`): in Needs you it sorts after blocking
   * asks and before everything else (invariant 319), and the row wears a quiet star so the order explains itself.
   */
  important?: boolean;
  /** The nearest task deadline, when a scheduled task has one. */
  due?: string | null;
  /** A fresh external priority (Priority sort): the one-line reason and its sources. Never invented. */
  priority?: { score: number; reason: string; source: { kind: PrioritySourceKind; label: string } | null } | null;
  /**
   * The workspace's first live Compass note as one line ("Dana: APP-142 before the demo"), on the row that owns its
   * lines. A live note is a reason: a row the ranker gave no reason shows it (docs/compass.md).
   */
  compass?: string | null;
  /**
   * How many of the workspace's agents are running (an agent row without a workspace: its own agent), whichever group
   * the row is in (`runningIn`, invariant 240). Needs-you rows show it after their line ("2 running"); every other group
   * says it by being there.
   */
  running?: number;
  /** Sending rows: the Send now the server would take (never one that waits on the developer: that's in Needs you). */
  sendNow?: { batchId: string; count: number; what: string } | null;
  /** Needs-you rows: the one line of one-click chips that answers the headline ask (shared/row-chips.ts, #397). */
  chips?: RowChips | null;
  /** Changes whenever anything shown on the row changes, so a memoised row re-renders only then. */
  sig: string;
};


export type HomeGroup = { id: HomeGroupId; title: string; items: Workstream[] };
export type HomeModel = {
  groups: HomeGroup[]; needs: number; byKey: Map<string, Workstream>;
  /** Decision Q8's raised Linear issues (no workspace, so no row of their own): they head Needs you and count in it. */
  raised?: number;
  /** One hold line per machine, shown once at the top of Sending, and only while Sending has rows. */
  hold: string | null;
  /** The sort the groups are in, and when fresh external priorities were ranked (null: "By urgency"). */
  sort: SortMode; rankedAt: string | null;
  /** False when the agents' activity map is absent (an older worker, or not read yet): Display's Active filter hides nothing then (invariant 294, fail open). */
  activityKnown?: boolean;
  /** The fresh external priorities the Priority sort read, so `resortHome` orders the same rows the same way. */
  priorities?: Map<string, Priority>;
  /** How many workspaces have a running agent, in any group (invariant 240): what a summary's "N running" counts. */
  running?: number;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** In flight: the send glyph. Queued to go out on its own: the clock family, never Running's spinner (Q51). */
const sendingIcon = (s: Sending) => s.state === "sent" ? "Send" : "ClockArrowUp";

type ChipChecks = NonNullable<PrChip["checks"]>;
/** One PR's checks as the chip says them. Null: its status isn't known (unknown is not ✓). */
function prChecks(s: Pr["snapshot"]): ChipChecks | null {
  return !s?.complete ? null
    : s.state === "MERGED" ? { text: "merged", tone: "merged" }
    : s.state === "CLOSED" ? { text: "closed", tone: "muted" }
    : s.failedChecks?.length ? { text: `✗ ${s.failedChecks.length}`, tone: "danger", spoken: plural(s.failedChecks.length, "failed check") }
    : checksState(s) === "running" ? { text: PR_CHECKING_WORD, tone: "muted" }
    : checksState(s) === "not-started" ? { text: CHECKS_NOT_STARTED.toLowerCase(), tone: "muted" }
    : checksState(s) === "cancelled" ? { text: `⊘ ${s.cancelledChecks!.length}`, tone: "warning", spoken: plural(s.cancelledChecks!.length, "cancelled check") }
    : threadsToCount(s).length ? { text: plural(threadsToCount(s).length, "thread"), tone: "warning" }
    : { text: "✓", tone: "success", spoken: "checks passed" };
}
/**
 * The PR chip as a screen reader says it, the same on every surface that draws it (a Home row's label, the detail
 * pane's chip, the phone's meta line): "Pull request #1029 and 125 more, 4 PRs with failed checks". The glyph alone
 * is ambiguous: "✗ 4" counts PRs on a chip for many open PRs and checks on a chip for one.
 */
export function prChipSpoken(pr: PrChip): string {
  const [, number, more] = /^([#!]\d+)(?:\+(\d+))?$/.exec(pr.label) ?? [, pr.label, undefined];
  // forge-refs: "!41" is a GitLab merge request.
  const name = `${number?.startsWith("!") ? "Merge request" : "Pull request"} ${number}${more ? ` and ${more} more` : ""}`;
  const said = pr.draft ? `${name}, draft` : name;
  return pr.checks ? `${said}, ${pr.checks.spoken ?? pr.checks.text}` : said;
}
/** How bad an open PR's checks are, worst first: failing, open threads or a cancelled required check (invariant 855), unknown, running, draft, clear. */
function chipRank(s: Pr["snapshot"]): number {
  // A failed check read before a partial read is still a failure: the chip counts it as the live line does.
  if (s?.failedChecks?.length) return 0;
  if (!s?.complete) return 2;
  return threadsToCount(s).length || s.cancelledChecks?.length ? 1 : s.checksPending ? 3 : s.draft ? 4 : 5;
}
/** A PR summary as a row draws it: "#2143 +5", the count apart from the number (the label keeps "#2143+5"). */
export const prLabelText = (label: string): string => label.replace(/\+(\d)/, " +$1");

/**
 * The PR chip (`a-pr-summary-says-the-worst`): the workspace's PRs in one chip, so it says the worst of its open PRs,
 * never the first one's. It names the first open PR in stack order with the worst state ("#1058+125"), else the first
 * that hasn't settled, else the last; "+n" counts the rest. At failing checks it counts the PRs failing ("✗ 4", spoken
 * "4 PRs with failed checks"), the same number as the panel's "Checks failed on 4 PRs"; at open threads it adds up the
 * threads. An open PR whose status isn't known keeps it from saying ✓. 2026-11-22: a
 * 126-PR workspace with four PRs failing checks read "#1001+125 ✓", the first PR's state.
 */
const chipDraft = (pr: Pr): boolean => isOpenDraft(pr.snapshot);
const prChipOnce = perSnapshot(w => computePrChip(w));
// The chip reads no clock: one fixed reading, so it is answered once per workspace copy.
export const prChip = (w: Workspace | undefined): PrChip | null => w?.prs.length ? prChipOnce(w, 0) : null;
function computePrChip(w: Workspace): PrChip {
  const ordered = stackOrder(w.prs);
  const open = ordered.filter(p => !settled(p));
  // The list leaves most settled PRs out (shared/lite-list.ts): they still count in "+n" (prTotal).
  const more = (open.length || prTotal(w)) - 1;
  if (open.length <= 1) {
    const pr: Pr = open[0] ?? ordered.at(-1)!;
    return { label: `${refOf(pr.repo, pr.number)}${more > 0 ? `+${more}` : ""}`, tone: prTone(pr), checks: prChecks(pr.snapshot), url: pr.snapshot?.url ?? null, draft: chipDraft(pr) };
  }
  const ranks = open.map(p => chipRank(p.snapshot));
  const worst = Math.min(...ranks);
  const at = open.filter((_, i) => ranks[i] === worst);
  const pr = worst < 5 ? at[0]! : open[0]!;
  const sum = (f: (s: NonNullable<Pr["snapshot"]>) => number) => at.reduce((n, p) => n + f(p.snapshot!), 0);
  const checks: ChipChecks | null = worst === 0 ? { text: `✗ ${at.length}`, tone: "danger", spoken: `${plural(at.length, changeNoun(at.map(p => p.repo)).short)} with failed checks` }
    : worst === 1 ? { text: plural(sum(s => threadsToCount(s).length), "thread"), tone: "warning" }
    : worst === 2 ? null
    : prChecks(pr.snapshot);
  return { label: `${refOf(pr.repo, pr.number)}${more > 0 ? `+${more}` : ""}`, tone: prTone(pr), checks, url: pr.snapshot?.url ?? null, draft: chipDraft(pr) };
}

/**
 * the-rail-keeps-its-first-chip: what the line's reserve (`lineBasis`) leaves for the rail's first chip, the most telling
 * one (`railChips`): its width at 11 px (about 5.1 px a character, with padding, icon and border, plus 8 px of
 * slack), whole. The rail also starts at this width (`ChipRail`'s flexBasis).
 * 2026-11-29: once a question row's line was the whole question, the line held 260 px at 1280 and Billing retries' chip
 * shrank to "#142+1", cutting its red "✗ 1".
 */
const CHIP_CHAR_PX = 5.1;
/** "Draft", the chip's draft mark in English (`prs.draftMark`). */
const DRAFT_WORD_CHARS = 5;
export function railKeeps(s: Pick<Workstream, "badges" | "pr">, ratio = 1): number {
  const first = railChips(s)[0];
  return first ? chipPx(first, ratio) : 0;
}
/**
 * One chip's drawn width, whole: its words at 11 px times the Interface size's ratio (the padding and the 11 px icon
 * don't scale). 2026-12-21, rowchips at Interface size 18: a red chip held at its 11 px width was clipped to a sliver.
 */
function chipPx(c: RailChip, ratio = 1): number {
  const ch = CHIP_CHAR_PX * ratio;
  const px = c.kind === "badge" ? 12 + c.badge.text.length * ch
    : 2 + 12 + 11 + 4 + prLabelText(c.pr.label).length * ch + (c.pr.checks ? 4 + c.pr.checks.text.length * ch : 0)
      + (c.pr.draft ? 4 + DRAFT_WORD_CHARS * ch : 0);
  // +8: the rail starts at this width, and a few pixels short clipped the chip's last mark ("#142+1 ✗…", r7 1280). Whole:
  // the first chip takes its width from the line (down to LINE_FLOOR), or drops into "+N", never cut.
  return Math.ceil(px) + 8;
}
/** A chip in a red state: a danger badge (Conflict, Budget reached) or a PR chip whose checks failed. */
export const urgentChip = (c: RailChip): boolean => c.kind === "badge" ? c.badge.tone === "danger" : c.pr.checks?.tone === "danger";
/**
 * a-red-chip-never-folds (invariant 344): the width the rail holds whatever the line wants: every red chip whole (they
 * lead `railChips`), with the rail's 10 px gaps between them. 0 for a row without one. The row's reserves leave it
 * (`rowReserve`, `titleRoom`), so the line gives up its text before a red chip drops into "+N". 2026-12-08 renders at
 * 1440: a finished row with a 37-character line drew its Conflict and its PR as "+2" while the line kept 33 characters.
 */
/**
 * The rail's hold as CSS: `holds` while the row has `reserve` (the title's floor, the word, the mark, "+N", the
 * gaps; never the line's) beside it, less below. The time column outranks a red chip (invariant 34): a row too narrow
 * for both folds it into "+N". 2026-12-09 rowchips at list 320: a fixed floor pushed a "+2" onto its time.
 */
export const holdsCss = (holds: number, reserve: number): string => `min(${holds}px, max(0px, 100% - ${reserve}px))`;
export function railHolds(s: Pick<Workstream, "badges" | "pr">, ratio = 1): number {
  const red = railChips(s).filter(urgentChip);
  return red.length ? red.reduce((n, c) => n + chipPx(c, ratio), 0) + 10 * (red.length - 1) : 0;
}

/**
 * a-row-never-clips-a-chip (invariants 34 and 176): the line keeps its reserve (`lineBasis`, up to `LINE_KEEPS`) first;
 * the rail's first chip takes width from the line down to `LINE_FLOOR` (the line shrinks before the rail does); every
 * chip that doesn't fit whole, the first included below that floor, drops into "+N". The ask text is what people read,
 * so the line is never a stub.
 */
/** A written text size at the Interface size's ratio, rounded as the client draws it (client/type-scale.tsx `scaleSize`). */
export const textPx = (size: number, ratio = 1): number => ratio === 1 ? size : Math.max(1, Math.round(size * ratio));
export const LINE_FLOOR = 160;
export const lineFloor = (text: string, ratio = 1): number => Math.min(Math.round(LINE_FLOOR * ratio), Math.ceil(text.length * CHAR_PX * ratio));
/**
 * Below this a squeezed line shows nothing, not a lone separator or "· …": its words wrap onto a hidden second line.
 * About "· " and three characters with the ellipsis at 12 px.
 */
export const LINE_SHOWS = 40;
/** A wide row's title keeps this much (or its own width) when the list is too narrow for everything else. */
export const TITLE_KEEPS = 80;
export const titleFloor = (title: string, ratio = 1): number => Math.min(Math.round(TITLE_KEEPS * ratio), Math.ceil(title.length * 7 * ratio));
/**
 * nothing-runs-onto-the-time (invariant 34): what a wide row's line must leave for the rest of its line when the list is
 * narrow, generously estimated (7 px a character at 12-13 px): the title's floor, the word, the running mark, the rail
 * at "+N", Send now, the gaps. Its gaps and paddings are pixels that never shrink, so below the default Interface size
 * it keeps its default-size width (`Math.max(1, ratio)`); the mark counts at its drawn size (`markWhole`, `textPx`).
 * The line's floor is LINE_FLOOR only while the row has that much beside it; below, it
 * gives way before the title's floor does, so in a 400 px list the line shortens instead of drawing over the time.
 */
export function rowReserve(r: { title: string; word: string | null; mark: string | null; rail: boolean; sendNow: boolean; read: boolean; holds?: number }, ratio = 1): number {
  return 10 + titleFloor(r.title, ratio) + Math.ceil(((r.word ? r.word.length * 7 : 0) + (r.rail ? 40 : 0) + (r.sendNow ? 100 : 0) + (r.read ? READ_PX : 0)) * Math.max(1, ratio)) + (r.mark ? markWhole(r.mark, textPx(12, ratio)) : 0) + (r.holds ?? 0) + 10;
}
/**
 * An update's Read pill on a wide row (client/home-list.tsx `ReadPill`): about 59 px drawn, its 8 px margin and the
 * row's 10 px gap. It sits in the row's line, so the title's room and the line's floor both leave it (invariant 34):
 * without it they overran the row by its width and drew the pill over the time (Home's Pinned, 2026-12-06).
 */
export const READ_PX = 80;
/** What a wide row's title leaves for the rest of its line (`titleMaxCss`): the word, the line's floor, the mark, "+N", Send now, Read, the gaps. */
export function titleRoom(r: { word: string | null; line: string; mark: string | null; rail: boolean; sendNow: boolean; read: boolean; holds?: number }, ratio = 1): number {
  return 10 + Math.ceil(((r.word ? r.word.length * 7 + 10 : 0) + (r.rail ? 40 : 0) + (r.sendNow ? 100 : 0) + (r.read ? READ_PX : 0)) * Math.max(1, ratio)) + (r.mark ? markWhole(r.mark, textPx(12, ratio)) : 0) + lineFloor(r.line, ratio) + (r.holds ?? 0);
}
/**
 * A wide row's running mark ("· ◌ 2 running") keeps its whole width while the row has `reserve` (the title's floor,
 * the word, "+N", the gaps) beside it, and only below that gives way, down to its spinner. Flex shrink factors can't
 * order this: the overflow is shared by factor times width, so a mark beside a long title still lost a pixel and read
 * "2 runni…" at 1440 (2026-12-04).
 */
/**
 * A wide row's title never flex-shrinks; its max-width is the room the rest of the row leaves (`others`: the word, the
 * line's floor, the running mark, "+N", the gaps), capped at 55 % and never under `titleFloor`. A shrink factor lost it
 * a pixel to its line ("acme-split-shipme…" at 1440), and a min-width from an estimate padded short titles with blank
 * room (2026-12-04); a max-width does neither: a title that fits is drawn at its own width.
 */
export const titleMaxCss = (title: string, others: number, ratio = 1, parts?: RowParts): string => `max(${parts === undefined ? `${titleFloor(title, ratio)}px` : titleFloorCss(title, parts, ratio)}, min(55%, 100% - ${others}px))`;
/** What sits beside a wide row's title: its word, its running mark, whether it has a rail, Send now, Read, its red chips' hold. */
export type RowParts = { word: string | null; mark: string | null; rail: boolean; sendNow: boolean; read: boolean; holds?: number };
/**
 * the-time-outranks-every-floor (invariant 1126): a narrow wide row gives way in one order, and the time outranks all
 * of it: the line, then the running mark down to its spinner (both against `rowReserve`), then the title down to a
 * readable floor (`titleReadable`), then the kind word down to a few characters with an ellipsis (`wordMinPx`), then
 * the red chips fold into "+N" (they outrank the title's floor, invariant 344), and only then the title below its
 * readable floor. Each floor is CSS against what outranks it, so they never overrun together.
 *
 * `rowFixed` is what never gives way, counted as drawn, not generously (a wide estimate shortens the title with room
 * to spare; 2026-12-21, titles at the default size shortened by up to 40 px at list 300): the row's 10 px gaps between
 * the title, the line, the mark and the rail (a word's own gap is the one the line takes back with its -10), the mark
 * at its spinner (it sits 6 px in), the rail at "+N" (`morePx`), Send now and Read as `rowReserve` counts them.
 */
export function rowFixed(r: RowParts, ratio = 1): number {
  const size = textPx(12, ratio), grow = Math.max(1, ratio);
  const gaps = 10 * (1 + (r.mark ? 1 : 0) + (r.rail ? 1 : 0));
  // A rail holding red chips adds its 6 px gap before "+N" once more (`ChipRail`'s least: the hold, 6, `morePx`).
  return gaps + (r.mark ? 8 + 4 + size - 6 : 0) + (r.rail ? morePx(9, ratio) + (r.holds ? 6 : 0) : 0) + (r.sendNow ? Math.ceil(100 * grow) : 0) + (r.read ? Math.ceil(READ_PX * grow) : 0);
}
/**
 * Each glyph's width at 12 px in the Arial-metric sans (Arial, Helvetica, the Linux sans): word by word the widest of
 * the fonts a row may get (system-ui, Inter, SF draw narrower), measured 2026-12-21. A flat rate either cut a short word
 * ("Send" draws 7 px a character, "Rev…" at 6) or over-counted a long one ("Permission" 5.9), and the title paid for it.
 * Anything else (accents, other scripts) counts a whole em.
 */
const GLYPH_12: readonly (readonly [string, number])[] = [["'", 2.3], ["ijl", 2.67], ["ftI. ", 3.34], ["r-", 4], ["cksvxyzJ", 6],
  ["abdeghnopquL0123456789", 6.67], ["FTZ", 7.34], ["ABEKPSVXY", 8], ["wCDHNRU", 8.67], ["GOQ", 9.34], ["mM", 10], ["W", 11.34]];
const glyph12 = (ch: string): number => GLYPH_12.find(([set]) => set.includes(ch))?.[1] ?? 12;
const glyphs12 = (text: string): number => [...text].reduce((sum, ch) => sum + glyph12(ch), 0);
/** A kind word (Permission, Decision, Review…) at its widest, at the size it is drawn (12 px times the ratio, rounded: `textPx`): never counted narrower than it draws. */
export const wordPx = (word: string | null, ratio = 1): number => word ? Math.ceil(glyphs12(word) * textPx(12, ratio) / 12) : 0;
/** The least a kind word keeps once it gives way: its first three characters and the ellipsis. */
export const wordMinPx = (word: string | null, ratio = 1): number => Math.min(wordPx(word, ratio), Math.ceil((glyphs12([...(word ?? "")].slice(0, 3).join("")) + 9) * textPx(12, ratio) / 12));
/**
 * A title's readable floor: its first word (at least 4 and at most 8 characters) and the ellipsis, each glyph at its
 * Arial-metric width at the size it is drawn (13 px times the ratio, rounded: `textPx`; `GLYPH_12`; the ellipsis a whole
 * em); never more than its `titleFloor`. At Interface size 18 the title draws at 17, not 16.7: "Search…" is 71 px. 2026-12-21,
 * Interface size 18, list 320: "S…" beside a whole "Permission" read the wrong way round (the title names the item, the
 * kind word only labels it), and a flat 7 px a character still drew "Searc…".
 */
export const titleReadable = (title: string, ratio = 1): number => {
  const text = [...title.trim()], first = Math.min(Math.max((title.trim().split(/\s+/)[0] ?? "").length, 4), 8);
  return Math.min(titleFloor(title, ratio), Math.ceil((glyphs12(text.slice(0, first).join("")) + 12) * textPx(13, ratio) / 12));
};
/** What the title's floor gives way to above its readable floor: everything that never gives way, the word whole, the red chips whole. */
export function titleLeaves(r: RowParts, ratio = 1): number {
  return rowFixed(r, ratio) + wordPx(r.word, ratio) + (r.holds ?? 0);
}
/**
 * The title's floor as CSS: `titleFloor` while the row has `titleLeaves` beside it; then down to its readable floor;
 * below that only once the word is at its least and the red chips have folded (`rowFixed` and `wordMinPx` beside it).
 */
export const titleFloorCss = (title: string, r: RowParts, ratio = 1): string =>
  `min(${titleFloor(title, ratio)}px, max(min(${titleReadable(title, ratio)}px, max(0px, 100% - ${rowFixed(r, ratio) + wordMinPx(r.word, ratio)}px)), 100% - ${titleLeaves(r, ratio)}px))`;
/**
 * The kind word's width as CSS (its max-width; it never flex-shrinks): whole while the row has the title's readable
 * floor and the red chips beside it, then down to `wordMinPx` with an ellipsis, and below that only for the time.
 */
export const wordMaxCss = (word: string, title: string, r: RowParts, ratio = 1): string =>
  `max(min(${wordMinPx(word, ratio)}px, max(0px, 100% - ${rowFixed(r, ratio)}px)), 100% - ${rowFixed(r, ratio) + titleReadable(title, ratio) + (r.holds ?? 0)}px)`;
/** The red chips' hold gives way to what outranks it (`holdsCss`): what never gives way, the title's readable floor, the word at its least. */
export const holdReserve = (title: string, r: RowParts, ratio = 1): number => rowFixed(r, ratio) + titleReadable(title, ratio) + wordMinPx(r.word, ratio);
/**
 * The rail's least width once it says "+N": the 6 px gap and the count whole at 11 px (8 px a character, generous), at
 * the surface's Interface size, so a larger count never runs onto the time.
 */
export const morePx = (n: number, ratio = 1): number => 6 + Math.ceil(8 * (1 + String(n).length) * ratio) + 2;
/** A wide row's running mark whole at `size` px: what its floor holds (markFloorCss) and what the row's reserves leave it. */
export const markWhole = (text: string, size: number): number => 8 + 4 + size + 4 + Math.ceil(size * 0.62) * text.length + 4;
export const markFloorCss = (text: string, size: number, reserve: number): string => {
  const whole = markWhole(text, size), spinner = 8 + 4 + size;
  return `min(${whole}px, max(${spinner}px, 100% - ${reserve}px))`;
};
/** The line's min-width as CSS: LINE_FLOOR (or its own width) while the row has `reserve` beside it, less below. */
export const lineFloorCss = (text: string, reserve: number, ratio = 1): string => `min(${lineFloor(text, ratio)}px, max(0px, 100% - ${reserve}px))`;
/**
 * Which chips the rail can't show whole, from their laid-out boxes in a rail `width` wide that wraps onto hidden lines:
 * a chip on a later line, or one sticking out of the first (a lone chip wider than the rail). They are not drawn, and
 * the rail says "+N" for them; a chip is never clipped to a sliver. Unmeasured chips count as shown.
 */
export function hiddenChips(boxes: readonly ({ x: number; y: number; width: number } | null)[], width: number | null): Set<number> {
  const out = new Set<number>();
  if (width === null) return out;
  boxes.forEach((b, i) => { if (b && (b.y > 0.5 || b.x < -0.5 || b.x + b.width > width + 0.5)) out.add(i); });
  return out;
}

/**
 * The chips' boxes against their rail's, from live client rects (the web's `getBoundingClientRect`). A chip's onLayout
 * fires only when its size changes, so a chip pushed out of a narrow rail kept its old x once the rail widened and
 * stayed in "+N" beside free room (2026-12-09 rowchips: "#188 ✗ 1" folded beside ~100 px). Null: not mounted.
 */
export function boxesWithin(wrap: { left: number; top: number; width: number }, chips: readonly ({ left: number; top: number; width: number } | null)[]): ({ x: number; y: number; width: number } | null)[] {
  return chips.map(b => b ? { x: b.left - wrap.left, y: b.top - wrap.top, width: b.width } : null);
}

/** One trailing chip on a desktop row: a semantic badge or the PR chip. */
export type RailChip = { kind: "badge"; badge: Badge } | { kind: "pr"; pr: PrChip };
const TONE_RANK: Record<BadgeTone, number> = { danger: 0, warning: 1, success: 2, merged: 2, muted: 3 };
/**
 * row-chips-never-cover-the-time: a row's chips in the order they keep their place when the row is narrow (the last
 * drops first). Red before amber before green before grey, so a failing check or a conflict outlasts "Approved"; the PR
 * chip ranks by its checks (unknown or muted: just ahead of green) and goes before a badge of the same tone.
 */
export function railChips(s: Pick<Workstream, "badges" | "pr">): RailChip[] {
  const chips: RailChip[] = [...s.badges.map(badge => ({ kind: "badge" as const, badge })), ...(s.pr ? [{ kind: "pr" as const, pr: s.pr }] : [])];
  // The PR chip is the row's link and identity: on a tie it keeps its place ahead of a badge of the same tone, and a
  // muted badge never outlasts it (2026-11-29 critique: "Merge ready" stayed while "#151 ✓" dropped).
  const rank = (c: RailChip) => c.kind === "badge" ? TONE_RANK[c.badge.tone] : c.pr.checks && c.pr.checks.tone !== "muted" ? TONE_RANK[c.pr.checks.tone] - 0.5 : 1.5;
  return chips.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map(x => x.c);
}

/**
 * a-phone-row-says-what-the-desktop-row-says (invariant 342): what a narrow row's meta line draws, from the desktop
 * rail's own list. A phone row ("touch") draws every chip the rail does, badges and the PR, in the rail's order; the
 * sidebar view ("dense") keeps its one-line rows without badges, the PR alone. 2026-12-08 renders: a conflicting PR
 * read "Conflict  #7311 ✓" at 1440 and "#7311 ✓" at 390, because the phone drew `s.pr` and Conflict is a badge.
 */
export function metaChips(s: Pick<Workstream, "badges" | "pr">, layout: "touch" | "dense"): RailChip[] {
  return layout === "touch" ? railChips(s) : s.pr ? [{ kind: "pr", pr: s.pr }] : [];
}

/**
 * a-row-chip-says-what-the-word-does-not (P2-2): the badges a row's word already says. A Question row needs no "Asks
 * you", a Merge row no "Merge ready", and a row whose PR merged or closed no "Approved" (that reads as a contradiction:
 * the word speaks for the PRs). A badge only adds a fact, so the reason line keeps the width.
 */
const SAID_BY_WORD: Partial<Record<HeadlineKey, readonly string[]>> = {
  merge: ["Merge ready", "Approved"], reviewers: ["No reviewers"], pr_merged: ["Approved"], pr_closed: ["Approved"],
};
export const wordSays = (key: HeadlineKey | null | undefined, badge: string): boolean => !!key && !!SAID_BY_WORD[key]?.includes(badge);

/**
 * one-age-per-ask: a row headlined by a question is as old as the question (its `askedAt`), on Home, the sidebar and
 * Catch up's meta line, the same age the question card shows ("Asked 39m ago"). Never the flag's or the workspace's
 * time, which read 34m and 39m beside "Asked 40m ago" for one Q1 (2026-11-29 polish audit P2-3).
 */
export function askedAt(h: Pick<Headline, "key">, items: readonly NeedItem[], w: Pick<Workspace, "questions"> | undefined): string | null {
  if (h.key !== "question" || !w) return null;
  const top = items.find((i): i is Extract<NeedItem, { kind: "question" }> => i.kind === "question");
  return top ? w.questions.find(q => q.id === top.questionId)?.askedAt ?? null : null;
}

/**
 * Up to two semantic badges, most telling first: facts the row's word doesn't say (`wordSays`). The headline's own
 * kind (Permission, Question, Error, Paused) is the word, never a badge too.
 */
export function badges(input: { headline: Headline | null; row?: InboxRow; workspace?: Workspace; items: NeedItem[] }): Badge[] {
  const out: Badge[] = [];
  const { headline: h, row, workspace: w, items } = input;
  const add = (b: Badge) => { if (!wordSays(h?.key, b.text) && !out.some(x => x.text === b.text)) out.push(b); };
  if (items.some(i => i.kind === "retry" && i.exhausted)) add({ text: "Budget reached", tone: "danger" });
  if (items.some(i => i.kind === "merge")) add({ text: "Merge ready", tone: "success" });
  if (items.some(i => i.kind === "reviewers")) add({ text: "No reviewers", tone: "warning" });
  if (w?.prs.some(p => p.snapshot?.state === "OPEN" && p.snapshot.conflict)) add({ text: "Conflict", tone: "danger" });
  if (!items.some(i => i.kind === "merge") && w?.prs.some(p => p.snapshot?.state === "OPEN" && p.snapshot.reviewDecision === "APPROVED")) add({ text: "Approved", tone: "success" });
  if (row && row.muteTurn) add({ text: "Muted turn", tone: "muted" });
  return out.slice(0, 2);
}

function sigOf(s: Omit<Workstream, "sig">): string {
  return [s.group, s.tier, s.icon, s.tone, s.title, s.agent, s.lead ? `${s.lead.text}:${s.lead.position}` : "", s.line, s.word, s.at, s.wakeAt ?? "", s.readyToArchive, s.badges.map(b => b.text).join("|"), s.pr ? `${s.pr.label}:${s.pr.checks?.text}` : "",
    s.priority ? `${s.priority.reason}:${s.priority.source?.label}` : "", s.compass ?? "", s.sendNow ? `send:${s.sendNow.batchId}` : "", chipsSig(s.chips), s.running ?? 0, s.important ? "important" : "", s.quotaHint ?? ""].join("\u0001");
}
const sendNowOf = (s: Sending) => s.state === "queued" && s.canSendNow ? { batchId: s.batchId, count: s.count, what: s.what } : null;
/** Where a review row's Open #N goes: the row's PR through prLink (Graphite or GitHub), like every row that names a PR. */
function chipPrUrl(w: Workspace | undefined, pr: PrChip): string | null {
  const n = Number(leadingRef(pr.label)?.number);
  const found = w?.prs.find(p => p.number === n);
  return found ? prLink(found).url : pr.url;
}
/** The row's chips: its headline's ask, the questions in Needs-you order (the one the line names first). */
function chipsOf(key: HeadlineKey, agentId: string | null, w: Workspace | undefined, items: readonly NeedItem[], brief: InboxRow["brief"] | null | undefined, pr: PrChip | null): RowChips | null {
  const order = items.filter((i): i is Extract<NeedItem, { kind: "question" }> => i.kind === "question").map(i => i.questionId);
  const qs = (w?.questions ?? []).filter(q => questionOpen(q) && !deferredNow(q, Date.now()));
  const questions = [...order.map(id => qs.find(q => q.id === id)).filter(<T,>(q: T | undefined): q is T => !!q), ...qs.filter(q => !order.includes(q.id))];
  return rowChips({ key, agentId, workspaceId: w?.id ?? null, brief: brief ?? null, questions: questions as never, liveItems: items, pr: pr ? { label: pr.label, url: chipPrUrl(w, pr) } : null, send: sendAsk(items) });
}
/** The quiet mark an Important workspace's row and the view's head wear after the title (invariant 319); labels say "Important". */
export const IMPORTANT_STAR = " ★";
const make = (s: Omit<Workstream, "sig">): Workstream => ({ ...s, sig: sigOf(s) });
const stripSig = ({ sig: _sig, ...s }: Workstream): Omit<Workstream, "sig"> => s;
const lowerFirst = lowerLead;
/**
 * A row's agent line (shared/now.ts nowOf, the panel's and workspace_now's): the work as `lead`, the state as `line`.
 * `fallback` is the line when the state says nothing (unknown). `stated` keeps only what the agent said itself, for
 * rows whose own line already says what they wait on.
 */
function agentLine(w: Workspace | undefined, agentId: string, row: InboxRow | undefined, now: number, fallback: string, stated = false): { lead: Workstream["lead"]; line: string } {
  const ws: NowWorkspace = w ?? { mainAgentId: agentId, batches: [], obligations: [], prs: [] };
  const role = ws.mainAgentId === agentId ? "main" : "contributor";
  const n = nowOf(ws, agentFacts(ws, agentId, role, row), now);
  const work = n.work && (!stated || n.work.source === "stated") ? n.work : null;
  const state = stated || !n.state.text ? fallback : n.state.text;
  const line = work && state ? lowerFirst(state) : state;
  // a-running-command-needs-nobody: the command he ran shows on the row while it runs, after what the agent does.
  const runs = runsNow(row?.brief) ? runningLine(row!.brief!.command ?? "a command") : commandRunning(w?.questions);
  return { lead: work ? { text: work.text, position: positionText(work) } : null, line: !runs || line.toLowerCase() === runs.toLowerCase() ? line : line ? `${line} \u00b7 ${lowerFirst(runs)}` : runs };
}

/**
 * running-and-needs-you-are-separate (invariant 240): whether agents run and what a workspace needs from the developer
 * are two facts. Groups place a row by what it needs; this counts, per workspace, the root agents that are running (the
 * inbox's statuses), at least one while the workspace reads busy (`runtimeBusy`), unless that is only its main agent's
 * turn and the agent's own row says it ended: the record is read on the engine's tick, the row at once. Keyed by workspace id, or
 * `agent:<id>` for an agent with no workspace. Every row reads its count from here.
 */
export function runningIn(rows: readonly Pick<InboxRow, "agentId" | "workspaceId" | "status">[], tracked: Iterable<Pick<Workspace, "id" | "runtimeBusy"> & Partial<Pick<Workspace, "mainAgentId" | "mainBusy" | "backgroundBusy">>>): Map<string, number> {
  const out = new Map<string, number>(), stopped = new Set<string>();
  for (const r of rows) {
    if (!agentRunning(r)) { stopped.add(r.agentId); continue; }
    const key = r.workspaceId ?? `agent:${r.agentId}`;
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  for (const w of tracked) {
    const ended = w.mainBusy === "turn" && !w.backgroundBusy && !!w.mainAgentId && stopped.has(w.mainAgentId);
    if (w.runtimeBusy && !ended && !out.get(w.id)) out.set(w.id, 1);
  }
  return out;
}
/** What a Needs-you row says after its line while its agents run ("2 running"); null on every other row. */
export const runningMark = (s: Pick<Workstream, "group" | "running">): string | null => s.group === "needs" && s.running ? `${s.running} running` : null;
/** A row's running count: its workspace's, or its own agent's when it has no workspace. */
const runningOf = (running: ReadonlyMap<string, number>, s: Pick<Workstream, "workspaceId" | "key">) => running.get(s.workspaceId ?? s.key) ?? 0;

/** The Home group of a tracked workspace without an agent row: the order buildHome uses below. */
export function trackedGroup(w: Workspace, now: number, items: NeedItem[] = needsYou(w, now)): HomeGroupId {
  return items.length ? workspaceSnoozed(w, items, now) ? "later" : "needs" : groupWithoutNeeds(w, now);
}
const groupWithoutNeeds = perSnapshot((w, now): HomeGroupId => {
  if (sendingOf(w, now)) return "sending";
  if (w.runtimeBusy || commandRunning(w.questions)) return "running";
  const state = summary(w, now);
  if (state.status === "done") return "quiet";
  // In-flight work the agent tracks (a working or waiting task, an open PR) reads Waiting, never Quiet.
  if (w.prs.some(p => p.snapshot?.state === "OPEN") || state.status === "waiting" || followUpObligations(w).some(o => o.status === "working" || o.status === "waiting")) return "waiting";
  return "quiet";
});
/** When the workspace's next open task is due. */
const nextDue = perSnapshot((w, now): string | null => followUpObligations(w).filter(o => !finishedTask(o)).map(o => taskSchedule(o, w, now).dueAt).filter((x): x is string => !!x).sort()[0] ?? null);

/**
 * A flagged agent's headline with everything its workspace adds when it is the main agent: the workspace's items, its
 * outside run and its Done-check line (finishLine). Home's and the sidebar's rows, inbox_list and the Overseer's
 * transcript read this one, so an agent's line is the same on every surface (invariant 249).
 */
export function rowFlagHeadline(row: Pick<InboxRow, "agentId" | "needs" | "snooze" | "brief">, w: Workspace | undefined | null, now: number, items?: NeedItem[]): Headline | null {
  const main = !!w && w.mainAgentId === row.agentId;
  return flagHeadline(row, now, main ? withoutBriefQuestions(items ?? needsYou(w!, now), row) : [], main ? w!.outsideRun : null, main ? finishLine(w, now) : null);
}

/** A provider-quota row's line (invariant 494): when the limit resets, "reset time unknown", or that it has reset. */
export function quotaLine(resetsAt: string | null, now: number, t: Tr = english): string {
  const at = resetsAt ? new Date(resetsAt) : null;
  if (!at || !Number.isFinite(at.getTime())) return t("home.quota.unknown");
  const clock = dateText(at, [], { hour: "2-digit", minute: "2-digit", hour12: false });
  const time = new Date(now).toDateString() === at.toDateString() ? clock : `${dateText(at, [], { weekday: "short" })} ${clock}`;
  return at.getTime() > now ? t("home.quota.resets", { time }) : t("home.quota.reset", { time });
}

/** Build every group from the inbox rows, Follow-up's tracked workspaces and Paseo's workspace list. */
export function buildHome(input: { rows: InboxRow[]; tracked: Workspace[]; paseo: PaseoWorkspaceLite[]; now: number; sort?: SortMode; priorities?: readonly Priority[]; hidden?: readonly string[];
  /** Each workspace's newest agent activity (`newestActivity`, shared/home-arrange.ts): what Display's Active filter reads for a workspace with no row. */
  agentActivity?: Readonly<Record<string, string>> | null;
  /** The machine-wide hold line (autoSendHold in shared/sending.ts), null when auto-sends aren't held. */
  hold?: string | null;
  /** The machine holds auto-sends without a line to show (the agent tools): queued Sending rows still say so. */
  autoSendsHeld?: boolean;
  /** Decision Q8: how many raised Linear issues are in Needs you (the worker's count, on the home feed). */
  raised?: number;
  /** Each workspace's first live Compass note as one line (the worker's, with the priorities). */
  compass?: Readonly<Record<string, string>>;
  /** Your questions (the home feed's `context`): an unread answer is a Needs-you row, a question asking is the row's line. */
  questions?: readonly ContextRequest[];
  /** The UI text lookup (shared/i18n.ts); English when absent. Converted so far: the provider-quota row (invariant 494). */
  t?: Tr;
  /** The minute clock's tick this model is built in: a workspace that didn't change is read as it was before in it (steadyNow). Absent: every build reads the clock afresh. */
  minute?: number }): HomeModel {
  const tr = input.t ?? english;
  const held = !!input.hold || !!input.autoSendsHeld;
  // Workspaces Follow-up keeps off the list (the Overseer's own): no row, no count.
  const hidden = new Set(input.hidden ?? []);
  const rows = input.rows.filter(r => !r.workspaceId || !hidden.has(r.workspaceId));
  const { now, minute } = input;
  const at = (w: Workspace) => minute === undefined ? now : steadyNow(w, minute, now);
  const sort = input.sort ?? DEFAULT_SORT;
  const fresh = freshPriorities(input.priorities ?? [], now);
  const tracked = new Map(input.tracked.filter(w => !w.archived && !hidden.has(w.id)).map(w => [w.id, w]));
  const paseo = new Map(input.paseo.filter(w => !hidden.has(w.id)).map(w => [w.id, w]));
  const project = (id: string | null) => id ? paseo.get(id)?.project ?? null : null;
  const out: Workstream[] = [];
  const covered = new Set<string>();
  /** Any root agent per workspace, so a workspace row can still show the agent's tail. */
  const anyAgent = new Map<string, string>();

  const archived = new Set(input.tracked.filter(w => w.archived).map(w => w.id));
  // one-eligibility-for-needs-you (invariant 300): what each workspace asks now, after its own Later and its agents',
  // less the questions another root agent's own row carries (its brief links them), so each shows once.
  const needsMemo = new Map<string, ReturnType<typeof workspaceNeeds>>();
  const needsOf = (w: Workspace) => { let e = needsMemo.get(w.id); if (!e) needsMemo.set(w.id, e = workspaceNeeds(w, rows, at(w))); return e; };
  const eligible = (w: Workspace): NeedItem[] => needsOf(w).items;
  // answering-is-optimistic: a brief whose questions are all answered resolves here as the worker resolves it, so the
  // row moves with the question the moment it is answered (shared/optimistic-answers.ts).
  for (const raw of rows) {
    const row = withoutQuietAsk(withSettledBrief(raw, raw.workspaceId ? tracked.get(raw.workspaceId) : undefined));
    if (row.workspaceId && !anyAgent.has(row.workspaceId)) anyAgent.set(row.workspaceId, row.agentId);
    const section = sectionOf(row, now);
    // briefs-from-closed-agents: a flag nobody can act on leaves the list; a closed agent's old ask folds into Older.
    const fate = section === "needs" ? flagFate(row, now, !!row.workspaceId && archived.has(row.workspaceId)) : "show";
    if (fate === "drop") continue;
    const w = row.workspaceId ? tracked.get(row.workspaceId) : undefined;
    // Paseo's live workspace list names the workspace (a rename shows at once); the inbox's copy can be a minute old.
    const live = row.workspaceId && row.workspaceTitle ? paseo.get(row.workspaceId)?.name : undefined;
    const t = rowTitle(live ? { ...row, workspaceTitle: live } : row);
    const base = { key: `agent:${row.agentId}`, agentId: row.agentId, workspaceId: row.workspaceId, title: t.primary, agent: t.agent, project: project(row.workspaceId), readyToArchive: false };
    // A helper's or delegated child's quiet finish: no row; the workspace's row (or the parent) reports for it.
    if (section === "needs" && quietFinish(row, w?.mainAgentId)) continue;
    if (section === "needs") {
      // The workspace's items go with its main agent's flag; another root agent's flag stands on its own.
      const main = !!w && w.mainAgentId === row.agentId;
      const items = main ? withoutBriefQuestions(eligible(w!), row) : w ? needsOf(w).carried.get(row.agentId) ?? [] : [];
      const h = rowFlagHeadline(row, w, now, w ? eligible(w) : undefined);
      if (!h) continue;
      // a-headline-says-only-what-is-new: the row's chip names its PR, so the line drops that ref ("on #240").
      const chip = prChip(w); const line = rowLine(h, { chip: chip?.label });
      // An Older row never carries a live workspace item: with one, it stays in Needs you.
      const group = fate === "older" && !(w && eligible(w).length) ? "older" : "needs";
      // news-is-not-an-ask (invariant 281): a finished turn, a merge or a closed PR is an update, never Needs you.
      // A live item about the workspace (another plugin's row among them) keeps it in Needs you (isNewsOnly). Another
      // root agent's finish is still its own update, but leaves the workspace's row to carry what the workspace needs.
      // Live means not put off: a workspace's own Later (activeNeeds) leaves its news an update.
      const wsItems = w ? eligible(w) : [];
      if (group === "needs" && isNewsOnly(h, wsItems.length ? items : [])) { out.push(updateRow(base, h, row, w, chip, line, items)); if (row.workspaceId && !wsItems.length) covered.add(row.workspaceId); continue; }
      out.push(make({ ...base, group, tier: tierOf(h.key), icon: HEADLINE_ICON[h.key], tone: HEADLINE_TONE[h.key], word: rowWord(h),
        line: line === rowWord(h) ? "" : line, badges: badges({ headline: h, row, workspace: w, items }), pr: chip, at: askedAt(h, items, w) ?? row.needs!.since,
        chips: group === "needs" ? chipsOf(h.key, row.agentId, w, w ? eligible(w) : [], row.brief, chip) : null }));
      // Another root agent's ask never carries the workspace's: with a live item the workspace's own row shows it. Nor
      // does the ask of an agent that reports to another hide a repair on its way: its row then carries it (oneRowPerWorkspace).
      if (row.workspaceId && (main || !(w && (eligible(w).length || row.delegatedFrom && sendingOf(w, now, { held }))))) covered.add(row.workspaceId);
    } else if (section === "later") {
      const h = rowHeadline(row, now);
      out.push(make({ ...base, group: "later", tier: null, icon: "AlarmClock", tone: "muted", word: h ? rowWord(h) : null,
        line: h && rowLine(h, { chip: prChip(w)?.label }) !== rowWord(h) ? rowLine(h, { chip: prChip(w)?.label }) : "", badges: [], pr: prChip(w), at: row.needs?.since ?? null, wakeAt: row.snooze?.until ?? null }));
      // #570: an agent's Later puts off only what it carries (eligibleNeeds); a question it doesn't keeps the
      // workspace's own row in Needs you, whatever the workspace's other agents are doing.
      if (row.workspaceId && !(w && eligible(w).length)) covered.add(row.workspaceId);
    } else if (section === "running") {
      const sending = w && w.mainAgentId === row.agentId ? sendingOf(w, now, { held }) : null;
      if (sending) out.push(make({ ...base, group: "sending", tier: null, icon: sendingIcon(sending), tone: "running", word: null, line: sending.line, badges: [], pr: prChip(w), at: sending.state === "sent" ? sending.when ?? row.lastActivityAt : row.lastActivityAt, sendNow: sendNowOf(sending) }));
      else out.push(make({ ...base, group: "running", tier: null, icon: row.resumesAt ? "CirclePause" : "LoaderCircle", tone: "running",
        word: null, ...(row.resumesAt ? { line: "Paused at the usage limit" } : row.compacting ? { line: tr("home.compacting") } : agentLine(w, row.agentId, row, now, "Working")), badges: [], pr: prChip(w), at: row.lastActivityAt }));
      // running-and-needs-you-are-separate: a running agent never hides what its workspace asks of the developer (an
      // approved PR to merge, a question). The workspace's own row goes to Needs you below, with "· N running", and
      // this Working row folds into it (invariant 240). 2026-12-03: an approved PR read as a plain Working row.
      if (row.workspaceId && !(w && eligible(w).length)) covered.add(row.workspaceId);
    } else if (row.compacting) {
      // a-full-conversation-is-compacted-never-retried: nothing for the developer while it runs, so it is work, also
      // in the moments with no turn: before the /compact starts, and Codex, which runs it outside any.
      out.push(make({ ...base, group: "running", tier: null, icon: "LoaderCircle", tone: "running", word: null, line: tr("home.compacting"), badges: [], pr: prChip(w), at: row.lastActivityAt }));
      if (row.workspaceId && !(w && eligible(w).length)) covered.add(row.workspaceId);
    } else if (row.brief && runsNow(row.brief)) {
      out.push(make({ ...base, group: "running", tier: null, icon: "LoaderCircle", tone: "running", word: null, line: runningLine(row.brief.command ?? "a command"), badges: [], pr: prChip(w), at: row.lastActivityAt }));
      if (row.workspaceId && !(w && eligible(w).length)) covered.add(row.workspaceId);
    } else if (row.quota) {
      // Invariant 494 (a-quota-stop-waits): a turn the provider's usage limit stopped waits under Waiting on others,
      // never Needs you or Catch up. The row opens the agent, whose failed turn and its usual recovery are as they were.
      out.push(make({ ...base, group: "waiting", tier: null, icon: "Clock", tone: "muted", word: null, line: quotaLine(row.quota.resetsAt, now, tr), badges: [], pr: prChip(w), at: row.lastActivityAt,
        ...(row.quota.hint !== "none" ? { quotaHint: row.quota.hint } : {}) }));
      // A question or an item of the workspace's own still shows in Needs you on the workspace's row.
      if (row.workspaceId && !(w && eligible(w).length)) covered.add(row.workspaceId);
    }
  }

  for (const w of tracked.values()) {
    if (covered.has(w.id) || !w.enable_tracking) continue;
    covered.add(w.id);
    const now = at(w);
    const base = { key: `ws:${w.id}`, agentId: w.mainAgentId, workspaceId: w.id, title: paseo.get(w.id)?.name || w.title, agent: null, project: project(w.id) };
    const { all } = needsOf(w);
    const items = eligible(w);
    // What an agent's Later put off waits with it (eligibleNeeds): the workspace's row shows the rest.
    const parked = all.length > 0 && !items.length;
    const group = items.length ? "needs" : parked ? "later" : trackedGroup(w, now, all);
    const h = workspaceHeadline(parked ? all : items);
    // Later on the workspace's own needs: it waits in Later until its time or a new need.
    if (group === "later" && h) {
      out.push(make({ ...base, group: "later", tier: null, icon: "AlarmClock", tone: "muted", word: rowWord(h), line: rowLine(h, { chip: prChip(w)?.label }), badges: [], pr: prChip(w), at: w.updatedAt, wakeAt: w.snooze?.until ?? null, readyToArchive: false }));
      continue;
    }
    if (group === "needs" && h) {
      // A fresh install's backlog (invariant 203) waits for the developer's Send per workspace; Needs you shows those
      // workspaces behind one line, so 40 of them never read as 40 asks (invariant 249).
      const backlog = items.every(i => i.kind === "send" && i.backlog) ? items.reduce((n, i) => n + (i.kind === "send" ? i.tasks.length : 0), 0) : 0;
      out.push(make({ ...base, group: "needs", tier: tierOf(h.key), icon: HEADLINE_ICON[h.key], tone: HEADLINE_TONE[h.key], word: rowWord(h), line: rowLine(h, { chip: prChip(w)?.label }),
        badges: badges({ headline: h, workspace: w, items }), pr: prChip(w), at: askedAt(h, items, w) ?? w.updatedAt, readyToArchive: false, chips: chipsOf(h.key, null, w, items, null, prChip(w)), ...(backlog ? { backlog } : {}) }));
      continue;
    }
    const sending = group === "sending" ? sendingOf(w, now, { held }) : null;
    const state = summary(w, now);
    const live = liveLine(w, now);
    const fin = finishState(w);
    if (sending) out.push(make({ ...base, group: "sending", tier: null, icon: sendingIcon(sending), tone: "running", word: null, line: sending.line, badges: [], pr: prChip(w), at: sending.state === "sent" ? sending.when : w.updatedAt, readyToArchive: false, sendNow: sendNowOf(sending) }));
    else if (group === "running") out.push(make({ ...base, group: "running", tier: null, icon: "LoaderCircle", tone: "running", word: null, ...agentLine(w, w.mainAgentId, undefined, now, live.text, true), badges: [], pr: prChip(w), at: w.updatedAt, readyToArchive: false }));
    // finished-is-one-function: a declared Done or a finished workspace (shared/finish.ts) is ready to archive, and
    // both read "Finished" (decided 12-21). Any other idle row says the one thing that keeps it (every-stay-has-a-reason).
    else if (state.status === "done" || fin.finished) out.push(make({ ...base, group: "quiet", tier: null, icon: "CircleCheck", tone: "success", word: null,
      ...(state.status === "done" && w.completion?.summary ? { line: `${FINISHED_WORD} · ${w.completion.summary}`, doneNote: w.completion.summary } : { line: FINISHED_WORD }), badges: [], pr: prChip(w), at: w.completion?.declaredAt ?? w.updatedAt, readyToArchive: true }));
    else if (group === "waiting") out.push(make({ ...base, group: "waiting", tier: null, icon: "Clock", tone: "muted", word: null, ...agentLine(w, w.mainAgentId, undefined, now, live.text, true), badges: badges({ headline: null, workspace: w, items }), pr: prChip(w), at: w.updatedAt, readyToArchive: false }));
    else out.push(make({ ...base, group: "quiet", tier: null, icon: "Circle", tone: "muted", word: null, line: fin.stay?.line ?? live.text, badges: [], pr: prChip(w), at: w.updatedAt, readyToArchive: false }));
  }

  for (const p of paseo.values()) {
    if (covered.has(p.id)) continue;
    out.push(make({ key: `ws:${p.id}`, agentId: anyAgent.get(p.id) ?? null, workspaceId: p.id, title: p.name, agent: null, project: p.project, group: "quiet", tier: null,
      icon: "Circle", tone: "muted", word: null, line: "", badges: [], pr: null, at: p.activityAt, readyToArchive: false }));
  }

  // Your questions: an unread answer puts its workspace's row in Needs you as its lowest tier (Q172 C=a) unless the row
  // already needs the developer for something louder; a question still asking is the row's line, never Needs you.
  if (input.questions?.length) {
    for (const [id, q] of questionsByWorkspace(input.questions)) {
      if (hidden.has(id)) continue;
      const w = tracked.get(id);
      const i = out.findIndex(s => s.key === `ws:${id}`) >= 0 ? out.findIndex(s => s.key === `ws:${id}`)
        : w ? out.findIndex(s => s.key === `agent:${w.mainAgentId}`) : -1;
      const at = i >= 0 ? i : out.findIndex(s => s.workspaceId === id);
      if (at < 0) continue;
      const row = out[at];
      if (row.group === "needs" || row.group === "later") continue;
      const answer = q.unread[0];
      // An unread answer to the developer's own question is an update: Read marks it read (question_action done).
      if (answer) {
        const preview = answer.answer ? answerLine(answer.answer) : "";
        out[at] = make({ ...stripSig(row), group: "updates", tier: ANSWER_TIER, icon: "MessageSquareReply", tone: "muted", word: "Answer", line: preview || questionLine(answer.ask), at: answer.settledAt ?? answer.askedAt, readyToArchive: false,
          chips: { target: { kind: "answer", requestId: answer.id }, chips: [{ kind: "signoff" }] } });
      }
      else if (q.asking[0]) out[at] = make({ ...stripSig(row), line: `Asking · ${questionLine(q.asking[0].ask)}` });
    }
  }

  // one-update-per-workspace (invariant 282): a workspace keeps one update, the newest, and none while it needs the
  // developer (its ask says more than its news).
  const asking = new Set(out.filter(s => s.group === "needs" && s.workspaceId).map(s => s.workspaceId!));
  const newest = new Map<string, Workstream>();
  for (const s of out) if (s.group === "updates" && s.workspaceId && (newest.get(s.workspaceId)?.at ?? "") <= (s.at ?? "")) newest.set(s.workspaceId, s);
  const kept = out.filter(s => s.group !== "updates" || !s.workspaceId || (!asking.has(s.workspaceId) && newest.get(s.workspaceId) === s));
  const listed = oneRowPerWorkspace(kept, id => { const w = tracked.get(id); return w ? sendingOf(w, now, { held }) : null; }, id => tracked.get(id)?.mainAgentId ?? null);
  const running = runningIn(rows, tracked.values());
  // The mark says an agent really runs (invariant 240, one-ask-reads-the-same-everywhere): another root agent's own row
  // counts only that agent, and a Finished row whose agent is idle carries none ("Finished · No ask stated · 1 running"
  // read as the finished agent running). The row that speaks for the workspace keeps the workspace's count.
  const runs = new Map(rows.map(r => [r.agentId, agentRunning(r)]));
  const runningMarkOf = (s: Workstream, w: Workspace | undefined): number => {
    if (!s.agentId) return runningOf(running, s);
    const own = runs.get(s.agentId) ? 1 : 0;
    if (s.word?.startsWith(HEADLINE_WORD.finished) && !own) return 0;
    return w && s.agentId !== w.mainAgentId ? own : runningOf(running, s);
  };

  // Facts the sorts read: latest activity, importance, deadlines and fresh external priorities.
  const lastActivity = new Map<string, string>();
  const bump = (key: string | null, at: string | null | undefined) => { if (key && at && (!lastActivity.has(key) || lastActivity.get(key)! < at)) lastActivity.set(key, at); };
  for (const r of rows) { bump(r.workspaceId, r.lastActivityAt); bump(`agent:${r.agentId}`, r.lastActivityAt); }
  for (const p of paseo.values()) bump(p.id, p.activityAt);
  // Display's Active filter reads the same facts without `updatedAt`, which Follow-up's own polls move (invariant 294).
  const lastActive = new Map(lastActivity);
  for (const [id, at] of Object.entries(input.agentActivity ?? {})) if (!(lastActive.get(id)! >= at)) lastActive.set(id, at);
  for (const w of tracked.values()) bump(w.id, w.updatedAt);
  // A priority is per workspace, its reason about one row: only that row shows it (`row-lines-own-row`).
  const rowsOf = new Map<string, Workstream[]>();
  for (const s of listed) if (s.workspaceId) rowsOf.set(s.workspaceId, [...rowsOf.get(s.workspaceId) ?? [], s]);
  const owner = new Map([...fresh.byWorkspace].map(([id, p]) => [id, priorityRow(p, rowsOf.get(id) ?? [], tracked.get(id)?.mainAgentId ?? null)]));
  // A Compass line belongs to the row a whole-workspace reason would: the workspace's own row or its main agent's.
  const noteOwner = new Map(Object.keys(input.compass ?? {}).map(id => [id, owner.get(id) ?? priorityRow({ workspaceId: id }, rowsOf.get(id) ?? [], tracked.get(id)?.mainAgentId ?? null)]));
  const finished: Workstream[] = listed.map(s => {
    const w = s.workspaceId ? tracked.get(s.workspaceId) : undefined;
    const p = s.workspaceId && owner.get(s.workspaceId) === s.key ? fresh.byWorkspace.get(s.workspaceId) : undefined;
    const activityAt = [s.at, lastActivity.get(s.key) ?? null, s.workspaceId ? lastActivity.get(s.workspaceId) ?? null : null].filter((x): x is string => !!x).sort().at(-1) ?? null;
    const activeAt = [lastActive.get(s.key) ?? null, s.workspaceId ? lastActive.get(s.workspaceId) ?? null : null].filter((x): x is string => !!x).sort().at(-1) ?? null;
    const urgent = !!w?.questions.some(q => questionOpen(q) && !!q.big);
    const due = w ? nextDue(w, at(w)) : null;
    // An update that happened after its workspace was ranked (a merge, a close, a finish, an answer) outlives the
    // reason: it was written about what the row said before. The score still orders the row; the line waits for the
    // next ranking, which the row's change starts (a-reason-never-predates-its-update).
    const outlived = !!p && s.group === "updates" && !!s.at && s.at > p.at;
    const priority = p && !outlived ? { score: p.score, reason: p.reason, source: p.sources[0] ? { kind: p.sources[0].kind, label: p.sources[0].label } : null } : null;
    // Rule 5 of main-agent claims: a quiet badge for a day after an agent or Follow-up changed the main agent.
    // Last in line, so it never pushes out a badge that asks for something.
    const badges = w && recentMainChange(w, now) ? [...s.badges, { text: "Main agent changed", tone: "muted" as const }].slice(0, 2) : s.badges;
    const compass = s.workspaceId && noteOwner.get(s.workspaceId) === s.key ? input.compass![s.workspaceId] : null;
    const n = runningMarkOf(s, w);
    const important = !!w?.important;
    return make({ ...stripSig(s), badges, activityAt, activeAt, urgent, due, priority, compass, ...(n ? { running: n } : {}), ...(important ? { important } : {}) });
  });
  const byGroup = new Map<HomeGroupId, Workstream[]>(HOME_GROUPS.map(g => [g, []]));
  for (const s of finished) byGroup.get(s.group)!.push(s);
  for (const id of HOME_GROUPS) byGroup.set(id, sortGroup(byGroup.get(id)!, sort, id, fresh.byWorkspace));
  const groups = HOME_GROUPS.map(id => ({ id, title: GROUP_TITLE[id], items: byGroup.get(id)! })).filter(g => g.items.length > 0);
  const hold = input.hold && byGroup.get("sending")!.length ? input.hold : null;
  return { groups, needs: groupLines(byGroup.get("needs")!), running: new Set(finished.filter(s => s.running || s.group === "running").map(s => s.workspaceId ?? s.key)).size, byKey: new Map(finished.map(s => [s.key, s])), hold, sort, rankedAt: fresh.rankedAt, priorities: fresh.byWorkspace, activityKnown: !!input.agentActivity, ...(input.raised ? { raised: input.raised } : {}) };
}

/** The words a done turn's brief opens with ("Nothing needed. Shipped the sitemap"): the row's word already says Done. */
const DONE_PREFIX = /^nothing needed[.:,;\s-]*/i;
/**
 * news-is-not-an-ask (invariant 281): a flag that only reports news (FYI_KEYS: a turn that finished, a PR that merged
 * or closed) is an Updates row: muted, uncounted, one move (Read, the agent's sign-off). A turn the developer started
 * that the agent ended with needs_you kind=done reads "Done" and the agent's own words.
 */
function updateRow(base: Pick<Workstream, "key" | "agentId" | "workspaceId" | "title" | "agent" | "project" | "readyToArchive">, h: Headline, row: InboxRow, w: Workspace | undefined, chip: PrChip | null, line: string, items: NeedItem[]): Workstream {
  const done = h.key === "finished" && row.brief?.state === "open" && row.brief.kind === "done" && row.brief.source === "agent";
  const words = done ? row.brief!.ask.replace(DONE_PREFIX, "") : line === rowWord(h) ? "" : line;
  return make({ ...base, group: "updates", tier: tierOf(h.key), icon: done ? "CircleCheck" : HEADLINE_ICON[h.key], tone: "muted", word: done ? "Done" : rowWord(h),
    line: words, badges: badges({ headline: h, row, workspace: w, items }), pr: chip, at: flagAt(row) ?? row.needs!.since,
    chips: row.agentId ? { target: { kind: "agent", agentId: row.agentId }, chips: [{ kind: "signoff" }] } : null });
}

/**
 * Updates read like a feed: an answer to the developer's question first, then a merge or a declared Done, then a turn
 * that just ended; newest first in each, so the 3 shown before the fold are the ones worth reading.
 */
const updateRank = (s: Workstream): number => s.chips?.target.kind === "answer" ? 0 : s.word === "Done" || s.word === HEADLINE_WORD.pr_merged ? 1 : 2;
export const compareUpdates = (a: Workstream, b: Workstream): number => updateRank(a) - updateRank(b) || (b.at ?? "").localeCompare(a.at ?? "") || a.key.localeCompare(b.key);

/**
 * Which of a workspace's rows speaks for it when they'd sit in different groups: what it needs, then its news (an
 * update stays visible while another of its agents runs: invariants 279, 282), then live work.
 */
const SPEAKS: readonly HomeGroupId[] = ["needs", "updates", "sending", "running", "waiting", "later", "older", "quiet"];

/**
 * One row per workspace (invariants 240 and 279), whatever groups its root agents' rows would fall into: the row in
 * the first group of `SPEAKS` stays and the others fold into it, so Pinned, every group, the badge, the strip and
 * Needs you list and count the workspace once. The one exception is another agent's own ask (invariant 250: an ask, an
 * error, a pause or a permission keeps its own row): Needs-you rows of different agents each stay, since folding one
 * would hide an ask. A folded row's news rides on the row that stays only where it says something the developer can't
 * read there: a Sending row's "1 repair queued" (or "sent") becomes a quiet badge; running agents already show as
 * "· N running", and a Waiting, Later, Older or Quiet row says nothing the workspace's view doesn't.
 * 2026-12-06: a pinned workspace showed twice, its Sending row beside its Needs-you row.
 */
export function oneRowPerWorkspace(rows: readonly Workstream[], sendingFor: (workspaceId: string) => Sending | null, mainAgentFor: (workspaceId: string) => string | null = () => null): Workstream[] {
  const byWs = new Map<string, Workstream[]>();
  for (const s of rows) if (s.workspaceId) byWs.set(s.workspaceId, [...byWs.get(s.workspaceId) ?? [], s]);
  const drop = new Set<string>(), replace = new Map<string, Workstream>();
  for (const [id, mine] of byWs) {
    if (mine.length < 2) continue;
    const rank = (s: Workstream) => SPEAKS.indexOf(s.group);
    const top = Math.min(...mine.map(rank));
    // In one group the workspace's own row speaks first, then its main agent's.
    const main = mainAgentFor(id);
    const voice = (s: Workstream) => s.key.startsWith("ws:") ? 0 : s.agentId && s.agentId === main ? 1 : 2;
    const keep = top === 0 ? mine.filter(s => s.group === "needs") : [mine.filter(s => rank(s) === top).sort((a, b) => voice(a) - voice(b))[0]!];
    const folded = mine.filter(s => !keep.includes(s));
    if (!folded.length) continue;
    for (const s of folded) drop.add(s.key);
    if (folded.some(s => s.group === "sending")) {
      const sending = sendingFor(id);
      const lead = keep[0]!;
      const text = sending && `${sending.what} ${sending.state === "sent" ? "sent" : "queued"}`;
      if (text && !lead.badges.some(b => b.text === text)) replace.set(lead.key, make({ ...stripSig(lead), badges: [...lead.badges, { text, tone: "muted" as const }].slice(0, 2) }));
    }
  }
  return rows.filter(s => !drop.has(s.key)).map(s => replace.get(s.key) ?? s);
}

/** One group in a sort's order. Quiet folds by project; each fold keeps the chosen order. Updates keep their feed order. */
function sortGroup(items: Workstream[], sort: SortMode, id: HomeGroupId, priorities: Map<string, Priority>): Workstream[] {
  if (id === "updates") return [...items].sort(compareUpdates);
  const sorted = sortItems(items, sort, id, priorities);
  return id === "quiet" ? [...sorted].sort((a, b) => (a.project ?? "￿").localeCompare(b.project ?? "￿")) : sorted;
}

/**
 * The same model in another surface's order (the sidebar view keeps its own sort, `sidebar_sort`): only each group's
 * order changes, never a row, so it costs a sort, not a build (one-home-model-per-change). The same sort returns the
 * model itself, so a sidebar in Home's order shares Home's arrangement too.
 */
export function resortHome(model: HomeModel, sort: SortMode): HomeModel {
  if (model.sort === sort) return model;
  const priorities = model.priorities ?? new Map<string, Priority>();
  return { ...model, sort, groups: model.groups.map(g => ({ ...g, items: sortGroup(g.items, sort, g.id, priorities) })) };
}

/**
 * The status at a glance: one count per group (and ready to archive). Home's strip, the navigator, the sidebar badge
 * and the brief headline all read this, so they never disagree.
 */
export type HomeCounts = Record<HomeGroupId, number> & { archivable: number };
/**
 * How many lines a group's rows make (invariant 249): every row one, except a fresh install's backlog, whose rows are
 * one line together (`backlog`). Every count of a group (the strip, the header, the badges, the brief) reads this.
 */
export const groupLines = (items: readonly Pick<Workstream, "backlog">[]): number => {
  let n = 0, backlog = false;
  for (const s of items) { if (s.backlog) backlog = true; else n++; }
  return n + (backlog ? 1 : 0);
};
export function homeCounts(model: Pick<HomeModel, "groups" | "raised">): HomeCounts {
  const out = Object.fromEntries(HOME_GROUPS.map(g => [g, 0])) as HomeCounts;
  out.archivable = 0;
  for (const g of model.groups) { out[g.id] = groupLines(g.items); if (g.id === "quiet") out.archivable = g.items.filter(s => s.readyToArchive).length; }
  out.needs += model.raised ?? 0;
  return out;
}

/** Needs you: tier, then the longest wait first, then key for a stable order. */
export function compareNeedsItems(a: Pick<Workstream, "tier" | "at" | "key">, b: Pick<Workstream, "tier" | "at" | "key">): number {
  return (a.tier ?? 4) - (b.tier ?? 4) || (a.at ?? "￿").localeCompare(b.at ?? "￿") || a.key.localeCompare(b.key);
}

/** "Sign off & next" inside Home: the top of Needs you that isn't the row just handled. */
export function nextNeeds(model: HomeModel, after: string | null): Workstream | null {
  return model.groups.find(g => g.id === "needs")?.items.find(s => s.key !== after) ?? null;
}

/**
 * The workspace's waiting Needs-you item (its first, in Home's order), for the Pull requests pane's line beside Open
 * workspace: Home's own word and line, so the ask reads the same in both places; the item about the pane's own PR
 * (`prKey`) when the workspace has one. Null when it waits on nothing.
 */
export function waitingFor(model: Pick<HomeModel, "groups">, workspaceId: string, prKey?: string): { key: string; word: string | null; line: string } | null {
  const mine = model.groups.find(g => g.id === "needs")?.items.filter(x => x.workspaceId === workspaceId) ?? [];
  // This PR's own ask first (pr-page-offers-what-the-panels-offer): the pane of #9 never leads with #7's.
  const s = (prKey ? mine.find(x => !!x.pr?.url && prLinkOf(x.pr.url)?.key === prKey) : undefined) ?? mine[0];
  return s ? { key: s.key, word: s.word, line: s.line } : null;
}

/**
 * Whether the Needs-you item of the workspace that tracks this PR (`repo#n`) waits on the developer: the PR pane's
 * waiting line, known from Home before the PR's own read, so the pane's head holds its place at first paint
 * (invariant 874, `the-waiting-line-holds-its-place`).
 */
export function waitingForPr(model: Pick<HomeModel, "groups">, key: string): boolean {
  return !!model.groups.find(g => g.id === "needs")?.items.some(x => !!x.workspaceId && !!x.pr?.url && prLinkOf(x.pr.url)?.key === key);
}

/** Quiet, folded by project. Projects with the most recent activity first. */
export function quietFolds(items: Workstream[]): { project: string; items: Workstream[]; archivable: number }[] {
  const by = new Map<string, Workstream[]>();
  for (const s of items) { const k = s.project ?? "Other"; by.set(k, [...by.get(k) ?? [], s]); }
  return [...by.entries()].map(([project, list]) => ({ project, items: list, archivable: list.filter(s => s.readyToArchive).length }))
    .sort((a, b) => b.items.length - a.items.length || a.project.localeCompare(b.project));
}

// ---------- the brief pane and the log ----------

/** The end of the last workday before `now` (18:00 local), skipping weekends: "since you were last here". */
export function lastWorkdayEnd(now: number): number {
  const d = new Date(now);
  d.setHours(18, 0, 0, 0);
  do d.setDate(d.getDate() - 1); while (d.getDay() === 0 || d.getDay() === 6);
  return d.getTime();
}

export type LogLine = Activity & { workspaceId: string; workspaceTitle: string; agentId: string };
/** What Follow-up did on its own (repairs it sent and how they went, recoveries), newest first. Nothing the developer did. */
export function followUpLog(workspaces: Workspace[], since: number): LogLine[] {
  const own = /^(sent|done|stopped|recovery):/;
  return workspaces.filter(w => !w.archived).flatMap(w => activity(w).filter(a => own.test(a.key) && Date.parse(a.at) >= since)
    .map(a => ({ ...a, key: `${w.id}:${a.key}`, workspaceId: w.id, workspaceTitle: w.title, agentId: w.mainAgentId })))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.key.localeCompare(b.key));
}

/**
 * A Needs-you row with no workspace (another plugin's Home-level ask, an agent's request for approval, a raised issue):
 * they head the Needs-you group, so the brief's headline starts with the first of them (invariant 311).
 */
export type RaisedLead = { title: string; urgent: boolean };
/** Home-level rows as Needs you draws them: other plugins' asks (critical first, as given), then Nobody's on it. */
export function raisedLeads(alerts: readonly { title: string; severity: string }[], nobody: readonly { title: string }[]): RaisedLead[] {
  return [...alerts.map(a => ({ title: a.title, urgent: a.severity === "critical" })), ...nobody.map(n => ({ title: n.title, urgent: false }))];
}

/** "Mon 18:00": when "since you were away" starts, for the pane's labels. */
export function sinceLabel(now: number): string {
  const d = new Date(lastWorkdayEnd(now));
  return `${dateText(d, [], { weekday: "short" })} ${dateText(d, [], { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}

// ---------- the detail pane ----------

/**
 * One step of "Chat". `you` is only ever the developer's own message; every other user-role message (another
 * agent, a child's finish notification, Follow-up's batch or answer, an Overseer forward) is a `message` with `from`,
 * its envelope stripped. See shared/message-sender.ts.
 */
export type TailStep = { kind: "you" | "agent" | "tool" | "error"; text: string; failed?: boolean } | { kind: "message"; from: string; text: string };
type TimelineItem = { type: string; text?: string; message?: string; name?: string; status?: string; detail?: Record<string, unknown> | null; error?: unknown; agentMessage?: { event?: string; sender?: { title?: string }; text?: unknown } };

/** A user-role message as a step: You for the developer, "From …" for anyone else, nothing for system text. */
export function userStep(text: string): TailStep | null {
  const s = messageSender(text);
  if (s.kind === "developer") return s.text ? { kind: "you", text: s.text } : null;
  const from = senderLabel(s);
  // A batch or recovery opens with its own header ("Follow-up batch b-7"), which the label already says.
  const body = s.kind === "follow-up" && s.what === "setup" ? connectedLine(s.text) ?? s.text : s.kind === "follow-up" && (s.what === "batch" || s.what === "recovery") ? s.text.split("\n").slice(1).join("\n").trim() || s.text : s.text;
  return from && body ? { kind: "message", from, text: body } : null;
}
/** Paseo 0.15+ projects an agent's message into an `agent_message` tool call: the same "From …" row as its envelope. */
function projectedAgentStep(it: TimelineItem): TailStep | null {
  const m = it.agentMessage ?? { text: it.detail?.text };
  if (!m || typeof m.text !== "string" || !m.text.trim()) return null;
  const event = (["finished", "errored", "permission-required", "closed"] as const).find(e => e === m.event) ?? "message";
  const from = senderLabel({ kind: "agent", event, agentId: "", title: m.sender?.title?.trim() || null, text: m.text })!;
  // A projected finish notification still carries its "<agent-response>" wrapper: show only the child's reply.
  const text = event === "message" ? m.text.trim() : notificationText(m.text);
  return text ? { kind: "message", from, text } : null;
}
/** Either shape of a message that starts a turn, as its step: a user message (any sender) or a projected agent note. */
export function itemStep(it: TimelineItem): TailStep | null {
  if (it.type === "user_message") return it.text ? userStep(it.text) : null;
  const forward = forwardNote(it);
  if (forward) return userStep(forward.text);
  return isAgentNote(it) ? projectedAgentStep(it) : null;
}
/**
 * The agent's last `n` steps for "Recent · last N steps": messages, one-line tool calls and errors. Reasoning,
 * todos and plugin rows (the brief card itself) are left out; the pane shows the brief above.
 */
export function tailSteps(items: TimelineItem[], n = 6): TailStep[] {
  const out: TailStep[] = [];
  // Follow-up's hook feedback and the bookkeeping the agent did in answer to it are not the agent's work.
  for (const it of workItems(items)) {
    if (it.type === "user_message" || isAgentNote(it)) { const step = itemStep(it); if (step) out.push(step); }
    else if (it.type === "assistant_message" && it.text) {
      // Streaming arrives as several chunks of one message: join consecutive agent text.
      const last = out.at(-1);
      if (last?.kind === "agent") last.text += it.text; else out.push({ kind: "agent", text: it.text });
    } else if (it.type === "tool_call") {
      const d = it.detail ?? {};
      const what = [d.command, d.filePath, d.path, d.url, d.query, d.pattern].find(v => typeof v === "string" && v.trim()) as string | undefined;
      // MCP tools read by their own name: "mcp__follow-up__send_to_agent" and "mcp__paseo__follow_send_to_agent" are "send_to_agent".
      out.push({ kind: "tool", text: `${(it.name ?? "Tool").replace(/^mcp__.+?__/, "").replace(/^follow_/, "")}${what ? ` · ${what.split("\n")[0]}` : ""}`, failed: it.status === "failed" || !!it.error });
    } else if (it.type === "error" && it.message) out.push({ kind: "error", text: it.message });
  }
  return out.slice(-n);
}

export type PaneInput = {
  /** Pending permission prompts on the agent. */
  permissions: number;
  /** The open brief has decisions with options: the options are the move. */
  decisions: boolean;
  /** The workspace's own items (merge, reviewers, send, hold…). */
  items: NeedItem["kind"][];
  flagged: boolean;
  /** The flag only reports news (a finished turn, a merge): Read and Read & next only while it is all there is (isNewsOnly). */
  news?: boolean;
  /** The workspace's live items (not put off by its Later, activeNeeds); defaults to `items`. */
  liveItems?: number;
  hasAgent: boolean;
};
export type PaneButton = "allow" | "deny" | "sign_off" | "sign_off_next" | "later" | "open_full" | "reply";
/**
 * Which buttons the detail pane shows and the one that is filled (design §6: only one filled primary on screen).
 * A permission's Allow wins, then a workspace item's own primary (Resume, Send repairs), then decision options
 * (outlined, so none is filled), else Sign off.
 */
export function paneButtons(p: PaneInput): { buttons: PaneButton[]; primary: PaneButton | "item" | null } {
  const buttons: PaneButton[] = [];
  if (p.permissions) buttons.push("deny", "allow");
  // Read on news beside a live item would clear nothing visible: the row stays in Needs you for the item (isNewsOnly).
  const read = p.flagged && !(p.news && (p.liveItems ?? p.items.length));
  if (read) buttons.push("sign_off", "sign_off_next");
  if (p.flagged) buttons.push("later");
  buttons.push("open_full");
  if (p.hasAgent) buttons.push("reply");
  const primary = p.permissions ? "allow"
    : p.items.some(k => k === "hold" || k === "send" || k === "finish") ? "item"
    : p.decisions ? null
    : read ? "sign_off" : null;
  return { buttons, primary };
}

/** Two lines say the same thing (trimmed, case-insensitive, ignoring trailing punctuation): show only one of them. */
export function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  const n = (x: string | null | undefined) => (x ?? "").trim().replace(/[.!?…:;,\s]+$/u, "").replace(/\s+/g, " ").toLowerCase();
  return !!n(a) && n(a) === n(b);
}
