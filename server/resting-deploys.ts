import type { Pr, Workspace } from "../shared/model";

/** How often resting workspaces' deploys are looked at. */
export const RESTING_DEPLOY_MS = 5 * 60_000;
/** PRs no open task waits for that one round reads: a new deploy costs one compare per PR, so they take turns. */
export const RESTING_DEPLOY_OTHERS = 10;

/** The PRs this workspace's open tasks wait for. */
export const awaitedPrs = (w: Pick<Workspace, "obligations">): Set<string> =>
  new Set(w.obligations.filter(o => o.status !== "done" && o.status !== "waived").flatMap(o => o.afterPrs));
/** A merged PR whose merge commit wasn't seen serving yet. */
export const deployUnseen = (p: Pr): boolean => p.snapshot?.state === "MERGED" && (!p.snapshot.mergeCommit || p.deploymentAnchor?.mergeCommit !== p.snapshot.mergeCommit);

/**
 * Which merged PRs of resting workspaces to ask the deploy check about (invariant 438.3,
 * `a-resting-workspace-still-learns-its-deploy`). The engine's pass reads no PR of a resting workspace, so a deploy
 * that wasn't confirmed before the workspace went to rest stayed that way for good.
 */
export class RestingDeploys {
  private next = 0;
  private asked = new Map<string, number>();
  due(workspaces: readonly Workspace[], checked: (repo: string) => boolean, now: number): Pr[] {
    // A clock set back never holds the next round for longer than its pause.
    if (now < this.next && this.next - now <= RESTING_DEPLOY_MS) return [];
    this.next = now + RESTING_DEPLOY_MS;
    const awaited = new Map<string, Pr>(), others = new Map<string, Pr>();
    for (const w of workspaces) {
      if (!w.dormant || !w.enable_tracking || w.archived) continue;
      const waits = awaitedPrs(w);
      for (const p of w.prs) if (deployUnseen(p) && checked(p.repo)) (waits.has(p.key) ? awaited : others).set(p.key, p);
    }
    for (const key of this.asked.keys()) if (!others.has(key)) this.asked.delete(key);
    const turn = [...others.values()].filter(p => !awaited.has(p.key)).sort((a, b) => (this.asked.get(a.key) ?? 0) - (this.asked.get(b.key) ?? 0)).slice(0, RESTING_DEPLOY_OTHERS);
    for (const p of turn) this.asked.set(p.key, now);
    return [...awaited.values(), ...turn];
  }
}
