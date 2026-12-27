import { changeNoun, refOf } from "./forge";
import { RERUN_LABEL } from "./rerun-checks";
import { english } from "./i18n";
import { copyLinks, graphiteUrl, prUrl } from "./forge";
import { takesNames } from "./pr-undo";
import { changesAsk, forgeActs, refuseWhy, type InboxPr, type Row } from "./pr-inbox";
import type { RowMenuItem } from "./row-menu";

/**
 * The Pull requests page's row menu (invariant 371, `prs-row-menu`): the ⋯ on a row, right-click, the menu key and a
 * long-press all open this list. Pure, so the page, the tests and agents read the same items. Every row has Open on
 * its forge, Copy link and Send to an agent (Open workspace instead for a PR a tracked workspace owns, as the pane);
 * each section adds its others from DESIGN.md's table, never its own primary (that is the row's button). An action the
 * forge can't take (FORGE_ACTIONS) or a surface can't serve (Dispatch off) is left out, never shown dead. Each item's
 * ROW_ACTIONS entry names the agent tool that does the same (agent parity).
 */
export const PR_MENU_ACTIONS = ["pr_open", "pr_copy_link", "pr_copy_github_link", "pr_send_agent", "pr_open_workspace", "pr_auto_merge", "pr_draft", "pr_pick_reviewers", "pr_rerun_checks", "pr_dequeue", "pr_fast_track", "pr_fast_track_graphite"] as const;

export type PrMenuInput = {
  row: Row;
  /** A tracked workspace owns the PR and the host can open it. */
  workspace: boolean;
  /** Dispatch is on (its feature switch): Send to an agent opens its form. */
  dispatch: boolean;
  /** A phone: no hover, so the buttons a desktop row shows on hover are here (invariant 327). */
  noHover?: boolean;
};

/**
 * What Send to an agent puts in Dispatch's note: review someone else's PR; on your own, fix the review comments when
 * there are some to fix (unresolved threads or changes requested), else just work on it.
 */
export function sendWords(row: Row): string {
  const short = changeNoun([row.pr.repo]).short;
  if (!row.mine) return `Review this ${short}`;
  const p = row.pr;
  return changesAsk(p) || p.threads.fromOthers && p.threads.total > p.threads.resolved ? "Fix review comments" : row.section === "returned" && row.word.queue ? `Fix what keeps this ${short} from merging. Its merge queue says: ${[row.word.text, row.next].filter(Boolean).join(". ")}` : `Work on this ${short}`;
}

/** A stack PR as Copy stack reads it: counts may be missing (a PR read before they were known). */
export type StackPr = Pick<InboxPr, "repo" | "number" | "title"> & { additions?: number; deletions?: number };

/** Markdown link text: `\`, `[`, `]` and backticks escaped, so a title never ends the link or opens code. */
const mdText = (s: string) => s.replace(/[\\[\]`]/g, m => `\\${m}`);
const htmlText = (s: string) => s.replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m]!);
const counts = (p: StackPr) => p.additions === undefined || p.deletions === undefined ? null : `+${p.additions}/-${p.deletions}`;

/**
 * Copy stack (every place that copies one): Graphite's pasteable stack, one line per PR, head first and base last as
 * the rail draws it: `[#412 Title](web URL) \`+120/-8\``. The URL is the forge's (prUrl), the ref refOf's (`!N` on
 * GitLab); the counts are left out when unknown. `html` is the same list as links, for Slack and Linear.
 */
export function stackCopy(prs: readonly StackPr[]): { text: string; html: string } {
  const head = [...prs].reverse();
  const text = head.map(p => { const n = counts(p); return `[${refOf(p.repo, p.number)} ${mdText(p.title)}](${prUrl(p.repo, p.number)})${n ? ` \`${n}\`` : ""}`; }).join("\n");
  const html = head.map(p => { const n = counts(p); return `<a href="${htmlText(prUrl(p.repo, p.number))}">${htmlText(`${refOf(p.repo, p.number)} ${p.title}`)}</a>${n ? ` <code>${n}</code>` : ""}`; }).join("<br>\n");
  return { text, html };
}

/** The first copy item's name (copyLinks): Copy Graphite link where the repository ships through Graphite, else Copy link. */
export const copyLinkLabel = (graphite: boolean) =>
  graphite ? "needsYou.rowActions.copyGraphiteLink" as const : "needsYou.rowActions.copyLink" as const;
/** What ⌘⇧C's toast says once it copied (copyLinks' first link): Graphite's page or the PR's own; `{{ref}}` is the PR's. */
export const copiedKeyText = (graphite: boolean) =>
  graphite ? "prs.copyKey.graphiteCopied" as const : "prs.copyKey.copied" as const;

export function prRowMenu({ row, workspace, dispatch, noHover = false }: PrMenuInput): RowMenuItem[] {
  const p = row.pr;
  const site = changeNoun([p.repo]).site;
  const links = copyLinks(p);
  const items: RowMenuItem[] = [
    { key: "open", action: "pr_open", label: `Open on ${site}`, icon: "ExternalLink", arg: p.url },
    { key: "copy", action: "pr_copy_link", label: english(copyLinkLabel(!!links.github)), icon: "Link", arg: links.url },
  ];
  // A repository that ships through Graphite: Copy Graphite link first, and Copy GitHub link one item below.
  if (links.github) items.push({ key: "copy-github", action: "pr_copy_github_link", label: english("needsYou.rowActions.copyGithubLink"), icon: "Copy", arg: links.github });
  if (workspace) items.push({ key: "workspace", action: "pr_open_workspace", label: "Open workspace", icon: "PanelRightOpen", arg: p.workspace });
  else if (dispatch) items.push({ key: "send", action: "pr_send_agent", label: "Send to an agent", icon: "Bot", hint: sendWords(row), arg: sendWords(row) });
  // Rerun failed checks (invariant 476): anyone's PR with failed checks, given write access; the rule pr_batch refuses by.
  if (refuseWhy("rerun_checks", row) === null) items.push({ key: "rerun", action: "pr_rerun_checks", label: RERUN_LABEL, icon: "RotateCcw" });
  if (!row.mine || p.state !== "OPEN") return items;
  const s = row.section;
  // A stacked child sits in its base's section but may have reviewers of its own: offer only what pr_batch takes.
  if (s === "noreviewers" && refuseWhy("add_reviewers", row) === null) items.push({ key: "reviewers", action: "pr_pick_reviewers", label: "Pick reviewers…", icon: "UserPlus" });
  // Auto-merge is Waiting on others' own button; on No reviewers yet it's here while the forge can turn it on. Ready to
  // merge gets it only to turn off: a PR that can merge now merges (DESIGN.md: Auto-merge shows while Merge is waiting),
  // and pr_batch refuses auto_merge there ("ready now"), so the menu never offers what the batch refuses.
  const autoOff = p.autoMerge && forgeActs(p.repo, "auto_merge_off");
  // On a phone (no hover) Waiting on others' own button is here too: docs/prs.md, invariant 327.
  const autoOn = !p.autoMerge && !p.draft && p.canMerge && forgeActs(p.repo, "auto_merge") && (s === "noreviewers" || (noHover && s === "waiting"));
  if (autoOff) items.push({ key: "auto", action: "pr_auto_merge", label: "Turn off auto-merge", icon: "CircleOff", arg: "auto_merge_off" });
  else if (autoOn) items.push({ key: "auto", action: "pr_auto_merge", label: "Auto-merge", icon: "GitMerge", arg: "auto_merge", hint: "Once checks and reviews pass" });
  if (s === "waiting" && !p.draft && forgeActs(p.repo, "draft")) items.push({ key: "draft", action: "pr_draft", label: "Mark as draft", icon: "FilePen" });
  // The merge queue (invariant 829): Remove on a queued PR; Fast-track on one ready to merge (GitHub's jump, or, where
  // Graphite runs the queue, its own queue dialog on Graphite, the only place it offers one).
  // A PR on a merged PR's branch (invariant 1014): the row's own Retarget, here too for a phone's long-press.
  if (refuseWhy("retarget", row) === null && p.baseMerged) items.push({ key: "retarget", action: "pr_retarget", label: english("prs.baseMerged.retarget", { branch: p.baseMerged.into }), icon: "GitBranch", arg: p.baseMerged.into });
  if (refuseWhy("dequeue", row) === null) items.push({ key: "dequeue", action: "pr_dequeue", label: row.primary?.action === "dequeue" ? row.primary.label : english("prs.queue.remove"), icon: "ListX" });
  if (refuseWhy("fast_track", row) === null) items.push({ key: "fast", action: "pr_fast_track", label: english("prs.queue.fastTrack"), icon: "Zap", hint: english("prs.queue.fastTrackHint") });
  else if (p.queue?.kind === "graphite" && s === "ready" && !row.parent) items.push({ key: "fast", action: "pr_fast_track_graphite", label: english("prs.queue.fastTrackGraphite"), icon: "Zap", hint: english("prs.queue.fastTrackGraphiteHint"), arg: graphiteUrl(p.repo, p.number) });
  return items;
}

/**
 * Retry on a failed add, or on its failed Undo, sends the same names the developer picked, never the saved list in
 * their place; a row's own Add reviewers (nothing picked) asks the saved list as before.
 */
export function retryReviewers(action: string, picked: readonly string[] | undefined): string[] | undefined {
  return takesNames(action) && picked?.length ? [...picked] : undefined;
}
