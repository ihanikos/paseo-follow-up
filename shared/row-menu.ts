import { doneCheckLine } from "./status";
import type { NeedItem } from "./attention";
import type { Workstream } from "./home";
import type { ListWorkspace as Workspace } from "./list";
import { english, type TextKey, type Tr } from "./i18n";

/**
 * Home's row menu (right-click, long-press, the menu key): the quick moves on one workspace row without opening it.
 * Pure, so the menu's contents are tested here and every surface that shows it builds the same list. Each action names
 * the agent tool that does the same thing (agent parity), or why it needs none; `tests/row-menu.test.ts` checks both.
 */

/** Today's Later choices, the same four the detail pane and the pill offer (`snoozeUntil`), each with its text key. */
export const LATER_CHOICES = [["hour", "laterChoices.hour"], ["tonight", "laterChoices.tonight"], ["tomorrow", "laterChoices.tomorrow"], ["next-event", "laterChoices.nextEvent"]] as const satisfies readonly (readonly [string, TextKey])[];
export type LaterChoice = typeof LATER_CHOICES[number][0];
/**
 * The Later choices that make sense right now: from 18:00 "Tonight 18:00" would mean tomorrow evening, after
 * "Tomorrow 09:00", so it's left out. The menu, the detail pane and the pill all list these.
 */
export function laterChoices(now: Date, t: Tr = english): [LaterChoice, string][] {
  return LATER_CHOICES.filter(([id]) => id !== "tonight" || now.getHours() < 18).map(([id, key]) => [id, t(key)]);
}

export const ROW_ACTIONS = {
  later: { tool: "snooze" },
  bring_back: { tool: "inbox_act", note: "action: \"unsnooze\"." },
  sign_off: { tool: "read" },
  later_ws: { tool: "snooze_workspace" },
  bring_back_ws: { tool: "snooze_workspace", note: "bring_back=true." },
  answer: { exempt: "Opens the question card; sending the answer is answer_question." },
  send_repairs: { tool: "send_repairs" },
  retry_batch: { tool: "retry_batch" },
  clear_hold: { tool: "clear_hold" },
  open_chat: { exempt: "Navigation: shows the agent's chat and changes nothing." },
  ask_overseer: { tool: "overseer_ask", note: "Pre-fills the omnibox; the developer's Enter sends it through follow.overseer-ask." },
  copy_name: { exempt: "Copies text to the clipboard and changes nothing; workspace_status gives agents the title." },
  copy_id: { exempt: "Copies text to the clipboard and changes nothing; agents already address workspaces by id." },
  copy_branch: { exempt: "Copies text to the clipboard and changes nothing." },
  rewrite_summary: { tool: "workspace_about" },
  rename_ai: { tool: "ai_rename" },
  important: { tool: "mark_important", note: "important=true." },
  not_important: { tool: "mark_important", note: "important=false." },
  pin: { tool: "pin_workspace", note: "pinned=true." },
  unpin: { tool: "pin_workspace", note: "pinned=false." },
  only: { tool: "set_display", note: "values.home_view = { projects: [<the row's project>] } (Display's Project filter, shared/filters.ts)." },
  make_main: { tool: "make_main_agent" },
  stop_following: { tool: "set_follow_settings" },
  report: { tool: "report_issue", note: "workspace_id=<id>; the developer's report goes to an agent through report_send with workspaceId, as the sheet's Send does." },
  archive: { exempt: "Paseo's own archive_workspace tool archives a workspace for an agent; this item sends Paseo that same request." },
  // A card's ⋯ menu (client/shown-cards.tsx): what an agent showed the developer.
  card_open: { exempt: "Navigation: shows the card on its own screen and changes nothing." },
  card_keep: { tool: "card_action", note: "action: \"keep\" or \"unkeep\"; an agent can also keep it current by showing it again." },
  card_remove: { tool: "card_action", note: "action: \"remove\", and \"undo\" for its Undo; the card's own agent removes with show_card remove: true." },
  settings: { exempt: "Navigation: opens Follow-up's settings and changes nothing." },
  // A resource row's … menu in the workspace view (client/view-r.tsx, invariant 287): the row itself opens the resource.
  resource_details: { exempt: "Navigation: shows the resource's page (who pinned it and why) and changes nothing; link_items gives agents the same." },
  resource_copy: { exempt: "Copies the resource's link to the clipboard and changes nothing." },
  resource_pin: { tool: "set_linked_items", note: "action: \"add\"; the workspace's own agents pin with link_item, the same LinkedItems.link." },
  resource_unpin: { tool: "set_linked_items", note: "action: \"remove\"; the workspace's own agents unpin with unlink_item. A spec is unpinned with set_workspace_spec remove, as the page's Unpin does." },
  // The Pull requests page's row menu (shared/pr-menu.ts, invariant 371): the ⋯, right-click and long-press on a PR row.
  pr_open: { exempt: "Navigation: opens the PR on its forge and changes nothing; pr_inbox gives agents each PR's url." },
  pr_copy_link: { exempt: "Copies the PR's link to the clipboard and changes nothing; pr_inbox gives agents each PR's url, and graphiteUrl where its repository ships through Graphite (the link Copy link copies there)." },
  pr_copy_github_link: { exempt: "Copies the PR's GitHub page in a repository that ships through Graphite and changes nothing; pr_inbox gives agents it as url." },
  pr_send_agent: { tool: "pr_send_to_agent", note: "Its dry run is dispatch's preview with the PR as the source and the same words; confirm: true starts it, as the form's action does." },
  pr_open_workspace: { exempt: "Navigation: opens the workspace that owns the PR and changes nothing." },
  pr_auto_merge: { tool: "pr_batch", note: "action: \"auto_merge\" or \"auto_merge_off\"." },
  pr_draft: { tool: "pr_batch", note: "action: \"draft\"." },
  pr_rerun_checks: { tool: "pr_batch", note: "action: \"rerun_checks\" (rerun_checks does the same for a tracked PR by its key)." },
  pr_pick_reviewers: { tool: "pr_batch", note: "action: \"add_reviewers\" with reviewers: the logins picked." },
  pr_dequeue: { tool: "pr_batch", note: "action: \"dequeue\" (invariant 829: GitHub's dequeue, or Graphite's queue label taken off)." },
  pr_retarget: { tool: "pr_batch", note: "action: \"retarget\" (invariant 1014: a PR whose base is a merged PR's branch moves to where it merged; \"unretarget\" is its Undo)." },
  pr_fast_track: { tool: "pr_batch", note: "action: \"fast_track\" (GitHub's merge queue, at the front)." },
  pr_fast_track_graphite: { exempt: "Navigation: opens the PR on Graphite, whose queue dialog is the only way Graphite offers to fast-track; pr_batch fast_track says so for a Graphite queue." },
  // A Pull requests section card's gear (shared/pr-sections.ts, invariant 375): each sends the whole new sections value.
  section_sort: { tool: "set_pr_sections", note: "prefs[<section id>].sort." },
  section_fold: { tool: "set_pr_sections", note: "prefs[<section id>].folded." },
  section_hide: { tool: "set_pr_sections", note: "prefs[<section id>].hidden; false brings it back." },
  section_rename: { tool: "set_pr_sections", note: "custom[i].name." },
  section_filter: { tool: "set_pr_sections", note: "custom[i].filter, in GitHub's search words." },
  section_move: { tool: "set_pr_sections", note: "custom's order is the page's order." },
  section_delete: { tool: "set_pr_sections", note: "custom without it." },
} as const satisfies Record<string, { tool: string; note?: string } | { exempt: string }>;
export type RowActionId = keyof typeof ROW_ACTIONS;

export type RowMenuItem = {
  /** Unique within the menu: the action plus its argument ("later:tomorrow", "answer:Q3"). */
  key: string;
  action: RowActionId;
  label: string;
  icon: string;
  /** The action's argument: a Later choice, a question or batch id, text to copy (a name, an id, a branch). */
  arg?: string;
  /** Supporting text under the label (a question's title). */
  hint?: string;
  /** A submenu's choice that is in effect now (a section's sort): a check in the popover, a filled chip on touch. */
  current?: boolean;
  /** A submenu (Later): beside the menu, in place on touch. */
  children?: RowMenuItem[];
  /** Destructive: asks first with this line. Several lines (`\n`): the first is the step's question, set as its title. */
  confirm?: string;
  /** The confirm's one line about losing work, drawn in the danger colour (Archive's uncommitted changes). */
  confirmLoss?: string;
};
export type RowMenuSection = { key: string; items: RowMenuItem[] };

/**
 * What Paseo's workspace list already says about a workspace that archiving touches, read from the descriptor Paseo
 * streams (no git run, no poll). Paseo's archive stops every agent, closes the terminals and takes the workspace off
 * the list; for a worktree Paseo created it also runs the teardown and deletes the worktree folder (git worktree
 * remove --force), so uncommitted changes there are lost. The branch and its commits stay, and Paseo can restore it.
 */
export type ArchiveFacts = {
  kind: "directory" | "worktree" | "checkout" | "local_checkout" | null;
  /** gitRuntime.isPaseoOwnedWorktree: false means Paseo leaves the folder in place. */
  ownedWorktree: boolean | null;
  dirty: boolean | null;
  diff: { additions: number; deletions: number } | null;
  /** Commits not pushed to origin. */
  ahead: number | null;
  /** Paseo's workspace status is running: an agent is working right now. */
  running: boolean;
};



/**
 * The confirm line for Archive: what Paseo's archive really does to this workspace, in plain words. It names what
 * Paseo's own archive warns about (uncommitted changes, unpushed commits; `worktree-archive-warning.ts` upstream) and
 * an agent working right now.
 */
export function archiveConfirm(title: string, f: ArchiveFacts, t: Tr = english): string {
  return archiveConfirmLines(title, f, t).lines.join("\n");
}

/** The confirm's lines (the question first, one consequence a line) and the one about losing work, if any. */
export function archiveConfirmLines(title: string, f: ArchiveFacts, t: Tr = english): { lines: string[]; loss: string | null } {
  const out = [t("needsYou.rowMenu.archive", { title: title })];
  out.push(f.running ? t("needsYou.rowMenu.anAgentIsWorkingInItNowArchiving")
    : t("needsYou.rowMenu.itsAgentsStopItsTerminalsCloseAndIt"));
  let loss: string | null = null;
  if (f.kind === "worktree" && f.ownedWorktree !== false) {
    const changed = !!f.diff && (f.diff.additions > 0 || f.diff.deletions > 0);
    const dirty = f.dirty === true || (f.dirty == null && changed);
    const stat = changed ? [f.diff!.additions > 0 && t("needsYou.rowMenu.addedLines", { count: f.diff!.additions }), f.diff!.deletions > 0 && t("needsYou.rowMenu.deletedLines", { count: f.diff!.deletions })].filter(Boolean).join(", ") : "";
    // Paseo's list streams isDirty only once the row has read its git status; until then (null, no diff) nothing says
    // the worktree is clean, so the line names the loss as possible rather than promising it's safe.
    if (dirty) { out.push(t("needsYou.rowMenu.paseoDeletesItsWorktreeFolder")); loss = t("needsYou.rowMenu.uncommittedChangesAreLost", { stat: stat ? ` (${stat})` : "" }); out.push(loss); }
    else if (f.dirty === false) out.push(t("needsYou.rowMenu.paseoDeletesItsWorktreeFolderTheBranch"));
    else out.push(t("needsYou.rowMenu.paseoDeletesItsWorktreeFolderWithAny"));
    if ((f.ahead ?? 0) > 0) out.push(t("needsYou.rowMenu.unpushedCommits", { count: f.ahead ?? 0 }));
    out.push(dirty ? t("needsYou.rowMenu.paseoCanRestoreTheWorkspaceLaterWithoutThose") : t("needsYou.rowMenu.paseoCanRestoreItLater"));
  } else out.push(t("needsYou.rowMenu.itsFolderStaysAndPaseoCanRestore"));
  return { lines: out, loss };
}

function archiveConfirmItem(title: string, f: ArchiveFacts, t: Tr = english): Pick<RowMenuItem, "confirm" | "confirmLoss"> {
  const { lines, loss } = archiveConfirmLines(title, f, t);
  return { confirm: lines.join("\n"), ...(loss ? { confirmLoss: loss } : {}) };
}

export type RowMenuInput = {
  /** The UI text lookup (shared/i18n.ts); English when absent. Converted so far: the moves (Later, its times, Sign off). */
  t?: Tr;
  s: Pick<Workstream, "key" | "agentId" | "workspaceId" | "title" | "agent"> & Partial<Pick<Workstream, "readyToArchive" | "project">>;
  /**
   * The agent's inbox flag (needs), snoozed or not: it gets Later and Sign off. A snoozed row's Later changes the time.
   * Needs-you rows raised only by the workspace (a hold, repairs to send) carry no inbox flag, so they have no Later:
   * the inbox can only snooze a flag. Their own fix (Resume follow-up, Send) leads their menu instead.
   */
  flagged: boolean;
  /** When the flag is snoozed, the wake label ("09:00", "Tue 09:00"), shown under Later. */
  snoozedUntil?: string | null;
  /** The clock, for the Later choices (default now). */
  now?: Date;
  /** The tracked workspace, when Follow-up follows it. */
  w?: Pick<Workspace, "id" | "mainAgentId" | "contributorAgentIds" | "enable_tracking" | "prs"> & Partial<Pick<Workspace, "doneCheckResult" | "completion" | "declaration" | "archived" | "runtimeBusy" | "hold" | "important">> | null;
  /** needsYou(w): what Answer, Send, Retry and Resume read. */
  needs?: readonly NeedItem[];
  /** Paseo's current branch for the workspace. */
  branch?: string | null;
  /**
   * A workspace-only Needs-you row (a hold, repairs to send; no agent flag): it gets the workspace's own Later, and
   * Bring back now while that's set (`snoozedUntil`, the wake label).
   */
  workspaceLater?: { snoozedUntil: string | null } | null;
  /** The surface can pre-fill an Overseer ask (Home's omnibox, while the Overseer is on). */
  canAsk?: boolean;
  /**
   * The surface can archive this workspace (the host's Paseo API has archive and Paseo lists the workspace), with what
   * the confirm line names. Absent: no Archive item.
   */
  archive?: ArchiveFacts | null;
  /**
   * Paseo's pin for the workspace (shared with Paseo's sidebar): an ISO time when pinned, null when not. Absent on a
   * host without pins: no Pin item.
   */
  pinnedAt?: string | null;
  /**
   * The menu stands in for the surface's own settings gear (the workspace view's More, P2-9: one gear per view), so it
   * lists Follow-up settings.
   */
  settings?: boolean;
  /** The saved filters (`home_view`), so the menu offers Show only this row's project unless that already is the filter. Absent: no such item. */
  filters?: { projects: readonly string[]; labels: readonly string[] };
  /** Display `enable_summaries`: false leaves Rewrite summary out (off-means-fully-off). Absent is on. */
  summaries?: boolean;
};

const MAX_ANSWERS = 2;

/** The row's menu, in sections: triage, answer, fix, go, copy and tidy. Only what applies to this row is listed. */
export function rowMenu(input: RowMenuInput): RowMenuSection[] {
  const { s, flagged, snoozedUntil, w, needs = [], branch, canAsk, workspaceLater, archive, pinnedAt, settings, summaries, filters, now = new Date(), t = english } = input;
  const sections: RowMenuSection[] = [];
  const add = (key: string, items: (RowMenuItem | null | false | undefined)[]) => {
    const kept = items.filter((x): x is RowMenuItem => !!x);
    if (kept.length) sections.push({ key, items: kept });
  };

  // Archive, only on the developer's click and after the confirm (invariant 6). A row Follow-up calls ready to archive
  // (the "N to archive" cue) leads with it, first in triage; any other row has it last in tidy.
  const archiveItem: RowMenuItem | null = s.workspaceId && archive ? { key: "archive", action: "archive", label: t("needsYou.rowMenu.archiveWorkspace"), icon: "Archive", ...archiveConfirmItem(s.title, archive, t) } : null;
  const archiveFirst = !!s.readyToArchive && !!archiveItem;

  // 1. Triage, the moves made many times a day. Later first: it's the one Tom named.
  const triage: (RowMenuItem | null | false)[] = s.agentId && flagged ? [
    { key: "later", action: "later", label: t("moves.later"), icon: "AlarmClock", ...(snoozedUntil ? { hint: t("moves.laterUntil", { time: snoozedUntil }) } : {}),
      children: laterChoices(now, t).map(([id, label]) => ({ key: `later:${id}`, action: "later" as const, label, icon: "Clock", arg: id })) },
    !!snoozedUntil && { key: "bring_back", action: "bring_back", label: t("needsYou.rowMenu.bringBackNow"), icon: "BellRing" },
    { key: "sign_off", action: "sign_off", label: t("moves.signOff"), icon: "Check" },
  ] : !flagged && workspaceLater && w ? [
    // No agent flag, so nothing to sign off: the workspace's needs themselves are put off.
    { key: "later_ws", action: "later_ws", label: t("moves.later"), icon: "AlarmClock", ...(workspaceLater.snoozedUntil ? { hint: t("moves.laterUntil", { time: workspaceLater.snoozedUntil }) } : {}),
      children: laterChoices(now, t).map(([id, label]) => ({ key: `later_ws:${id}`, action: "later_ws" as const, label, icon: "Clock", arg: id })) },
    !!workspaceLater.snoozedUntil && { key: "bring_back_ws", action: "bring_back_ws", label: t("needsYou.rowMenu.bringBackNow"), icon: "BellRing" },
  ] : [];
  // Important (invariant 319), beside Pin in "go": its Needs-you rows lead Needs you. Any workspace Follow-up
  // has a record of, followed or not; an archived one has no Needs you to lead.
  const important: RowMenuItem | null = w && !w.archived ? (w.important
    ? { key: "not_important", action: "not_important", label: t("needsYou.rowMenu.notImportant"), icon: "StarOff" }
    : { key: "important", action: "important", label: t("needsYou.rowMenu.markImportant"), icon: "Star" }) : null;
  add("triage", [archiveFirst && archiveItem, ...triage]);

  // 2. Answer the open questions, stopped ones first (needsYou's order).
  add("answer", needs.filter(i => i.kind === "question").slice(0, MAX_ANSWERS).map(i => i.kind === "question" && {
    key: `answer:${i.questionId}`, action: "answer" as const, label: t("needsYou.rowMenu.answer", { questionId: i.questionId }), icon: "MessageCircleReply", arg: i.questionId, hint: i.title,
  }));

  // 3. What Follow-up itself is stuck on, only when it applies.
  const send = needs.find(i => i.kind === "send" && !i.blocker);
  const finish = needs.find(i => i.kind === "finish" && !i.blocker);
  const retry = needs.find(i => i.kind === "retry" && !i.exhausted);
  const hold = needs.some(i => i.kind === "hold");
  const askAgain = w && doneCheckLine(w) ? w.doneCheckResult?.batchId : undefined;
  add("fix", w ? [
    hold && { key: "clear_hold", action: "clear_hold", label: t("needsYou.rowMenu.resumeFollowUp"), icon: "Play" },
    send?.kind === "send" && { key: `send_repairs:${send.batchId}`, action: "send_repairs", label: t("needsYou.rowMenu.send", { what: send.what }), icon: "Send", arg: send.batchId },
    finish?.kind === "finish" && { key: `send_repairs:${finish.batchId}`, action: "send_repairs", label: t("needsYou.rowMenu.askToFinish"), icon: "ListChecks", arg: finish.batchId },
    retry?.kind === "retry" && { key: `retry_batch:${retry.batchId}`, action: "retry_batch", label: t("needsYou.rowMenu.retry"), icon: "RotateCcw", arg: retry.batchId },
    !!askAgain && { key: `retry_batch:${askAgain}`, action: "retry_batch", label: t("needsYou.rowMenu.askToFinishAgain"), icon: "RotateCcw", arg: askAgain },
  ] : []);

  // 4. Go somewhere.
  add("go", [
    !!(s.agentId || s.workspaceId) && { key: "open_chat", action: "open_chat", label: s.agentId ? t("needsYou.rowMenu.openChat") : t("needsYou.rowMenu.openWorkspace"), icon: "PanelRightOpen" },
    canAsk && { key: "ask_overseer", action: "ask_overseer", label: t("needsYou.rowMenu.askTheAssistant"), icon: "MessagesSquare" },
    // Paseo's own words and pin: it shows in Paseo's sidebar and in Follow-up's Pinned alike.
    important,
    !!s.workspaceId && pinnedAt !== undefined && (pinnedAt ? { key: "unpin", action: "unpin", label: t("needsYou.rowMenu.unpin"), icon: "PinOff" } : { key: "pin", action: "pin", label: t("needsYou.rowMenu.pinToTop"), icon: "Pin" }),
    // Show only: one move from a row to Display's Project filter on its project. Hidden when that already is the filter.
    !!s.project && !!filters && !(filters.projects.length === 1 && filters.projects[0] === s.project) && { key: "only", action: "only", label: t("needsYou.rowMenu.showOnly", { project: s.project }), icon: "ListFilter", arg: s.project },
    // Follow-up's own settings, where the menu stands in for the view's second gear.
    !!settings && { key: "settings", action: "settings", label: t("needsYou.rowMenu.followUpSettings"), icon: "Settings" },
  ]);

  // 5. Copy and tidy.
  // The worker hands the main role only to a root agent it recorded: a child can have a row of its own too.
  const multiRootOther = !!w && !!s.agent && !!s.agentId && s.agentId !== w.mainAgentId && !!w.contributorAgentIds?.includes(s.agentId);
  add("tidy", [
    // Invariant 194: every row with a workspace copies its name and id, tracked or not.
    !!s.workspaceId && { key: "copy_name", action: "copy_name", label: t("needsYou.rowMenu.copyWorkspaceName"), icon: "Copy", arg: s.title },
    !!s.workspaceId && { key: "copy_id", action: "copy_id", label: t("needsYou.rowMenu.copyWorkspaceID"), icon: "Hash", arg: s.workspaceId },
    !!branch && { key: "copy_branch", action: "copy_branch", label: t("needsYou.rowMenu.copyBranchName"), icon: "GitBranch", arg: branch },
    !!s.workspaceId && { key: "rename_ai", action: "rename_ai", label: t("needsYou.rowMenu.renameTitleWithAI"), icon: "Sparkles" },
    !!w && summaries !== false && { key: "rewrite_summary", action: "rewrite_summary", label: t("needsYou.rowMenu.rewriteSummary"), icon: "RefreshCw" },
    multiRootOther && { key: "make_main", action: "make_main", label: t("needsYou.rowMenu.makeTheMainAgent", { agent: s.agent ?? "null" }), icon: "Crown", arg: s.agentId!,
      confirm: t("needsYou.rowMenu.makeTheMainAgentOfItTakesOver", { subject: s.agent ?? "null", detail: s.title }) },
    !!w?.enable_tracking && { key: "stop_following", action: "stop_following", label: t("needsYou.rowMenu.stopFollowing"), icon: "EyeOff",
      confirm: t("needsYou.rowMenu.stopFollowingFollowUpKeepsItsHistory", { title: s.title }) },
    !archiveFirst && archiveItem,
  ]);

  // 6. Report an issue about this workspace (invariant 154): the Report sheet, already about it. Last, out of the way.
  add("report", [!!s.workspaceId && { key: "report", action: "report", label: t("needsYou.rowMenu.reportAnIssue"), icon: "Bug" }]);
  return sections;
}

/** Every item in reading order, a submenu's children right after their parent when it's open. */
export function flatItems(sections: readonly RowMenuSection[], openKey: string | null = null): RowMenuItem[] {
  return sections.flatMap(sec => sec.items.flatMap(i => i.children && i.key === openKey ? [i, ...i.children] : [i]));
}

/** Arrow-key movement in the menu: wraps at both ends; Home and End jump. */
export function moveFocus(index: number, count: number, key: string): number {
  if (!count) return -1;
  // Nothing active yet (opened with the pointer): Down starts at the top, Up at the bottom.
  if (index < 0) return key === "ArrowUp" || key === "End" ? count - 1 : key === "ArrowDown" || key === "Home" ? 0 : index;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return (index + 1 + count) % count;
  if (key === "ArrowUp") return (index - 1 + count) % count;
  return index;
}

/** Where a menu opened at a point sits so it stays inside the viewport (and a margin), flipping up or left when needed. */
export function placeMenu(at: { x: number; y: number }, size: { width: number; height: number }, viewport: { width: number; height: number }, margin = 8): { left: number; top: number } {
  const fitsRight = at.x + size.width + margin <= viewport.width;
  const fitsBelow = at.y + size.height + margin <= viewport.height;
  const left = fitsRight ? at.x : at.x - size.width;
  const top = fitsBelow ? at.y : at.y - size.height;
  const clamp = (v: number, span: number, max: number) => Math.max(margin, Math.min(v, max - span - margin));
  return { left: clamp(left, size.width, viewport.width), top: clamp(top, size.height, viewport.height) };
}

/** The menu key, or Shift+F10, on a focused row. */
export const isMenuKey = (e: { key: string; shiftKey?: boolean }) => e.key === "ContextMenu" || (e.key === "F10" && !!e.shiftKey);

/** How long after the opening touch lifts a pick still counts as that same touch (the browser's synthesized click). */
export const RELEASE_TAIL_MS = 350;
/**
 * Whether the sheet takes a pick yet. The long-press that opens the sheet ends with the finger lifting over whatever
 * item slid up under it, and the browser turns that lift into a click. So the sheet takes no pick until the opening
 * touch has been released, plus a short tail. Without this guard, long-pressing a held row ran "Resume follow-up".
 */
export const sheetArmed = (releasedAt: number | null, now: number): boolean => releasedAt !== null && now - releasedAt >= RELEASE_TAIL_MS;
