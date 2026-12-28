// How many approvals a branch asks for and how many a PR has: one count for the pull request page (server/pr-inbox.ts) and
// the tracked PRs of Home, the panel and the agent tools (server/github.ts), so the two never disagree.
type Node = any;

/**
 * How many approvals the base branch asks for, in the reads already made (measured: no point more). GitHub says it in
 * two places: a branch protection rule (`refUpdateRule`) and rulesets (`rules`), which don't include each other.
 */
export const APPROVAL_RULES = `refUpdateRule { requiredApprovingReviewCount requiresCodeOwnerReviews }
    rules(first: 20) { nodes { repositoryRuleset { enforcement } parameters { ... on PullRequestParameters { requiredApprovingReviewCount requireCodeOwnerReview } } } }`;
/** A ruleset's rule that holds: not one an admin only tries out or switched off. One that doesn't say holds. */
export const enforced = (r: Node): boolean => !["EVALUATE", "DISABLED"].includes(r?.repositoryRuleset?.enforcement);
export type ApprovalRule = { asked: number; owners: boolean };
/** The strictest approvals rule of a PR's base branch, or null when GitHub tells none. */
export function approvalRule(n: Node): ApprovalRule | null {
  const rule = n.baseRef?.refUpdateRule;
  const all: Node[] = [...(rule ? [{ count: rule.requiredApprovingReviewCount, owners: rule.requiresCodeOwnerReviews }] : []),
    ...(n.baseRef?.rules?.nodes ?? []).filter(enforced).map((r: Node) => ({ count: r?.parameters?.requiredApprovingReviewCount, owners: r?.parameters?.requireCodeOwnerReview }))];
  const asked = Math.max(0, ...all.map(r => Number(r.count) || 0));
  return asked ? { asked, owners: all.some(r => r.owners) } : null;
}
/** The approvals that count towards it: only those of people who can write to the repository. */
export const approvalsGiven = (reviews: readonly Node[]): number => reviews.filter(r => r?.state === "APPROVED" && r.authorCanPushToRepository !== false).length;
