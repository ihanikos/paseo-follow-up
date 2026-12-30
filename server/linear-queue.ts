import { unrecognizedLine } from "../shared/brief-sources";
import { join } from "node:path";
import { JsonFileStore } from "./json-file-store";
import { readError, linearMissing } from "./linear-issues";
import { SourceOffError } from "./source-tools";
import type { LinearIssue } from "../shared/linear-issues";
import { cacheAge } from "../shared/cache-age";
import { holderOf } from "../shared/issue-workspace";
import {
  BRIEF_SETTINGS_DEFAULT, QUEUE, briefSince, byUrgency, changeLine, changesSince, current, diffSweeps, emptyQueueFile, issueId, issueOrg, keyOfRef, sameRef, leftCause, leftKeys, markSeen, mayBeSame, missedRead, morningDue,
  openedByYou, priorityName, pruneLog, queueFileSchema, queueIssues, raisedNeeds, refsOf, snapshotIssues, startForOlderApp, toQueueIssue, workdaySince, zoned,
  type BriefSettings, type RaisedNeed, type Clock, type LogEntry, type QueueChange, type QueueFile, type QueueIssue, type Sweep, type SweepTrigger,
} from "../shared/linear-queue";

export class LinearQueueStore extends JsonFileStore<QueueFile> {
  constructor(directory: string) {
    super({ path: join(directory, "linear-queue.json"), schema: queueFileSchema as never, empty: emptyQueueFile });
  }
}

/** The slice of the Linear reader (server/linear-issues.ts) a sweep uses. Each read names the server it goes to. */
export type QueueReader = {
  /** Every Linear server the host has, by name. Absent: one, unnamed. */
  servers?(): Promise<string[]>;
  /** The same, turned on or not, as last found, asking the host nothing; empty before the first look. */
  found?(): string[];
  /** What `servers` last answered, asking the host nothing. */
  lastServers?(): Promise<string[]>;
  /** What serves them now. */
  host?(): SourceHost | null;
  /** Which of these nothing says were removed; `from`: what served each. */
  configured?(servers: readonly string[], from: (server: string) => SourceHost): Promise<string[]>;
  /** The connected ones that were read before (`known`) or look like Linear, but whose tools aren't recognized. */
  unrecognized?(known: readonly string[]): Promise<string[]>;
  queuePage(state: string, cursor: string | null, limit?: number, server?: string | null): Promise<{ issues: LinearIssue[]; next: string | null; readable: boolean; whole: boolean }>;
  leftIssue(key: string, server?: string | null): Promise<LinearIssue | null>;
  /** The developer's Linear user id on that server; read once, cached in the store. */
  viewerId(server?: string | null): Promise<string | null>;
  /** The organization that server is signed in to (null: nothing on it says). */
  organization?(server: string): Promise<string | null>;
};

export type LinearQueueDeps = {
  store: LinearQueueStore;
  linear: QueueReader;
  settings?: () => Promise<BriefSettings>;
  /** Settings -> Connections' switches: a Linear server turned off isn't read. */
  allowed?: () => Promise<((server: string) => boolean) | undefined>;
  clock: () => Promise<Clock>;
  /** Workspaces by Linear key (unarchived, with the key linked): "has a workspace" in the queue view. */
  workspaces?: () => Promise<Map<string, { workspaceId: string; title: string }>>;
  /** The governor: background sweeps (the morning one) wait while this is true. */
  tight?: () => Promise<boolean> | boolean;
  now?: () => number;
  onChange?: () => void;
  log?: (line: string) => void;
};

/** A cut-off page is read again with fewer issues; past the last size the sweep is partial. */
const RETRY_LIMITS = [10, 5] as const;
/** How long `sweep_queue` and Sweep now wait for a sweep before answering "still sweeping". */
export const SWEEP_WAIT_MS = 45_000;

type SourceHost = QueueFile["sources"][string]["host"];
/** One server's part of a sweep: what its pages held, and whether they were all read (`why` not). */
type Walk = { server: string | null; issues: QueueIssue[]; whole: boolean; failed: boolean; why: string | null; pages: number; reads: number };
const orgsOf = (list: readonly { url: string | null }[]) => new Set(list.flatMap(i => issueOrg(i.url) ?? []));
/**
 * The log once a server is off or removed: its changes go with its issues. One on an issue another server lists (`kept`)
 * stays and is that server's now. An entry from before servers were kept is its organization's.
 */
function logAfter(log: readonly LogEntry[], before: readonly QueueIssue[], kept: readonly QueueIssue[], gone: (server: string) => boolean): LogEntry[] {
  const listed = new Map(kept.map(i => [issueId(i), i])), here = orgsOf(kept), lost = orgsOf(before.filter(i => i.source && gone(i.source)));
  return log.flatMap(e => {
    const now = listed.get(issueId(e)), org = issueOrg(e.url);
    return now ? { ...e, source: now.source } : (e.source ? gone(e.source) : org && lost.has(org) && !here.has(org)) ? [] : e;
  });
}
const whyFailed = (e: unknown) => linearMissing(e) ? "Linear isn't connected." : readError(e);

export type SweepResult = { ok: boolean; complete: boolean; total: number; pages: number; reads: number; changes: number; error: string | null; durationMs: number; trigger: SweepTrigger; /** No Linear server is on, or none is there: nothing to read, and nothing failed. */ off?: boolean; /** Each server's own outcome. */ sources: NonNullable<LastSweep["sources"]> };
/** `sources`: each server's own outcome, by name. */
export type LastSweep = { at: string; ok: boolean; error: string | null; sources?: Record<string, { ok: boolean; error: string | null }> };
export type QueueFilter = "all" | "no-workspace" | "changed";
export type QueueView = {
  status: {
    sweptAt: string | null; complete: boolean | null; running: boolean; total: number;
    last: QueueFile["last"];
    /** "showing Friday 18:00's": the snapshot is older than the last attempt, which failed or was partial. */
    stale: boolean;
    timeZone: string; sweepAt: string;
  };
  since: string | null;
  changes: (QueueChange & { line: string; workspace: { workspaceId: string; title: string } | null })[];
  /** Each issue with its workspace, its change since, and `openedByYou`: its creator is the developer (null: can't tell). */
  groups: { priority: number; name: string; count: number; issues: (QueueIssue & { workspace: { workspaceId: string; title: string } | null; change: string | null; openedByYou: boolean | null; })[] }[];
  counts: { all: number; noWorkspace: number; changed: number };
  more: number;
  /** Decision Q8: raises to Urgent or High on issues with no workspace, not dismissed. Home shows them in Needs you. */
  raised: RaisedNeed[];
};

/**
 * The Morning brief's Linear queue (docs/morning-brief.md). One sweep at a time reads every page of the developer's
 * issues in the queue's states, on every Linear server the host has (every-linear-server-feeds-the-queue; the-queue-is-whole:
 * or says it is partial, and a partial sweep never replaces a whole one), diffs it against the last complete sweep, and logs the changes for 14 days. It runs at the workday's sweep time
 * (from the worker's existing 15 s loop: the-brief-has-one-timer), when the brief is opened on a snapshot older than
 * 6 h, and on Sweep now; never otherwise.
 */
export class LinearQueue {
  private running: Promise<SweepResult> | null = null;
  constructor(private d: LinearQueueDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }
  private settings() { return this.d.settings?.() ?? Promise.resolve(BRIEF_SETTINGS_DEFAULT); }
  isRunning() { return !!this.running; }
  read(): Promise<QueueFile> { return this.d.store.read(); }
  /**
   * The file as everyone but a sweep reads it: a server turned off since the last sweep is out of it at once, its issues
   * and changes with it, and on again before the next one it is back as it was. Every server off: no snapshot.
   */
  private async shown(): Promise<QueueFile> { const [file, allowed] = await Promise.all([this.read(), this.d.allowed?.()]); return this.without(file, allowed); }
  private without(file: QueueFile, allowed: ((server: string) => boolean) | undefined): QueueFile {
    // One from before servers were kept names none: whether any is on is said by what was found, else by the last sweep
    // that found every one off. No host is asked: Home reads this.
    const known = [Object.keys(file.sources), this.d.linear.found?.() ?? [], file.last?.off ?? []].find(names => names.length) ?? [];
    if (!allowed || known.every(allowed)) return file;
    if (!known.some(allowed)) return { ...file, sweeps: [], log: [] };
    const sweeps = file.sweeps.map(s => ({ ...s, issues: Object.fromEntries(Object.entries(s.issues).flatMap(([name, i]) => {
      const source = i.source && [i.source, ...i.also ?? []].find(allowed);
      return !i.source ? [[name, i]] : source ? [[name, { ...i, source }]] : [];
    })) }));
    // The changes a sweep would leave.
    const log = logAfter(file.log, Object.values(current(file)?.issues ?? {}), Object.values(current({ ...file, sweeps })?.issues ?? {}), s => !allowed(s));
    return { ...file, sweeps, log };
  }

  /** The worker's loop: the morning sweep once a workday after the sweep time, the governor permitting. Cheap when not due. */
  async tick(): Promise<SweepResult | null> {
    if (this.running) return null;
    const [file, settings, clock] = await Promise.all([this.read(), this.settings(), this.d.clock()]);
    const now = this.now();
    if (!morningDue(file, now, clock, settings.sweepAt)) return null;
    if (await this.d.tight?.()) return null; // still due: the next tick tries again
    const day = zoned(now, clock.timeZone).day;
    await this.d.store.mutate(f => { f.morningDay = day; });
    return this.sweep("morning");
  }

  /** One sweep; a second caller joins the one in flight. */
  sweep(trigger: SweepTrigger): Promise<SweepResult> {
    if (this.running) return this.running;
    this.running = this.once(trigger).finally(() => { this.running = null; this.d.onChange?.(); });
    this.d.onChange?.();
    return this.running;
  }

  /** Sweep now (the button or `sweep_queue`): waits up to `waitMs`, then answers that it is still sweeping. */
  async sweepNow(trigger: SweepTrigger, waitMs = SWEEP_WAIT_MS): Promise<SweepResult | { running: true }> {
    const run = this.sweep(trigger);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const late = new Promise<{ running: true }>(resolve => { timer = setTimeout(() => resolve({ running: true }), waitMs); });
    try { return await Promise.race([run, late]); } finally { if (timer) clearTimeout(timer); }
  }

  /**
   * Every page of every queue state on one server, PAGE_SIZE at a time; a cut-off page is re-read smaller. The states are
   * read side by side, so every state's first page is asked at once and the agent reader makes the usual queue one turn
   * (a-morning-is-one-read); each state then follows its own cursor. Never throws: a failure is the walk's `why`.
   */
  private async walk(server: string | null, states: readonly string[]): Promise<Walk> {
    const w: Walk = { server, issues: [], whole: true, failed: false, why: null, pages: 0, reads: 0 };
    const found: QueueIssue[][] = states.map(() => []);
    let stop = false;
    const cut = (why: string) => { stop = true; w.whole = false; w.why ??= why; };
    try {
      await Promise.all(states.map(async (state, n) => {
        let cursor: string | null = null;
        for (;;) {
          if (stop) return;
          if (w.pages >= QUEUE.pagesMax) { cut(`partial: ${QUEUE.pagesMax * 25}+ issues`); return; }
          w.pages++;
          let page = await this.d.linear.queuePage(state, cursor, undefined, server); w.reads++;
          for (const limit of RETRY_LIMITS) {
            if (page.whole) break;
            page = await this.d.linear.queuePage(state, cursor, limit, server); w.reads++;
          }
          if (!page.readable && !page.issues.length) throw new Error("Linear's reply couldn't be read.");
          for (const i of page.issues) if (i.stateType !== "completed" && i.stateType !== "canceled") found[n].push(toQueueIssue(i, server));
          if (!page.whole) { cut("partial: a page came back cut off"); return; }
          if (!page.next) return;
          cursor = page.next;
        }
      }));
      // An issue that changed state mid-walk is in two states' pages: the later state's row stands.
      w.issues = [...new Map(found.flat().map(i => [issueId(i), i])).values()];
    } catch (e) { stop = true; return { ...w, issues: [], whole: false, failed: true, why: whyFailed(e) }; }
    return w;
  }

  private async once(trigger: SweepTrigger): Promise<SweepResult> {
    const started = this.now();
    const at = new Date(started).toISOString();
    const [settings, file] = await Promise.all([this.settings(), this.read()]);
    // The days a sweep ran and no host named it, this one too. Time in which nobody asked (asleep, off, a clock jump) is none.
    const silent = (s: string) => { const n = file.sources[s].silent; return n ? n + Number(file.last?.at.slice(0, 10) !== at.slice(0, 10)) : 1; };
    const heard = (s: string) => silent(s) <= QUEUE.logDays;
    let walks: Walk[] = [], down: string[] = [], gone: string[] = [], absent: string[] = [], unnamed: string[] | null = null, host: SourceHost, odd: string[] = [], none = false, unread = false, error: string | null = null, lost: { why: unknown } | null = null, foundOff = file.last?.off, allowed: (server: string) => boolean = () => true;
    try {
      allowed = await this.d.allowed?.() ?? allowed;
      // A host that can't say what it has leaves what was known and its switches: a server turned off is off all the same.
      let named: string[] | undefined;
      try { named = await this.d.linear.servers?.(); } catch (why) { lost = { why }; named = [...Object.keys(file.sources), ...this.d.linear.found?.() ?? [], ...file.last?.off ?? []]; }
      unnamed = Object.keys(file.sources).filter(s => lost || !named?.includes(s));
      host = this.d.linear.host?.() ?? undefined;
      const servers: (string | null)[] = named ? named.filter(allowed) : [null];
      odd = lost ? [] : await this.d.linear.unrecognized?.(Object.keys(file.sources)) ?? [];
      // A server read before that isn't listed now is off (its switch), removed (what served it says so, `configured`) or,
      // when nothing can tell, down: its issues stay until a host names it again, at most for `QUEUE.logDays` days with a
      // sweep (also while no host can be asked).
      absent = Object.keys(file.sources).filter(s => !servers.includes(s) || lost && !heard(s));
      const off = gone = absent.filter(s => !allowed(s));
      const recent = absent.filter(s => !off.includes(s) && heard(s));
      down = recent.length ? await this.d.linear.configured?.(recent, s => file.sources[s].host) ?? recent : [];
      gone = absent.filter(s => !down.includes(s));
      // A snapshot from before servers were kept is shown to nobody while each one the host found is off (`shown`), but
      // it stays: nothing says there was no other.
      const found = Object.keys(file.sources).length ? [] : this.d.linear.found?.() ?? [], allOff = found.length > 0 && !found.some(allowed);
      if (found.length) foundOff = allOff ? found : undefined;
      // No server is left to answer for any issue: the queue empties, never yesterday's snapshot of what was turned off.
      unread = !servers.length && !down.length && (!lost || named!.length > 0);
      none = unread && !!absent.length;
      if (unread) throw new Error(named!.length || off.length || allOff ? "Linear is turned off in Sources." : odd.length ? unrecognizedLine("linear") : "Linear tools not found.");
      if (lost) throw lost.why;
      walks = await Promise.all(servers.map(s => this.walk(s, settings.states)));
      // Another host took over part way: which one served a read isn't known, so each server keeps what it had.
      if (this.d.linear.host?.() !== host) host = undefined;
    } catch (e) { error = whyFailed(e); }
    // What served a server is what last read it; one with nothing read yet is only its lister's to call removed.
    const servedBy = (w: Walk): SourceHost => {
      const was = file.sources[w.server!];
      return (!w.failed || !was?.at && !Object.values(current(file)?.issues ?? {}).some(i => i.source === w.server)) && host || was?.host;
    };
    let reads = walks.reduce((n, w) => n + w.reads, 0);
    // The developer's Linear id on each server, read once and cached: lookups compare it with an issue's assignee, and the
    // queue screen with each issue's creator ("opened by you"). It is also which account a connection is.
    const viewers = new Map<string | null, string | null>(walks.map(w => [w.server, w.server ? file.sources[w.server]?.viewer ?? null : file.viewer]));
    const identify = (which: (w: Walk) => boolean) => Promise.all(walks.filter(w => !w.failed && !viewers.get(w.server) && which(w)).map(async w => {
      try { viewers.set(w.server, await this.d.linear.viewerId(w.server)); reads++; } catch { /* asked again next sweep */ }
    }));
    await identify(w => absent.length > 0 || w.issues.some(i => i.creatorId));
    // A server that is gone and one that is here on the same account are one connection (renamed, or two to one account):
    // the one that is here has its issues. No account known: a server first read whole now, listing its organization
    // (never for one turned off). One removed while a new server's first read hasn't said whose it is may be that one:
    // it counts as down, not gone, until that read. Only a server first tried when this one was no longer listed is new.
    // What shows now: the last whole snapshot, or before any the partial one.
    const before = file.sweeps.find(s => s.complete) ?? current(file);
    const moved = new Map<string, string>();
    for (const s of absent) {
      const { viewer: me, away } = file.sources[s], had = orgsOf(Object.values(before?.issues ?? {}).filter(i => i.source === s));
      const maybe = !allowed(s) ? [] : walks.filter(w => {
        const was = w.server ? file.sources[w.server] : null;
        return w.server && !was?.at && (!was || !!away && !!was.since && was.since >= away) && !(me && viewers.get(w.server));
      });
      const lists = (w: Walk) => [...orgsOf(w.issues)].some(o => had.has(o));
      const to = walks.find(w => w.server && me && viewers.get(w.server) === me)
        ?? maybe.find(w => w.whole && lists(w));
      if (to) moved.set(s, to.server!);
      else if (!down.includes(s) && heard(s) && maybe.some(w => !w.whole && (!orgsOf(w.issues).size || !had.size || lists(w)))) down.push(s);
    }
    down = down.filter(s => !moved.has(s));
    gone = gone.filter(s => !moved.has(s) && !down.includes(s));
    // An issue goes by its server's new name, or by another server that lists it when its own is gone.
    const listed = new Map(walks.flatMap(w => w.issues).map(i => [issueId(i), i.source]));
    // One that lists it but can't be read now is known from the last snapshot (`also`).
    const alive = new Set([...Object.keys(file.sources), ...walks.map(w => w.server!)].filter(s => !gone.includes(s)));
    const servers = (i: QueueIssue) => [i.source, ...i.also ?? []].flatMap(s => { const now = s && (moved.get(s) ?? s); return now && alive.has(now) ? [now] : []; });
    const others = new Map(Object.values(before?.issues ?? {}).map(i => [issueId(i), servers(i)[0]]));
    const rehome = <T extends Pick<QueueIssue, "key" | "url"> & { source?: string | null }>(i: T): T => {
      const to = i.source && (moved.get(i.source) ?? (gone.includes(i.source) ? listed.get(issueId(i)) ?? others.get(issueId(i)) : null));
      return to ? { ...i, source: to } : i;
    };
    /** An issue of a snapshot: who else lists it goes by its new name too, and nobody that is gone does. */
    const rehomed = (i: QueueIssue): QueueIssue => {
      const { also: _, ...now } = rehome(i), also = [...new Set(servers(i))].filter(s => s !== now.source);
      return also.length ? { ...now, also } : now;
    };
    // Which servers are on or still set up decides what stays, whatever this sweep's reads came to: a server that is
    // gone takes its issues and their changes out of every snapshot kept, and a moved one's go by its new name.
    const here = (i: QueueIssue) => !i.source || !gone.includes(i.source);
    const prune = (s: Sweep): Sweep => ({ ...s, issues: Object.fromEntries(Object.entries(s.issues).map(([name, i]) => [name, rehomed(i)] as const).filter(([, i]) => here(i))) });
    const leave = (f: QueueFile) => {
      if (unnamed) for (const [s, x] of Object.entries(f.sources)) x.silent = unnamed.includes(s) ? silent(s) : undefined;
      if (!absent.length) return;
      f.sweeps = f.sweeps.map(prune);
      f.log = logAfter(f.log.map(rehome), Object.values(before?.issues ?? {}), Object.values(current(f)?.issues ?? {}), s => gone.includes(s));
      for (const s of [...gone, ...moved.keys()]) delete f.sources[s];
      for (const s of absent) if (f.sources[s]) f.sources[s].away ??= at;
    };
    const complete = !error && !down.length && walks.every(w => w.whole);
    const pages = walks.reduce((n, w) => n + w.pages, 0);
    // What went wrong, each server named when there are several.
    const outcomes = [...walks.map(w => ({ server: w.server, why: w.why, ok: !w.failed })), ...down.map(server => ({ server: server as string | null, why: (odd.includes(server) ? unrecognizedLine("linear") : "Linear isn't connected.") as string | null, ok: false }))];
    const partial = outcomes.filter(o => o.why).map(o => outcomes.length > 1 && o.server ? `${o.server}: ${o.why}` : o.why).join(" · ") || null;
    const sources = Object.fromEntries(outcomes.flatMap(o => o.server ? [[o.server, { ok: o.ok, error: o.why }]] : []));
    // The host couldn't be asked: each server kept failed with it (its row in Sources is where it is turned off).
    if (error && !none) for (const s of Object.keys(file.sources)) if (!gone.includes(s) && !moved.has(s)) sources[s] ??= { ok: false, error };
    if (!error && outcomes.every(o => !o.ok)) error = partial;
    // When each server was last read whole, under any name it had or by another connection to its account.
    const readAt = (server: string | null) => server ? file.sources[server]?.at ?? Object.entries(file.sources).find(([s, x]) => x.at && (moved.get(s) === server || x.viewer && x.viewer === viewers.get(server)))?.[1].at ?? null : null;
    /** What is kept of a server this sweep asked, whatever its read came to. */
    const record = (w: Walk): QueueFile["sources"][string] => {
      const read = w.whole ? at : readAt(w.server);
      return { at: read, viewer: viewers.get(w.server) ?? null, host: servedBy(w), ...(read ? {} : { since: file.sources[w.server!]?.since ?? at }) };
    };
    if (error) {
      // A failed sweep keeps the last complete snapshot; the status says which one is showing.
      await this.d.store.mutate(f => {
        // Off is remembered (a host that lists only what's on can't say so), its reads aren't.
        if (none) { f.sweeps = []; f.log = []; f.sources = Object.fromEntries(gone.filter(s => !allowed(s)).map(s => [s, { at: null, viewer: f.sources[s]?.viewer ?? null, since: at, host: f.sources[s]?.host }])); }
        else {
          leave(f);
          // Not in a file from before servers were kept: its first whole read tells that by there being none.
          if (Object.keys(file.sources).length) for (const w of walks) if (w.server) f.sources[w.server] = record(w);
          // Every server left: the next one starts afresh, with nothing to call new.
          if (gone.length && !Object.keys(f.sources).length) { f.sweeps = []; f.log = []; }
        }
        f.last = { at, trigger, ok: false, complete: false, pages, reads, durationMs: this.now() - started, error, total: 0, sources, ...(foundOff ? { off: foundOff } : {}) };
      });
      this.d.log?.(`[follow-up] linear queue: sweep failed: ${error}`);
      return { ok: false, complete: false, total: 0, pages, reads, changes: 0, error, durationMs: this.now() - started, trigger, off: unread && error !== unrecognizedLine("linear"), sources };
    }
    // Changes are against a whole one only.
    const prev: Sweep | null = before?.complete ? { ...before, issues: Object.fromEntries(Object.entries(before.issues).map(([name, i]) => [name, rehome(i)])) } : null;
    const whole = walks.filter(w => w.whole);
    const known = (server: string | null) => !!readAt(server);
    // The whole walk that answers for an issue of the last snapshot: its own server's. An issue from before servers were
    // kept is answered for by the server that lists its organization now; the only one there is, while it lists nobody's.
    const answers = (i: QueueIssue): Walk | null => {
      if (i.source) return whole.find(w => w.server === i.source) ?? null;
      const org = issueOrg(i.url);
      return whole.find(w => !!org && orgsOf(w.issues).has(org)) ?? (walks.length === 1 && !down.length && (!org || !orgsOf(walks[0]!.issues).size) ? whole[0] ?? null : null);
    };
    // the-queue-is-whole, server by server: one read to its end replaces its part of the snapshot; one that failed or was
    // cut off keeps its last whole part, so its issues never read as left. One never read whole shows what it gave.
    const base = whole.length > 0;
    // An issue stays while one that listed it does so.
    const keeps = (s: string) => !whole.some(w => w.server === s) && (known(s) || !walks.some(w => w.server === s && w.issues.length));
    const held = (i: QueueIssue) => i.source ? here(i) && !answers(i) && servers(i).some(keeps) : !complete && !answers(i);
    const fresh = walks.flatMap(w => w.whole || !known(w.server) ? w.issues : []);
    const list = [...fresh, ...Object.values(before?.issues ?? {}).map(rehome).filter(held)];
    // Who else lists each: a server read whole says so now, the others are as they last said.
    const by = new Map<string, Set<string>>();
    for (const [i, s] of [...walks.flatMap(w => w.issues.map(i => [i, w.server] as const)), ...Object.values(before?.issues ?? {}).flatMap(i => servers(i).filter(s => !whole.some(w => w.server === s)).map(s => [i, s] as const))])
      if (s) by.set(issueId(i), (by.get(issueId(i)) ?? new Set()).add(s));
    const snapshot = (list: readonly QueueIssue[]) => snapshotIssues(list.map(({ also: _, ...i }) => {
      const also = i.source ? [...by.get(issueId(i)) ?? []].filter(s => s !== i.source) : [];
      return also.length ? { ...i, also } : i;
    }));
    const next: Sweep = { at, complete: base, ...(complete ? {} : { partial: true }), pages, issues: snapshot(list) };
    // Issues that left: one lookup each (the most urgent LOOKUPS_MAX), to say done, canceled or reassigned, on the server
    // that listed them. A lookup that finds the issue still the developer's, in a queue state, is a missed read: it goes
    // back into this sweep from the lookup and logs nothing (the-queue-is-whole).
    const left: Record<string, LogEntry["left"]> = {};
    const names = prev && base ? leftKeys(prev, next, i => !!answers(i)) : [];
    await identify(w => names.some(n => answers(prev!.issues[n]) === w));
    const back: QueueIssue[] = [];
    for (const name of names) {
      const was = prev!.issues[name], { server } = answers(was)!;
      try {
        const found = await this.d.linear.leftIssue(was.key, server);
        // A key names one issue in each organization: another one's says nothing about this one (a new key is a move).
        if (found && !mayBeSame({ key: was.key, url: found.url }, was)) throw new Error("Another organization's issue.");
        if (found && missedRead(found, viewers.get(server) ?? null, settings.states)) back.push(toQueueIssue(found, server));
        else left[name] = leftCause(found, settings.states);
      } catch { left[name] = { cause: "unknown", state: null, to: null }; }
      reads++;
    }
    if (back.length) next.issues = snapshot([...list, ...back]);
    // A server's first whole read is where its changes start: its issues aren't news, unless a snapshot from before
    // servers were kept already had its organization's. An issue leaves only when its own server was read to the end: one
    // never read whole just wasn't seen, and one turned off or removed takes its issues along without a line each.
    const last = Object.values(prev?.issues ?? {});
    const was = orgsOf(last.filter(i => !i.source));
    const tracked = new Set(walks.filter(w => !w.server || known(w.server) || (!Object.keys(file.sources).length && walks.length === 1 && (!was.size || !orgsOf(w.issues).size)) || [...orgsOf(w.issues)].some(o => was.has(o))).map(w => w.server));
    const quiet = new Set(last.filter(i => !answers(i)).map(issueId));
    const entries = prev && base ? diffSweeps(prev, next, left).filter(e => e.before ? !!e.after || !quiet.has(issueId(e)) : [e.source ?? null, ...by.get(issueId(e)) ?? []].some(s => tracked.has(s))) : [];
    // Nothing read whole: what shows is still the last whole snapshot.
    const total = Object.keys((base || !before?.complete ? next : prune(before)).issues).length;
    await this.d.store.mutate(f => {
      if (base) f.sweeps = [next, ...f.sweeps.filter(s => s.complete)].slice(0, 2);
      // the-queue-is-whole: a partial sweep replaces only a partial one (or nothing), never a complete one.
      else if (!f.sweeps.some(s => s.complete)) f.sweeps = [next];
      leave(f);
      for (const w of walks) if (w.server) f.sources[w.server] = record(w); else f.viewer = viewers.get(null) ?? null;
      if (entries.length || f.log.some(e => started - Date.parse(e.at) > QUEUE.logDays * 86_400_000)) f.log = [...pruneLog(f.log, started), ...entries];
      f.dismissed = f.dismissed.filter(d => started - Date.parse(d.at) <= QUEUE.logDays * 86_400_000);
      f.last = { at, trigger, ok: true, complete, pages, reads, durationMs: this.now() - started, error: partial, total, sources };
    });
    return { ok: true, complete, total, pages, reads, changes: entries.length, error: partial, durationMs: this.now() - started, trigger, sources };
  }

  /**
   * Settings' Retry on one server: a sweep that starts now (one already running may have read it before whatever was
   * fixed), judged by that server's own read. Throws its error.
   */
  async retry(server: string | null): Promise<void> {
    if (this.running) await this.running.catch(() => undefined);
    const r = await this.sweep("manual");
    const { ok, error } = server ? r.sources[server] ?? (r.ok ? { ok: false, error: "Linear isn't connected." } : r) : r;
    if (!ok) throw new Error(error ?? "The sweep failed.");
  }

  /** The last sweep's outcome, for Settings -> Connections's Linear source (a partial sweep is ok, with its line). */
  async lastSweep(): Promise<LastSweep | null> {
    const l = (await this.read()).last;
    return l ? { at: l.at, ok: l.ok, error: l.ok ? null : l.error, sources: Object.fromEntries(Object.entries(l.sources ?? {}).map(([s, { ok, error }]) => [s, { ok, error: ok ? null : error }])) } : null;
  }

  /**
   * The developer opened the brief: sweep in the background when any server's last whole read is older than 6 h, or one
   * was turned on since the last sweep, and mark
   * the read (a-change-is-against-what-you-last-saw). Returns the view against the read before this session.
   */
  async open(): Promise<QueueView> {
    const now = this.now();
    const file = await this.read();
    const last = file.sweeps.find(s => s.complete) ?? null;
    // A server that failed in the last sweep is as old as its own last whole read, not as the others'.
    // One turned off is read by no sweep: its age says nothing. With every one off there is nothing to read, once the queue is empty.
    const [on, allowed] = await Promise.all([this.d.linear.lastServers?.() ?? [], this.d.allowed?.()]);
    const known = Object.keys(file.sources), readable = known.filter(s => !allowed || allowed(s)), off = !!known.length && !readable.length && !file.sweeps.length;
    const reads = readable.map(s => file.sources[s]!.at ?? "1970");
    const oldest = last && [last.at, ...reads].sort()[0]!;
    // One it can't read whole stays that old: the last try counts too, or every open would sweep.
    const tried = !!current(file) && !!file.last && cacheAge(now, Date.parse(file.last.at)) < QUEUE.retryMs;
    // One turned on since then is in no file yet; a failed sweep may not have reached it, so that one's try counts.
    const added = known.length > 0 && on.some(s => !file.sources[s] && (!allowed || allowed(s))) && (!tried || !!file.last?.ok);
    if (!this.running && (added || !off && !tried && (!oldest || now - Date.parse(oldest) >= QUEUE.staleMs))) void this.sweep("open").catch(() => undefined);
    await this.d.store.mutate(f => { f.seen = markSeen(f.seen, now); });
    return this.view({});
  }

  /** The queue as the brief, the queue screen and `linear_queue` read it. `since` defaults to the brief's. */
  async view(o: { filter?: QueueFilter; since?: string | null; limit?: number }): Promise<QueueView> {
    const [file, settings, clock, workspaces] = await Promise.all([this.shown(), this.settings(), this.d.clock(), this.d.workspaces?.().catch(() => new Map()) ?? Promise.resolve(new Map())]);
    const now = this.now();
    const since = o.since !== undefined ? o.since : briefSince(file, now, clock, settings.since);
    const snap = current(file);
    const changes = changesSince(file.log, since).map(c => ({ ...c, ...startForOlderApp(c), line: changeLine(c), workspace: holderOf(workspaces, c.key, c.url) }));
    const changed = new Map(changes.map(c => [issueId(c), c.line]));
    const all = queueIssues(snap).map(i => ({ ...i, ...startForOlderApp(i), workspace: holderOf(workspaces, i.key, i.url), change: changed.get(issueId(i)) ?? null, openedByYou: openedByYou(i, i.source ? file.sources[i.source]?.viewer ?? null : file.viewer) }));
    const filtered = o.filter === "no-workspace" ? all.filter(i => !i.workspace) : o.filter === "changed" ? all.filter(i => i.change) : all;
    const limit = o.limit ?? filtered.length;
    const shown = filtered.slice(0, limit);
    const groups = [1, 2, 3, 4, 0].map(priority => ({ priority, name: priorityName(priority), count: filtered.filter(i => i.priority === priority).length, issues: shown.filter(i => i.priority === priority) })).filter(g => g.count);
    const lastAttempt = file.last;
    return {
      status: { sweptAt: snap?.at ?? null, complete: snap ? snap.complete && !snap.partial : null, running: this.isRunning(), total: all.length, last: lastAttempt,
        stale: !!snap && !!lastAttempt && lastAttempt.at !== snap.at, timeZone: clock.timeZone, sweepAt: settings.sweepAt },
      since, changes, groups,
      counts: { all: all.length, noWorkspace: all.filter(i => !i.workspace).length, changed: all.filter(i => i.change).length },
      more: Math.max(0, filtered.length - shown.length),
      raised: raisedNeeds(file, (key, url) => !!holderOf(workspaces, key, url)),
    };
  }

  /**
   * Home's part of Needs you (Q8, invariant nobody-s-on-it-is-needs-you): the raised issues, the zone their dates read in, and
   * the queue's revision. The worker carries it on follow.home-feed, so every Needs-you count reads one number and a
   * morning sweep's raise reaches an open Home without a read of its own.
   */
  async needs(): Promise<{ raised: RaisedNeed[]; timeZone: string; revision: string; since: string | null; issues: ReadonlyMap<string, { title: string; url: string | null }> }> {
    const [file, clock, workspaces, settings] = await Promise.all([this.shown(), this.d.clock(), this.d.workspaces?.().catch(() => new Map()) ?? Promise.resolve(new Map()), this.settings()]);
    const snap = current(file);
    // The snapshot's titles, so a Compass suggestion names its issue without a read of its own.
    // A key two organizations share names neither.
    const all = Object.values(snap?.issues ?? {}), ref = refsOf(all);
    const issues = new Map(all.filter(i => ref(i) === i.key).map(i => [i.key.toUpperCase(), { title: i.title, url: i.url ?? null }]));
    return { raised: raisedNeeds(file, (key, url) => !!holderOf(workspaces, key, url)), timeZone: clock.timeZone, revision: `${file.last?.at ?? ""}|${snap?.at ?? ""}|${all.length}|${file.dismissed.length}`,
      since: briefSince(file, this.now(), clock, settings.since), issues };
  }

  /**
   * Decision Q8: dismiss a raised issue's Needs-you item (its small x, or `dismiss_item {issue}`), or bring it back.
   * Only this record changes; nothing is sent. The item returns if the issue is raised again. `key`: the issue's
   * key (every raised issue with it), or its `issueId` (that one, whichever others share the key).
   */
  async dismissRaise(key: string, undo: boolean): Promise<{ name: string }> {
    const [workspaces, allowed] = await Promise.all([this.d.workspaces?.().catch(() => new Map()) ?? new Map(), this.d.allowed?.()]);
    const name = keyOfRef(key).toUpperCase();
    return this.d.store.mutate(f => {
      if (undo) {
        // One from before servers were kept (no id) names no organization: only the key alone brings it back.
        const it = (d: { key: string; id?: string }) => sameRef(d.id, key) || sameRef(d.key, key);
        if (!f.dismissed.some(it)) throw new Error(`${name} isn't dismissed.`);
        f.dismissed = f.dismissed.filter(d => !it(d));
        return { name };
      }
      const needs = raisedNeeds(this.without(f, allowed), (k, url) => !!holderOf(workspaces, k, url)).filter(n => sameRef(n.key, key) || sameRef(issueId(n), key));
      // Moot, not failed: it left Needs you by itself (a workspace, lowered again, out of the queue) before the click.
      if (!needs.length) throw new Error(`${name} is already gone from Needs you.`);
      const ids = new Set(needs.map(issueId));
      f.dismissed = [...f.dismissed.filter(d => !d.id || !ids.has(d.id)), ...needs.map(n => ({ key: n.key, at: n.at, id: issueId(n) }))];
      return { name };
    }).finally(() => this.d.onChange?.());
  }

  /** The server to read the issue at this link from: the one that lists it, else one that lists its organization, else one signed in to it; null: none known. */
  async serverOf(key: string, url: string): Promise<string | null> {
    const all = Object.values(current(await this.shown())?.issues ?? {}), org = issueOrg(url);
    return (all.find(i => issueId(i) === issueId({ key, url })) ?? all.find(i => org && issueOrg(i.url) === org))?.source ?? (org ? this.signedInTo(org) : null);
  }
  private asking: Promise<unknown> | null = null;
  /** Every organization known here: the kept sweeps' issues', and the ones servers said they are signed in to. One turned off is forgotten at the next sweep, unless it said so. Asks nobody. */
  async knownOrgs(): Promise<ReadonlySet<string>> {
    const file = await this.read();
    return new Set([...file.sweeps.flatMap(s => [...orgsOf(Object.values(s.issues))]), ...Object.values({ ...file.orgs, ...this.orgs }).flatMap(o => o.org ?? [])]);
  }
  /** What this run was answered, over the file's `orgs`. */
  private orgs: QueueFile["orgs"] = {};
  /**
   * The server signed in to an organization, also with nothing of it in the queue or no sweep at all. Each server is asked
   * when a link needs it and the answer is kept, a day (it may be signed in anew), or an hour where it failed: what was
   * known of that one stands. One turned off isn't asked, but the first is: it is read for keys whatever its switch.
   */
  private async signedInTo(org: string): Promise<string | null> {
    const { linear } = this.d;
    if (!linear.organization || !linear.found) return null;
    if (!linear.found().length) await linear.servers?.().catch(() => []);
    const [readable, allowed] = await Promise.all([linear.lastServers?.(), this.d.allowed?.()]);
    const names = linear.found().filter(s => !readable || readable.includes(s)).filter((s, i) => !i || !allowed || allowed(s));
    const now = this.now();
    const known = async () => {
      const orgs = { ...(await this.read()).orgs, ...this.orgs }, server = names.find(s => orgs[s]?.org === org) ?? null;
      const due = names.filter(s => !orgs[s] || cacheAge(now, Date.parse(orgs[s].at)) >= (orgs[s].failed ? QUEUE.orgRetryMs : QUEUE.orgMs));
      return { orgs, server, due, settled: server ? !due.includes(server) : !due.length };
    };
    // Known already: another link's ask, of a server that may not answer, is nothing to wait for.
    let k = await known();
    if (!k.settled && this.asking) { await this.asking; k = await known(); }
    if (k.settled) return k.server;
    const { orgs } = k, at = new Date(now).toISOString();
    const ask = async (s: string) => [s, await linear.organization!(s).then(org => ({ org, at }), () => ({ org: orgs[s]?.org ?? null, at, failed: true }))] as const;
    this.asking ??= Promise.all(k.due.map(ask)).then(async got => {
      this.orgs = Object.fromEntries([...Object.entries({ ...orgs, ...this.orgs }).filter(([s]) => linear.found!().includes(s)), ...got]);
      // What was answered holds for this run also when the file can't be written; the next ask writes it all.
      await this.d.store.mutate(f => { f.orgs = this.orgs; }).catch(() => {});
    }).finally(() => { this.asking = null; });
    await this.asking;
    return (await known()).server;
  }

  /**
   * The ranker's Linear input: the queue's top issues by priority plus every issue changed since the last workday's
   * sweep (stable all day, so opening the brief doesn't re-rank), each with its change. No snapshot yet, or every server in it turned off: one sweep first (which reads nothing when Linear is off).
   */
  /** Every issue in the newest sweep, most urgent first (Compass's Linear tracker places): no sweep of its own. */
  async snapshotIssues(): Promise<QueueIssue[]> { return queueIssues(current(await this.shown())); }

  async forRanker(): Promise<(QueueIssue & { change: string | null })[]> {
    // A snapshot from before servers were kept can't say whose it is: the host is asked first (`shown`).
    if (!Object.keys((await this.read()).sources).length) await this.d.linear.servers?.().catch(() => []);
    let file = await this.shown();
    if (!current(file)) { if ((await this.sweep("ranker")).off) throw new SourceOffError("Linear"); file = await this.shown(); }
    const snap = current(file);
    if (!snap) throw new Error(file.last?.error ?? "Linear couldn't be read.");
    const changes = changesSince(file.log, workdaySince(file, this.now(), await this.d.clock())).filter(c => !c.kinds.includes("left"));
    const changed = new Map(changes.map(c => [issueId(c), changeLine(c)]));
    const top = queueIssues(snap).slice(0, QUEUE.rankerTop);
    const extra = queueIssues(snap).filter(i => changed.has(issueId(i)) && !top.includes(i));
    return [...top, ...extra].sort(byUrgency).map(i => ({ ...i, change: changed.get(issueId(i)) ?? null }));
  }
}
