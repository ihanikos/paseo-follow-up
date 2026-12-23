/**
 * What a status icon in a Pull requests row says on hover (invariant 485's addendum, `a-status-icon-says-what-it-is`):
 * the icon's name and its state in plain words, with the PR's own counts ("Checks: 11 passed", "Review: none yet,
 * nobody asked", "Can't merge: conflicts with main"). One text for the hover title, the accessibility label and the
 * phone's tap; every word comes from a `prs.tip*` key. 2026-12-15, the developer, on the Status column's icons: "also
 * make it so when hovering on this it says what they are".
 */
import { english, type Tr } from "./i18n";
import { refOf } from "./forge";
import { blockReason, mergeUnknown, peopleFirst, type Glyph, type InboxPr } from "./pr-inbox";

const isMe = (login: string, me: readonly string[]) => me.some(l => l.replace(/^@/, "").toLowerCase() === login.replace(/^@/, "").toLowerCase());
/** Who is in a review state: the developer first as "you", then first names, two and "+N". */
function who(p: InboxPr, state: InboxPr["reviewers"][number]["state"], me: readonly string[], t: Tr): string {
  const there = peopleFirst(p.reviewers).filter(r => r.state === state);
  const names = [...(there.some(r => isMe(r.login, me)) ? [t("prs.tipYou")] : []),
    ...there.filter(r => !isMe(r.login, me)).map(r => (r.name ?? r.login).replace(/^@/, "").split(" ")[0]!)];
  return names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

export function statusTip(g: Glyph, p: InboxPr, me: readonly string[] = [], t: Tr = english): string {
  if (g.unknown) return "";
  const c = p.checks; const base = p.baseRef;
  if (g.what === "checks") {
    if (c.state === "passed") return t("prs.tipChecksPassed", { passed: c.passed });
    if (c.state === "failed") return c.failedNames.length
      ? t("prs.tipChecksFailedNames", { failed: c.failed, passed: c.passed, names: c.failedNames.slice(0, 3).join(", ") })
      : t("prs.tipChecksFailed", { failed: c.failed, passed: c.passed });
    if (c.state === "running") return t("prs.tipChecksRunning", { running: c.running, passed: c.passed });
    return t("prs.tipChecksNone");
  }
  if (p.state === "MERGED") return t("prs.tipMerged");
  if (g.what === "review") {
    const by = (s: InboxPr["reviewers"][number]["state"]) => who(p, s, me, t);
    if (p.decision === "approved") { const w = by("approved"); return w ? t("prs.tipReviewApprovedBy", { who: w }) : t("prs.tipReviewApproved"); }
    if (p.decision === "changes") { const w = by("changes"); return w ? t("prs.tipReviewChangesBy", { who: w }) : t("prs.tipReviewChanges"); }
    if (p.decision === "required") { const w = by("waiting"); return w ? t("prs.tipReviewWaiting", { who: w }) : t("prs.tipReviewNoneYet"); }
    return t("prs.tipReviewNotNeeded");
  }
  if (p.inQueue) return t("prs.tipMergeQueued");
  // As the icon (mergeGlyph): a merge would land in a merged PR's branch, whatever GitHub calls it (invariant 1014).
  if (p.baseMerged && (!p.draft || p.mergeable === "conflicts")) return t("prs.baseMerged.status", { pr: refOf(p.repo, p.baseMerged.number) });
  if (p.mergeable === "conflicts") return t("prs.tipMergeConflicts", { base });
  if (p.draft) return t("prs.tipMergeDraft");
  if (p.autoMerge) return t("prs.tipMergeAuto");
  if (p.mergeable === "clean") return t("prs.tipMergeClean", { base });
  if (p.mergeable === "behind") return t("prs.tipMergeBehind", { base });
  if (mergeUnknown(p)) return t("prs.mergeUnknown");
  const why = blockReason(p);
  return why ? t("prs.tipMergeBlocked", { why }) : t("prs.tipMergeNoReason");
}
