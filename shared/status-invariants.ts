import { finished } from "./finish";
import { clipText } from "./clip-text";
import { realPrError } from "./pr-error";
import { baseMergedLine, landingBranch, mergeBlockers } from "./pr-actions";
import { alertCard, carriesBriefWords, joinedAsks } from "./one-ask";
import { boundHistory } from "./history";
import { leadsWithQuestionNumber } from "./question-title";
import { questionFields } from "./section-search";
import { finishedBatch, finishedPr, finishedPrAction, finishedTask } from "./finished";
import { recoveryBatch } from "./follow-up";
import { oneReading } from "./status";
import type { Actor } from "./actor";
import { ANY_HOOK_TEXT_PREFIXES } from "./message-sender";
import { BATCH_PREFIXES, RECOVERY_TITLES } from "./legacy";
import { applyEntryPatch, diffEntry, listEntrySchema, sameJson, type ListWorkspace as Workspace } from "./list";
import { z } from "zod";
import { decodeLastKnown, encodeLastKnown } from "./last-known";
import { answerMessage, chatPick, commandRunning, duplicateOpenQuestions, findTaskCover, isOpen, isOther, pointedQuestions, TASK_DONE, taskCardsFor, taskNeed, turnQuestions, parseAnswerMessage, parseAnswersMessage } from "./questions";
import { BRIEF_KINDS, BRIEF_STATES, askExpired, briefAnswer, briefAnswers, briefAsks, briefStep, pickBrief, quietDone, reviewersBriefPr, shouldReopen, shownBrief, stillAsked, selectsFirst, pickedCount, sendBar, type Brief } from "./brief";
import { workspaceHeadline, sayNew, repeatsRow, flagHeadline, HEADLINE_WORD, FYI_KEYS, isAsk } from "./headline";
import { endedPrs, finishOutlived, flagFate, hasOwnRow, holdsOwnAlert, inboxParent, reportsTo, inboxRowSchema, newEntry, prEndEvent, REASONS, reduce, subagentsOf, type InboxEvent, type InboxRow } from "./inbox";
import { blockedOnDeveloper, completionCheck, liveWorkingTask, summary, type Pr } from "./model";
import { isDismissedNeed, liveLine, liveNeedItems, needsYou, needsYouShown, reviewersAskStands, type NeedItem } from "./attention";
import { alertLive, alertNeedKey } from "./alerts";
import { HOME_GROUPS, holdReserve, homeCounts, lineFloor, markWhole, morePx, prChip, rowFixed, rowReserve, textPx, titleFloor, titleLeaves, titleReadable, trackedGroup, wordMinPx, wordPx, type HomeModel, type Workstream } from "./home";
import { arrangeHome, arrangedCounts, DEFAULT_HOME_VIEW, rowDetail } from "./home-arrange";
import { filteredModel, filterKeeps } from "./filters";
import { CHIP_CENTRE_MARGIN, CHIP_HEIGHT, CHIP_SLOP_DOWN, TOUCH_TARGET, chipLineTop } from "./row-chips";
import { dockTiles, INDEX_ORDER, INDEX_SPLIT, indexDefaultFraction, indexSections, MACHINERY, navBack, navGo, needsEntries, resourceRows, sectionSummary, startsOpen } from "./view-r";
import { sideWidth, SPLIT_FIELDS, splitFraction, toFraction } from "./split";
import { withLiveStatus } from "./agent-load";
import { TERMINAL_PANEL, terminalInFront, typedClaim } from "./terminal-command";
import { freshPriorities, type Priority } from "./priorities";
import { agentCard, automaticHold, batchView, finishLine, holdSuperseded } from "./status";
import { agentAnswered, conditionId, isCapped, LIMIT_REASON, mainWait, NO_PROGRESS_CAP, PACED_REASON, paceExempt, personHeld, personPart, sendDecision, SETTLE_MS, stuckRepair, taskGone } from "./send-decision";
import { sendingOf } from "./sending";
import { ownerLine, ownerName, ownerRepairFor, ownerSent } from "./owner-line";
import { messageStrip, obligationDelivery, repairRows } from "./task-rows";
import { followUpObligations } from "./follow-up";
import { changeRequestAnswer, reviewAsks as reviewAsksOf, someoneElses, threadsToFix as fixThreads } from "./pr-ownership";
import { needsRepair } from "./attention";
import { PRESENCE, claimsWorking, taskStatus, waitedAgent, type TaskAgents } from "./task-status";
import { movable, taskBacking } from "./task-movers";
import { namedWake, NOTHING_NAMED } from "./parked";
import { triggerWaits } from "./task-trigger";
import { cadence, movingReason, OBSERVATION_FRESH_MS, POLL_IDLE_MS, RUNNING_POLL_MS, TICK_MS } from "./poll";
import { staleUpdatePhase, type UpdatePhase } from "./updates";
import { foldedAsk, needsYouBlock, onceViolation } from "./needs-block";
import { cardHolds, cardItemKeys, settledQuestions } from "./card-items";
import { askPrsFor, compactPrStatus, prLink, prPresentation } from "./presentation";
import { checksState } from "./pr-status";
import { agentMerges, whoMerges } from "./pr-workflow";
import { mergeScope } from "./merge-click";
import { reviewersScope } from "./reviewers-click";
import { GONE_REASON } from "./queue";
import { taskSchedule } from "./task-trigger";
import { taskDue } from "./task-due";
import { taskViewRows } from "./task-view";
import { askRefusal } from "./reopen";
import { PASEO, settledPatches, withPendingPatches } from "./optimistic-patches";
import { ARCHIVED, ISSUES, archivingIds, cardRemoval, withPendingIssues, withPendingRemovals, withoutArchiving } from "./optimistic-removals";
import { cardReplyKey, decisionDraftKey, draftsToDrop, emptyDraft, patchDraft, questionDraftKey, readDraft, seedDraft } from "./question-draft";
import { fieldNotes, workspaceText } from "./agent-text.mjs";
import { spinAngle, spinStart } from "./spin";
import { linkify } from "./links";
import { changeKey, changeOfUrl, plainChangeLink } from "./change-refs";
import { questionState, questionText, repeatsTitle } from "./questions";
import { isRepair } from "./send-words";
import { shownTone } from "./overview-waits";
import { estFormHeight, footPin, pinnedHeight, PIN_SHARE, questionLayout, questionColumns, MEASURE_PX, PANE_PX, WIDE_MIN } from "./question-layout";
import { refOf, prRef, refsIn } from "./forge";
import { lazySchema } from "./lazy-schema";
import { cardChecksPr } from "./rerun-checks";
import { fitLatch, foldsMore, settleFit } from "./steady-fit";

/**
 * The reader's content width (px) in a 2000 and a 2560 px window: the window less Paseo's 320 px sidebar, the 380 px
 * index and its divider, and the reader's 28 px padding each side. What invariant 301 and tests/wide-screens.test.ts
 * check a question at.
 */
export const WIDE_READERS = [2000, 2560].map(win => win - 320 - PANE_PX - 1 - 56);

export { reopenViolations } from "./reopen";

/** Invariants 313 and 314: two invented projects, app and web, one row labelled billing. */
const filterRows = [["a1", "needs", "app"], ["w1", "needs", "web"], ["w2", "needs", "web"], ["a2", "running", "app"], ["b1", "waiting", "web"]] as const;
const filterFacts = (id: string) => ({ id, name: id, project: filterRows.find(r => r[0] === id)?.[2] ?? null, activityAt: null, labels: id === "b1" ? ["billing"] : [] });
function filterFixture(): HomeModel {
  const rows = filterRows.map(([id, group, project]) => ({ key: `ws:${id}`, agentId: null, workspaceId: id, title: id, agent: null, project, group, tier: 2, icon: "Circle", tone: "muted", line: "", word: null, badges: [], pr: null, at: null, readyToArchive: false, sig: id }) as unknown as Workstream);
  const groups = HOME_GROUPS.map(id => ({ id, title: id, items: rows.filter(r => r.group === id) })).filter(g => g.items.length);
  return { groups, needs: 3, running: 1, byKey: new Map(rows.map(r => [r.key, r])), hold: null, sort: "priority", rankedAt: null } as unknown as HomeModel;
}

/**
 * Status invariants: what must hold for any workspace, whatever path changed it. Pure, no IO, and never throwing:
 * `check` returns null when the invariant holds, else a short detail. Each id names the bug class it guards
 * (tests/status-invariants.test.ts runs every one over a grid of workspaces plus one fixture per reported bug).
 */
export type Invariant = { id: string; why: string; check(w: Workspace, now: number): string | null };

const inFlight = (w: Workspace) => w.batches.some(b => ["sending", "sent"].includes(b.state)) || !!w.ownerRepairs?.some(ownerSent);
const lines = (w: Workspace, now: number) => [liveLine(w, now).text, agentCard(w, now)?.line ?? "", batchView(w, now)?.line ?? "", ...liveNeedItems(w, now).flatMap(i => [i.title, "blocker" in i ? i.blocker ?? "" : ""])];

const keptList = lazySchema(() => z.array(listEntrySchema));
/** a-change-sends-only-what-changed checks a sample of the entry: this many items of each list. */
export const CHANGE_SAMPLE = 3;

export const INVARIANTS: Invariant[] = [
  {
    id: "delegated-finishes-stay-quiet-across-hosts",
    why: "A child whose parent ran on another host raised a second finish because its inbox could not find the parent locally. A delegated root reports routine work to its parent and still flags its own asks.",
    check() {
      const child = { id: "child", workspaceId: "work", parentAgentId: "parent", parentServerId: "host-a" };
      const parent = { id: "parent", workspaceId: "other" };
      if (inboxParent(child, undefined, "host-b") !== "independent") return "a failed lookup hid a finish";
      if (inboxParent(child, { ...parent, workspaceId: child.workspaceId }, "host-b") !== "subagent") return "a stale host label overruled a local parent";
      for (const workspaceId of ["work", "other"]) if (inboxParent(child, { ...parent, workspaceId, archivedAt: "2026-12-22T00:00:00Z" }, "host-b") !== "independent") return "an archived parent was left to report for its child";
      for (const local of [parent, null]) {
        const delegated = inboxParent(child, local, "host-b") === "delegated";
        const event = { type: "turn_end", outcome: "completed", detail: "", delegated } as const;
        const at = "2026-12-22T00:00:00Z";
        if (reduce(newEntry(child.id), event, at).needs) return "a routine delegated finish flagged";
        if (!reduce(newEntry(child.id), { ...event, hasAsk: true }, at).needs) return "a delegated ask disappeared";
      }
      return null;
    },
  },
  {
    id: "an-alert-stays-with-the-entry-that-holds-it",
    why: "2026-12-23, review of the cross-host fix: a child's alert recorded while its parent's lookup hung stayed on the child, but once the parent resolved as local, turns and permissions went to the parent. An open permission was cleared, and a failure stayed after the child recovered. The first fix counted a PR flag as such an alert, so a subagent with red CI kept its failures from its parent, and an archived parent swallowed those of a child brought back without it.",
    check() {
      const at = "2026-12-23T00:00:00Z";
      const child = { id: "child", workspaceId: "work", parentAgentId: "parent" };
      const byId = new Map<string, { id: string; workspaceId: string; parentAgentId?: string }>([["child", child], ["parent", { id: "parent", workspaceId: "work" }]]);
      const failed = reduce(newEntry("child"), { type: "crash", detail: "" }, at);
      if (!holdsOwnAlert(failed) || !holdsOwnAlert(reduce(newEntry("child"), { type: "permission", requestId: "p", detail: "" }, at))) return "a child's unhandled alert went to its parent";
      if (holdsOwnAlert(reduce(failed, { type: "message", from: "automation" }, at))) return "a handled alert kept the child apart from its parent";
      if (holdsOwnAlert(reduce(newEntry("child"), { type: "reconcile", detail: "" }, at))) return "a finish alone kept the child apart from its parent";
      if (hasOwnRow(reduce(newEntry("child"), { type: "reconcile", detail: "" }, at)) || !hasOwnRow(failed)) return "a subagent's row didn't follow the alert it holds";
      for (const pr of [{ type: "ci", detail: "", dedupeKey: "acme/app#1:checks:a" }, { type: "review", detail: "", dedupeKey: "acme/app#1:threads:a" }, { type: "reviewers", detail: "", dedupeKey: "acme/app#1:reviewers", prKey: "acme/app#1", url: null, names: [] }, { type: "pr_closed", detail: "", dedupeKey: "acme/app#1:merged", prKey: "acme/app#1", merged: true }] satisfies InboxEvent[]) {
        if (holdsOwnAlert(reduce(newEntry("child"), pr, at))) return `a PR flag (${pr.type}) took a subagent's turns from its parent`;
        if (!hasOwnRow(reduce(newEntry("child"), pr, at))) return `a subagent's own PR flag (${pr.type}) lost its row`;
        if (!holdsOwnAlert(reduce(failed, pr, at))) return `a PR flag (${pr.type}) hid that the child holds its own failure`;
      }
      if (holdsOwnAlert(reduce(failed, { type: "archive" }, at))) return "an archived entry, which takes no flag, kept its agent's alerts from the parent";
      const holders = reportsTo(child, byId);
      if (!holders.has("child") || !holders.has("parent")) return "a permission's holder was not looked at";
      if (reportsTo(child, new Map([["parent", { id: "parent", workspaceId: "other" }]])).has("parent")) return "a permission went to a parent in another workspace";
      return null;
    },
  },
  {
    id: "no-task-waits-on-an-excluded-pr",
    why: "2026-12-21, exclude_stack: a waived task that waited only on two PRs refused their exclusion, and a retry wrote the exclusion then crashed building its reply. An excluded PR never comes back, so a task still naming one waits forever: every task, open or finished, leaves an excluded PR's ref behind with it.",
    check(w) {
      // The list copy leaves the audit out (shared/list.ts); a whole workspace carries it.
      const audit = (w as { excludedStacks?: { prs: { key: string }[] }[] }).excludedStacks ?? [];
      const out = new Set(audit.flatMap(s => s.prs.map(p => p.key)));
      if (!out.size) return null;
      const stuck = w.obligations.find(o => o.afterPrs.some(key => out.has(key)));
      return stuck ? `task ${stuck.id} still waits on an excluded PR` : null;
    },
  },
  {
    id: "filter-hides-nothing-silently",
    why: "Display's filters (2026-12-06, the developer: hide everything outside the project you're on) hide rows from Home, the sidebar view, the badge and Catch up; a hidden ask must still count, in \"N need you elsewhere\", or work outside the focus could wait unseen.",
    check() {
      const m = filterFixture();
      const all = arrangedCounts(m, arrangeHome(m, DEFAULT_HOME_VIEW, filterFacts)).needs;
      for (const projects of [["app"], ["web"], ["app", "web"]]) {
        const view = { ...DEFAULT_HOME_VIEW, projects };
        const a = arrangeHome(m, view, filterFacts);
        if (arrangedCounts(m, a).needs + a.outsideFilter !== all) return `filter ${projects.join(",")}: kept ${arrangedCounts(m, a).needs} + elsewhere ${a.outsideFilter} ≠ ${all}`;
        const fm = filteredModel(m, a.byGroup, view);
        if (fm.groups.some(g => g.items.some(s => !filterKeeps(view, filterFacts(s.workspaceId!))))) return `filter ${projects.join(",")}: the filtered model holds a row outside it`;
      }
      return null;
    },
  },
  {
    id: "an-item-row-never-shows-workspace-labels",
    why: "2026-12-17, the developer on a Needs-you Question row ending in \"● Deferred\": \"why does it say deferred here if you don't have deferred messages?\" A Paseo workspace label describes the workspace (another plugin set it for some agent there), so drawn inside an ask's or an update's line it reads as that item's state. Item rows leave labels out; the workspace's own row and header show them, with a hover that says what they are.",
    check() {
      const m = filterFixture();
      const view = { ...DEFAULT_HOME_VIEW, show: { ...DEFAULT_HOME_VIEW.show, labels: true } };
      const labelled = (id: string) => ({ ...filterFacts(id), labels: ["billing"] });
      for (const s of m.byKey.values()) for (const narrow of [false, true]) for (const group of HOME_GROUPS) {
        const shown = rowDetail({ ...s, group }, view, labelled, narrow).labels;
        if ((group === "needs" || group === "updates") && shown.length) return `${s.workspaceId} in ${group}: an item row shows ${shown.join(", ")}`;
      }
      return null;
    },
  },
  {
    id: "filter-is-one-test",
    why: "A notification path, the agent tools and the lists must agree on what the filters keep; a second copy of the rule would let a ping through for a row the list hides.",
    check() {
      const m = filterFixture();
      for (const view of [{ ...DEFAULT_HOME_VIEW, projects: ["app"] }, { ...DEFAULT_HOME_VIEW, labels: ["billing"] }]) {
        const kept = new Set(arrangeHome(m, view, filterFacts).byGroup.flatMap(g => g.items.map(s => s.workspaceId)));
        for (const s of m.byKey.values()) if (kept.has(s.workspaceId) !== filterKeeps(view, filterFacts(s.workspaceId!))) return `${s.workspaceId}: the list and filterKeeps disagree`;
      }
      return null;
    },
  },
  {
    id: "open-in-terminal-lands-on-typed-tab",
    why: "2026-12-20, the developer: \"I clicked open in terminal, it opened a terminal and pasted it there, but routed me to a different terminal tab, one that was open from before, so I just waited and waited\". Paseo accepted the focus and left the older tab in front while the card said \"Typed in the terminal\". The card says the command is in front only when the tab in front is, by id, the one it typed into.",
    check() {
      const layout = (front: string) => ({ tabs: ["old", "new"].map(id => ({ id: `tab-${id}`, panelId: TERMINAL_PANEL, params: { terminalId: id } })), focusedTabId: `tab-${front}` });
      if (terminalInFront(layout("old"), "new") !== false) return "an older terminal in front read as the typed one";
      if (terminalInFront(layout("new"), "new") !== true) return "the typed terminal in front didn't read as landed";
      if (terminalInFront({ tabs: [], focusedTabId: null }, "new") !== null) return "a layout the client doesn't know read as a landing or a miss";
      for (const landed of [false, null]) if (typedClaim(landed) === "front") return `landed ${landed} still claims the command is in front`;
      return typedClaim(true) === "front" ? null : "a confirmed landing doesn't say so";
    },
  },
  {
    id: "status-never-waits-on-a-cache-ttl",
    why: "2026-12-05 (#506's running-needs render): follow.inbox-list copied the agent list before another agent's note was sent and kept the copy for LIST_FRESH_MS, so the note's turn starting inside that window never reached the list: the working main agent read idle and Finished after agent.turn_started had already patched the directory to running.",
    check() {
      const statuses = ["running", "initializing", "idle", "closed", "error"];
      for (const listed of statuses) for (const live of [...statuses, null]) {
        const row = { id: "a1", status: listed };
        const out = withLiveStatus(row, live);
        if (live && out.status !== live) return `listed ${listed}, live ${live}: the row read ${out.status}`;
        if (!live && out.status !== listed) return `listed ${listed} with no live answer: the row read ${out.status}`;
        if ((!live || live === listed) && out !== row) return `listed ${listed}, live ${live}: a row whose status didn't move was copied`;
      }
      return null;
    },
  },
  {
    id: "what-you-reach-for-first",
    why: "2026-12-05, the developer, on the new view's side panel and tab: order it by what I reach for first, machinery last: Needs you on top, then the key resources (specs etc.), then cards, then Agents, PRs and Tasks; the same in the dock; one good default order, never user-sortable.",
    check(w, now) {
      const order = indexSections();
      if (order[0] !== "needs") return `the index starts with ${order[0]}, not Needs you`;
      if (order.join() !== INDEX_ORDER.join()) return "a surface has its own section order";
      if (order.slice(-MACHINERY.length).join() !== MACHINERY.join()) return `the machinery isn't last: ${order.join(", ")}`;
      const open = order.filter(startsOpen);
      if (open.some(s => MACHINERY.includes(s)) || open.length + MACHINERY.length !== order.length) return "the machinery doesn't start folded, or something else does";
      const ctx = { rows: [], needs: [], cards: [], permissions: 0, brief: null };
      const tiles = dockTiles({ prs: sectionSummary("prs", w as never, now, ctx), tasks: sectionSummary("tasks", w as never, now, ctx), resources: 1, found: 0, agents: 1, cards: 1 }).map(t => t.key as string);
      if (tiles.join() !== order.filter(s => s !== "needs" && s !== "goal").join()) return `the dock reads ${tiles.join(", ")}, unlike the index`;
      const dock = (resources: number, found: number) => dockTiles({ prs: sectionSummary("prs", w as never, now, ctx), tasks: sectionSummary("tasks", w as never, now, ctx), resources, found, agents: 1, cards: 0 });
      const onlyFound = dock(0, 2)[0];
      if (onlyFound?.key !== "resources" || onlyFound.count !== null || onlyFound.words !== "2 found") return "with nothing pinned the Resources tile isn't first reading \"2 found\"";
      if (dock(0, 0).some(t => t.key === "resources")) return "a Resources tile with nothing pinned or found";
      return null;
    },
  },
  {
    id: "one-resources-section",
    why: "2026-12-05, the developer: merge Spec and Links into one resources section. A workspace can have several specs, and a spec may be a site, a file, a doc or an artifact the agent decided matters; show what was pinned, as many as there are; auto-detected links mean little, so they go under it as 'N more found', and a detected spec shows only when nothing is pinned.",
    check(w) {
      if (!w.spec?.url) return null;
      const at = w.spec.at;
      const spec = { key: w.spec.url, origin: "spec" as const, spec: true, firstSeen: at, lastSeen: at };
      const found = { key: "https://example.com/seen", origin: "extracted" as const, spec: false, firstSeen: at, lastSeen: at };
      const doc = { key: "https://example.com/doc", origin: "registered" as const, spec: false, firstSeen: at, lastSeen: at };
      const alone = resourceRows([found, spec], w.spec.source);
      if (alone.pinned[0] !== spec) return `a ${w.spec.source} spec isn't the first resource row`;
      if (alone.found.includes(spec) || !alone.found.includes(found)) return "a found link is a resource row, or the spec is under found";
      const withDoc = resourceRows([found, spec, doc], w.spec.source);
      if (w.spec.source === "detected" ? withDoc.pinned.includes(spec) || !withDoc.found.includes(spec) : withDoc.pinned[0] !== spec) return `a ${w.spec.source} spec beside a pinned doc is in the wrong place`;
      return null;
    },
  },
  {
    id: "a-row-s-title-line-is-the-row-s",
    why: "2026-12-05: a click in the middle of a new-view index question row answered it through its chip, because the chip line sat right under a one-line title and its target reached the row's centre. A chip's target never reaches up into the row's text, a single chip line keeps the row's centre clear (chipLineTop), and a phone chip reaches 44 px downward.",
    check() {
      for (const layout of ["wide", "dense", "touch"] as const) for (let above = 12; above <= 60; above++) {
        const gap = chipLineTop(layout, above, 0);
        const centre = (above + gap + CHIP_HEIGHT[layout]) / 2;
        if (above + gap - centre < CHIP_CENTRE_MARGIN) return `${layout} row with ${above} px above: the chip line at ${above + gap} px reaches the centre ${centre}`;
      }
      if (CHIP_HEIGHT.touch + CHIP_SLOP_DOWN.touch < TOUCH_TARGET) return `a phone chip's target is ${CHIP_HEIGHT.touch + CHIP_SLOP_DOWN.touch} px, under ${TOUCH_TARGET}`;
      return null;
    },
  },
  {
    id: "every-divider-is-saved",
    why: "2026-12-20, the developer: \"remember the placement of the divider in the middle between the PR list and the PR itself, so when I drag it it stays there\". The Pull requests page dropped every drag (its split had no saved share), so a reload drew the default again. Every divider's share is a Display field in SPLIT_FIELDS; a dragged share reads back as itself, and before the host's read the device's last share draws.",
    check() {
      for (const [field, [lo, hi]] of Object.entries(SPLIT_FIELDS)) {
        if (!(lo > 0 && lo < hi && hi < 1)) return `${field}: its range ${lo}..${hi} is not a share`;
        for (const total of [1100, 1440, 1880]) {
          const dragged = toFraction(Math.round(total * (lo + hi) / 2), total, [lo, hi]);
          if (splitFraction({ pushed: dragged, ready: true, host: undefined, seed: undefined }) !== dragged) return `${field}: a drag at ${total} px doesn't read back`;
          if (splitFraction({ pushed: null, ready: false, host: undefined, seed: dragged }) !== dragged) return `${field}: a reload at ${total} px draws the default before the saved share`;
        }
      }
      return null;
    },
  },
  {
    id: "the-time-outranks-every-floor",
    why: "2026-12-21, rowchips at Interface size 18, list 320: a narrow Home row drew \"+N\" over its time. Its floors (the title's, the word, the running mark, \"+N\", a red chip's hold) are sized to text and grow with the Interface size, and the title's never gave way. Every floor gives way in one order against what outranks it, and the time outranks all: the line, the mark to its spinner, the title to a readable floor, the kind word to a few characters, the red chips (they outrank the title's floor), then the title below its readable floor.",
    check() {
      const rows = [{ title: "Search filters", word: "Permission" as string | null, mark: "1 running" as string | null, read: false, holds: 0 }, { title: "Push settings", word: null, mark: null, read: false, holds: 0 }, { title: "Billing retries", word: "Decision", mark: null, read: false, holds: 87 }, { title: "acme-order-export-to-the-warehouse", word: "Merged", mark: "2 running", read: true, holds: 0 }];
      const cap = (floor: number, w: number, reserve: number, least = 0) => Math.min(floor, Math.max(least, w - reserve));
      for (const base of [12, 14, 16, 18, 21]) {
        const k = base / 14, size = textPx(12, k);
        for (const r of rows) {
          const parts = { word: r.word, mark: r.mark, rail: true, sendNow: false, read: r.read, holds: r.holds };
          const fixed = rowFixed(parts, k), readable = titleReadable(r.title, k), whole = wordPx(r.word, k), least = wordMinPx(r.word, k);
          const word0 = r.word ? Math.ceil(r.word.length * 6.7 * k) : 0, more = morePx(3, k), spinner = r.mark ? 8 + 4 + size : 0;
          const gaps = 10 * (2 + (r.mark ? 1 : 0) + (r.read ? 1 : 0)) - (r.mark ? 6 : 0), pill = r.read ? 67 : 0;
          for (let w = Math.ceil(spinner + more + pill + gaps + least); w <= 480; w += 2) {
            const title = Math.min(titleFloor(r.title, k), Math.max(Math.min(readable, Math.max(0, w - fixed - least)), w - titleLeaves(parts, k)));
            const word = Math.min(word0, whole, Math.max(Math.min(least, Math.max(0, w - fixed)), w - fixed - readable - r.holds));
            const held = r.holds ? cap(r.holds, w, holdReserve(r.title, parts, k)) : 0, folded = r.holds > 0 && held < r.holds - 0.5;
            const line = cap(lineFloor("x".repeat(80), k), w, rowReserve({ title: r.title, ...parts }, k));
            const mark = r.mark ? cap(markWhole(r.mark, size), w, rowReserve({ title: r.title, ...parts, mark: null }, k), spinner) : 0;
            const drawn = title + word + line + mark + (r.holds && !folded ? r.holds + 6 : 0) + more + pill + gaps;
            const at = `Interface size ${base}, ${r.title}, a ${w} px middle`;
            if (drawn > w + 0.5) return `${at}: ${Math.round(drawn)} px of floors`;
            if (title < readable - 0.5 && (word > least + 0.5 || (r.holds && !folded))) return `${at}: the title went below its readable floor first`;
            if (folded && (title > readable + 0.5 || word > least + 0.5)) return `${at}: a red chip folded before the title and the word gave way`;
          }
        }
      }
      return null;
    },
  },
  {
    id: "a-fit-never-flips",
    why: "2026-12-20: a pinned Home row flipped between its red PR chip and \"+1\" several times a second with no input. Folding the chip widened the rail by the count's room, so the next measure fit the chip, the count went and the rail narrowed again. A fit whose result changes the room it measured settles (settleFit): after at most one change it holds, the folded side when the two feed each other, until the row's own width changes.",
    check() {
      for (let room = 40; room <= 160; room += 4) for (const grows of [0, 6, 12, 30]) for (let chip = room - 16; chip <= room + 40; chip += 2) {
        const latch = fitLatch(); let drawn = "", changes = 0;
        for (let i = 0; i < 12; i++) {
          const next = settleFit(latch, `at:${room}`, drawn, chip > room + (drawn ? grows : 0) ? "0" : "", foldsMore);
          if (next !== drawn && i >= 2) changes++;
          drawn = next;
        }
        if (changes) return `room ${room}, +N grows it ${grows}, chip ${chip}: still changing after two frames`;
        if (drawn === "" && chip > room) return `room ${room}, chip ${chip}: the chip is drawn in a rail narrower than it`;
      }
      return null;
    },
  },
  {
    id: "the-index-is-on-the-right-and-resizable",
    why: "2026-12-05, the developer, on the new view in a tab: its column of Needs you, Agents, PRs, Spec and linked and Tasks sat on the left, so it read as Paseo's sidebar and then a second sidebar, and its width was fixed. The index is the right side of a ResizableSplit, its share saved per developer (Display view_index_fraction) inside INDEX_SPLIT's bounds.",
    check() {
      for (const total of [900, 1100, 1440, 2200]) {
        const side = sideWidth(indexDefaultFraction(total), total, INDEX_SPLIT.minSide, INDEX_SPLIT.minMain);
        if (side < INDEX_SPLIT.minSide || total - side < INDEX_SPLIT.minMain) return `at ${total} px the index is ${side} px and the reader ${total - side} px`;
      }
      return null;
    },
  },
  {
    id: "one-back-follows-history",
    why: "2026-12-05, the developer: one plain Back that follows history like any back button (a card, then the question that opened it, then the overview), never a second 'Back to Q1' line or a bar naming where it goes; Esc and ← are the same Back, and walking between rows adds no step.",
    check(w, now) {
      const same = (a: string, b: string) => a === b;
      const rows = liveNeedItems(w, now).map(n => n.key);
      // Walking every ask leaves no step; pressing each then going back retraces them in reverse, then the start.
      let h: string[] = [];
      for (let i = 1; i < rows.length; i++) h = navGo(h, rows[i - 1]!, rows[i]!, "step", same);
      if (h.length) return `walking ${rows.length} asks left ${h.length} history steps`;
      let at = "overview";
      for (const r of rows) { h = navGo(h, at, r, "press", same); at = r; }
      for (const want of [...rows.slice(0, -1)].reverse()) { const b = navBack(h, "overview"); if (b.to !== want) return `Back went to ${b.to}, not ${want}`; h = b.hist; }
      if (rows.length && navBack(h, "overview").to !== "overview") return "Back with nothing left didn't reach the overview";
      return null;
    },
  },
  {
    id: "only-unsettled-by-default",
    why: "2026-12-05, the developer: the tab read 'Pull requests 531' and '531 subagents': every PR ever tracked, and every subagent Paseo had closed but never archived. A list shows what isn't settled (open PRs, open tasks, unsettled agents, live links) and 'Show all N' for the rest; every count is the unsettled one.",
    check(w, now) {
      const prs = sectionSummary("prs", w as never, now, { rows: [], needs: [], cards: [], permissions: 0, brief: null });
      const open = w.prs.filter(p => !finishedPr(p)).length;
      if (prs.count !== open) return `the PRs count says ${prs.count} with ${open} open`;
      if (open < w.prs.length && prs.all !== w.prs.length) return `Show all says ${prs.all} of ${w.prs.length} PRs`;
      const tasks = followUpObligations(w);
      const t = sectionSummary("tasks", w as never, now, { rows: [], needs: [], cards: [], permissions: 0, brief: null, tasks });
      if (t.count !== tasks.filter(o => !finishedTask(o)).length) return `the Tasks count says ${t.count}`;
      return null;
    },
  },
  {
    id: "a-subagent-count-is-the-tree-s",
    why: "2026-12-08, the developer, on 2.7.2's Agents tab: \"Main agent\" with \"19 subagents\" under it while it ran; once it went idle the row vanished, not even Show all, though its subagents still ran, and came back on its next turn. The count rode on the main agent's inbox row, which exists only while the agent is flagged, running or signed off today. Every surface reads one per-agent count (follow.inbox-list subagents), whatever the parent's run state.",
    check(w, now) {
      if ("subagents" in inboxRowSchema.shape || "subagentsAll" in inboxRowSchema.shape) return "an inbox row carries a subagent count again";
      const counts = { [w.mainAgentId]: { live: 3, all: 5 } };
      const ctx = { needs: [], cards: [], permissions: 0, brief: null, subagents: counts };
      for (const status of ["running", "idle", "closed", null]) {
        const rows = status ? [{ agentId: w.mainAgentId, status }] : [];
        const state = sectionSummary("agents", w as never, now, { ...ctx, rows }).state ?? "";
        if (!state.includes("3 subagents")) return `the main agent ${status ?? "with no inbox row"}: the Agents section reads "${state}"`;
      }
      if (subagentsOf(counts, w.mainAgentId).all !== 5) return "Show all doesn't count every live subagent";
      return null;
    },
  },
  {
    id: "a-question-never-repeats-its-title",
    why: "2026-12-21 (invariant 1160): a short needs_you decision's title is its question, so every card drew the same words twice, the title and then the body. The body leaves out a question that only says its title again; a question with more to say keeps every word.",
    check(w) {
      for (const q of w.questions) {
        // The expectation is its own rule, not repeatsTitle: the same words up to spacing, a closing mark and case,
        // compared with Intl's case-blind collation (no toLowerCase, so the check stays linear).
        const bare = (x: string) => x.trim().replace(/[.!?\u2026:;,\s]+$/u, "").replace(/\s+/g, " ");
        const said = bare(q.question);
        const expected = !!said && said.localeCompare(bare(q.title), "en", { sensitivity: "accent" }) === 0;
        const body = questionText(q.question, q.links ?? [], repeatsTitle(q.question, q.title)).text;
        if (expected && body) return `${q.id}: its body repeats its title`;
        if (!expected && !body.trim() && said) return `${q.id}: its body lost words its title doesn't say`;
      }
      return null;
    },
  },
  {
    id: "one-question-block",
    why: "2026-12-02, the developer: \"The artifact link is also in the question and in the 'attachment'\". The question block shows a link its text names by the link's title and never again below it; every other link stays below, none is lost.",
    check(w) {
      // The workspace's PRs are read once, and only for a question with links: without any there is nothing to find
      // (what-an-ask-names-is-built-once).
      let names: ReturnType<typeof askPrsFor> | null = null;
      for (const q of w.questions) {
        const links = q.links ?? [];
        if (!links.length) continue;
        const known = (names ??= askPrsFor(w.prs))(links);
        const { text, below } = questionText(q.question, links, false, known.changes ?? []);
        const named = new Set(linkify(q.question, known).flatMap(r => { const c = changeOfUrl(r.url); return c ? [changeKey(c)] : []; }));
        for (const l of links) {
          // "#83" in the text is this PR's link there (an-ask-shows-its-links).
          const change = plainChangeLink(l);
          if (change && named.has(changeKey(change)) && !below.includes(l)) continue;
          const inText = !!l.url && q.question.includes(l.url);
          if (inText && below.includes(l)) return `${q.id}: ${l.url} is in its text and repeated below`;
          if (!inText && !below.includes(l)) return `${q.id}: a link its text doesn't name is gone`;
          if (inText && !text.includes(l.url!)) return `${q.id}: ${l.url} left its text`;
        }
      }
      return null;
    },
  },
  {
    id: "a-client-restart-never-blanks-follow-up",
    why: "2026-12-03, the developer: \"when switching workspaces sometimes it turns off follow-up for a few seconds\". Paseo 0.19's web app restarts every plugin client on a popstate navigation (Back, Workspace Switcher's fallback), and the new client's stores started empty, so the header button, pill, badge, Home and the view vanished until the worker's feeds answered. Each store keeps its last state in sessionStorage when the client stops (shared/last-known.ts) and the next client draws it on its first frame (scripts/screenshots.mjs --only restart).",
    check(w, now) {
      try {
        // The entry with at most one PR: what is checked is the record's round trip, and a check stays linear in its
        // workspace (a-check-costs-linear-in-its-workspace: stringifying every PR read each one's parent once more).
        const entry = { ...w, prs: w.prs.slice(0, 1) };
        const text = encodeLastKnown([entry], now);
        if (!text) return null; // too large to keep: the store keeps nothing and draws as before
        const back = decodeLastKnown(text, keptList, now + 1_000);
        if (!back || back.length !== 1 || back[0]!.id !== w.id || back[0]!.title !== entry.title || back[0]!.archived !== entry.archived) return `${w.id}'s kept list entry doesn't come back`;
        return null;
      } catch (e) { return `keeping ${w.id} threw ${String(e).slice(0, 60)}`; }
    },
  },
  {
    id: "spinners-turn-in-step",
    why: "2026-12-02, the developer: the \"working\" spinners are \"at different times for each workspace\": each web spinner's CSS spin started when its row mounted. Every spinner runs from one origin (shared/spin.ts), so two spinners mounted at different times show the same angle at the same moment (scripts/screenshots.mjs --only spinner-phase).",
    check(w, now) {
      // The workspace's own times stand in for two mounts: when it was last updated and now.
      const mounts = [Date.parse(w.updatedAt) || 0, now, now - 375];
      const angles = mounts.map(m => spinAngle(spinStart(m), now, 750));
      return angles.every(a => Math.abs(a - angles[0]) < 1e-9) ? null : `spinners mounted at ${mounts.join(", ")} show ${angles.map(a => a.toFixed(1)).join("°, ")}°`;
    },
  },
  {
    id: "an-answer-in-progress-is-never-lost",
    why: "2026-12-02, the developer: \"when I'm writing an answer, or choosing one, and the question disappears from chat for some reason and then comes back, or from the view, it doesn't save the answer\". The view's form reset its kept draft to the server's copy on every mount, its note was component state, and the chat's card kept its own stores. One draft per question (client/question-draft.ts), keyed by workspace and question, read by every surface and kept on the device until Send.",
    check(w, now) {
      const keys = new Set(w.questions.map(q => questionDraftKey(w.id, q.id)));
      if (keys.size !== new Set(w.questions.map(q => q.id)).size) return "two questions share one draft key";
      const q = w.questions.find(isOpen);
      if (!q) return null;
      const d = patchDraft(undefined, { choice: q.options[0]?.letter ?? "other", words: "a note", noteOpen: true }, now);
      const back = readDraft(JSON.parse(JSON.stringify(d)));
      if (!back || back.choice !== d.choice || back.words !== d.words || back.noteOpen !== d.noteOpen || back.at !== d.at) return `${q.id}'s draft doesn't survive the device's copy`;
      if (!emptyDraft(seedDraft(null) && { ...seedDraft(null), noteOpen: false })) return "an untouched question seeds a draft that holds something";
      return null;
    },
  },
  {
    id: "a-re-sent-ask-keeps-its-draft",
    why: "2026-12-19, the developer: \"When I'm answering a needs you card in the card itself, sometimes the card disappears and appears again, because the agent continues working and bumps it up again, but I lose all my text I wrote\". An agent re-stating an open ask makes a new brief each turn; every card still showing the old one (now superseded) cleared the drafts of its decisions, the question's shared draft with them. A draft goes only when what it answers is over (draftsToDrop): never because the brief around it is no longer the open one; a brief-only decision and the card's Reply are keyed by what they ask, not by the brief.",
    check(w) {
      for (const q of w.questions.filter(isOpen)) {
        for (const state of BRIEF_STATES) {
          const drop = draftsToDrop({ state, questionIds: [q.id], decisions: [{ id: q.id }] }, () => false);
          if (drop.decisions.length) return `a ${state} brief drops open ${q.id}'s draft`;
        }
      }
      const d = { id: "D1", question: w.title, options: [{ letter: "A", label: "Yes" }, { letter: "B", label: "No" }] };
      if (decisionDraftKey(w.id, d) !== decisionDraftKey(w.id, { ...d, id: "D2" })) return "the same decision re-sent gets another draft key";
      if (decisionDraftKey(w.id, d) === decisionDraftKey(w.id, { ...d, options: [...d.options].reverse().map((o, i) => ({ ...o, letter: d.options[i].letter })) })) return "a kept pick could change meaning when the options are reordered";
      if (cardReplyKey(w.id, { kind: "review", ask: w.title, questionIds: [] }) !== cardReplyKey(w.id, { kind: "review", ask: w.title, questionIds: [] })) return "the same ask re-sent gets another Reply key";
      if (draftsToDrop({ state: "superseded", questionIds: [], decisions: [d] }, () => true).decisions.length) return "a superseded brief drops a brief-only decision's draft";
      return null;
    },
  },
  {
    id: "a-click-draws-in-its-frame",
    why: "2026-12-21, the click-timing audit (task ead72c6f): Mark important took ~805 ms at a 300 ms round trip, the Auto-send switch ~895 ms, and Stop following left the row for seconds; each waited for the RPC and the feed push. A workspace patch in flight (client/pending-patches.ts) draws over the server's copy (withPendingPatches): exactly its fields change, nothing when none applies, never Paseo's row's patch on Follow-up's record; it settles only once confirmed and the server's copy shows it.",
    check(w, now) {
      if (withPendingPatches(w, {}) !== w) return "an empty overlay must keep the workspace object";
      const set = { important: { at: new Date(now).toISOString(), by: "developer" }, enable_auto_sends: !w.enable_auto_sends };
      const pending = { [`${w.id}/move`]: { at: now, set } };
      const out = withPendingPatches(w, pending);
      if (!out.important || out.enable_auto_sends === w.enable_auto_sends) return "a patch in flight isn't drawn";
      if (out.id !== w.id || out.prs !== w.prs || out.questions !== w.questions) return "a patch changed fields it doesn't name";
      if (withPendingPatches(out, pending) !== out) return "a copy that shows the patch must be kept";
      if (withPendingPatches(w, { [`${PASEO}${w.id}/pin`]: { at: now, set: { pinnedAt: "x" } } }) !== w) return "Paseo's row's patch touched Follow-up's record";
      if (settledPatches(out, pending).length) return "an unconfirmed patch settled";
      if (settledPatches(out, { [`${w.id}/move`]: { at: now, set, confirmed: true } }).length !== 1) return "a confirmed patch the copy shows didn't settle";
      return null;
    },
  },
  {
    id: "an-archive-hides-the-row-at-once",
    why: "2026-12-21, the developer: \"When archiving a workspace, it takes a while to disappear from the workspace list, make it instant and optimistic\". Follow-up's Archive waited for Paseo's whole archive, and Paseo's own Archive (hidden in Paseo on the click) waited for Follow-up's worker to see it. An archive in flight hides the whole workspace from Home's model inputs (withoutArchiving), and never reads as a removed item inside it.",
    check(w, now) {
      const pending = { [`${w.id}/${ARCHIVED}`]: { at: now } };
      if (!archivingIds(pending).has(w.id)) return "an archive entry doesn't name its workspace";
      if (withPendingRemovals(w, pending, now) !== w) return "an archive entry changed the workspace's own items";
      const other = { id: `${w.id}-other` };
      const lists = { rows: [{ workspaceId: w.id }, { workspaceId: other.id }, { workspaceId: null }], tracked: [w, other], paseo: [{ id: w.id }, other] };
      const out = withoutArchiving(lists, archivingIds(pending));
      if (out.rows.some(r => r.workspaceId === w.id) || out.tracked.some(x => x.id === w.id) || out.paseo.some(x => x.id === w.id)) return "a workspace being archived still feeds Home";
      if (out.rows.length !== 2 || out.tracked.length !== 1 || out.paseo.length !== 1) return "an archive hid another workspace's rows";
      if (withoutArchiving(lists, new Set()) !== lists) return "no archive must keep the lists object";
      return null;
    },
  },
  {
    id: "every-remove-is-instant",
    why: "2026-12-02, the developer: \"when removing custom panels, it takes a couple seconds instead of being instant\". A card's Remove and the Needs-you x waited for the request and the next push. Every surface reads the client's removals in flight (withPendingRemovals): whatever is removed is gone from the overlaid workspace at once, and nothing else changes. Amended the same day: Undo, and Home's \"Nobody's on it\" rows, waited the same way; an Undo puts the item back where it stood at once, from a copy that no longer has it.",
    check(w, now) {
      if (withPendingRemovals(w, {}, now) !== w) return "an empty overlay must keep the workspace object";
      // One card and one question, with no Needs-you pass, so the check stays linear (a-check-costs-linear-in-its-workspace);
      // every other item kind is compared with server/dismiss.ts in tests/instant-remove.test.ts.
      const c = w.shownCards?.[0];
      if (c) {
        const out = withPendingRemovals(w, { [`${w.id}/${cardRemoval(c.id)}`]: { at: now } }, now);
        if (out.shownCards?.some(x => x.id === c.id)) return `card ${c.id} still shows after its Remove`;
        if ((out.shownCards?.length ?? 0) !== (w.shownCards?.length ?? 0) - 1) return `removing card ${c.id} changed other cards`;
        const back = withPendingRemovals(out, { [`${w.id}/${cardRemoval(c.id)}`]: { at: now, restore: { card: c, index: 0 } } }, now);
        if (back.shownCards?.map(x => x.id).join() !== w.shownCards?.map(x => x.id).join()) return `card ${c.id} isn't back in its place after its Undo`;
      }
      const q = w.questions.find(isOpen);
      if (q) {
        const out = withPendingRemovals(w, { [`${w.id}/question:${q.id}`]: { at: now } }, now);
        const after = out.questions.find(x => x.id === q.id);
        if (!after?.closed || !(after.closed as { dismissed?: boolean }).dismissed) return `${q.id} still open after its x`;
        if (out.questions.filter(isOpen).length !== w.questions.filter(isOpen).length - 1) return `dismissing ${q.id} changed other questions`;
        const back = withPendingRemovals(out, { [`${w.id}/question:${q.id}`]: { at: now, restore: {} } }, now);
        if (back.questions.filter(isOpen).length !== w.questions.filter(isOpen).length) return `${q.id} isn't open again after its Undo`;
      }
      // "Nobody's on it" rows have no workspace: the same entries under ISSUES, on a two-row queue.
      const queue = { needs: [{ key: `${w.id}-a` }, { key: `${w.id}-b` }] };
      const gone = withPendingIssues(queue, { [`${ISSUES}/${w.id}-a`]: { at: now } });
      if (gone.needs.map(n => n.key).join() !== `${w.id}-b`) return "a removed Nobody's-on-it row still shows";
      if (withPendingIssues(gone, { [`${ISSUES}/${w.id}-a`]: { at: now, restore: { need: queue.needs[0], index: 0 } } }).needs.map(n => n.key).join() !== queue.needs.map(n => n.key).join()) return "a Nobody's-on-it row isn't back in its place after its Undo";
      return null;
    },
  },
  {
    id: "a-pr-never-merges-into-a-merged-branch",
    why: "2026-12-17 (#916/#918, invariant 1014): #918's base was #916's branch; #916 merged, the branch stayed, and Merge merged #918 into it, so its code never reached main. A base that is a merged PR's branch is never a landing branch, and Merge names it first: \"Base #… merged: retarget to …\".",
    check(w) {
      for (const p of w.prs) {
        const s = p.snapshot;
        if (s?.state !== "OPEN" || !s.complete || realPrError(p.error)) continue;
        // Every open PR as if its base were a merged PR's branch, and the ones that really are.
        // Only the fields Merge's blockers read: spreading the PR would read its parent again per check (a-check-costs-linear-in-its-workspace).
        const dead = { key: p.key, repo: p.repo, number: p.number, snapshot: s.baseMerged ? s : { ...s, baseMerged: { number: p.number + 1, into: "main" } } } as Pr;
        if (landingBranch(dead.snapshot) !== null) return `${refOf(p.repo, p.number)}: a merged PR's branch reads as a landing branch`;
        if (mergeBlockers(dead)[0] !== baseMergedLine(dead.snapshot!.baseMerged!, p.repo)) return `${refOf(p.repo, p.number)}: Merge doesn't say its base merged first`;
      }
      return null;
    },
  },
  {
    id: "checks-say-what-they-are-doing",
    why: "2026-11-27: the panel's agent line read \"Waiting on CI for #9602\", an upstream fork PR whose required checks never start. checksPending (a required check missing or running) is the merge gate; display read it as running. One helper (checksState) says what the checks are doing, and a required check that hasn't reported, with nothing running, is never \"running\".",
    check(w, now) {
      const open = w.prs.filter(p => p.snapshot?.state === "OPEN" && p.snapshot.complete && !realPrError(p.error));
      for (const p of open) {
        if (checksState(p.snapshot!) !== "not-started") continue;
        if (/running|checking/i.test(prPresentation(p).label) || /running|checking/i.test(compactPrStatus(p).label)) return `${refOf(p.repo, p.number)}: its required checks never started, but its row says they are running`;
      }
      if (open.some(p => checksState(p.snapshot!) === "not-started") && !open.some(p => checksState(p.snapshot!) === "running") && /running/i.test(liveLine(w, now).text)) return "no check runs, but the live line says checks are running";
      return null;
    },
  },
  {
    id: "finished-items-are-history",
    why: "Closed unanswered questions were treated as undelivered answers, exhausting the live budget and hiding every recent-history glance. A terminal record stays in history even when a task still references it.",
    check(w) {
      const live = boundHistory(w, 0);
      if (live.questions.some(q => q.closed)) return "a closed question is still live";
      if (live.batches.some(finishedBatch)) return "a finished batch is still live";
      if (live.prActions.some(finishedPrAction)) return "a finished PR action is still live";
      return null;
    },
  },
  {
    id: "an-ask-from-a-live-agent-reaches-the-developer",
    why: "2026-11-25: an archived, Done workspace's agent was unarchived and given new scope in chat; its needs_you kind=decision calls reached nobody and answered ok. A workspace Follow-up reads as archived refuses every write tool with why and what to call (askRefusal); one it follows accepts them. reopenViolations checks the other half: a workspace Paseo shows live is never read as archived, nor its main agent's row gone.",
    check(w) {
      const refused = askRefusal(w);
      if (w.archived && !refused) return `${w.id} is archived but a write tool would record an ask there and answer ok`;
      if (!w.archived && refused) return `${w.id} is followed but write tools refuse it as archived`;
      return null;
    },
  },
  {
    id: "a-person-part-is-a-person-item",
    why: "2026-11-23 (batch-churn renders): the agent answered that one review thread needed the reviewer's call, then the review changed and the update asked the agent to fix every thread again, with nothing in Needs you about the person's part. A part the agent's latest answer says only a person can move (Batch.waitingOn) is a person item while its PR is open.",
    check(w, now) {
      const keys = new Set(w.batches.flatMap(b => b.tasks.map(t => t.key)));
      const items = new Set(liveNeedItems(w, now).filter(i => i.kind === "person").map(i => i.taskKey));
      for (const key of keys) {
        if (!personPart(w, key) || items.has(key)) continue;
        const target = w.batches.flatMap(b => b.tasks).find(t => t.key === key)?.target;
        const pr = w.prs.find(p => p.key === target);
        if (pr?.snapshot?.state && pr.snapshot.state !== "OPEN") continue;
        return `${key}: the agent said part of it waits on a person, but Needs you has no person item for it`;
      }
      return null;
    },
  },
  {
    id: "a-person-part-leaves-with-its-task",
    why: "2026-12-04 (2.7.0-beta.2): a main agent acknowledged two conflict repairs with waitingOn set. Hours after the conflicts were fixed and both PRs were mergeable, Needs you still showed \"Part of #N waits on a person\" for each: the part only checked that the PR was open. Once its task's condition is gone (whatever tasksFor no longer yields) the part leaves; while GitHub's answer is unknown it stays.",
    check(w, now) {
      for (const i of liveNeedItems(w, now)) {
        if (i.kind !== "person" || !i.part) continue;
        const t = w.batches.flatMap(b => b.tasks).find(t => t.key === i.taskKey);
        if (t && taskGone(w, t)) return `${i.taskKey}: GitHub no longer shows the task, but Needs you still says part of it waits on a person`;
      }
      return null;
    },
  },
  {
    id: "another-plugin-s-ask-is-one-needs-you-row",
    why: "2026-12-05, the attention-inbox proposal: five plugins flagged what needs a person five ways (a pill on every composer, a chat card, a list row, a red dot, a toast). Each live item another plugin sends about a tracked workspace is exactly one Needs-you item there, an expired one none, and its button only ever calls the plugin that sent it.",
    check(w, now) {
      const live = liveNeedItems(w, now);
      const items = live.filter(i => i.kind === "alert");
      // one-request-one-item: an item a blocked task's card carries is shown as that card.
      const onCards = live.flatMap(i => i.kind === "question" && i.alerts ? i.alerts.map(alertNeedKey) : []);
      for (const a of w.alerts ?? []) {
        const key = alertNeedKey(a);
        const shown = items.filter(i => i.key === key).length + onCards.filter(k => k === key).length;
        const dismissed = isDismissedNeed(w, key, `${key}|${a.title}|${a.severity}`);
        if (a.action && a.action.plugin !== a.source) return `${key}: its button calls ${a.action.plugin}, not the plugin that sent it`;
        if (!w.enable_tracking || w.archived) continue;
        if (!alertLive(a, now) && shown) return `${key}: expired at ${a.expiresAt} but still in Needs you`;
        if (alertLive(a, now) && !dismissed && shown !== 1) return `${key}: live, shown ${shown} times in Needs you`;
      }
      return null;
    },
  },
  {
    id: "one-request-one-item",
    why: "2026-12-20, the developer: \"the agent requested me the same stuff multiple times\". Connecting an outside service took three steps, and at the sign-in step the connecting plugin's own row sat in Needs you beside the blocked task's Done card for the same sign-in: one request, two items and two counts. Another plugin's item about an agent's blocked ask is that card, and a blocked task has at most one open card.",
    check(w, now) {
      const live = liveNeedItems(w, now);
      for (const i of live) {
        if (i.kind !== "alert" || !i.agentId) continue;
        const a = (w.alerts ?? []).find(x => alertNeedKey(x) === i.key);
        const card = a ? alertCard(a, w.questions ?? [], w.obligations) : null;
        if (card && live.some(x => x.kind === "question" && x.questionId === card.id)) return `${i.key}: shown beside ${card.id}, the card of the same ask`;
      }
      const open = new Map<string, string>();
      for (const q of w.questions ?? []) {
        if (q.via !== "task" || !q.taskId || !isOpen(q)) continue;
        if (open.has(q.taskId)) return `task ${q.taskId}: two open cards (${open.get(q.taskId)}, ${q.id})`;
        open.set(q.taskId, q.id);
      }
      return null;
    },
  },
  {
    id: "a-pr-summary-says-the-worst",
    why: "2026-11-22: a 126-PR workspace with four PRs failing checks read \"#1001+125 ✓\" on Home (the chip took the first open PR's state) and \"Checks are running\" in the panel header (running outranked failing). A line or chip that sums up a workspace's PRs says the worst of its open PRs, and the chip counts failing PRs as the live line does.",
    check(w, now) {
      const open = w.prs.filter(p => p.snapshot?.state === "OPEN");
      const failing = open.filter(p => p.snapshot!.failedChecks?.length);
      // Only a workspace with a problem can read wrong, so only then is the chip built (it orders the stack:
      // a-check-costs-linear-in-its-workspace).
      const problem = open.length > 1 && open.some(p => !p.snapshot!.complete || p.snapshot!.failedChecks?.length || p.snapshot!.threads?.length);
      const chip = problem ? prChip(w) : null;
      if (chip?.checks?.tone === "success") return `the PR chip reads ${chip.checks.text} while an open PR has failing checks, threads or an unknown status`;
      // The chip and the live line count the same thing: PRs with failed checks, not checks.
      if (chip && failing.length && chip.checks?.text !== `✗ ${failing.length}`) return `the PR chip reads ${chip.checks?.text ?? "nothing"} while ${failing.length} PR(s) fail checks`;
      if (failing.length && liveLine(w, now).text === "Checks are running") return `the live line says checks are running while ${failing.length} PR(s) fail checks`;
      return null;
    },
  },
  {
    id: "a-linked-item-uses-every-known-local-title",
    why: "Artifact receipt titles must reach the spec and linked views; explicit names stay chosen. Cross-workspace and linked-store coverage lives in tests/local-titles.test.ts.",
    check(w) {
      if (!w.spec?.url || w.spec.title) return null;
      return w.artifacts.some(a => a.url === w.spec!.url && a.title) ? "spec has no title despite a locally titled artifact" : null;
    },
  },
  {
    id: "a-draft-is-not-an-answer",
    why: "Invariant 292. 2026-12-06: on a question card in the chat the developer pressed Put in chat on option A; the card at once read \"In your message box · not sent yet\" with A ticked as their answer, and it stayed so after they deleted the text from the composer. Put in chat and Copy fill the composer or the clipboard and record nothing: the question stays open until a message the developer sends carries its pick (chatPick), and every pick Follow-up words parses back.",
    check(w) {
      const drafts = (w.questions ?? []).filter(q => q.answer?.by === "developer" && (q.answer.delivery.state === "copied" || q.answer.delivery.state === "in-chat"));
      if (drafts.length) return `${drafts.map(q => q.id).join(", ")} stored a draft as the developer's answer`;
      for (const q of (w.questions ?? []).filter(isOpen)) {
        const pick = q.options[0]?.letter ?? "The developer's own words";
        if (!q.outside && chatPick(q, answerMessage(q, pick))?.choice !== pick) return `${q.id}'s answer, sent from the message box, doesn't parse back to ${pick}`;
      }
      return null;
    },
  },
  {
    id: "a-waiting-task-names-its-blocker",
    why: "A waiting task read \"Re-check Dec 9\" while another agent was running the work it waited on. Its line is derived from what it stores (shared/task-status.ts waitingOn): the agent recorded on it, named only while it runs (workingAgentId stays after an agent finishes, and a finished agent isn't a blocker), then its PRs and stage or its re-check date; never a field the agent fills in.",
    check(w, now) {
      const agents = w.taskAgents ?? {};
      for (const o of followUpObligations(w)) {
        if (o.status !== "waiting") continue;
        const s = taskStatus(o, w, agents, now);
        const id = waitedAgent(o, w.mainAgentId);
        const running = !!id && agents[id]?.state === "working";
        if (["queued", "sent", "ready"].includes(s.tone)) continue;
        if (running && !s.text.startsWith("Waiting on ")) return `waiting task ${o.id} reads "${s.text}" without the running agent it waits on`;
        if (!running && s.text.startsWith("Waiting on ")) return `waiting task ${o.id} names an agent that isn't running: "${s.text}"`;
      }
      return null;
    },
  },
  {
    id: "a-task-only-says-working-when-its-agent-is",
    why: "2026-11-12: tasks read \"Agent working\" for days because the label mirrored the stored status=working, not any agent's live state; the panel's live line kept a spinner on a task whose agent had closed. Every surface that derives \"working\" from a task (the task row and sheet, the live line, the summary's Agent handling, Home's Agent working group) reads the recorded agent's live state (Workspace.taskAgents, shared/task-status.ts); with no agent recorded it says In progress; a recorded agent the directory doesn't know (not read yet, or Paseo doesn't list it) reads \"Agent unavailable\": words only, no live state, no link, never In progress. A known agent's word and link follow PRESENCE, shared with the chat's created cards. Only a working agent spins; idle, closed (Paseo ended the session: the idle unload or a plugin reload; it keeps its Open chat link, the developer's tap being the only load) and archived (words only) never claim working.",
    check(w, now) {
      const agents = w.taskAgents ?? {};
      const running = (id: string | undefined) => !!id && agents[id]?.state === "working";
      // The task row and sheet, with the stored live states and with none.
      for (const o of followUpObligations(w)) for (const known of [agents, {}] as TaskAgents[]) {
        const s = taskStatus(o, w, known, now);
        // working-means-something-is-moving widens "its agent" to the agent the row names: the deepest one at work.
        if ((claimsWorking(s.text) || s.tone === "working") && !(known === agents && (running(o.workingAgentId) || (w.taskMovers !== false && !!s.agentId && running(s.agentId))))) return `task row "${s.text}" with no live working agent`;
        if (o.status !== "working" || !o.workingAgentId) continue;
        const live = known[o.workingAgentId];
        const b = w.taskMovers !== false ? taskBacking(o, w, known, now) : null;
        const moved = !!b && (!!b.leaf || b.movers.length > 0 || (!!b.stopped?.agentId && !!known[b.stopped.agentId]));
        // An agent the directory doesn't know is words only: no live state, no link, and never "In progress".
        if (!live && !moved && (s.tone !== "unknown" || s.agentId || s.text === "In progress")) return `task row "${s.text}" (${s.tone}) for an agent the directory doesn't know`;
        // A known agent's link follows PRESENCE, the table the chat cards read too.
        const named = s.agentId ? known[s.agentId] : !moved ? live : undefined;
        if (named && (!!s.agentId !== PRESENCE[named.state].opens || (s.link ?? null) !== PRESENCE[named.state].link)) return `task row "${s.text}" links unlike PRESENCE.${named.state}`;
      }
      // Anything else that spins or says handling needs a running agent or Follow-up's own batch in flight.
      const working = followUpObligations(w).find(o => o.status === "working" && !running(o.workingAgentId));
      const live = liveLine(w, now);
      if (working && live.icon === "spinner" && live.text.startsWith(working.title)) return `live line spins on "${working.title}" with no live working agent`;
      if (summary(w, now).status === "handling" && !w.runtimeBusy && !commandRunning(w.questions) && !inFlight(w) && !liveWorkingTask(w)) return `"${summary(w, now).label}: ${summary(w, now).reason}" with no live working agent`;
      if (trackedGroup(w, now) === "running" && !w.runtimeBusy && !commandRunning(w.questions)) return "Home's running group with no live working agent";
      return null;
    },
  },
  {
    id: "working-means-something-is-moving",
    why: "2026-12-16: 19 of 54 task chains were dead (the coordinator idle, its builder idle or closed, no PR moving) while their rows read working or named an idle agent with no age; nobody noticed for 25 min to 2.4 h. A working task's row now says what moves it (shared/task-movers.ts): the deepest agent at work below its owner or linked to it, else a PR's checks, the merge queue, an open question, a Guard pause, a check-back or an outside wait, else \"Stopped <age> · <agent> idle\". Never working without a live mover.",
    check(w, now) {
      if (w.taskMovers === false) return null;
      const agents = w.taskAgents ?? {};
      for (const o of followUpObligations(w)) {
        if (o.status !== "working") continue;
        const s = taskStatus(o, w, agents, now);
        const b = taskBacking(o, w, agents, now);
        if (b.leaf && s.agentId !== b.leaf) return `task ${o.id} has ${b.leaf} at work but its row names ${s.agentId ?? "nobody"}: "${s.text}"`;
        if (!b.leaf && b.movers.length && s.text !== b.movers[0]!.text) return `task ${o.id} is moved by "${b.movers[0]!.text}" but reads "${s.text}"`;
        if (!b.leaf && !b.movers.length && b.stopped?.agentId && agents[b.stopped.agentId] && !s.text.startsWith("Stopped")) return `nothing moves task ${o.id} but it reads "${s.text}"`;
        if (s.text.startsWith("Stopped") && (b.leaf || b.movers.length)) return `task ${o.id} reads "${s.text}" while "${b.movers[0]?.text}" moves it`;
      }
      return null;
    },
  },
  {
    id: "waiting-is-working-only-while-the-wait-is-alive",
    why: "2026-12-16: an agent's background job ended during a Session Guard pause, the turn that would have answered it was cancelled, and Paseo still counted the job, so the agent read working for hours and the dead-chain list missed it. Invariant 416 holds only while the wait is alive: an agent whose job ended unheard (jobEnded, server/task-movers.ts) reads idle and no task row calls it working.",
    check(w, now) {
      const agents = w.taskAgents ?? {};
      for (const [id, a] of Object.entries(agents)) if (a.jobEnded && a.state === "working") return `agent ${id} reads working after its job ended unheard`;
      for (const o of followUpObligations(w)) {
        if (!movable(o)) continue;
        const s = taskStatus(o, w, agents, now);
        if (s.agentId && agents[s.agentId]?.jobEnded && (s.tone === "working" || claimsWorking(s.text))) return `task ${o.id} reads "${s.text}" on a job that ended unheard`;
      }
      return null;
    },
  },
  {
    id: "parked-names-its-wake",
    why: "2026-12-16: 18 asks sat as waiting or working with nothing that would ever move them (11 on the developer, 7 on upstream work nobody watched), a merge trigger on a task with no PRs read \"Check-back set\" for days, and a question answered \"later\" never came back. A trigger counts as moving a task only while it can still fire, and a waiting task that names no wake (a time, its PRs, waitsFor, a question) says so on its row instead of reading as parked.",
    check(w, now) {
      if (w.taskMovers === false || w.parkedWakes === false) return null;
      const agents = w.taskAgents ?? {};
      for (const o of followUpObligations(w)) {
        if (!movable(o)) continue;
        const b = taskBacking(o, w, agents, now);
        if (b.movers.some(m => m.kind === "time") && !triggerWaits(o, w, now)) return `task ${o.id} counts a trigger that can no longer fire as moving it`;
        if (o.status !== "waiting" || o.movedTo) continue;
        const s = taskStatus(o, w, agents, now);
        if (!namedWake(o, w, now) && !b.leaf && !b.movers.length && !s.text.startsWith(NOTHING_NAMED) && !o.trigger?.notSent && !["Queued", "Sent", "Ready to send"].includes(s.text)) return `waiting task ${o.id} names no wake but reads "${s.text}"`;
        if (s.text.startsWith(NOTHING_NAMED) && (namedWake(o, w, now) || b.movers.length)) return `waiting task ${o.id} reads "${s.text}" while something wakes it`;
      }
      return null;
    },
  },
  {
    id: "a-queue-claim-is-a-fact",
    why: "2026-12-16: two tasks said their PR was \"with the captain\" when no agent had registered or watched it. A row says a PR is with an agent only when that agent registered the PR and runs (shared/task-movers.ts); otherwise the PR is no mover and the row says what is true.",
    check(w, now) {
      const agents = w.taskAgents ?? {};
      for (const o of followUpObligations(w)) {
        if (!movable(o)) continue;
        for (const m of taskBacking(o, w, agents, now).movers) {
          if (m.kind !== "pr" || !/ \u00b7 with /.test(m.text)) continue;
          const p = w.prs.find(p => o.afterPrs.includes(p.key) && p.registeredAgentId === m.agentId);
          if (!p || agents[m.agentId!]?.state !== "working") return `task ${o.id} says "${m.text}" without a running agent that registered it`;
        }
      }
      return null;
    },
  },
  {
    id: "poll-backoff-never-hides-a-moving-pr",
    why: "2026-11-11 cpu-load §5: PR polling backs off for settled repositories. A PR that can still change without bumping what the last read saw (merge queue, merge when ready, unknown mergeability, an error) is read every tick, one with running checks every 30 s, and a backed-off PR is never older than the completion gate allows (shared/poll.ts).",
    check(w, now) {
      if (POLL_IDLE_MS + TICK_MS >= OBSERVATION_FRESH_MS) return `idle poll ${POLL_IDLE_MS} ms + tick ${TICK_MS} ms reaches the ${OBSERVATION_FRESH_MS} ms freshness gate`;
      if (RUNNING_POLL_MS > POLL_IDLE_MS) return `running checks read every ${RUNNING_POLL_MS} ms, slower than settled PRs`;
      // The readers back off on realPrError (server/gitlab.ts realError): the pause's line is no failed read here either.
      const backedOff = w.prs.find(p => movingReason(p.snapshot, realPrError(p.error)) && cadence(p.snapshot, realPrError(p.error), null, now) === "idle");
      return backedOff ? `${backedOff.key} (${movingReason(backedOff.snapshot, realPrError(backedOff.error))}) would back off` : null;
    },
  },
  {
    id: "finished-is-one-function",
    why: "2026-12-21, finished workspaces leave: rows sat in Needs you as Ready to finish for weeks with every PR merged, waiting on a click that woke the agent. A workspace finished() calls finished never asks to finish; Home marks it ready to archive and every surface reads that one function.",
    check(w, now) {
      if (!finished(w).finished) return null;
      return needsYou(w, now).some(i => i.kind === "finish") ? "finished, yet Needs you still shows Ready to finish" : null;
    },
  },
  {
    id: "no-duplicate-open-question",
    why: "Needs-you never shows two cards for the same open question: every path that creates a question links to a matching open one instead (shared/questions.ts findOpenMatch).",
    check(w) {
      const dupes = duplicateOpenQuestions(w.questions ?? []);
      return dupes.length ? dupes.map(d => `${d.duplicate.id} repeats ${d.of.id}`).join(", ") : null;
    },
  },
  {
    id: "the-send-line-matches-the-send-decision",
    why: "2026-11-12: the panel said \"4 repairs queued · sending now\" while the worker wouldn't send (a PR it couldn't read, a refused dispatch it swallowed): the line and the auto-send were two copies of one rule. A queued batch's line is the worker's own decision (shared/send-decision.ts), so it only says sending when the next refresh sends.",
    check(w, now) {
      const v = batchView(w, now);
      if (v?.phase !== "queued" || v.kind !== "repairs") return null;
      const d = sendDecision(w, now, { batch: v.batch });
      if (!v.line.endsWith(d.reason)) return `line "${v.line}" but the decision is "${d.reason}"`;
      if (v.waitingOn !== d.waitingOn) return `line waits on ${v.waitingOn}, the decision on ${d.waitingOn}`;
      if (/going out now|waits a minute so new changes/.test(v.line) && d.waitingOn !== null) return `"${v.line}" while the send waits on ${d.waitingOn}`;
      return null;
    },
  },
  {
    id: "a-merged-parent-restacks-at-once",
    why: "2026-12-14 live: a 5-PR stack's restack sat queued 18 minutes, the main agent idle, because Auto-send's hourly pace was used up; the stack couldn't merge until it went. A restack counts toward the pace and the turns at once but neither holds it (invariant 463).",
    check(w, now) {
      const b = w.batches.find(b => b.state === "pending" && !recoveryBatch(b));
      if (!b || !paceExempt(b)) return null;
      const d = sendDecision(w, now, { batch: b });
      return d.reason === PACED_REASON || d.reason === LIMIT_REASON ? `a restack waits: ${d.reason}` : null;
    },
  },
  {
    id: "a-held-send-says-since-when",
    why: "2026-12-14 live: the same restack's hold showed nowhere on its PR row or the sidebar, and the developer had to ask. A message queued to go out on its own that is past its settle minute and still waits says since when, on Home's row, the PR row and the sidebar (invariant 463).",
    check(w, now) {
      const s = sendingOf(w, now);
      if (!s || s.state !== "queued") return null;
      const b = w.batches.find(b => b.id === s.batchId);
      if (!b) return null;
      const late = now >= Date.parse(b.createdAt) + SETTLE_MS;
      if (late && !sendDecision(w, now, { batch: b }).send && (!s.since || !s.line.includes("waiting since"))) return `held past its settle minute but the line is "${s.line}"`;
      if (!late && s.since) return "says waiting while it still settles";
      return null;
    },
  },
  {
    id: "message-rows-say-it-once",
    why: "2026-11-12 (Q49 mock review): every row in the next message repeated \"sends at 14:32\" or \"sends after the agent's current turn\", and the header said it a third time. The Tasks strip carries when and why, straight from the send decision; a row in the message, repair or Auto task, says only Queued or Sent.",
    check(w, now) {
      const strip = messageStrip(w, now);
      if (strip?.phase === "queued" && sendDecision(w, now).waitingOn !== "you" && strip.reason !== sendDecision(w, now).reason) return `strip says "${strip.reason}" but the decision is "${sendDecision(w, now).reason}"`;
      for (const r of repairRows(w).open) if ((r.state === "queued" && r.text !== "Queued") || (r.state === "sent" && r.text !== "Sent")) return `${r.task.key} row says "${r.text}"`;
      for (const o of w.obligations ?? []) {
        const d = obligationDelivery(w, o), s = taskStatus(o, w, w.taskAgents ?? {}, now);
        if (d && o.status !== "working" && !["done", "waived", "blocked"].includes(o.status) && s.text !== (d === "sent" ? "Sent" : "Queued")) return `task ${o.id} in the message says "${s.text}"`;
      }
      return null;
    },
  },
  {
    id: "a-capped-task-never-holds-the-queue",
    why: "2026-11-12 (Q49/Q50): a turn that ended without acknowledge_batch blocked the whole batch and asked for Retry, so every other task waited behind one stubborn condition; a second rule blocked a PR's next message after three acknowledged ones. Such a turn settles its batch (never blocked), and only a condition that went out NO_PROGRESS_CAP times unchanged (acknowledged or not) is held, as its own task, while the rest of the queue keeps moving.",
    check(w) {
      const blocked = w.batches.find(b => b.state === "blocked" && b.unacknowledged);
      if (blocked) return `${blocked.id} is blocked for a missing acknowledgment`;
      // One cap: only an agent's own blocked acknowledgment blocks a message, never a count of earlier messages.
      const unsent = w.batches.find(b => b.state === "blocked" && !b.sentAt && !recoveryBatch(b));
      if (unsent) return `${unsent.id} is blocked before it went out`;
      const pending = w.batches.find(b => b.state === "pending");
      for (const h of w.heldTasks ?? []) {
        if (h.held === "capped" && !isCapped(w, h.task)) return `${h.task.key} is held as capped below ${NO_PROGRESS_CAP} sends`;
        if (h.held === "manual" && !(w.manualTasks ?? []).includes(h.task.key)) return `${h.task.key} is held as manual without the developer's choice`;
        if (h.held === "person" && !personHeld(w, h.task)) return `${h.task.key} is held for a person without the agent's human-only outcome`;
        if (pending?.tasks.some(t => conditionId(t) === conditionId(h.task))) return `${h.task.key} is held and in the next message`;
      }
      return null;
    },
  },
  {
    id: "a-batch-item-leaves-once-nothing-applies",
    why: "2026-11-18 (2.2.0): a repair batch the agent acknowledged blocked stayed in Needs you as \"The tasks didn't finish\" two hours after its only PR merged; a stuck batch never re-checked what it asked for, while a queued one did. A stuck batch settles once nothing it asked for still applies (every PR merged or closed, or each condition gone).",
    check(w) {
      if (!w.enable_tracking || w.archived) return null;
      const ended = (key: string) => { const p = w.prs.find(p => p.key === key); return !!p && !realPrError(p.error) && !!p.snapshot?.complete && (p.snapshot.state === "MERGED" || p.snapshot.state === "CLOSED"); };
      const moot = w.batches.find(b => stuckRepair(b) && b.tasks.every(t => t.kind !== "obligation" && ended(t.target)));
      return moot ? `${moot.id} is ${moot.state} though every PR it was about has merged or closed` : null;
    },
  },
  {
    id: "a-human-only-outcome-is-a-human-item",
    why: "2026-11-18 (2.2.0): the agent reported \"nothing for an agent to fix; needs the reviewer to re-review or dismiss\" and Needs you showed it as an agent failure (\"The tasks didn't finish\", Open main agent). Only a person can move it, so it is the developer's PR item, never a stuck batch.",
    check(w, now) {
      const stuck = w.batches.find(b => b.humanOnly && b.state !== "completed");
      if (stuck) return `${stuck.id} is human-only but ${stuck.state}`;
      const retry = liveNeedItems(w, now).find(i => i.kind === "retry" && w.batches.find(b => b.id === i.batchId)?.humanOnly);
      return retry ? `${retry.key} shows a human-only outcome as an agent failure` : null;
    },
  },
  {
    id: "a-changed-review-updates-never-cancels",
    why: "2026-11-23: a review that kept getting new comments made a new message every few minutes, and the one already sent was cancelled seconds later as \"No longer needed: GitHub no longer shows what it asked for\" although the review was still there, overwriting the agent's answer. The agent's \"already on it\" showed as \"The repairs didn't finish\", Retry sent the same items again, and a blocked answer held the queue. A changed item is an update, an answer keeps its outcome, and only one answer about the same items stands.",
    check(w, now) {
      const keys = (i: number) => new Set(w.batches.slice(i + 1).flatMap(b => b.tasks.map(t => t.key)));
      for (const [i, b] of w.batches.entries()) {
        if (recoveryBatch(b) || !b.sentAt) continue;
        if (b.state === "cancelled" && b.result.startsWith("No longer needed") && b.tasks.some(t => keys(i).has(t.key))) return `${b.id} says "No longer needed" though a later message carries the same task`;
        if (b.movedOn && b.state !== "blocked" && b.state !== "cancelled") return `${b.id} moved on but is ${b.state}`;
      }
      const conditions = (b: Workspace["batches"][number]) => b.tasks.map(conditionId).sort().join("|");
      const standing = w.batches.filter(b => !recoveryBatch(b) && b.state === "blocked" && !b.movedOn && !!b.sentAt);
      const twice = standing.find((b, i) => standing.slice(i + 1).some(x => conditions(x) === conditions(b)));
      if (twice) return `${twice.id} and a later answer about the same items both stand`;
      const failing = liveNeedItems(w, now).find(i => i.kind === "retry" && (() => { const b = w.batches.find(b => b.id === i.batchId); return !!b?.movedOn || !!b?.inProgress; })());
      return failing ? `${failing.key} shows a batch that moved on or is in progress as a failure` : null;
    },
  },
  {
    id: "no-sends-when-idle-claim", why: "2026-11-10 wks_22222222: \"sends when the agent is idle\" while the agent was idle and nothing would send",
    check: (w, now) => lines(w, now).find(l => /sends when the agent is idle/i.test(l)) ?? null,
  },
  {
    id: "waiting-on-agent-means-busy", why: "a queued batch may only blame the agent's turn while the agent is in one",
    check: (w, now) => { const v = batchView(w, now); return v?.phase === "queued" && v.waitingOn === "agent" && !mainWait(w) ? v.line : null; },
  },
  {
    id: "a-repair-goes-to-a-free-main-agent",
    why: "2026-11-18 (Q96 = A): a repair sat pending over two hours with Auto-send on and the main agent idle, because a subagent it started ran one task after another and every non-main agent's work held repairs; the card said nothing true. A repair waits only for the main agent itself (its turn, its own background job with Wait for background jobs on, a permission prompt, Session Guard, compaction), says what it waits for, and offers Send now while it does.",
    check(w, now) {
      const v = batchView(w, now);
      if (v?.phase !== "queued" || v.kind !== "repairs") return null;
      const d = sendDecision(w, now, { batch: v.batch });
      if (d.waitingOn === "agent" && !mainWait(w)) return `"${d.reason}" while the main agent is free`;
      // Send now is taken while the main agent is busy; only something else (an open message, unread PRs) refuses it.
      if (d.waitingOn === "agent" && !d.canSendNow && sendDecision({ ...w, mainBusy: null, runtimeBusy: false, backgroundBusy: false, runtimeReason: null }, now, { batch: v.batch }).canSendNow)
        return `waits on the main agent with no Send now: "${d.reason}"`;
      if (!d.send && !d.reason.trim()) return "waits without saying why";
      return null;
    },
  },
  {
    id: "on-it-means-sent", why: "2026-11-10 wks_22222222: \"Main agent is on it\" while the agent was idle and nothing had been sent",
    check: (w, now) => { const card = agentCard(w, now); return card && /is on it$/.test(card.title) && !w.batches.some(b => ["sending", "sent"].includes(b.state)) ? card.title : null; },
  },
  {
    id: "sending-never-waits-on-you", why: "2026-11-10 wks_22222222: Home said \"Follow-up is fixing\" while it only waited on its own check; Q51 (2026-11-13): Sending holds only a message out with the agent or going out on its own, and a send that waits on you lives in Needs you only",
    check: (w, now) => {
      if (trackedGroup(w, now) !== "sending") return null;
      if (ownerLine(w)) return null;
      const v = batchView(w, now);
      return v && (v.phase === "sent" || v.phase === "queued" && v.kind === "repairs" && v.waitingOn !== "you" && w.enable_auto_sends) ? null : `sending with ${v ? `${v.kind}/${v.phase}/${v.waitingOn}` : "no batch"}`;
    },
  },
  {
    id: "a-repair-with-the-prs-agent-reads-as-handled",
    why: "Invariant 1225, review of its PR: with a repair queued for or out with the PR's own agent, the live line named the task, the stack bar and the headline showed the PR red as if nobody had it, and Home filed the workspace under Waiting. Every surface reads it as it reads a repair with the main agent (shared/owner-line.ts).",
    check(w, now) {
      const own = ownerLine(w);
      if (!own || w.archived || !w.enable_tracking) return null;
      for (const p of w.prs) {
        if (ownerRepairFor(w, p.key) && shownTone(p, w, now) === "danger") return `${p.key} is red while ${own.to} has its repair`;
      }
      if (w.hold || summary(w, now).status === "done") return null;
      const group = trackedGroup(w, now), live = liveLine(w, now).text;
      if (!liveNeedItems(w, now).length && group !== "sending") return `"${own.line}" shown in ${group}`;
      const said = [own.line, batchView(w, now)?.line].includes(live) || own.phase === "queued" && live === w.runtimeReason;
      return said || w.questions.some(q => questionState(q) === "stopped") ? null : `"${own.line}" but the live line says "${live}"`;
    },
  },
  {
    id: "one-agent-per-pr",
    why: "Invariant 1225, review of its PR: a PR's own agent got a new conflict while the main agent had the failed check it left open, so two agents worked on one branch. A PR's repairs are with one agent at a time.",
    check(w) {
      const main = w.batches.filter(b => ["pending", "sending", "sent", "uncertain"].includes(b.state)).flatMap(b => b.tasks).find(t => isRepair(t) && !!ownerRepairFor(w, t.target));
      return main ? `${main.key} is in the main agent's message while ${ownerName(ownerRepairFor(w, main.target)!)} has a repair of that PR` : null;
    },
  },
  {
    id: "an-answered-done-check-is-never-a-failed-delivery",
    why: "The agent's answer to the Done check, whatever its outcome, is Done not declared with its reason, never a stuck batch with Retry (invariant 367).",
    check(w) {
      return w.batches.some(b => completionCheck(b) && agentAnswered({ acknowledgmentError: null, ...b }) && !b.movedOn) ? "An answered Done check reads as a failed delivery" : null;
    },
  },
  {
    id: "a-settled-done-check-is-not-queued-again",
    why: "A check that settled without a declaration waits for the developer to ask again or the completion condition to change.",
    check(w) {
      const settled = w.batches.find(b => b.id === w.doneCheckResult?.batchId);
      if (!settled) return null;
      const checked = new Set(settled.tasks.map(conditionId));
      return w.batches.some(b => b.state === "pending" && completionCheck(b) && b.tasks.some(t => checked.has(conditionId(t))))
        ? "A completed Done check still has a matching check queued" : null;
    },
  },
  {
    id: "done-check-waits-on-you", why: "the Done check never auto-sends, so it must show as yours to send, never as Sending",
    check: (w, now) => {
      const check = w.batches.find(b => b.state === "pending" && completionCheck(b));
      if (!check || w.completion) return null;
      if (!liveNeedItems(w, now).some(i => i.kind === "finish" && i.batchId === check.id)) return "the Done check is not in Needs you";
      return trackedGroup(w, now) === "needs" ? null : `Done check shown in ${trackedGroup(w, now)}`;
    },
  },
  {
    id: "waits-on-you-means-needs-you", why: "2026-11-10 critique: repairs queued for an idle agent said they waited on you while Home filed them under Waiting on others with no Send",
    check: (w, now) => {
      const v = batchView(w, now);
      if (!v || v.phase !== "queued" || v.waitingOn !== "you" || w.hold || w.goneAgent || w.dormant || summary(w, now).status === "done") return null;
      if (!liveNeedItems(w, now).some(i => (i.kind === "send" || i.kind === "finish") && i.batchId === v.batch.id)) return `"${v.line}" has no Send in Needs you`;
      return trackedGroup(w, now) === "needs" ? null : `"${v.line}" shown in ${trackedGroup(w, now)}`;
    },
  },
  {
    id: "done-is-done-everywhere", why: "a Done workspace reads as Done on every surface and asks nothing more",
    check: (w, now) => {
      if (summary(w, now).status !== "done") return null;
      if (trackedGroup(w, now) !== "quiet") return `Done but grouped ${trackedGroup(w, now)}`;
      if (liveLine(w, now).icon !== "done") return `Done but the live line says "${liveLine(w, now).text}"`;
      if (agentCard(w, now)) return "Done but an agent card is showing";
      return liveNeedItems(w, now).some(i => i.kind === "finish") ? "Done but still asking to finish" : null;
    },
  },
  {
    id: "working-means-work", why: "the live line may say an agent is working only when it has a turn or Follow-up's batch",
    check: (w, now) => {
      const live = liveLine(w, now);
      if (live.icon !== "spinner" || !/working/i.test(live.text)) return null;
      return inFlight(w) || w.runtimeBusy || liveWorkingTask(w) ? null : live.text;
    },
  },
  {
    id: "agent-merges-asks-nothing",
    why: "2026-11-11 wks_11111111: a PR the agent merges itself (register_pr agentMerges) is its own work in flight, so Needs you never asks the developer to review or merge it.",
    check(w, now) {
      const mine = new Set(w.prs.filter(agentMerges).map(p => p.key));
      const asked = liveNeedItems(w, now).filter(i => (i.kind === "merge" || i.kind === "reviewers") && mine.has(i.prKey));
      return asked.length ? asked.map(i => i.title).join(", ") : null;
    },
  },
  {
    id: "a-merge-the-agent-made-never-flags-the-developer",
    why: "2026-11-12 live sidebar: an agent that merged its own PR (register_pr agentMerges) flagged the developer with \"PR closed · #37 merged\". Its merge is its own work, reported in its own turn.",
    check(w, now) {
      const at = new Date(now).toISOString();
      const flagged = w.prs.filter(agentMerges).filter(p => { const ev = prEndEvent(p); return ev?.merged && reduce(newEntry("agent"), ev, at).needs; });
      return flagged.length ? flagged.map(p => `${refOf(p.repo, p.number)} merged by its agent flags the developer`).join(", ") : null;
    },
  },
  {
    id: "agent-text-has-one-home",
    why: "2026-12-02: Follow-up's 22 agent tools were 20.4 KB of every agent request, update_obligation alone 4.5 KB, beside a system-prompt block that repeated the same rules. A rule that matters only once a field is set (a task's trigger, a stakeholder reply) is said in the reply of the call that sets it, never in the session text.",
    check(w) {
      const o = w.obligations.find(o => o.trigger || o.communication);
      if (!o) return null;
      const notes = fieldNotes(o);
      if (notes.length !== Number(!!o.trigger) + Number(!!o.communication)) return `task ${o.id}'s reply would not say its field rules`;
      const text = workspaceText({ workflow: undefined, native: true, clientEntry: "x", bridge: "y" });
      return notes.some(n => text.includes(n)) ? "a field's rules are in the session text too" : null;
    },
  },
  {
    id: "a-pr-you-cant-merge-never-asks-you",
    why: "2026-12-02: Needs you showed \"#N is ready to merge\" with a Merge button for PRs on a registry repository only its maintainers can merge. A PR whose repository gives the developer less than WRITE waits on its maintainers: no merge or reviewers ask, and its merge flags nobody.",
    check(w, now) {
      const theirs = w.prs.filter(p => whoMerges(p) === "maintainers");
      if (!theirs.length) return null;
      const keys = new Set(theirs.map(p => p.key));
      const asked = liveNeedItems(w, now).filter(i => (i.kind === "merge" || i.kind === "reviewers") && keys.has(i.prKey)).map(i => i.title);
      const at = new Date(now).toISOString();
      const flagged = theirs.filter(p => { const ev = prEndEvent(p); return ev?.merged && reduce(newEntry("agent"), ev, at).needs; }).map(p => `${refOf(p.repo, p.number)} merged by its maintainers flags the developer`);
      return [...asked, ...flagged].join(", ") || null;
    },
  },
  {
    id: "pr-label-matches-state",
    why: "2026-11-12 live sidebar: rows read \"PR closed · #37 merged\". A merged PR reads Merged; only a PR closed without merging reads PR closed.",
    check(w, now) {
      const at = new Date(now).toISOString();
      for (const p of w.prs) {
        const ev = prEndEvent(p);
        const h = ev && flagHeadline({ needs: reduce(newEntry("agent"), { ...ev, quiet: false }, at).needs, snooze: null, brief: null }, now);
        const want = p.snapshot?.state === "MERGED" ? "pr_merged" : "pr_closed";
        if (h && h.key !== want) return `${refOf(p.repo, p.number)} is ${p.snapshot!.state} but reads ${h.label}`;
      }
      return null;
    },
  },
  {
    id: "in-flight-reads-waiting",
    why: "2026-11-11 wks_11111111: work the main agent tracks (a working or waiting task) reads as waiting on that work, never Quiet or \"declare Done\".",
    check(w, now) {
      if (!followUpObligations(w).some(o => o.status === "working" || o.status === "waiting") || ["done", "needs-you"].includes(summary(w, now).status)) return null;
      // A Done check queued before a task reopened is cancelled on the engine's next refresh (server/tasks.ts only
      // queues it once every task is done), so it isn't a reading of in-flight work.
      if (batchView(w, now)?.kind === "finish") return null;
      const group = trackedGroup(w, now);
      const live = liveLine(w, now).text;
      return group === "quiet" ? `reads Quiet: ${live}` : /declare Done/.test(live) ? live : null;
    },
  },
  {
    id: "snooze-can-wake",
    why: "A workspace Later always wakes: it stores an ISO time or next-event, never a raw word like \"1h\" (shared/inbox.ts resolveUntil).",
    check(w) {
      const u = w.snooze?.until;
      return u && u !== "next-event" && !Number.isFinite(Date.parse(u)) ? `snooze until "${u}" never wakes` : null;
    },
  },
  {
    id: "answer-card-round-trip",
    why: "The answer the agent receives parses back, on the chat card, to what was picked: the whole note and free answer, not their first line, and a title with parentheses doesn't swallow the choice (shared/questions.ts answerTitle, parseAnswerMessage).",
    check(w) {
      for (const q of w.questions) {
        if (!q.answer) continue;
        const card = parseAnswerMessage(answerMessage(q, q.answer.choice, q.answer.words));
        if (!card) return `${q.id}'s answer doesn't parse as an answer card`;
        const other = isOther(q.answer.choice), option = q.options.some(o => o.letter === q.answer!.choice);
        // A free answer has no option to split on, so the card's two halves together are the answer.
        const shown = other ? card.words ?? "" : option ? card.choice : [card.choice, card.label].filter(Boolean).join(" — ");
        const want = other ? (q.answer.words ?? "").trim() : q.answer.choice;
        if (shown !== want) return `${q.id}'s card shows "${shown}", not "${want}"`;
        if (!other && option && (card.words ?? "") !== (q.answer.words ?? "").trim()) return `${q.id}'s card drops part of the note`;
      }
      return null;
    },
  },
  {
    id: "a-message-is-saved-before-sent-and-arrives-once",
    why: "2026-11-16: a Q answer Paseo didn't confirm sat \"unconfirmed\" with nothing retrying it, and a card answer that timed out but arrived was sent again (Paseo doesn't refuse a resend by messageId). An answer on its way is a queue item: it keeps its messageId (the chat check looks for it), says when it retries, and a Failed or Not sent one says why (server/message-queue.ts).",
    check(w) {
      for (const q of w.questions) {
        const d = q.answer?.delivery;
        if (!d || !["queued", "sending", "retrying", "failed", "cancelled"].includes(d.state)) continue;
        if (!d.messageId) return `${q.id}'s answer is ${d.state} without a messageId, so its chat can't be checked`;
        if ((d.state === "failed" || d.state === "cancelled") && !d.reason) return `${q.id}'s answer is ${d.state} without saying why`;
        if (d.state === "retrying" && !d.nextAt) return `${q.id}'s answer is retrying without saying when`;
      }
      return null;
    },
  },
  {
    id: "a-queued-message-never-stops-short",
    why: "2026-11-17: an answer whose send timed out sat through four arrival checks that couldn't tell (the agent wasn't loaded, so only its transcript was read, and only a find counted), then ended Failed with no next try; the agent never got it. An answer on its way is delivered, has a next try, or is Failed only because its agent's conversation is gone (server/message-queue.ts, queueItemStop).",
    check(w) {
      for (const q of w.questions) {
        const d = q.answer?.delivery;
        if (!d) continue;
        if (d.state === "failed" && d.reason !== GONE_REASON) return `${q.id}'s answer is Failed though its agent can still take messages: "${d.reason ?? "no reason"}"`;
        if (d.state === "queued" && d.reason && !d.nextAt) return `${q.id}'s answer waits ("${d.reason}") with no next try`;
      }
      return null;
    },
  },
  {
    id: "a-pick-note-reaches-the-agent",
    why: "Task 32deeb27, the developer's ask: \"A, but make sure to…\". A note on a lettered pick reaches the agent's message and the record, on a question here and on a brief card (pickNoteViolations).",
    check(w) {
      for (const q of w.questions) {
        const a = q.answer;
        if (!a?.words?.trim() || isOther(a.choice) || !q.options.some(o => o.letter === a.choice)) continue;
        if (parseAnswerMessage(answerMessage(q, a.choice, a.words))?.words !== a.words.trim()) return `${q.id}'s note on ${a.choice} doesn't reach the agent`;
      }
      return null;
    },
  },
  {
    id: "a-checks-action-names-its-own-pr",
    why: "2026-12-17, the developer: an action card asking them to renew a login (a task with no PR) showed \"Rerun failed checks\", because the card fell back to its workspace's only failing PR. A card's checks actions speak only for the PR the card names; a card naming none gets them only when it states no ask of its own (cardChecksPr). Asked for open PRs only.",
    check(w) {
      // The PRs somebody can still act on: every kind times every PR a big workspace ever had was the check's largest cost.
      const open = w.prs.filter(p => p.snapshot?.state !== "MERGED" && p.snapshot?.state !== "CLOSED");
      for (const kind of BRIEF_KINDS) {
        const own = cardChecksPr({ kind, factsPr: null, moves: [], links: [] }, w.prs);
        if (own && kind !== "unknown") return `a ${kind} card naming no PR offers checks actions for ${own.key}`;
        for (const named of open) {
          const got = cardChecksPr({ kind, factsPr: null, moves: [], links: [{ pr: named.key }] }, w.prs);
          if (got && got.key !== named.key) return `a ${kind} card about ${named.key} offers checks actions for ${got.key}`;
        }
      }
      return null;
    },
  },
  {
    id: "a-done-brief-is-never-an-ask",
    why: "2026-11-12, the developer's phone on 2.0.1-beta.3: the panel read \"Needs you 1\" with one item, \"Nothing needed\", the agent's turn-end needs_you kind=done on a row flagged by a merged PR. A done brief is never drawn or counted as an ask, and the flag's headline reads its real reason (doneBriefViolations).",
    check(w, now) {
      const items = liveNeedItems(w, now);
      for (const reason of REASONS) for (const source of ["agent", "extracted", "followup"] as const) {
        const row = { agentId: w.mainAgentId ?? "main", needs: { reasons: [{ reason, at: new Date(now).toISOString(), detail: `${reason} detail`, dedupeKey: reason }], since: new Date(now).toISOString() }, snooze: null,
          brief: { kind: "done" as const, source, state: "open" as const, ask: "Nothing needed", questionIds: [] } };
        const v = doneBriefViolations(row, items, now)[0];
        if (v) return `${reason}/${source}: ${v.detail}`;
      }
      return null;
    },
  },
  {
    id: "a-done-card-is-never-answered",
    why: "2026-12-04, the side-panel prototype's small workspace: a turn ended with needs_you kind=done, the developer sent the next task, and the chat redrew the done card as a full card reading \"You replied · Answered\". A message leaves a done brief as it was (briefStep), and the card draws a done brief as the one muted Nothing needed line in every state (quietDone), including versions stored before.",
    check(_w, now) {
      const at = new Date(now).toISOString();
      const open = briefStep(null, { type: "create", id: "brief:done", turnId: "t1", content: pickBrief({ agent: { ask: "Nothing needed: the link is fixed.", kind: "done" } }), flagged: false, seq: 1 }, at).brief;
      if (!open) return "a done needs_you made no brief";
      const after = briefStep(open, { type: "message", text: "Next task" }, at);
      if (after.appends.length || after.brief?.state !== "open" || after.brief.outcome) return `a message turned a done brief into ${after.brief?.state} "${after.brief?.outcome}"`;
      for (const state of ["answered", "superseded", "signed"] as const) if (!quietDone({ ...open, state, outcome: "You replied" } as Brief)) return `a ${state} done brief draws as a closed card`;
      return null;
    },
  },
  {
    id: "a-card-stays-until-its-last-item-is-settled",
    why: "2026-12-22, the developer dismissed the first of two items on a chat's Needs you card and the whole card collapsed to \"Removed · <its text>\": the second, still open, was gone. The chat drew the block only while the agent's own ask was open. A card holds its items until each is settled: what its ask recorded as it closed (Brief.beside) covers everything open then, nothing that comes later joins it, and a settled item is a line, never an open item too.",
    check(w, now) {
      const card = { at: new Date(0).toISOString(), questionIds: [] };
      const open = liveNeedItems(w, now);
      const keys = cardItemKeys(w, w.mainAgentId, card, now);
      const lost = needsYou(w, now).flatMap(i => i.kind === "group" ? i.members : [i]).slice(0, 25).find(i => !cardHolds(keys, i.key));
      if (lost) return `${lost.key} is open but not on the card its agent's ask left`;
      if (cardHolds(keys, "question:Q0")) return "a card holds an item it never had";
      const lines = settledQuestions(w, w.mainAgentId, { ...card, keys }).map(q => `question:${q.id}`).find(k => open.some(i => i.key === k));
      return lines ? `${lines} is drawn as settled while it is open` : null;
    },
  },
  {
    id: "an-answered-question-leaves-the-card",
    why: "2026-12-21, the developer: a Needs-you card with two questions (\"0 of 2 picked\"); after sending an answer to question 1 only, question 1 stayed in the card and the header still read \"0 of 2 picked\". Each pick is answered as its own stored question, so the brief stays open while one is open, and the open card drew every decision and counted only its drafts. What an open card asks is stillAsked(): a decision with a recorded answer leaves it at once, by any path.",
    check(_w, now) {
      const at = new Date(now).toISOString();
      const opts = [{ label: "First way" }, { label: "Second way" }];
      const call = { ask: "Two calls on the rollout", kind: "decision" as const, decisions: [{ question: "Which store?", options: opts }, { question: "When?", options: opts }, { question: "Who reviews?", options: opts }] };
      const ids = ["Q1", "Q2", "Q3"];
      const open = briefStep(null, { type: "create", id: "brief:m", turnId: "t1", content: pickBrief({ agent: call }), flagged: true, seq: 1, questionIds: ids }, at).brief;
      if (!open) return "a needs_you with three decisions made no brief";
      const q = (id: string, answered: boolean) => ({ id, question: id, options: [{ letter: "A", label: "First way" }, { letter: "B", label: "Second way" }], answer: answered ? { choice: "A", words: null, at } : null, closed: null });
      for (let answered = 1; answered < ids.length; answered++) {
        const shown = shownBrief(open, { brief: open }, ids.map((id, i) => q(id, i < answered)) as never).brief;
        if (shown.state !== "open") return `${answered} of ${ids.length} answered closed the card (${shown.state})`;
        const left = stillAsked(shown);
        if (left.decisions.some(d => d.chosen)) return `an answered question is still drawn on the open card (${answered} of ${ids.length} answered)`;
        if (left.decisions.length !== ids.length - answered) return `the open card asks ${left.decisions.length}, not the ${ids.length - answered} left`;
        if (selectsFirst(left) !== (ids.length - answered > 1)) return "a card with one question left still reads as a multi-question card";
        if (pickedCount(left, { Q1: "A" }) !== 0 || sendBar(left, { Q1: "A" }).ready) return "a pick on an answered question still counts or sends";
      }
      return null;
    },
  },
  {
    id: "a-card-never-says-answered-while-its-question-is-open",
    why: "Invariant 280. 2026-12-06: an agent's end-of-turn card pointed at an open stored question; the developer then wrote the agent about something else, and the chat card collapsed to \"Answered · You replied\" while the question stayed open in Needs you (its answer null on the server). A message never settles any card by itself (Action, Review, decision, question): it settles only on Done (or a pick on the card), its Reply, or record_answer; its Needs-you row stays on every surface until then (cardHoldsRow), and a card stored as \"You replied\" reads open on every surface while a question it links is open (shownBrief, shouldReopen, the repair).",
    check(_w, now) {
      const at = new Date(now).toISOString();
      const call = { ask: "Pick the archive bucket", kind: "decision" as const, decisions: [{ question: "Which bucket?", options: [{ label: "Cold" }, { label: "Shared" }] }] };
      const open = briefStep(null, { type: "create", id: "brief:q", turnId: "t1", content: pickBrief({ agent: call }), flagged: true, seq: 1, questionIds: ["Q9"] }, at).brief;
      if (!open) return "a needs_you with a decision made no brief";
      for (const text of ["Unrelated: bump the banner copy", "Let's talk about it later", ""]) {
        const after = briefStep(open, { type: "message", text }, at).brief;
        if (after?.state !== "open") return `"${text}" turned a card with open Q9 into ${after?.state} "${after?.outcome}"`;
      }
      const action = briefStep(null, { type: "create", id: "brief:a", turnId: "t2", content: pickBrief({ agent: { ask: "Rotate the staging key", kind: "action" } }), flagged: true, seq: 2 }, at).brief;
      const after = action && briefStep(action, { type: "message", text: "Unrelated: bump the banner copy" }, at).brief;
      if (after?.state !== "open") return `a message turned an Action card into ${after?.state} "${after?.outcome}"`;
      // The row goes with the card: a developer message keeps an open Action card's Needs-you flag (cardHoldsRow).
      const flagged = { ...newEntry("agent"), brief: after, needs: { reasons: [{ reason: "finished" as const, at, detail: "Exports stream now", dedupeKey: "finished" }], since: at } };
      if (!reduce(flagged as never, { type: "message", from: "tom" }, at).needs) return "a developer message cleared the Needs-you row of an open Action card";
      const q = { id: "Q9", question: "Which bucket?", options: [{ letter: "A", label: "Cold" }, { letter: "B", label: "Shared" }], answer: null, closed: null };
      const stored: Brief = { ...open, state: "answered", outcome: "You replied", outcomeAt: at };
      const shown = shownBrief(stored, { brief: stored }, [q as never]).brief;
      if (shown.state !== "open") return `a stored "You replied" card shows ${shown.state} while Q9 is open`;
      if (!shouldReopen(stored, new Set(["Q9"]))) return "the repair leaves a \"You replied\" card closed while Q9 is open";
      return null;
    },
  },
  {
    id: "pr-linked-asks-expire",
    why: "An agent's Action to merge a PR still read Needs you after the PR merged; then one asked after the merge was dropped at once. A Review or Action whose linked PRs are all known merged or closed, one of them after the ask by GitHub's time, stops asking; an unread or open one keeps it (askExpired).",
    check(w) {
      const pr = w.prs[0];
      if (!pr) return null;
      const ended = endedPrs([w]);
      const ask = { state: "open" as const, source: "agent" as const, kind: "action" as const, questionIds: [],
        links: [{ label: "PR", url: null, path: null, pr: pr.key }], at: "1970-01-02T00:00:00.000Z" };
      const known = w.enable_tracking && !w.archived && !realPrError(pr.error) && !!pr.snapshot?.complete && (pr.snapshot.state === "MERGED" || pr.snapshot.state === "CLOSED")
        && Date.parse(pr.snapshot.closedAt ?? "") > Date.parse(ask.at);
      if (askExpired(ask, ended) !== known) return `${refOf(pr.repo, pr.number)}: its linked ask ${known ? "still asks after it ended" : "expired while it may be open"}`;
      if (askExpired({ ...ask, askedAt: "9999-01-01T00:00:00.000Z" }, ended)) return `${refOf(pr.repo, pr.number)}: an ask made after it ended expired`;
      if (askExpired({ ...ask, kind: "decision" }, ended)) return "a decision expired with its PR";
      return null;
    },
  },
  {
    id: "an-ask-outranks-a-pr-flag",
    why: "2026-11-29 polish audit (P1-1): Billing retries had an open Q1, but its Home and sidebar row read \"Merged\", the pill \"Merged 34m\", and the popover led with Sign off over the question. A flag that only reports news (a merged or closed PR, a finish) never headlines over an ask: an open question, a decision, an answer not sent, or the agent's own asking brief (askOutranksFlagViolations).",
    check(w, now) {
      const items = liveNeedItems(w, now);
      const at = new Date(now).toISOString();
      for (const reason of ["pr_merged", "pr_closed", "finished"] as const) {
        const row = { agentId: w.mainAgentId ?? "main", needs: { reasons: [{ reason, at, detail: reason === "finished" ? "Finished" : "#1 merged", dedupeKey: reason }], since: at }, snooze: null, brief: null };
        const v = askOutranksFlagViolations(row, items, now)[0];
        if (v) return `${reason}: ${v.detail}`;
      }
      return null;
    },
  },
  {
    id: "say-it-once",
    why: "2026-11-12: Home's row read \"Merged · #240 merged\" beside a \"#240 merged\" PR chip, and a two-decision card was titled with its first question, which then repeated as item 1. A flag's headline line never repeats its word, its pill label or the PR chip (a merged or closed PR's flag names the PR by title), and a brief over several open questions keeps the agent's own ask (foldedAsk).",
    check(w, now) {
      const at = new Date(now).toISOString();
      for (const pr of w.prs) {
        const event = prEndEvent({ ...pr, agentMerges: false });
        if (!event) continue;
        const row = { agentId: "main", needs: reduce(newEntry("main"), event, at).needs, snooze: null, brief: null } as unknown as InboxRow;
        const h = flagHeadline(row, now);
        const chip = prChip({ ...w, prs: [pr] });
        const said = [h && HEADLINE_WORD[h.key], h?.label, chip && [chip.label, chip.checks?.text].filter(Boolean).join(" ")];
        if (h && h.line !== HEADLINE_WORD[h.key] && said.includes(h.line)) return `${refOf(pr.repo, pr.number)}'s ${h.label} headline repeats "${h.line}"`;
      }
      // a-headline-says-only-what-is-new: not even part of it. Every headline Follow-up composes, against its own label
      // (the pill) and, as Home shows it, against the word and the PR chip. A question or decision's line is the
      // agent's own words, said once already, and isn't Follow-up's to reword; so is a PR's own title. The chip is read only for a line that
      // names a PR ("#N"), since only such a line can repeat it; building it re-orders the stacks
      // (a-check-costs-linear-in-its-workspace).
      let chip: ReturnType<typeof prChip> | undefined;
      const chipOf = () => chip === undefined ? chip = prChip(w) : chip;
      for (const i of liveNeedItems(w, now)) {
        if (i.kind === "question") continue;
        const h = workspaceHeadline([i]); if (!h || h.line === HEADLINE_WORD[h.key]) continue;
        // A merge or reviewers line that is the PR's own title is outside text too ("APP-7: Merge the two settings pages"
        // under "Merge #15"): the developer's words, not Follow-up's to reword.
        if ((i.kind === "merge" || i.kind === "reviewers") && h.line === i.detail) continue;
        const shown = h.line.includes("#") ? chipOf() : null;
        const home = sayNew(h.line, { chip: shown?.label });
        const chipText = shown && [shown.label, shown.checks?.text].filter(Boolean).join(" ");
        const why = repeatsRow(h.line, { word: HEADLINE_WORD[h.key], label: h.label }) ?? (home === HEADLINE_WORD[h.key] ? null : repeatsRow(home, { word: HEADLINE_WORD[h.key], chip: chipText }));
        if (why) return `${i.key}'s ${h.label} headline "${h.line}" ${why}`;
      }
      const open = w.questions.filter(q => !q.answer && !q.closed);
      if (open.length > 1 && foldedAsk("The agent's ask", open.map(q => q.id), w.questions) !== "The agent's ask") return `a brief over ${open.length} open questions is titled with one of them`;
      return null;
    },
  },
  {
    id: "an-open-question-renders-once-per-surface",
    why: "2026-11-12: the panel drew the agent's brief card and the Needs you list side by side, so one open question asked twice (the brief's decision and the Q row), with two answer paths. Each surface's Needs you block (shared/needs-block.ts) shows every open question once, inside the brief's card when the brief points at it.",
    check(w, now) {
      const items = liveNeedItems(w, now);
      const open = items.flatMap(i => i.kind === "question" ? [i.questionId] : []);
      return onceViolation(items, [null, { questionIds: open.slice(0, 1) }, { questionIds: open }, { questionIds: [...open].reverse() }, { questionIds: ["Q0"] }]);
    },
  },
  {
    id: "a-display-cut-ends-at-a-word",
    why: "2026-12-20, the developer: \"you had your \"needs you\" item title cut off btw\". A blocked task's Needs-you card carried the task's title cut at 120 characters, mid-word and with no \"…\" (\"… find the real cause, name i\"). A question keeps its task's title whole (up to QUESTION_TITLE_MAX) and the screen clamps it; a cap Follow-up needs cuts at a word with \"…\" (shared/clip-text.ts clipText).",
    check(w) {
      for (const q of w.questions ?? []) {
        if (!q.taskId || q.answer || q.closed) continue;
        const o = w.obligations.find(o => o.id === q.taskId);
        const whole = o ? o.title.trim() : "";
        if (!whole || q.title === whole || q.title.length >= whole.length) continue;
        const kept = q.title.endsWith("\u2026") ? q.title.slice(0, -1) : null;
        const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
        if (kept === null && lower(whole).startsWith(lower(q.title))) return `${q.id}'s title is its task's title cut without "…": "${q.title.slice(-30)}"`;
        if (kept !== null && lower(whole).startsWith(lower(kept)) && /\S/.test(whole.charAt(kept.length)) && /\S$/.test(kept)) return `${q.id}'s title is cut inside a word: "…${kept.slice(-30)}…"`;
      }
      return null;
    },
  },
  {
    id: "a-question-always-asks-the-developer-something",
    why: "2026-11-12 Q48: a task the agent marked blocked on a PR became an open question whose text was the task's evidence, with no options, in the developer's Needs you; they answered \"what's the question to me?\". A task asks only when blocked on the developer, with its own ask (shared/model.ts blockedOnDeveloper, server/questions.ts syncTaskQuestions).",
    check(w, now) {
      for (const q of w.questions ?? []) {
        if (q.answer || q.closed) continue;
        if (!q.question.trim()) return `${q.id} is open but asks nothing`;
        if (q.taskId && q.taskRevision !== null) {
          const o = w.obligations.find(o => o.id === q.taskId);
          if (!o || !blockedOnDeveloper(o)) return `${q.id} is open for a task that isn't blocked on the developer`;
          if (q.question !== o.ask!.trim()) return `${q.id} asks "${clipText(q.question, 60)}" instead of its task's question`;
        }
      }
      return null;
    },
  },
  {
    id: "a-task-ask-is-always-answerable",
    why: "2.7.0-beta.4, the developer: a task blocked with an ask (\"tap Done when it works\") showed in Needs you with only \"Answer in chat\": \"why is this a thing? no way to answer in the plugin?\". Its card was made only where agent tools and the tick ran syncTaskQuestions; a dormant workspace, start-up and Refine tasks never did, and attention drew a bare decision item. Every commit and load now makes the card (server/questions.ts settleTaskAsks, Store.normalize), and that item kind is gone.",
    check(w) {
      const questions = w.questions ?? [];
      for (const o of followUpObligations(w)) {
        if (!blockedOnDeveloper(o)) continue;
        if (o.coveredBy ? questions.some(q => q.id === o.coveredBy) : questions.some(q => q.taskId === o.id && q.taskRevision !== null)) continue;
        return `task ${o.title} asks the developer something with no card to answer it in Follow-up`;
      }
      return null;
    },
  },
  {
    id: "one-ask-one-item",
    why: "2026-11-22, the developer, on 2.4.0-beta.0: one ask showed twice in Needs you, the agent's Action brief and its blocked task's card, and the card framed an action (\"share the page and tell me when they've picked\") as \"Write the decision\". A task card is shaped by what it asks (taskNeed: an action gets Done), and a brief that restates or reports a task card points at it, so it folds into that one card (taskCardsFor, needsYouBlock).",
    check(w, now) {
      // A workspace whose Needs you is hidden (archived, tracking off) lists nothing on purpose: no block to check.
      if (!needsYouShown(w)) return null;
      const items = liveNeedItems(w, now);
      for (const q of w.questions ?? []) {
        if (q.via !== "task" || !isOpen(q)) continue;
        const o = w.obligations.find(o => o.id === q.taskId);
        if (!o?.ask) continue;
        const need = taskNeed(o.ask, o.need);
        if ((q.need ?? "decision") !== need) return `${q.id} is shaped as a ${q.need ?? "decision"} but its task asks for a${need === "action" ? "n action" : " decision"}`;
        if (need === "action" && !(q.options.length === 1 && q.options[0].label === TASK_DONE.label)) return `${q.id} asks for an action without its Done`;
        // A brief restating the card points at it and folds into it: one item.
        const brief = { kind: "action", ask: q.question };
        if (!taskCardsFor(brief, w.questions ?? [], null).includes(q)) return `a brief restating ${q.id} wouldn't point at it`;
        const block = needsYouBlock(items, { questionIds: [q.id], kind: "action" }, w.questions);
        if (block.cards.some(c => c.kind === "brief")) return `a brief pointing at ${q.id} still draws its own card`;
      }
      return null;
    },
  },
  {
    id: "one-needs-you-item-per-ask",
    why: "2026-12-16, the developer: \"Why are you mixing multiple \"Needs you\" into one? … make sure this doesn't happen not only here, but in other places as well\". A question card in the Needs you panel also showed a needs_you call's context about a different ask (add app scopes, sign in again) and the question's options again. A card shows only its own fields, a needs_you holds one ask (joinedAsks), and every other thing the developer must do is its own item (shared/one-ask.ts).",
    check(w, now) {
      const items = liveNeedItems(w, now);
      for (const q of (w.questions ?? []).filter(isOpen)) {
        const brief = { questionIds: [q.id], kind: "decision", source: "agent" };
        const block = needsYouBlock(items, brief, w.questions);
        if (block.cards.some(c => c.kind === "question" && "brief" in c)) return `${q.id}'s card carries the brief that points at it`;
        if (block.foldedInto) return `an agent's brief pointing at ${q.id} rides on ${block.foldedInto}`;
        if (carriesBriefWords({ kind: "question" }, { source: "followup" })) return "a question card would carry a brief's words";
        if (joinedAsks(`Answer ${q.id} in the panel; merge the release PR after`).length < 2) return "a joined ask reads as one ask";
      }
      return null;
    },
  },
  {
    id: "a-pointer-ask-is-its-question",
    why: "2026-12-07, the developer: a Needs-you card titled \"Waiting on your answer to Q30\", with a PR's chips and Open PR, sat apart from Q30 itself (\"why don't just bump the question?\"). An ask that only points at open questions is recorded as those questions (pointedQuestions), so the question shows once in the brief's place; a mixed ask keeps its card, and an id that isn't open never folds.",
    check(w, now) {
      // A workspace whose Needs you is hidden (archived, tracking off) lists nothing on purpose: no block to check.
      if (!needsYouShown(w)) return null;
      const items = liveNeedItems(w, now);
      for (const q of w.questions ?? []) {
        const pointer = { kind: "review", ask: `Waiting on your answer to ${q.id}` };
        const folded = pointedQuestions(pointer, w.questions ?? []).map(x => x.id);
        if (isOpen(q) !== folded.includes(q.id)) return isOpen(q) ? `an ask that only points at ${q.id} wouldn't fold into it` : `an ask pointing at ${q.id}, which isn't open, folds into it`;
        if (pointedQuestions({ kind: "review", ask: `Answer ${q.id}, then merge the release PR` }, w.questions ?? []).length) return `an ask that adds something to ${q.id} folds and hides it`;
        if (!isOpen(q)) continue;
        const block = needsYouBlock(items, { questionIds: folded, kind: "decision" }, w.questions);
        if (block.cards.some(c => c.kind === "brief")) return `a pointer at ${q.id} still draws its own card`;
      }
      return null;
    },
  },
  {
    id: "a-turn-s-questions-are-its-ask",
    why: "Issue #849, 2026-12-16: an agent answered the turn-end check by asking Q1 with ask_question and stopped without needs_you; the turn's brief fell back to \"No ask stated\", which links no question, so the chat collapsed to \"Finished · Waiting on your answer to Q1\" with no card. A turn's questions still open at its end are its ask (turnQuestions, Inbox.sources), linked as questions=[...] would be, so the question card draws in the brief's place.",
    check(w, now) {
      // A workspace whose Needs you is hidden (archived, tracking off) lists nothing on purpose: no block to check.
      if (!needsYouShown(w)) return null;
      const items = liveNeedItems(w, now);
      for (const q of w.questions ?? []) {
        if (!isOpen(q) || !q.askedBy) continue;
        const asked = turnQuestions(w.questions ?? [], q.askedBy, Date.parse(q.askedAt)).map(x => x.id);
        if (!asked.includes(q.id)) return `${q.id}, open and asked in its turn, isn't that turn's ask`;
        const block = needsYouBlock(items, { questionIds: asked, kind: "decision" }, w.questions);
        if (block.cards.some(c => c.kind === "brief")) return `a turn that asked ${q.id} draws a card apart from it`;
      }
      return null;
    },
  },
  {
    id: "one-decision-one-card",
    why: "2026-11-22, the developer: \"a lot of the time, 2 questions are created for the same thing\". An agent asked Q1 with options and marked its task blocked with ask \"Q1: may I …?\"; Follow-up made Q2 from the task, the same decision with no options (live: 33 of 96 task-made questions). A blocked task covered by a question (it names it, it was asked with task set, or it reads the same) makes no card and no decision item (shared/questions.ts findTaskCover, server/questions.ts syncTaskQuestions).",
    check(w, now) {
      const questions = w.questions ?? [];
      for (const o of w.obligations) {
        if (!blockedOnDeveloper(o)) continue;
        const own = questions.find(q => q.taskId === o.id && q.taskRevision !== null && isOpen(q));
        if (o.coveredBy) {
          if (!questions.some(q => q.id === o.coveredBy)) return `task ${o.title} is covered by ${o.coveredBy}, which isn't in this workspace`;
          if (own) return `${own.id} repeats ${o.coveredBy} for task ${o.title}`;
        }
        if (!own) continue;
        // Uncovered but asked: the same rule the sync uses (findTaskCover), so the check and the fix can't disagree.
        const twin = findTaskCover(o, questions, w.mainAgentId);
        if (twin && isOpen(twin)) return `${own.id} repeats ${twin.id} for task ${o.title}`;
      }
      return null;
    },
  },
  {
    id: "a-github-limit-never-blanks-a-known-pr",
    why: "2026-11-12 live 2.0.1-beta.1: merged PRs with a complete snapshot kept an error from beta.0's RATE_LIMIT failures, the panel let the error win and merged-is-final never re-read them, so they read Unknown for good. A complete snapshot always shows its own status (shared/presentation.ts), and a merged one never stores an error (shared/model.ts prSchema, server/github.ts finalMerged).",
    check(w) {
      for (const p of w.prs) {
        if (!p.snapshot?.complete) continue;
        if (prPresentation(p).label === "Status unavailable" || compactPrStatus(p).label === "Unknown") return `${p.key} has a complete snapshot but reads unknown`;
        if (p.snapshot.state === "MERGED" && p.error) return `${p.key} is merged and complete but stores "${p.error}"`;
      }
      return null;
    },
  },
  {
    id: "a-row-that-names-a-pr-opens-it-in-one-click",
    why: "2026-11-13: the Needs you row \"#43 is approved\" / [Merge #43] had no way to open #43; its one button opened Follow-up's merge flow and the PR's link sat at the bottom of the PR sheet. Every item about one PR carries the link its row draws",
    check(w, now) {
      for (const i of liveNeedItems(w, now)) {
        const key = i.kind === "merge" || i.kind === "reviewers" ? i.prKey
          : i.kind === "capped" ? w.heldTasks?.find(h => h.task.key === i.taskKey)?.task.target
          : i.kind === "check" ? (a => a?.prs.length === 1 ? a.prs[0] : undefined)(w.prActions.find(a => a.id === i.actionId)) : undefined;
        const pr = key ? w.prs.find(p => p.key === key) : undefined;
        if (pr && i.pr?.url !== prLink(pr).url) return `${i.key} is about ${refOf(pr.repo, pr.number)} but ${i.pr ? `links ${i.pr.url}` : "has no link to it"}`;
      }
      return null;
    },
  },
  {
    id: "a-click-on-merge-merges",
    why: "2026-11-13: Merge on a Needs you row opened the PR sheet and asked \"Merge this PR?\" with a second Merge #N. A Merge row's click merges what its label names, so the label must know that scope; a row whose scope can't be read falls back to the confirm",
    check(w, now) {
      for (const i of liveNeedItems(w, now)) {
        if (i.kind !== "merge") continue;
        const scope = mergeScope(w, i.prKey);
        if (!scope) return `${i.key}: its stack can't be read, so Merge asks again`;
        if (scope.prs.at(-1)?.key !== i.prKey) return `${i.key}: its Merge would not merge ${prRef(i.prKey)} last`;
      }
      return null;
    },
  },
  {
    id: "a-click-on-add-reviewers-asks",
    why: "2026-11-24: Add reviewers on a Needs you row (\"Add reviewers to #240: Ravi\") opened the PR sheet, where a second Add reviewers asked. The row's click now asks exactly the people its title names, so the title and the click read one list; a row that names nobody opens the picker",
    check(w, now) {
      for (const i of liveNeedItems(w, now)) {
        if (i.kind !== "reviewers") continue;
        const pr = w.prs.find(p => p.key === i.prKey);
        const asked = pr ? reviewersScope(pr)?.names ?? [] : [];
        if (asked.join("\n") !== i.suggested.join("\n")) return `${i.key}: names ${i.suggested.join(", ") || "nobody"} but its click asks ${asked.join(", ") || "nobody"}`;
      }
      return null;
    },
  },
  {
    id: "only-a-stop-holds",
    why: "2026-11-11 wks_1111111111111111: a /compact replaced by an agent's message read as \"You stopped the main agent\" and paused auto-sends until Resume. Of every cancel cause (shared/status.ts CANCEL_CAUSES) only the developer's Stop holds.",
    check(w) {
      const stop = w.interruption;
      return stop?.kind === "canceled" && automaticHold(w) && stop.cause && stop.cause !== "stop" ? `holds for a ${stop.cause} turn ${stop.turnId ?? "?"}` : null;
    },
  },
  {
    id: "due-by-fact",
    why: "2026-11-22, live: 104 open tasks, half unchanged for over 5 days; 35 had every PR merged and nobody ran the check, because a task without developer timing read \"Manual\" and never came due. A task's line says what moves it, and a due task says Due (or Stale).",
    check(w, now) {
      for (const o of w.obligations) {
        const label = taskSchedule(o, w, now).label;
        if (label === "Manual") return `task ${o.id} reads Manual`;
        const d = taskDue(o, w, now);
        if (d?.due && !o.trigger && !/^(Due \u00b7 |Due since |Stale \u00b7 )/.test(label)) return `task ${o.id} is due (${d.fact}) but reads "${label}"`;
      }
      return null;
    },
  },
  {
    id: "closed-prs-are-settled",
    why: "2026-11-29, the developer: \"also closed PR should be marked as settled\"; a closed PR is settled on every surface, never open, waiting or needing action. 2026-12-16 audit: a task with a merge or deploy trigger after a PR closed unmerged read \"After merge\" for good.",
    check(w, now) {
      for (const p of w.prs) if (p.snapshot?.complete && !realPrError(p.error) && p.snapshot.state === "CLOSED" && !finishedPr(p)) return `${p.key} is closed but not settled`;
      for (const o of w.obligations) {
        if (finishedTask(o) || !o.enable_follow_up || !o.trigger || !["merge", "deploy"].includes(o.trigger.event)) continue;
        const closed = o.afterPrs.some(k => { const p = w.prs.find(x => x.key === k); return !!p?.snapshot?.complete && !realPrError(p.error) && p.snapshot.state === "CLOSED"; });
        if (closed && !taskSchedule(o, w, now).ready) return `task ${o.id} waits "${taskSchedule(o, w, now).label}" on a closed PR`;
      }
      return null;
    },
  },
  {
    id: "tasks-are-the-agent-s",
    why: "2026-11-22 critique of the Tasks card: tasks are the agent's to-do list, yet the card mirrored Needs you (\"Q1 · waiting on your answer\"), sorted a due task last, and the header named a waiting task while the due one went unmentioned. A row points at Needs you without a question id, stale and due rows come first, and the live line names the task the agent owes.",
    check(w, now) {
      const rows = taskViewRows(w, w.taskAgents ?? {}, now);
      for (const r of rows) if (/^Q\d+ \u00b7 /.test(r.meta) || r.meta === "Manual") return `task ${r.o.id} reads "${r.meta}"`;
      const firstOther = rows.findIndex(r => r.kind !== "stale" && r.kind !== "due");
      if (firstOther >= 0 && rows.slice(firstOther).some(r => r.kind === "stale" || r.kind === "due")) return "a stale or due task sorts below one that isn't";
      const owed = rows.find(r => r.kind === "stale" || r.kind === "due");
      const live = liveLine(w, now);
      if (owed && followUpObligations(w).some(o => o.status === "waiting" && live.text === o.title)) return `the live line names a waiting task while ${owed.o.id} is ${owed.kind}`;
      return null;
    },
  },
  {
    id: "one-ask-reads-the-same-everywhere",
    why: "2026-12-03 (AGENTS.md invariant 249): one ask read differently by surface. The new view listed a decision brief and its own question as two rows and counted them twice; a running agent's Working row hid its workspace's approved PR; after Ask again the row read \"No ask stated\" while the Done check was out. Every surface reads one list (needsYouBlock), one row per workspace that asks, and one Done-check line (finishLine).",
    check(w, now) {
      const items = needsYou(w, now);
      // The view's Needs-you rows are the block's: a brief that points at an open question is that question's row.
      for (const q of items) {
        if (q.kind !== "question") continue;
        const brief = { questionIds: [q.questionId], kind: "decision" };
        const n = needsEntries(items, { permissions: 0, brief, questions: w.questions });
        if (n.length !== needsYouBlock(items, brief, w.questions).count) return `the view counts ${n.length} Needs-you rows where the block counts ${needsYouBlock(items, brief, w.questions).count}`;
        if (n.some(e => e.kind === "brief")) return `a brief pointing at ${q.questionId} is its own row beside it`;
        break;
      }
      // A running agent never hiding its workspace's ask is buildHome's (tests/needs-you-rows.test.ts): a Home build per
      // check would break a-check-costs-linear-in-its-workspace.
      // A Done check out with the agent has its line, so a finish never reads "No ask stated" meanwhile.
      const v = batchView(w, now);
      if (v?.kind === "finish" && v.phase === "sent" && !finishLine(w, now)) return "the Done check is out but has no line";
      return null;
    },
  },
  {
    id: "a-moved-workspace-keeps-its-follow-up-state",
    why: "2026-12-05 (AGENTS.md invariant 267, harness Move between two daemons): Transfer archived the source workspace, its timed task read \"Didn't go out · the workspace was archived\" and the destination started with nothing. A task moved with its workspace is finished here and says where it went: never a send, never Didn't go out, never a due task.",
    check(w, now) {
      for (const o of w.obligations) {
        if (!o.movedTo) continue;
        if (!finishedTask(o)) return `task ${o.id} moved to ${o.movedTo.host} but still reads as live here`;
        if (o.trigger?.notSent) return `task ${o.id} moved to ${o.movedTo.host} but reads Didn't go out`;
        if (taskStatus(o, w, w.taskAgents ?? {}, now).text !== `Moved to ${o.movedTo.host}`) return `task ${o.id}'s row doesn't say where it moved`;
      }
      return null;
    },
  },
  {
    id: "a-change-sends-only-what-changed",
    why: "2026-12-05 (AGENTS.md invariant 253, issue #503): one task changed in a busy workspace resent its whole list entry (its settled history, every merged PR's title) to every client on every change, megabytes on a slow phone link. A client that asks for patches gets the items that moved; applying the patch to the entry it holds must give exactly the new entry, or a feed would draw something other than what the worker holds.",
    check(whole) {
      // A bounded sample of the entry (a few items of every list), so the check costs the same for any workspace
      // (a-check-costs-linear-in-its-workspace); the diff works item by item, so a sample exercises the same paths.
      // Compared with sameJson, never a key-sorted stringify: 2026-12-06 that allocated ~190 MB in test:scale's
      // cold-start tick (140 workspaces) and moved CI's judged peak ~+5 MB (a-check-costs-linear-in-its-workspace).
      const w = Object.fromEntries(Object.entries(whole).map(([k, v]) => [k, Array.isArray(v) ? v.slice(0, CHANGE_SAMPLE) : v])) as Workspace;
      const changes: Workspace[] = [
        { ...w, title: `${w.title} (renamed)` },
        w.obligations.length ? { ...w, obligations: [{ ...w.obligations[0]!, title: `${w.obligations[0]!.title} again` }, ...w.obligations.slice(1)] } : w,
        w.prs.length > 1 ? { ...w, prs: [...w.prs.slice(1), w.prs[0]!] } : w,
        w.questions.length ? { ...w, questions: w.questions.slice(1) } : w,
      ];
      for (const next of changes) {
        const body = diffEntry(w, next);
        if (!body) { if (!sameJson(next, w)) return "a changed entry made no patch"; continue; }
        if (!sameJson(applyEntryPatch(w, body), next)) return "a patch applied to the entry it was made from isn't the new entry";
      }
      return diffEntry(w, JSON.parse(JSON.stringify(w)) as Workspace) ? "an unchanged entry made a patch" : null;
    },
  },
  {
    id: "a-question-reads-whole-in-either-layout",
    why: "2026-12-05 (AGENTS.md invariant 254): the new view's reader always split a question beside its answers, which looked wrong when the text was short. Short questions now stack and long ones get the newspaper (a full-width lead, the rest beside the answers); the cut must never drop, reorder or break the question's words, and a phone must always stack. 2026-12-05: on a phone the pinned answers covered a long question, so the answers pin only while they fit a small share of the screen (else only the Send row).",
    check(w) {
      // At most a few questions and widths, so the check costs the same for any workspace.
      for (const q of w.questions.slice(-5)) {
        const text = questionText(q.question, q.links ?? []).text.trim();
        if (!text) continue;
        const options = q.options.map(o => ({ label: o.label, consequence: o.consequence ?? null }));
        if (questionLayout({ width: 1200, phone: true, text, contextLines: 0, options }).kind !== "stacked") return `${q.id}: a phone got two columns`;
        // The narrow reader: whatever pins to the bottom leaves the question most of the screen.
        for (const [width, height] of [[360, 640], [390, 844]] as const) {
          const form = estFormHeight(width, options);
          if (height - pinnedHeight(footPin(form, height), form) < height * (1 - PIN_SHARE)) return `${q.id}: the pinned answers cover the question on a ${width}x${height} phone`;
        }
        for (const width of [720, 960, 1280]) {
          const l = questionLayout({ width, phone: false, text, contextLines: 2, options });
          if (l.kind !== "newspaper") continue;
          const whole = [l.lead, l.rest].filter(Boolean).join(" ");
          if (whole.replace(/\s+/g, " ") !== text.replace(/\s+/g, " ")) return `${q.id}: the lead and the rest don't make the question at ${width}px`;
          // From WIDE_MIN (invariant 301) there is no full-width lead: the whole question reads at the measure.
          if (!l.lead && width < WIDE_MIN) return `${q.id}: an empty lead at ${width}px`;
        }
      }
      return null;
    },
  },
  {
    id: "wide-screens-use-their-width",
    why: "2026-12-07 (AGENTS.md invariant 301): on a large monitor (a 2000x1050 window) the workspace view's reader was a 760 px box on the left, then a ~570 px empty band (~1100 px at 2560), and the question's context stayed folded behind More. Every render ran at 1440 or on a phone, so nobody saw it. Wide readers now give a question its columns (text at the measure, wider answers, the context beside from BESIDE_MIN), so running text keeps its measure and no band beside it is wider than a pane.",
    check(w) {
      // The reader's content width in a 2000 and a 2560 px window (Paseo's 320 px sidebar, the 380 px index, the padding).
      for (const q of w.questions.slice(-5)) {
        const text = questionText(q.question, q.links ?? []).text.trim();
        if (!text) continue;
        const options = q.options.map(o => ({ label: o.label, consequence: o.consequence ?? null }));
        for (const width of WIDE_READERS) {
          const cols = questionColumns(width, questionLayout({ width, phone: false, text, contextLines: 2, options }));
          if (cols.text > MEASURE_PX) return `${q.id}: its text runs ${cols.text}px wide in a ${width}px reader (measure ${MEASURE_PX})`;
          if (width - cols.used > PANE_PX) return `${q.id}: a ${width - cols.used}px empty band beside it in a ${width}px reader`;
        }
      }
      return null;
    },
  },
  {
    id: "a-question-number-stays-quiet",
    why: "2026-12-05 (AGENTS.md invariant 274): Needs you read \"Q232 · Make Needs you the one inbox?\" in bold, the reference number first. The developer: the number is nice for reference, not the most important thing. A question's title leads; its number follows in small muted text (QuestionTitle).",
    check(w, now) {
      for (const i of liveNeedItems(w, now)) if (i.kind === "question" && leadsWithQuestionNumber(i.title)) return `Needs you titles ${i.questionId} "${i.title}"`;
      for (const q of (w.questions ?? []).slice(0, 5)) {
        const [title, number] = questionFields(q as Parameters<typeof questionFields>[0]);
        if (leadsWithQuestionNumber(title!.text) || number!.text !== q.id) return `the Questions list's row for ${q.id} reads "${title!.text}"`;
      }
      return null;
    },
  },
  {
    id: "only-the-developers-pr-is-repaired",
    why: "Invariant 381. 2026-12-10, a developer's report: their review on a teammate's PR (a branch in the repository itself, not a fork) was picked up as fix work, and the agent pushed to the teammate's branch. Push rights are not ownership: someone else's PR is never repair work, never reads as the agent's to fix, and no queued message carries a repair about it.",
    check(w) {
      for (const p of w.prs) {
        if (!someoneElses(p.snapshot)) continue;
        if (needsRepair(p)) return `${p.key} is someone else's PR but reads as needing a repair`;
        const queued = w.batches.find(b => b.state === "pending" && b.tasks.some(t => t.target === p.key && ["conflict", "review", "checks", "restack"].includes(t.kind)));
        if (queued) return `a queued message (${queued.id}) carries a repair for someone else's PR ${p.key}`;
      }
      return null;
    },
  },
  {
    id: "own-comments-are-never-fix-work",
    why: "Invariant 382. A thread the developer started, or answered last, is never something for their agent to fix: their own review comments are theirs, and a reply hands a thread back to its reviewer.",
    check(w) {
      for (const p of w.prs) {
        const s = p.snapshot; if (!s) continue;
        const own = fixThreads(s).find(t => t.own || t.answered);
        if (own) return `${p.key}'s thread ${own.id} is the developer's${own.own ? "" : " answer"} but counts as fix work`;
      }
      return null;
    },
  },
  {
    id: "an-answered-change-request-waits-on-the-reviewer",
    why: "Invariant 383. 2026-12-10, a developer's report: their PR marked Changes requested by someone else read as something to update while they were waiting on that reviewer. Once the developer answered it (a push after the review, a re-request, replies on that reviewer's threads) and no thread is left to fix, nothing asks their agent to fix the review and the PR row doesn't say Changes requested.",
    check(w) {
      for (const p of w.prs) {
        const s = p.snapshot;
        if (!s?.complete || s.state !== "OPEN" || s.reviewDecision !== "CHANGES_REQUESTED" || !changeRequestAnswer(s) || fixThreads(s).length) continue;
        if (reviewAsksOf(s)) return `${p.key}'s answered change request still asks for a fix`;
        if (prPresentation(p).label === "Changes requested") return `${p.key}'s answered change request still reads "Changes requested"`;
      }
      return null;
    },
  },
];

export function violations(w: Workspace, now: number): { id: string; detail: string }[] {
  // One reading: every invariant asks needsYou and batchView of the same workspace and clock (shared/status.ts perSnapshot).
  return oneReading(() => checkAll(w, now));
}
/**
 * A check that takes no parameters reads neither the workspace nor the clock (it proves the code on a fixture), so its
 * answer is the same for every workspace and tick: it runs once per process and the answer is reused
 * (a-workspace-free-check-runs-once). 2026-12-18: #1017's fixture check ran per workspace on every worker tick and
 * sweep, and the same-runner idle check read the churn as +10 MB.
 */
const fixtureAnswers = new Map<Invariant, string | null>();
const run = (inv: Invariant, w: Workspace, now: number): string | null => {
  try { return inv.check(w, now); } catch (error) { return `check threw: ${error instanceof Error ? error.message : String(error)}`; }
};
function checkAll(w: Workspace, now: number): { id: string; detail: string }[] {
  const out: { id: string; detail: string }[] = [];
  for (const inv of INVARIANTS) {
    let detail: string | null;
    if (inv.check.length === 0) {
      if (!fixtureAnswers.has(inv)) fixtureAnswers.set(inv, run(inv, w, now));
      detail = fixtureAnswers.get(inv)!;
    } else detail = run(inv, w, now);
    if (detail) out.push({ id: inv.id, detail });
  }
  return out;
}

/**
 * `brief-pr-facts-referenced`: a card shows PR state only for a PR it references: one it links, or, linking none, the
 * PR its review or reviewers ask is about. Session Guard's limit fact on a paused card isn't PR state.
 */
export function briefFactsViolations(b: Pick<Brief, "id" | "kind" | "source" | "facts" | "factsPr" | "links">): { id: string; detail: string }[] {
  if (!b.facts.length || b.source === "paused") return [];
  if (!b.factsPr) return [{ id: "brief-pr-facts-referenced", detail: `${b.id} shows PR state without naming the PR` }];
  const linked = b.links.flatMap(l => l.pr ? [l.pr] : []);
  const ok = linked.length ? linked.includes(b.factsPr) : b.kind === "review" || b.kind === "reviewers";
  return ok ? [] : [{ id: "brief-pr-facts-referenced", detail: `${b.id} shows ${b.factsPr}'s state but doesn't reference it` }];
}

/**
 * Needs-you cards (briefs live in the inbox store, not the workspace). An agent's current card follows its linked
 * questions: while one is open on the server, only the developer's own click (a pick, Done, a sign-off) closes the card;
 * a message never does (invariant 280). `brief-follows-questions`.
 */
export function briefViolations(current: Pick<Brief, "id" | "state" | "outcome" | "questionIds">, openQuestionIds: ReadonlySet<string>): { id: string; detail: string }[] {
  return shouldReopen(current, openQuestionIds) ? [{ id: "brief-follows-questions", detail: `${current.id} is ${current.state} while ${current.questionIds.filter(id => openQuestionIds.has(id)).join(", ")} ${current.questionIds.filter(id => openQuestionIds.has(id)).length === 1 ? "is" : "are"} open` }] : [];
}

/**
 * Conversation surfaces (the Chat section, the Overseer's digest and handoff, Summary inputs): what Follow-up shows or
 * feeds a model from a conversation never carries Paseo's raw envelope. Its sender is classified first
 * (shared/message-sender.ts), so another agent's words read "From <agent>" and never as the developer's.
 * `no-raw-paseo-envelope`; the attribution half, `only-developer-is-developer`, is driven per call site in
 * tests/message-sender.test.ts.
 */
export function senderViolations(texts: readonly string[]): { id: string; detail: string }[] {
  return texts.filter(t => typeof t === "string" && /<paseo-(?:system|message)\b/.test(t)).map(t => ({ id: "no-raw-paseo-envelope", detail: t.slice(0, 80) }));
}

/**
 * `no-follow-up-text-as-work`: Summary inputs, the Finished reason and the Chat section never carry Follow-up's own words as
 * the agent's or the developer's work: its hook feedback (the Stop-hook bookkeeping nudge and the other hook texts),
 * batch headers or recovery prompts. A Recent-steps row labelled as Follow-up's own is exempt (pass only unlabelled text).
 */
export function followUpTextViolations(texts: readonly (string | null | undefined)[]): { id: string; detail: string }[] {
  const headers = [...BATCH_PREFIXES, ...RECOVERY_TITLES].map(h => h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const own = (t: string) => ANY_HOOK_TEXT_PREFIXES.some(p => t.includes(p)) || new RegExp(`(?:^|\\n|: )(?:${headers}) `).test(t);
  return texts.filter((t): t is string => typeof t === "string" && own(t)).map(t => ({ id: "no-follow-up-text-as-work", detail: t.slice(0, 80) }));
}

/**
 * Inbox rows (agents, not workspaces): a running agent never headlines a failure or pause from before its current
 * turn started, since a newer turn supersedes them (RUN_STATE_REASONS in shared/inbox.ts). A flag from the turn that
 * just failed is real news even while Paseo still reads "running". `running-is-not-stale`, 2026-11-10: Home said
 * "Error - The turn failed" on an agent that had been running for 15 minutes.
 */
export function rowViolations(row: Pick<InboxRow, "agentId" | "status" | "needs" | "snooze" | "brief" | "turnStartedAt" | "backgroundWork">, now: number): { id: string; detail: string }[] {
  const out: { id: string; detail: string }[] = [];
  // background-work-is-running (Paseo 0.16): a job the agent started and ended its turn on is still its work, so the
  // row is Running and never "finished" until the work ends.
  if (row.backgroundWork && (!["running", "initializing"].includes(row.status) || flagHeadline(row, now)?.key === "finished")) out.push({ id: "background-work-is-running", detail: `${row.agentId} has ${row.backgroundWork} background job(s) but reads ${row.status}${flagHeadline(row, now)?.key === "finished" ? " · finished" : ""}` });
  // newest-brief-decides (2026-11-13, beta.4 live): the agent's newest word is done, so a "finished" flag from an
  // earlier turn that asked nothing can't still stand beside it (only an unanswered ask outlives a done).
  const doneAt = row.brief?.kind === "done" && row.brief.source === "agent" ? row.brief.at ?? null : null;
  const stale = doneAt ? row.needs?.reasons.find(r => r.reason === "finished" && r.at < doneAt) : undefined;
  if (stale) out.push({ id: "newest-brief-decides", detail: `${row.agentId} said done at ${doneAt} but still flags the finish from ${stale.at}` });
  if (!["running", "initializing"].includes(row.status) || !row.turnStartedAt) return out;
  const h = flagHeadline(row, now);
  if (!h || (h.key !== "error" && h.key !== "paused")) return out;
  const flaggedAt = [...(row.needs?.reasons.filter(r => r.reason === h.key).map(r => r.at) ?? []), ...(row.brief?.kind === h.key && row.brief.at ? [row.brief.at] : [])].sort().at(-1);
  if (!flaggedAt || flaggedAt < row.turnStartedAt) out.push({ id: "running-is-not-stale", detail: `${row.agentId} is ${row.status} since ${row.turnStartedAt} but headlines ${h.label} from ${flaggedAt ?? "an older card"}` });
  return out;
}

/**
 * Inbox flags against the workspaces they come from: an "Add reviewers" flag lasts only while one of the agent's PRs
 * still asks for reviewers (FACT_REASONS in shared/inbox.ts). A PR Follow-up couldn't read is unknown, never a
 * violation. `outside-fact-is-live`, 2026-11-11 wks_11111111: "Add reviewers #107" stayed after #107 merged, in a
 * repository nobody reviews.
 */
/** A merge flag later than this after the merge re-fired an old transition (the worker reads a merged PR within minutes). */
const REFIRE_MS = 24 * 3_600_000;
export function factFlagViolations(rows: Pick<InboxRow, "agentId" | "needs">[], workspaces: Workspace[]): { id: string; detail: string }[] {
  const out: { id: string; detail: string }[] = [];
  for (const row of rows) {
    // a-pr-flag-fires-once-per-transition (2026-11-13): a merge flag raised long after the merge is an old transition
    // re-fired ("#92 merged" two days later, evicted from a 200-key ring), never news.
    for (const end of row.needs?.reasons.filter(r => r.reason === "pr_merged") ?? []) {
      const n = Number(refsIn(end.detail)[0]?.number);
      const mergedAt = workspaces.flatMap(w => w.prs).find(p => p.number === n && p.snapshot?.state === "MERGED" && p.snapshot.mergedAt)?.snapshot?.mergedAt;
      if (mergedAt && Date.parse(end.at) - Date.parse(mergedAt) > REFIRE_MS) out.push({ id: "a-pr-flag-fires-once-per-transition", detail: `${row.agentId} flags "${end.detail}" at ${end.at}, the PR merged at ${mergedAt}` });
    }
    const flag = row.needs?.reasons.find(r => r.reason === "reviewers");
    if (!flag) continue;
    const prs = workspaces.filter(w => w.enable_tracking && !w.archived).flatMap(w => w.prs.filter(p => (p.registeredAgentId ?? w.mainAgentId) === row.agentId).map(p => ({ p, w })));
    if (prs.some(({ p }) => realPrError(p.error) || !p.snapshot?.complete)) continue;
    const asking = prs.filter(({ p, w }) => p.snapshot!.state === "OPEN" && reviewersAskStands(p, w)).map(({ p }) => p.key);
    if (!asking.length) out.push({ id: "outside-fact-is-live", detail: `${row.agentId} still flags "Add reviewers ${flag.detail}" but none of its PRs asks for reviewers` });
    else if (flag.prKey && !asking.includes(flag.prKey)) out.push({ id: "a-flag-names-a-pr-that-still-asks", detail: `${row.agentId} flags "Add reviewers ${flag.detail}", but only its other PRs ask for reviewers` });
  }
  return out;
}

/**
 * Home rows (Home's list and the sidebar view render the same model): every row's lines come from its own row. A
 * priority is stored per workspace but its reason was written about one row, so at most one row of a workspace shows
 * it, and when the ranker named the row it read, that row. `row-lines-own-row` (1.4.0-beta.34: a Finished agent
 * row showed its errored sibling's "Agent errored before follow-up started" in the sidebar view).
 */
export function homeViolations(model: Pick<HomeModel, "byKey"> & Partial<Pick<HomeModel, "groups" | "hold">>, priorities: readonly Priority[], now: number): { id: string; detail: string }[] {
  const fresh = freshPriorities(priorities, now).byWorkspace;
  const counted: { id: string; detail: string }[] = [];
  if (model.groups) {
    // `home-group-count-equals-rows` (Q51): the status strip's count is the rows its group shows, every row is in its
    // group, and a group with no rows is hidden; the hold line is not a row and shows only above Sending's rows.
    const counts = homeCounts(model as Pick<HomeModel, "groups">);
    for (const id of HOME_GROUPS) {
      const rows = [...model.byKey.values()].filter(s => s.group === id).length;
      const shown = model.groups.find(g => g.id === id);
      if (counts[id] !== rows || (shown?.items.length ?? 0) !== rows) counted.push({ id: "home-group-count-equals-rows", detail: `${id}: strip ${counts[id]}, rows ${rows}, shown ${shown?.items.length ?? "hidden"}` });
      if (shown && !shown.items.length) counted.push({ id: "home-group-count-equals-rows", detail: `${id} shows with no rows` });
    }
    if (model.hold && !counts.sending) counted.push({ id: "home-group-count-equals-rows", detail: "the auto-send hold shows with no Sending rows" });
  }
  const carriers = new Map<string, string[]>();
  for (const s of model.byKey.values()) if (s.priority && s.workspaceId) carriers.set(s.workspaceId, [...carriers.get(s.workspaceId) ?? [], s.key]);
  const out: { id: string; detail: string }[] = [];
  for (const [workspaceId, keys] of carriers) {
    const p = fresh.get(workspaceId);
    if (keys.length > 1) out.push({ id: "row-lines-own-row", detail: `${keys.join(", ")} all show ${workspaceId}'s priority` });
    else if (!p) out.push({ id: "row-lines-own-row", detail: `${keys[0]} shows a priority ${workspaceId} doesn't have` });
    else if (p.row && p.row !== keys[0]) out.push({ id: "row-lines-own-row", detail: `${keys[0]} shows the reason ranked for ${p.row}` });
    else if (model.byKey.get(keys[0])!.priority!.reason !== p.reason) out.push({ id: "row-lines-own-row", detail: `${keys[0]} shows another reason than ${workspaceId}'s` });
  }
  return [...counted, ...out];
}

/**
 * `briefs-from-closed-agents` (AGENTS.md 80): Home against the inbox rows it was built from. A dropped flag has no
 * row, an Older row is a closed agent's with nothing new for 3 days and no live workspace item, and every other
 * flagged row (a running or idle agent's above all) is in Needs you. 2026-11-22: 49 flagged rows, 42 of them closed.
 */
export function closedFlagViolations(model: Pick<HomeModel, "byKey">, rows: readonly InboxRow[], tracked: readonly Workspace[], now: number): { id: string; detail: string }[] {
  const out: { id: string; detail: string }[] = [];
  const archived = new Set(tracked.filter(w => w.archived).map(w => w.id));
  for (const row of rows) {
    if (!row.needs || row.snooze) continue;
    const s = model.byKey.get(`agent:${row.agentId}`);
    const fate = flagFate(row, now, !!row.workspaceId && archived.has(row.workspaceId));
    const w = tracked.find(w => w.id === row.workspaceId && !w.archived);
    const live = !!w && needsYou(w, now).length > 0;
    if (!s) continue;
    if (fate === "drop") out.push({ id: "briefs-from-closed-agents", detail: `${row.agentId} asks nothing anyone can act on but shows in ${s.group}` });
    else if (s.group === "older" && (fate !== "older" || live)) out.push({ id: "briefs-from-closed-agents", detail: `${row.agentId} is in Older but ${live ? "its workspace has a live item" : `is ${row.status} with a flag from the last 3 days`}` });
    else if (fate === "show" && s.group !== "needs") out.push({ id: "briefs-from-closed-agents", detail: `${row.agentId}'s live ask is in ${s.group}, not Needs you` });
  }
  return out;
}

/**
 * `a-running-agent-is-not-finished` (AGENTS.md 21): an inbox row whose agent is on a newer turn never carries the last
 * turn's finish when that finish asked nothing (`finishOutlived`, shared/inbox.ts). 2026-11-23 (batch-churn renders):
 * Follow-up's repair started the main agent's next turn, and Home listed the workspace in Needs you as "Finished - No
 * ask stated" with Sign off while the agent was working.
 */
export function runningFinishViolations(rows: readonly InboxRow[]): { id: string; detail: string }[] {
  return rows.filter(r => ["running", "initializing"].includes(r.status) && r.turnStartedAt && finishOutlived(r.needs, r.brief ?? null, r.turnStartedAt))
    .map(r => ({ id: "a-running-agent-is-not-finished", detail: `${r.agentId} is on a turn started ${r.turnStartedAt} but still flags the last turn's finish, which asked nothing` }));
}

/**
 * Workspaces against their main agent's current turn: Follow-up's automatic hold (a failed turn, or the developer's
 * Stop) is that turn's run state, so it never outlives a newer turn (holdSuperseded in shared/status.ts). A hold the
 * developer set may. `automatic-hold-is-not-stale`, 2026-11-10: a running agent's pane said "Follow-up is paused - The
 * main agent's turn failed" under a Working row; 2026-11-11 wks_1111111111111111: "You stopped the main agent" stayed
 * for an hour of newer turns after a replaced /compact.
 */
export function holdViolations(w: Pick<Workspace, "id" | "hold" | "interruption" | "mainAgentId">, mainTurnId: string | null): { id: string; detail: string }[] {
  if (!w.hold || !holdSuperseded(w, { agentId: w.mainAgentId, turnId: mainTurnId })) return [];
  return [{ id: "automatic-hold-is-not-stale", detail: `${w.id} holds for ${w.interruption?.kind ?? "canceled"} turn ${w.interruption?.turnId ?? "?"} while the main agent is on turn ${mainTurnId}` }];
}

/**
 * `only-developer-acts-as-developer`, the action half of `only-developer-is-developer` (shared/actor.ts): an action an
 * agent took on the developer's behalf (brief_action, inbox_act, answer_question, the spec link, linked items) is never
 * recorded as the developer's. Pass each path's actor and the `by` it recorded.
 */
export function actorViolations(rows: readonly { path: string; actor: Actor; recorded: string | null | undefined }[]): { id: string; detail: string }[] {
  return rows.filter(r => r.actor.kind === "agent" && (!r.recorded || r.recorded === "developer")).map(r => ({ id: "only-developer-acts-as-developer", detail: `${r.path} by agent ${r.actor.kind === "agent" ? r.actor.agentId : ""} recorded as ${r.recorded ?? "nobody"}` }));
}

/**
 * `update-phase-never-outlives-its-version`: Settings → General, Home's marker and `updates_status` never show a phase
 * tied to a version (failed, rolled back, untrusted, waiting, installing, available) once that version is at or below
 * the one running, however it got installed (Follow-up's installer, `paseo plugin` from outside, the 2.0 move). Only a
 * live installer's own phases (installing, settling) may name the running version. The updater applies the same rule
 * (`staleUpdatePhase` in shared/updates.ts) on every view; this checks its output.
 */
export function updatePhaseViolations(phase: UpdatePhase, running: string, installerAlive: boolean): { id: string; detail: string }[] {
  return staleUpdatePhase(phase, running, installerAlive) ? [{ id: "update-phase-never-outlives-its-version", detail: `${phase.kind} for ${"version" in phase ? phase.version : "?"} while ${running} runs` }] : [];
}

/**
 * `a-pick-note-reaches-the-agent` on a brief card: letter picks with notes, sent alone (briefAnswer) or together
 * (briefAnswers), keep each note on the card's decision and parse back from the message the agent receives.
 */
export function pickNoteViolations(b: Brief, picks: { decisionId: string; choice: string; words?: string }[], now: string): { id: string; detail: string }[] {
  const id = "a-pick-note-reaches-the-agent";
  const noted = picks.filter(p => !isOther(p.choice) && p.words?.trim());
  if (!noted.length) return [];
  const out: { id: string; detail: string }[] = [];
  const fold = (t: string) => t.replace(/\s+/g, " ").trim();
  if (picks.length === 1) {
    const p = picks[0], d = b.decisions.find(d => d.id === p.decisionId);
    const kept = briefStep(b, { type: "option", decisionId: p.decisionId, choice: p.choice, words: p.words }, now).brief?.decisions.find(d => d.id === p.decisionId)?.words;
    if (kept !== p.words!.trim()) out.push({ id, detail: `${p.decisionId}'s card drops the note on ${p.choice}` });
    const label = d?.options.find(o => o.letter === p.choice)?.label ?? "";
    if (parseAnswerMessage(briefAnswer(p.decisionId, d?.question ?? "", p.choice, label, p.words))?.words !== p.words!.trim()) out.push({ id, detail: `${p.decisionId}'s message drops the note on ${p.choice}` });
    return out;
  }
  const after = briefStep(b, { type: "options", picks }, now).brief;
  const words = Object.fromEntries(picks.filter(p => p.words?.trim()).map(p => [p.decisionId, p.words!.trim()]));
  const parsed = parseAnswersMessage(briefAnswers(b.ask, b.decisions, Object.fromEntries(picks.map(p => [p.decisionId, p.choice])), words));
  for (const p of noted) {
    if (after?.decisions.find(d => d.id === p.decisionId)?.words !== p.words!.trim()) out.push({ id, detail: `${p.decisionId}'s card drops the note on ${p.choice}` });
    if (parsed?.answers.find(a => a.id === p.decisionId)?.words !== fold(p.words!)) out.push({ id, detail: `${p.decisionId}'s message drops the note on ${p.choice}` });
  }
  return out;
}

/**
 * `one-reviewers-ask-per-pr` (2026-11-12, #147 renders): before the fold, a PR without reviewers asked twice in Needs you:
 * Follow-up's brief "Add reviewers to #240: Ravi" and the row "#240 has no reviewers", counted 2 for one thing. Now
 * the row names the suggested reviewer and the brief folds into it (needsYouBlock): no brief card beside its PR's row,
 * the count is the rows', and the row says the same ask as the brief, so the Home row and the panel agree.
 */
export function reviewersBriefViolations(row: Pick<InboxRow, "agentId" | "needs" | "brief">, items: NeedItem[]): { id: string; detail: string }[] {
  const id = "one-reviewers-ask-per-pr";
  const b = row.brief;
  const pr = b && briefAsks(b, row) ? reviewersBriefPr(b) : null;
  const item = pr ? items.find((i): i is Extract<NeedItem, { kind: "reviewers" }> => i.kind === "reviewers" && i.prKey === pr) : undefined;
  if (!b || !item) return [];
  const out: { id: string; detail: string }[] = [];
  const block = needsYouBlock(items, { questionIds: b.questionIds ?? [], kind: b.kind, prKey: pr! }, null);
  if (block.cards.some(c => c.kind === "brief")) out.push({ id, detail: `${row.agentId}'s Needs you draws the reviewers brief beside ${prRef(item.prKey)}'s row` });
  if (block.count !== needsYouBlock(items, null, null).count) out.push({ id, detail: `${row.agentId}'s Needs you counts ${block.count} for ${needsYouBlock(items, null, null).count} asks` });
  if (item.suggested.length && item.title !== b.ask) out.push({ id, detail: `${prRef(item.prKey)}'s row reads "${item.title}", the brief "${b.ask}"` });
  return out;
}

/**
 * `a-done-brief-is-never-an-ask` (2026-11-12, the developer's phone on 2.0.1-beta.3): the agent's turn-end needs_you
 * kind=done ("Nothing needed") on a row flagged for something else (a merged PR) drew inside the panel's Needs you and
 * counted 1. Enumerated per surface: the Needs-you block (the panel and Home's detail pane pick their brief with
 * briefAsks) draws and counts only what it shows, and the flag's headline (pill, sidebar row, Home row) reads the
 * real reason, not the done brief's line.
 */
export function doneBriefViolations(row: Pick<InboxRow, "agentId" | "needs" | "snooze" | "brief">, items: NeedItem[], now: number): { id: string; detail: string }[] {
  const id = "a-done-brief-is-never-an-ask";
  const b = row.brief;
  if (b?.state !== "open" || b.kind !== "done") return [];
  const out: { id: string; detail: string }[] = [];
  const block = needsYouBlock(items, briefAsks(b, row) ? { questionIds: b.questionIds ?? [], kind: b.kind, prKey: b.prKey } : null, null);
  if (block.cards.some(c => c.kind === "brief")) out.push({ id, detail: `${row.agentId}'s Needs you draws its done brief as an ask` });
  if (block.count !== needsYouBlock(items, null, null).count) out.push({ id, detail: `${row.agentId}'s Needs you counts ${block.count} for ${needsYouBlock(items, null, null).count} real asks` });
  const h = flagHeadline(row, now, items);
  if (h && h.key !== "finished" && b.source !== "none" && h.line === b.ask) out.push({ id, detail: `${row.agentId}'s ${h.label} headline reads the done brief's "${b.ask.slice(0, 40)}"` });
  return out;
}

/**
 * `an-ask-outranks-a-pr-flag` (2026-11-29 polish audit, P1-1): a flag that only reports news (FYI_KEYS: a merged or
 * closed PR, a finish without an ask) never headlines while the row has an ask: the workspace's open question,
 * decision or unsent answer, or the agent's own asking brief. The pill, Home's row and the sidebar read the ask.
 */
export function askOutranksFlagViolations(row: Pick<InboxRow, "agentId" | "needs" | "snooze" | "brief">, items: NeedItem[], now: number): { id: string; detail: string }[] {
  const h = flagHeadline(row, now, items);
  if (!h || !FYI_KEYS.has(h.key)) return [];
  const asks = items.filter(isAsk);
  if (asks.length) return [{ id: "an-ask-outranks-a-pr-flag", detail: `${row.agentId} reads "${h.label}" over ${asks[0]!.title}` }];
  if (row.brief && briefAsks(row.brief, row)) return [{ id: "an-ask-outranks-a-pr-flag", detail: `${row.agentId} reads "${h.label}" over its ${row.brief.kind} brief` }];
  return [];
}
