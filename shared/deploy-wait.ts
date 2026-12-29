import type { Obligation, Workspace } from "./model";
import { finishedTask, taskStage } from "./finished";

/**
 * A deploy check that can't work says so (a-deploy-check-that-cant-work-says-so): the words every surface shares.
 */
/** Follow-up's own Home row about it (source "follow-up"). */
export const DEPLOY_CHECK_KEY = "deploy-check";
export const isDeployCheckRow = (a: { source: string; key: string }): boolean => a.source === "follow-up" && a.key === DEPLOY_CHECK_KEY;
/** A waiting task's line while the check that would move it can't be read. */
export const deployFailingLabel = (reason: string) => `Deploy check isn't working: ${reason}`;
/** The error of a check whose configured roles have no service: the roles, at most five by name. */
export const missingServices = (roles: readonly string[]) => `no Cloud Run service for ${roles.slice(0, 5).join(", ")}${roles.length > 5 ? ` and ${roles.length - 5} more` : ""}`;

/** The repositories an open task waits on for a deploy; a PR closed unmerged never deploys, so it isn't one. */
export function deployWaits(o: Pick<Obligation, "status" | "afterPrs" | "dependencyStage" | "untilReleased" | "trigger">, w: Pick<Workspace, "prs">): string[] {
  const event = o.trigger?.event;
  if (finishedTask(o) || event === "merge" || event !== "deploy" && taskStage(o) !== "deployed") return [];
  return [...new Set(o.afterPrs.flatMap(key => { const p = w.prs.find(p => p.key === key); return p && p.snapshot?.state !== "CLOSED" ? [p.repo] : []; }))];
}
