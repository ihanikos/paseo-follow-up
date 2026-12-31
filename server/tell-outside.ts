import { parseBranchRef, parsePrKey } from "../shared/forge";
import type { Pr } from "../shared/model";
import type { BranchPr, Tell } from "../shared/tell-me";
import { recordSnapshot } from "./deployment-anchor";
import type { Github } from "./github";
import type { GithubApi } from "./github-api";
import { withGithub } from "./github-usage";
import { ReadBackoff } from "./read-backoff";

/** How often what no workspace follows is looked at: nobody works on it here, so minutes are soon enough. */
export const OUTSIDE_LOOK_MS = 2 * 60_000;
/** Branches per query: one cost-1 connection each. */
const CHUNK = 50;
/** PRs per branch: forks can have the same branch name, and those are left out after the read. */
const PER_BRANCH = 10;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any;
type Branch = { prs: BranchPr[] | null; unread: boolean };

/**
 * What tell_me_when waits on and no workspace follows (docs/wait-for-checks.md#outside): somebody else's PRs, and
 * branches that have none yet. A PR goes through `Github.observe` like any other, with its probes, budget and reserve,
 * and lives only in memory: nothing is registered, and no workspace changes (`a-wait-follows-nothing`). After a restart
 * it is read again. A branch costs its part of one query per account.
 */
export class OutsideReads {
  private prs = new Map<string, Pr>();
  private branches = new Map<string, Branch>();
  private lookedAt = 0;
  private backoff: ReadBackoff;
  constructor(private d: {
    observe: Github["observe"];
    api: Pick<GithubApi, "graphql" | "groups" | "batch">;
    /** GitHub is off on this host. */
    off: () => Promise<unknown>;
    /** The account's budget is low: background reads stop until it resets. */
    resting: (owner: string) => boolean;
    spent: (owner: string, rateLimit: Node) => void;
  }, private now: () => number = Date.now) { this.backoff = new ReadBackoff(now); }

  /** The PR as last read; without a status until its first read. */
  pr(key: string): Pr {
    const { repo, number } = parsePrKey(key) ?? { repo: key, number: 0 };
    return this.prs.get(key) ?? { key, repo, number, stack: key, parent: null, disposition: null, snapshot: null, error: null };
  }
  branch(key: string): Branch { return this.branches.get(key) ?? { prs: null, unread: false }; }
  /** Every wait's outside PRs and branches, at most once in OUTSIDE_LOOK_MS. */
  async look(tells: readonly Tell[], watched: ReadonlyMap<string, number>): Promise<void> {
    const keys = new Set(tells.flatMap(t => t.prs.filter(p => !p.workspaceId).map(p => p.prKey)));
    for (const key of this.prs.keys()) if (!keys.has(key)) this.prs.delete(key);
    for (const key of this.branches.keys()) if (!keys.has(key)) this.branches.delete(key);
    const at = this.now();
    if (!keys.size || at - this.lookedAt >= 0 && at - this.lookedAt < OUTSIDE_LOOK_MS) return;
    this.lookedAt = at;
    await this.read([...keys], watched);
  }
  /** These now: what a call just asked about. */
  async read(keys: readonly string[], watched: ReadonlyMap<string, number>): Promise<void> {
    const branches = keys.filter(k => parseBranchRef(k)), prs = keys.filter(k => !parseBranchRef(k)).map(k => this.pr(k));
    await Promise.all([this.readPrs(prs, watched), this.readBranches(branches)]);
  }
  private async readPrs(prs: Pr[], watched: ReadonlyMap<string, number>): Promise<void> {
    if (!prs.length) return;
    const seen = await this.d.observe(prs, { background: true, watched });
    for (const before of prs) {
      const read = seen.get(before.key); if (!read) continue;
      const pr = { ...before, error: read.error };
      if (read.snapshot) recordSnapshot(pr, read.snapshot, this.now());
      this.prs.set(pr.key, pr);
    }
  }
  private async readBranches(keys: string[]): Promise<void> {
    if (!keys.length || await this.d.off()) return;
    const byOwner = new Map<string, string[]>();
    for (const key of keys) { const owner = key.split("/")[0]!; byOwner.set(owner, [...byOwner.get(owner) ?? [], key]); }
    await Promise.all([...byOwner].map(async ([owner, all]) => {
      if (this.d.resting(owner) || this.backoff.resting(owner)) return;
      const repoOf = (key: string) => parseBranchRef(key)!.repo;
      const repos = [...new Set(all.map(repoOf))];
      for (const group of this.d.api.groups?.(repos) ?? [repos]) {
        const mine = all.filter(k => group.includes(repoOf(k)));
        for (let i = 0; i < mine.length; i += CHUNK) await this.readChunk(owner, mine.slice(i, i + CHUNK), repoOf);
      }
    }));
  }
  private async readChunk(owner: string, keys: string[], repoOf: (key: string) => string): Promise<void> {
    const repos = [...new Set(keys.map(repoOf))];
    const query = `query{rateLimit{cost remaining resetAt limit} ${repos.map((repo, r) => {
      const [o, n] = repo.split("/");
      return `r${r}:repository(owner:${JSON.stringify(o)},name:${JSON.stringify(n)}){${keys.flatMap((k, i) => repoOf(k) === repo ? [`b${i}:pullRequests(headRefName:${JSON.stringify(parseBranchRef(k)!.branch)},first:${PER_BRANCH},orderBy:{field:CREATED_AT,direction:DESC}){nodes{number url state createdAt isCrossRepository viewerDidAuthor}}`] : []).join(" ")}}`;
    }).join(" ")}}`;
    const failed = () => { for (const k of keys) this.branches.set(k, { ...this.branch(k), unread: true }); };
    let payload: Node;
    try { payload = await withGithub({ path: "pr-check" }, () => this.d.api.batch?.(repos, query) ?? this.d.api.graphql(repos[0]!, query, {})); this.backoff.succeeded(owner); }
    catch (error) { this.backoff.failed(owner, error); failed(); return; }
    this.d.spent(owner, payload?.data?.rateLimit);
    keys.forEach((key, i) => {
      const nodes = payload?.data?.[`r${repos.indexOf(repoOf(key))}`]?.[`b${i}`]?.nodes as Node[] | undefined;
      // A fork's branch can have the same name: it counts only when the account that reads opened that PR.
      this.branches.set(key, Array.isArray(nodes) ? { unread: false, prs: nodes.filter(n => n && (!n.isCrossRepository || n.viewerDidAuthor)).map(n => ({ number: n.number, url: n.url, state: n.state, createdAt: n.createdAt })) } : { ...this.branch(key), unread: true });
    });
  }
}
