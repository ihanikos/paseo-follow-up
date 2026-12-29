import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import { finishedPr, finishedTask, prState } from "./finished";
import { followUpObligations, recoveryBatch } from "./follow-up";
import { isOpen as questionOpen } from "./questions";
import { realPrError } from "./pr-error";
import { prRef } from "./forge";
import { clipText } from "./clip-text";
import type { ListWorkspace } from "./list";

/**
 * Finished workspaces leave (`finished-is-one-function`): whether a followed workspace's work is over, read live from
 * what Follow-up already holds plus one cheap git read the worker takes outside any agent (server/finish-git.ts).
 * Home's "Finished" mark and its Ready to archive filter, the Archive N count, Needs you's Ready to finish and the
 * agent tools `finish_status` and `archive_finished` all read this one function. Nothing here wakes an agent.
 *
 * Finished when all hold, in this order (the first that fails is the row's one stay line, `every-stay-has-a-reason`):
 * 1. every PR the workspace has is merged or closed (unknown is not finished: `finished-fails-closed`);
 * 2. no agent is at work: no turn, no background work, nothing held or waiting on Paseo;
 * 3. nothing armed or unanswered: no open task, no repair queued, sent or stuck, no PR action in flight, no open question;
 * 4. git is safe: the worker's read of the checkout says no changed files (`.mcp.json` aside), no commit missing from
 *    the remote that a merged PR of the branch doesn't cover (`squash-merge-is-merged`), and no stash of the branch.
 * The Done check itself (Ready to finish) is not work: a finished workspace skips it and goes to Ready to archive.
 */

/** The worker's git read of a workspace's checkout (server/finish-git.ts), stored on the workspace when it changes. */
export const finishGitSchema = lazySchema(() => z.object({
  /** When this result was first read (the worker re-reads at most every FINISH_GIT_EVERY_MS and writes only a change). */
  at: z.string(),
  /** clean: nothing to lose; dirty: something below is non-zero; unknown: the read failed (`reason` says why). */
  state: z.enum(["clean", "dirty", "unknown"]),
  /** Changed or untracked paths, `.mcp.json` left out. */
  changed: z.number().int().nonnegative().default(0),
  /** Commits not on any remote that no merged PR of this branch covers. */
  unpushed: z.number().int().nonnegative().default(0),
  /** Stash entries made on this branch. */
  stash: z.number().int().nonnegative().default(0),
  /** `.mcp.json` is the only changed path: Archive restores it first (generated config, no work in it). */
  mcpOnly: z.boolean().optional(),
  /** The folder isn't a git checkout: nothing in git to lose. */
  noGit: z.boolean().optional(),
  reason: z.string().max(200).optional(),
}));
export type FinishGit = z.infer<typeof finishGitSchema>;

/** How often the worker reads one candidate's git status at most. */
export const FINISH_GIT_EVERY_MS = 10 * 60_000;
/** The one file left out of "changed": generated MCP config Paseo and the agents rewrite. */
export const MCP_CONFIG = ".mcp.json";

export type StayKind = "open_pr" | "pr_unknown" | "held" | "running" | "background" | "waiting" | "repairs" | "pr_action" | "task" | "question"
  | "git_unread" | "git_unknown" | "changed" | "unpushed" | "stash" | "not_followed";
export type FinishState = { finished: true; stay: null } | { finished: false; stay: { kind: StayKind; line: string } };

/** What `finished` reads: a stored workspace or its list form (the list keeps every live item, shared/lite-list.ts). */
export type FinishInput = Pick<ListWorkspace, "enable_tracking" | "archived" | "prs" | "obligations" | "batches" | "prActions" | "questions" | "hold"
  | "runtimeBusy" | "backgroundBusy" | "runtimeReason"> & Partial<Pick<ListWorkspace, "mainBusy">> & { finishGit?: FinishGit | null };

/** The Done check's batch (shared/model.ts completionCheck, restated: model.ts imports this file's schema). */
const completionCheck = (b: { tasks: readonly { kind: string }[] }): boolean => b.tasks.length > 0 && b.tasks.every(t => t.kind === "completion");
const stay = (kind: StayKind, line: string): FinishState => ({ finished: false, stay: { kind, line } });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const FINISHED: FinishState = { finished: true, stay: null };

/** Whether the workspace's work is over, or the one plain line why it stays. `git: false` checks all but the git read. */
export function finished(w: FinishInput, opts: { git?: boolean } = {}): FinishState {
  if (!w.enable_tracking || w.archived) return stay("not_followed", "Not followed");
  // 1. Every PR merged or closed. A PR whose state nobody knows (no read, a failed read) keeps the workspace.
  for (const p of w.prs) {
    if (finishedPr(p)) continue;
    const ref = prRef(p.key);
    if (prState(p) === "OPEN") return stay("open_pr", `Open PR ${ref}`);
    return stay("pr_unknown", realPrError(p.error) ? `GitHub didn't answer for ${ref}` : `Waiting to read ${ref}`);
  }
  // 2. No agent at work.
  if (w.hold) return stay("held", "Follow-up is paused here");
  if (w.runtimeBusy || (w.mainBusy !== undefined && w.mainBusy !== null)) return stay("running", "Agent is running");
  if (w.backgroundBusy) return stay("background", "Background work is running");
  if (w.runtimeReason) return stay("waiting", clipText(w.runtimeReason, 80));
  // 3. Nothing armed or unanswered. The Done check (Ready to finish) is not work.
  const live = w.batches.filter(b => !completionCheck(b) && (["pending", "sending", "sent"].includes(b.state) || (["blocked", "uncertain"].includes(b.state) && !b.movedOn)));
  if (live.length) return stay("repairs", live.some(recoveryBatch) ? "Recovery is rebuilding the PR list" : live.some(b => b.state === "pending") ? "Repairs are queued" : "Repairs are with the agent");
  if (w.prActions.some(a => a.state === "sending" || a.state === "uncertain")) return stay("pr_action", "A PR action is in flight");
  const task = followUpObligations(w as Parameters<typeof followUpObligations>[0]).find(o => !finishedTask(o));
  if (task) return stay("task", `Task open: ${clipText(task.title, 70)}`);
  const question = (w.questions ?? []).find(questionOpen);
  if (question) return stay("question", `Question ${question.id} open`);
  if (opts.git === false) return FINISHED;
  // 4. Git safe, from the worker's read. No read yet is not finished.
  const g = w.finishGit;
  if (!g) return stay("git_unread", "Checking git status");
  if (g.state === "unknown") return stay("git_unknown", "Couldn't read git status");
  if (g.changed > 0) return stay("changed", plural(g.changed, "changed file", "changed files"));
  if (g.unpushed > 0) return stay("unpushed", `${plural(g.unpushed, "commit", "commits")} not on the remote`);
  if (g.stash > 0) return stay("stash", plural(g.stash, "stash entry", "stash entries"));
  if (g.state !== "clean") return stay("git_unknown", "Couldn't read git status");
  return FINISHED;
}

/** The one word a finished row reads (declared Done included), decided 12-21: "Finished". */
export const FINISHED_WORD = "Finished";

/**
 * Archive N's confirm (`archive-never-forces`, invariant 087): what Paseo's archive does to these workspaces, in the
 * same words as the row menu's single-workspace confirm (archiveConfirm, shared/row-menu.ts). Git status, all that
 * `finished` reads, doesn't show files git ignores, so it names them (`archive-questions-name-what-is-lost`).
 */
export function archiveAllConfirm(count: number): string {
  return (count === 1 ? [
    "Archive 1 finished workspace?",
    "Its agents stop, its terminals close and it leaves the list. No agent is messaged.",
    "Paseo deletes its worktree folder, if Paseo made it. The branch and its commits stay, but files that are only in that folder are gone for good.",
    "With uncommitted changes it is skipped, never forced.",
    "Paseo can restore it later, without those files.",
  ] : [
    `Archive ${count} finished workspaces?`,
    "Their agents stop, their terminals close and they leave the list. No agent is messaged.",
    "Paseo deletes the worktree folders it owns. The branches and their commits stay, but files that are only in those folders are gone for good.",
    "A workspace with uncommitted changes is skipped, never forced.",
    "Paseo can restore them later, without those files.",
  ]).join("\n");
}

/** One workspace's outcome from Archive N or archive_finished. */
export const archiveOutcomeSchema = lazySchema(() => z.object({
  workspaceId: z.string(), title: z.string(),
  outcome: z.enum(["archived", "blocked", "skipped", "failed"]),
  /** Why it was blocked, skipped or failed; for archived, a folder left on disk. */
  line: z.string().nullable(),
  leftBehind: z.object({ path: z.string(), reason: z.string() }).nullable().optional(),
}));
export type ArchiveOutcome = z.infer<typeof archiveOutcomeSchema>;

/** The toast after Archive N: what was archived, and what stayed and why (first reason only). */
export function archiveResultLine(outcomes: readonly ArchiveOutcome[]): string {
  const archived = outcomes.filter(o => o.outcome === "archived").length;
  const stayed = outcomes.filter(o => o.outcome !== "archived");
  const left = outcomes.filter(o => o.outcome === "archived" && o.leftBehind).length;
  const parts = [archived ? `Archived ${plural(archived, "workspace", "workspaces")}` : "Nothing archived"];
  if (left) parts.push(`${plural(left, "folder", "folders")} left on disk`);
  if (stayed.length) parts.push(`${stayed.length} stayed: ${stayed[0].title} · ${stayed[0].line ?? stayed[0].outcome}`);
  return parts.join(" · ");
}
