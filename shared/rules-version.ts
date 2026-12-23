/**
 * A number that moves whenever what this process knows about reviews does: the review rules, the PRs handed back and
 * the reviewers (shared/pr-workflow.ts, shared/reviewers.ts). A workspace's lines read those beside the workspace, so
 * an answer kept per workspace (`perSnapshot`, shared/status.ts) holds only while this number does.
 */
let version = 0;
export const rulesVersion = (): number => version;
export const rulesChanged = (): void => { version++; };
