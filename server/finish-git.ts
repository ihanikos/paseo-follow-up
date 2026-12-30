import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { FINISH_GIT_EVERY_MS, MCP_CONFIG, finished, type FinishGit } from "../shared/finish";
import type { Workspace } from "../shared/model";
import type { Store } from "./store";

/**
 * The git part of `finished` (shared/finish.ts): one cheap read of a workspace's checkout, taken by the worker on its
 * own (never through an agent, `archive-never-wakes`), only for workspaces that pass every other check, at most once
 * per FINISH_GIT_EVERY_MS each, a few per pass. A result is written to the workspace only when it changes.
 *
 * What it reads, each git call with an argument array, a timeout and GIT_OPTIONAL_LOCKS=0 (a status never takes the
 * index lock an agent's git may want):
 * - `status --porcelain -z`: changed and untracked paths, `.mcp.json` left out (generated MCP config);
 * - `log HEAD --not --remotes`: commits no remote has. A commit is covered when a merged PR of this branch merged after
 *   it was committed (`squash-merge-is-merged`): after a squash merge and a pruned branch, the branch's own commits are
 *   on no remote but their work is in the default branch;
 * - `stash list`: entries made on this branch (the stash is shared by every worktree of a repository).
 * Anything that fails reads `unknown` (`finished-fails-closed`).
 */
export type GitRun = (cwd: string, args: string[]) => Promise<string>;
const GIT_TIMEOUT_MS = 5_000;
export const runGit: GitRun = (cwd, args) => new Promise((resolve, reject) => execFile("git", ["-C", cwd, ...args], { timeout: GIT_TIMEOUT_MS, maxBuffer: 4 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } },
  (error, stdout) => error ? reject(error) : resolve(String(stdout))));

/** Merged PRs of a workspace as the git read needs them: the branch each came from and when it merged. */
export type MergedHead = { branch: string; mergedAt: number };
export function mergedHeads(w: Pick<Workspace, "prs">): MergedHead[] {
  return w.prs.flatMap(p => p.snapshot?.state === "MERGED" && p.snapshot.headBranch && p.snapshot.mergedAt && Number.isFinite(Date.parse(p.snapshot.mergedAt))
    ? [{ branch: p.snapshot.headBranch, mergedAt: Date.parse(p.snapshot.mergedAt) }] : []);
}

/** Changed paths from `status --porcelain -z`: each entry is "XY path", a rename or copy followed by its old path. */
export function statusPaths(out: string): { path: string; untracked: boolean }[] {
  const parts = out.split("\0");
  const paths: { path: string; untracked: boolean }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    paths.push({ path: entry.slice(3), untracked: xy === "??" });
    if (xy[0] === "R" || xy[0] === "C") i++;
  }
  return paths;
}

/** One read of a checkout. `now` stamps the result. */
export async function readFinishGit(cwds: readonly string[], merged: readonly MergedHead[], now: number, git: GitRun = runGit): Promise<FinishGit> {
  const at = new Date(now).toISOString();
  const unknown = (reason: string): FinishGit => ({ at, state: "unknown", changed: 0, unpushed: 0, stash: 0, reason });
  let cwd: string | null = null;
  for (const c of cwds) if (await stat(c).then(s => s.isDirectory(), () => false)) { cwd = c; break; }
  if (!cwd) return unknown(cwds.length ? "The workspace's folder is gone" : "No folder known for the workspace");
  let top: string;
  try { top = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim(); }
  catch {
    // A folder that isn't a git checkout has nothing in git to lose; any other failure is unknown.
    const inside = await git(cwd, ["rev-parse", "--is-inside-work-tree"]).then(() => true, () => false);
    return inside ? unknown("git rev-parse failed") : { at, state: "clean", changed: 0, unpushed: 0, stash: 0, noGit: true };
  }
  try {
    const paths = statusPaths(await git(top, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]));
    const mcp = paths.filter(p => p.path === MCP_CONFIG);
    const changed = paths.length - mcp.length;
    const branch = (await git(top, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    const covers = merged.filter(m => m.branch === branch).reduce((n, m) => Math.max(n, m.mergedAt), -Infinity);
    const log = (await git(top, ["log", "--format=%H %ct", "HEAD", "--not", "--remotes"])).split("\n").filter(Boolean);
    const unpushed = log.filter(line => { const ct = Number(line.split(" ")[1]) * 1_000; return !Number.isFinite(ct) || ct > covers; }).length;
    const stash = branch === "HEAD" ? 0 : (await git(top, ["stash", "list", "--format=%gs"])).split("\n").filter(s => s.startsWith(`WIP on ${branch}:`) || s.startsWith(`On ${branch}:`)).length;
    const dirty = changed > 0 || unpushed > 0 || stash > 0;
    return { at, state: dirty ? "dirty" : "clean", changed, unpushed, stash, ...(mcp.length && !changed && mcp.every(p => !p.untracked) ? { mcpOnly: true } : {}) };
  } catch (error) {
    return unknown(error instanceof Error && /timed out|ETIMEDOUT|SIGTERM/.test(error.message) ? "git took too long" : "git status failed");
  }
}

/** Two reads say the same (the time aside). */
export const sameGit = (a: FinishGit | null | undefined, b: FinishGit | null | undefined): boolean =>
  !!a && !!b && a.state === b.state && a.changed === b.changed && a.unpushed === b.unpushed && a.stash === b.stash && !!a.mcpOnly === !!b.mcpOnly && !!a.noGit === !!b.noGit && (a.reason ?? "") === (b.reason ?? "");

/** Restores a tracked `.mcp.json` to its committed copy (`git checkout -- .mcp.json`): generated config, no work in it. */
export async function restoreMcpConfig(cwds: readonly string[], git: GitRun = runGit): Promise<boolean> {
  for (const c of cwds) {
    if (!await stat(c).then(s => s.isDirectory(), () => false)) continue;
    try { const top = (await git(c, ["rev-parse", "--show-toplevel"])).trim(); await git(top, ["checkout", "--", MCP_CONFIG]); return true; } catch { return false; }
  }
  return false;
}

export type FinishGitDeps = {
  snapshot: () => Promise<{ workspaces: readonly Workspace[] }>;
  /** The workspace's root agents' folders (PaseoGateway.workspaceCwds: the agent list already in hand). */
  cwds: (workspaceId: string) => readonly string[];
  /** Stores a changed result on the workspace. */
  write: (workspaceId: string, git: FinishGit) => Promise<void>;
  now?: () => number;
  git?: GitRun;
};

/** Reads at most this many checkouts per pass, one at a time. */
export const FINISH_GIT_PER_PASS = 6;

/** Stores one read. It hands nothing back: a mutation's return value is copied for its caller, so returning the state would copy all of it. */
export const writeFinishGit = (store: Pick<Store, "mutate">) => async (id: string, git: FinishGit): Promise<void> => {
  await store.mutate(state => { const w = state.workspaces.find(x => x.id === id); if (w) w.finishGit = git; });
};

export class FinishGitReader {
  private last = new Map<string, number>();
  private running = false;
  constructor(private deps: FinishGitDeps) {}
  private now() { return this.deps.now?.() ?? Date.now(); }

  /** Workspaces worth a read: followed, live, and finished but for git (or declared Done: Archive N offers those too). */
  static candidate(w: Workspace): boolean {
    return w.enable_tracking && !w.archived && (!!w.completion || finished(w, { git: false }).finished);
  }

  /** After each engine pass: read the due candidates, oldest read first. */
  async evaluate(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const now = this.now();
      const state = await this.deps.snapshot();
      const due = state.workspaces.filter(w => FinishGitReader.candidate(w) && now - (this.last.get(w.id) ?? -Infinity) >= FINISH_GIT_EVERY_MS)
        .sort((a, b) => (this.last.get(a.id) ?? 0) - (this.last.get(b.id) ?? 0)).slice(0, FINISH_GIT_PER_PASS);
      for (const w of due) await this.read(w);
      const live = new Set(state.workspaces.map(w => w.id));
      for (const id of this.last.keys()) if (!live.has(id)) this.last.delete(id);
    } finally { this.running = false; }
  }

  /** Reads one workspace now (Archive re-reads right before its call) and stores a change. */
  async read(w: Workspace, cwds = this.deps.cwds(w.id)): Promise<FinishGit> {
    const now = this.now();
    this.last.set(w.id, now);
    const git = await readFinishGit(cwds, mergedHeads(w), now, this.deps.git);
    if (!sameGit(w.finishGit, git)) await this.deps.write(w.id, git);
    return sameGit(w.finishGit, git) ? w.finishGit! : git;
  }
}
