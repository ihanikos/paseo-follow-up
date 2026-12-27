import { inQueue, labelQueue, lineMoves, queueCheckOf, statusOnly, type QueueCheck, type QueueState, type RepoQueue } from "../shared/merge-queue";
import { cacheAge } from "../shared/cache-age";
import { latestChecks } from "../shared/latest-checks";
import { prKeyOf } from "../shared/forge";
import type { GithubApi } from "./github-api";
import { withGithub } from "./github-usage";
import { ReadBackoff } from "./read-backoff";

/**
 * What moves while a PR waits in a label queue (invariant 1239): its state, head, base, labels and the queue's own
 * check, asked for by name. The probe (shared/poll.ts) counts checks by state, so it never sees a new title on the same
 * check ("Queued" to "Testing"), and the page's search runs once a minute. One query for every queued PR of an account,
 * the tracked ones and the page's together, so the page and the engine never pay for it twice.
 *
 * A queue Follow-up only shows (invariant 1243.2) rides along while its check runs on the PR: only its line is taken, never
 * the labels, and it is never queued by it.
 */
/** The page is open: its own reads, POLL-spaced by the client (`QUEUED_POLL_MS`), ask again past this age. */
export const LOOKED_AGE_MS = 12_000;
/** An agent waits on a queued PR: every engine tick (15 s). */
export const WAITED_AGE_MS = 12_000;
/** Nobody is looking: every other tick. */
export const UNSEEN_AGE_MS = 27_000;
/** The page was read this recently, so it is open and its reads carry the engine's. */
export const LOOKING_MS = 25_000;
/** The longest the page's answer, or an engine pass with its sends, waits on this read. */
export const LOOK_WAIT_MS = 2_500;
/** PRs per query: about 3 points. */
const CHUNK = 50;

/** One PR in a label queue, or whose queue Follow-up only shows, as its last read has it. `check`: its queue's line then. */
export type QueuedPr = { repo: string; number: number; head: string; base: string; labels?: readonly string[] | null; queue?: RepoQueue | null; state: QueueState | null; check?: QueueCheck | null };
/** What this read said, and when it was asked. `check`: the queue's line, null when the head has no check from it. */
export type QueueRead = { at: number; open: boolean; head: string; base: string; labels: string[]; check: QueueCheck | null };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any;
const same = (a: readonly string[] | null | undefined, b: readonly string[]) => [...a ?? []].map(l => l.toLowerCase()).sort().join("\n") === [...b].map(l => l.toLowerCase()).sort().join("\n");
/** The fields of one PR: labels, and the queue's check as a check run or a status, by its name. */
export function queueFields(check: string | null | undefined): string {
  const name = check ? JSON.stringify(check) : null;
  return `state headRefOid baseRefName labels(first:30){nodes{name}}${name ? ` commits(last:1){nodes{commit{oid checkSuites(first:3,filterBy:{checkName:${name}}){nodes{checkRuns(first:1,filterBy:{checkName:${name},checkType:LATEST}){nodes{name status conclusion title detailsUrl startedAt}}}} status{context(name:${name}){context state description targetUrl}}}}}` : ""}`;
}

export class QueueReads {
  private reads = new Map<string, QueueRead>();
  /** When Follow-up last wrote a PR's labels: a read already on its way then is dropped. */
  private written = new Map<string, number>();
  private page: { rows: QueuedPr[]; at: number } | null = null;
  private running: Promise<void> | null = null;
  private backoff: ReadBackoff;
  /** The head and base a page row was last searched again for, so a search that still has the old one isn't asked in a loop. */
  private searched = new Map<string, string>();
  /**
   * A queued PR left the queue, landed, or its head, base or labels moved: what this read can't settle needs its full read.
   * `search`: the page's rows need theirs too, since one left or an open page's row is of an older head or base.
   */
  onMoved: (keys: string[], search: boolean) => void = () => undefined;
  /** Queries made, for tests and the cost harness. */
  readonly stats = { queries: 0 };
  constructor(private api: Pick<GithubApi, "graphql" | "groups" | "batch">, private d: {
    /** The tracked PRs whose repository has a label queue, or one Follow-up only shows. */
    tracked: () => Promise<QueuedPr[]>;
    /** The PRs an agent waits on. */
    waited: () => ReadonlyMap<string, number>;
    /** The account's budget is low: background reads stop until it resets. */
    resting: (owner: string) => boolean;
    spent: (owner: string, rateLimit: Node) => void;
  }, private now: () => number = Date.now) { this.backoff = new ReadBackoff(now); }

  /** The last answer for a PR, or null when there is none newer than the read `since` (ms) it would correct. */
  of(repo: string, number: number, since: number): QueueRead | null {
    const r = this.reads.get(prKeyOf(repo, number).toLowerCase());
    return r && r.at > since ? r : null;
  }
  /** Follow-up changes a PR's labels (called before the write and once it ended): an answer asked for before that says nothing any more. */
  forget(key: string): void { this.reads.delete(key.toLowerCase()); this.written.set(key.toLowerCase(), this.now()); }
  /** Whether the Pull requests page is open now. */
  looking(): boolean { return !!this.page && cacheAge(this.now(), this.page.at) < LOOKING_MS; }
  /** The page's read: its queued rows, read now unless that was just done. Bounded: past LOOK_WAIT_MS the page answers. */
  async looked(rows: QueuedPr[]): Promise<void> {
    this.page = { rows: rows.filter(moves), at: this.now() };
    if (!this.page.rows.length) return;
    await soon(this.read(LOOKED_AGE_MS));
  }
  /** The engine's, before each pass. While the page is open its reads come first, so this one finds nothing old enough. Bounded like the page's: a later answer is there for the next pass. */
  async tick(): Promise<void> {
    const tracked = (await this.d.tracked()).filter(moves);
    if (!tracked.length) return;
    const waited = this.d.waited();
    const waits = waited.size > 0 && tracked.some(p => waited.has(prKeyOf(p.repo, p.number)));
    await soon(this.read(this.looking() ? LOOKING_MS - 5_000 : waits ? WAITED_AGE_MS : UNSEEN_AGE_MS, tracked));
  }
  private read(age: number, tracked?: QueuedPr[]): Promise<void> {
    return this.running ??= this.run(age, tracked).catch(() => undefined).finally(() => { this.running = null; });
  }
  private async run(age: number, tracked?: QueuedPr[]): Promise<void> {
    const rows = new Map<string, QueuedPr>();
    const own = tracked ?? (await this.d.tracked()).filter(moves);
    for (const p of [...this.looking() ? this.page!.rows : [], ...own]) rows.set(prKeyOf(p.repo, p.number).toLowerCase(), p);
    const now = this.now();
    // One PR old enough takes the rest along: they share the query, and the next one stays a whole interval away.
    if (![...rows.keys()].some(key => now - (this.reads.get(key)?.at ?? 0) >= age)) return;
    for (const key of this.reads.keys()) if (!rows.has(key)) this.reads.delete(key);
    const byOwner = new Map<string, QueuedPr[]>();
    for (const p of rows.values()) { const owner = p.repo.split("/")[0]!; byOwner.set(owner, [...byOwner.get(owner) ?? [], p]); }
    const moved: string[] = []; let search = false;
    const shown = new Map((this.looking() ? this.page!.rows : []).map(p => [prKeyOf(p.repo, p.number).toLowerCase(), p]));
    for (const key of this.searched.keys()) if (!shown.has(key)) this.searched.delete(key);
    await Promise.all([...byOwner].map(async ([owner, prs]) => {
      if (this.d.resting(owner) || this.backoff.resting(owner)) return;
      try {
        const all = [...new Set(prs.map(p => p.repo))];
        const chunks = (this.api.groups?.(all) ?? [all]).flatMap(g => { const mine = prs.filter(p => g.includes(p.repo)); return Array.from({ length: Math.ceil(mine.length / CHUNK) }, (_, i) => mine.slice(i * CHUNK, (i + 1) * CHUNK)); });
        for (const chunk of chunks) {
          const repos = [...new Set(chunk.map(p => p.repo))];
          const query = `query{rateLimit{cost remaining resetAt limit} ${repos.map((repo, r) => {
            const [o, n] = repo.split("/");
            return `r${r}:repository(owner:${JSON.stringify(o)},name:${JSON.stringify(n)}){${chunk.filter(p => p.repo === repo).map(p => `p${p.number}:pullRequest(number:${Math.trunc(p.number)}){${queueFields(p.queue?.check)}}`).join(" ")}}`;
          }).join(" ")}}`;
          const at = this.now(); this.stats.queries++;
          const reply = await withGithub({ path: "pr-check" }, () => this.api.batch?.(repos, query) ?? this.api.graphql(repos[0]!, query, {}));
          this.d.spent(owner, reply?.data?.rateLimit);
          for (const p of chunk) {
            const pr: Node = reply?.data?.[`r${repos.indexOf(p.repo)}`]?.[`p${p.number}`];
            if (!pr || !Array.isArray(pr.labels?.nodes)) continue;
            const key = prKeyOf(p.repo, p.number); const read = readOf(pr, at);
            if ((this.written.get(key.toLowerCase()) ?? 0) >= at) continue;
            this.written.delete(key.toLowerCase());
            this.reads.set(key.toLowerCase(), read);
            const out = !read.open || !!p.queue?.label && has(p.labels, p.queue.label) && !has(read.labels, p.queue.label);
            if (out) search = true;
            const plain = statusOnly(p.queue);
            // A line that finished is read no more, so the full read has to have it.
            const ended = plain && !!read.check?.done;
            const row = shown.get(key.toLowerCase()); const stand = `${read.head} ${read.base}${ended ? " done" : ""}`;
            const older = !!row && (row.head !== read.head || row.base !== read.base || ended) && this.searched.get(key.toLowerCase()) !== stand;
            if (older) { search = true; this.searched.set(key.toLowerCase(), stand); }
            if (out || older || ended || read.head !== p.head || read.base !== p.base || !plain && !same(p.labels, read.labels)) moved.push(key);
          }
        }
        this.backoff.succeeded(owner);
      } catch (error) { this.backoff.failed(owner, error); }
    }));
    if (moved.length) this.onMoved(moved, search);
  }
}
/** `read`, or LOOK_WAIT_MS if that comes first: the read goes on, whoever waited doesn't. */
async function soon(read: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([read, new Promise<void>(done => { timer = setTimeout(done, LOOK_WAIT_MS); timer.unref?.(); })]);
  clearTimeout(timer);
}
const moves = (p: QueuedPr) => labelQueue(p.queue) ? inQueue(p.state) : lineMoves(p.queue, p.check);
const has = (labels: readonly string[] | null | undefined, label: string) => (labels ?? []).some(l => l.trim().toLowerCase() === label.trim().toLowerCase());
function readOf(pr: Node, at: number): QueueRead {
  const commit = pr.commits?.nodes?.[0]?.commit;
  // The commit list can lag behind the head after a push (checks-belong-to-the-current-head): that check is the old head's.
  const mine = commit && (!commit.oid || commit.oid === pr.headRefOid);
  const runs: Node[] = mine ? [...(commit.checkSuites?.nodes ?? []).flatMap((s: Node) => s?.checkRuns?.nodes ?? []), commit.status?.context].filter(Boolean) : [];
  return { at, open: pr.state === "OPEN", head: String(pr.headRefOid ?? ""), base: String(pr.baseRefName ?? ""), labels: pr.labels.nodes.map((l: Node) => String(l?.name ?? "")).filter(Boolean), check: queueCheckOf(latestChecks<Node>(runs).at(-1)) };
}
/**
 * A read corrected by a newer narrow one of the same head and base: its labels, and the queue's line (the line alone
 * where Follow-up only shows the queue). Any other change is the full read's to say.
 */
export function withQueueRead<T extends { labels?: string[]; queueCheck?: QueueCheck; queue?: RepoQueue | null }>(row: T, at: { head: string; base: string }, r: QueueRead | null): T {
  if (!r || !r.open || r.head !== at.head || r.base !== at.base) return row;
  const check = r.check ?? row.queueCheck;
  const plain = statusOnly(row.queue);
  if ((plain || same(row.labels, r.labels)) && check?.title === row.queueCheck?.title && check?.url === row.queueCheck?.url && check?.done === row.queueCheck?.done) return row;
  return { ...row, ...(plain ? {} : { labels: r.labels }), ...(check ? { queueCheck: check } : {}) };
}
