import type { Pr, State, Workspace } from "../shared/model";
import { samePrKey } from "../shared/forge";
import { releasesWanted } from "../shared/wait-wakes";

/** A repository's releases are read at most this often, and only while a waiting task needs one. */
export const PR_RELEASE_GAP_MS = 10 * 60_000;
/** How many of a repository's newest releases one read takes. */
const RELEASES_READ = 30;
/** At most this many "does this version contain this PR" questions per pass; the rest come with the next one. */
export const CONTAINS_PER_PASS = 10;
type Release = { version: string; at: number };

/**
 * Which published version a merged PR is in (`Pr.release`), for tasks that wait for it. A version counts when its tag
 * contains the PR's merge commit, asked of GitHub: a hotfix cut from an older version is newer than the merge without
 * having it. The first one that does is the answer, pre-releases included, and never changes again.
 */
export class PrReleases {
  private readAt = new Map<string, number>();
  /** Until when a repository that failed to answer is left alone. */
  private quietUntil = new Map<string, number>();
  private lists = new Map<string, Release[]>();
  /** `<merge commit>@<repository>@<version>` that don't contain it. */
  private without = new Set<string>();
  constructor(private deps: {
    /** One GitHub REST read. */
    rest: (repo: string, path: string) => Promise<unknown>;
    /** Whether GitHub hosts this repository's releases. */
    github: (repo: string) => boolean;
    mutate: (workspaceId: string, work: (w: Workspace) => void) => Promise<unknown>;
    now?: () => number;
  }) {}
  private now(): number { return (this.deps.now ?? Date.now)(); }

  /** Whether the repository publishes releases at all; null when it couldn't be read. */
  async publishes(repo: string): Promise<boolean | null> {
    if (!this.deps.github(repo)) return false;
    try { return !!(this.lists.get(repo) ?? await this.read(repo)).length; } catch { return null; }
  }

  /** Reads what waiting tasks need and records it. A failed read changes nothing and is tried again after the gap. */
  async pass(state: State, wakes = true): Promise<void> {
    const now = this.now(), wanted = releasesWanted(state.workspaces, now, wakes);
    // Answers about a commit no task waits for any more are forgotten.
    const commits = new Set(wanted.map(p => p.snapshot!.mergeCommit!));
    for (const k of this.without) if (!commits.has(k.slice(0, k.indexOf("@")))) this.without.delete(k);
    if (!wanted.length) return;
    const asked = { left: CONTAINS_PER_PASS };
    const found = new Map<string, NonNullable<Pr["release"]>>();
    for (const repo of new Set(wanted.map(p => p.repo))) {
      if (now < (this.quietUntil.get(repo) ?? -Infinity)) continue;
      const prs = wanted.filter(p => p.repo === repo);
      if (!this.deps.github(repo)) { for (const p of prs) found.set(p.key, { state: "none" }); continue; }
      try {
        if (now - (this.readAt.get(repo) ?? -Infinity) >= PR_RELEASE_GAP_MS) { this.readAt.set(repo, now); this.lists.set(repo, await this.read(repo)); }
        const list = this.lists.get(repo);
        if (!list) continue;
        for (const p of prs) { const r = await this.first(p, list, asked); if (r) found.set(p.key, r); }
      } catch (error) { this.quietUntil.set(repo, now + PR_RELEASE_GAP_MS); console.warn(`[follow-up] couldn't read the releases of ${repo}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    for (const w of state.workspaces) {
      const mine = w.prs.filter(p => { const r = found.get(p.key); return r && p.release?.state !== "out" && JSON.stringify(r) !== JSON.stringify(p.release); }).map(p => p.key);
      if (mine.length) await this.deps.mutate(w.id, w => { for (const p of w.prs) if (mine.some(k => samePrKey(k, p.key)) && p.release?.state !== "out") p.release = found.get(p.key)!; });
    }
  }

  private async read(repo: string): Promise<Release[]> {
    const list = await this.deps.rest(repo, `repos/${repo}/releases?per_page=${RELEASES_READ}`) as { tag_name?: string; published_at?: string | null; draft?: boolean }[] | null;
    return (list ?? []).flatMap(r => { const at = Date.parse(r.published_at ?? ""); return !r.draft && r.tag_name && Number.isFinite(at) ? [{ version: r.tag_name, at }] : []; }).sort((a, b) => a.at - b.at);
  }

  /** The first version that contains the PR, `waiting` while none does. Null: not every newer version could be asked yet. */
  private async first(p: Pr, list: readonly Release[], asked: { left: number }): Promise<NonNullable<Pr["release"]> | null> {
    if (!list.length) return { state: "none" };
    const commit = p.snapshot!.mergeCommit!, mergedAt = Date.parse(p.snapshot!.mergedAt ?? p.snapshot!.observedAt);
    for (const r of list) {
      const key = `${commit}@${p.repo}@${r.version}`;
      if (r.at < mergedAt || this.without.has(key)) continue;
      if (asked.left-- <= 0) return null;
      // From the version to the commit: "behind" is a commit the version has, and that answer carries no changed files.
      // 404: the tag or the commit is gone, an answer about this pair alone. Anything else is the repository's, and quiets it.
      const c = await this.deps.rest(p.repo, `repos/${p.repo}/compare/${encodeURIComponent(r.version)}...${encodeURIComponent(commit)}?per_page=1`)
        .catch((error: { status?: number } | null) => { if (error?.status === 404) return null; throw error; }) as { status?: string } | null;
      if (c?.status === "behind" || c?.status === "identical") return { state: "out", version: r.version, at: new Date(r.at).toISOString() };
      this.without.add(key);
    }
    return { state: "waiting" };
  }
}
