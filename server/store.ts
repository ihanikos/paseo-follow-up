import { AsyncLocalStorage } from "node:async_hooks";
import { settleWithin, stopDeadline, type Deadline } from "./teardown";
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { readFileSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { ASSISTANT_KEY, stateSchema, workspaceSchema, type State, type Workspace } from "../shared/model";
import { sameJson, deepFreeze, copyOnAccess, detach } from "./cow";
import { awaitLock, lockHeld, retryBackoff, SURFACE_AFTER, unlocked, type WriteHealth } from "./write-behind";
export { sameJson, deepFreeze } from "./cow";

/**
 * Follow-up's saved state. 1.3.0-beta.4: the state lives in memory once loaded, and writes to state.json are
 * batched (at most one per `writeMs`) and skipped when nothing changed, instead of re-reading, re-validating and
 * rewriting the whole file on every snapshot and mutation. The worker lock makes this process the only writer;
 * the hook and MCP bridge only read the file, which stays at most `writeMs` behind.
 *
 * Snapshots are shared (frozen once validated): read them, never mutate them. Mutations work on a copy and replace it,
 * so a failed mutation leaves the state untouched.
 */
/** Refused once the worker stopped: nothing is saved, and the next start recovers from what was. */
/** How often lock checks a live owner: every `fast` ms for the first `fastForMs`, then every `slow` ms, with no cap. */
/** A claim to clear a stale lock older than this was left by a worker that died mid-clear (a clear takes milliseconds). */
export const RECOVERY_STALE_MS = 10_000;
export const LOCK_POLL_MS = { fast: 1_000, fastForMs: 60_000, slow: 30_000 };
export interface LockOptions {
  /** Called on every wait: the lock, or the claim to clear a stale one, is held by a live worker (its pid, if known). */
  onWait?: (pid: number | null) => void;
  /** Whether `pid`, named by a lock written at `lockedAt` (ms), is a live Follow-up worker (default: workerOwner). */
  owner?: (pid: number, lockedAt: number) => boolean;
  pollMs?: typeof LOCK_POLL_MS;
}
/**
 * A lock's pid is a live worker only while it runs, is still a Paseo plugin process (a fork of plugin-process.js), and
 * started no later than the lock was written (`lockedAt`, with OWNER_START_SLACK_MS): after the worker exits its pid
 * can be reused by anything, another plugin's worker included (a daemon restart starts them all at once), and that
 * must not block the next start. Without /proc (macOS) the same facts come from `ps`; only where neither can say does
 * a running pid count.
 */
export function workerOwner(pid: number, lockedAt = Infinity): boolean {
  try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; }
  let cmdline: string;
  let started: number | null;
  try { cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8"); started = processStart(pid); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true;
    if (existsProc()) return false;
    const facts = psFacts(pid);
    if (!facts) return true;
    cmdline = facts.command; started = facts.started;
  }
  if (!/plugin-process\.[cm]?[jt]s(\0|\s|$)/.test(cmdline)) return false;
  return started === null || started <= lockedAt + OWNER_START_SLACK_MS;
}
/**
 * A process's command line and start time (ms since the epoch, to the second) from `ps`, for hosts without /proc;
 * null when ps is missing or doesn't know the pid. `lstart` in the C locale is a fixed "Mon Dec  7 20:15:34 2026".
 */
export function psFacts(pid: number): { command: string; started: number | null } | null {
  try {
    const out = execFileSync("ps", ["-ww", "-o", "lstart=", "-o", "command=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, timeout: 2_000, stdio: ["ignore", "pipe", "ignore"] });
    const m = /^\s*(\w{3} \w{3} +\d+ \d\d:\d\d:\d\d \d{4})\s+(.*)$/s.exec(out.trimEnd());
    if (!m) return null;
    const started = Date.parse(m[1]!);
    return { command: m[2]!, started: Number.isFinite(started) ? started : null };
  } catch { return null; }
}
/** Clock and rounding slack between a process's start time (/proc, 10 ms ticks on a 1 s boot time) and a file's mtime. */
export const OWNER_START_SLACK_MS = 2_000;
/** When `pid` started (ms since the epoch), from /proc/<pid>/stat's starttime and /proc/stat's btime; null if unknown. */
export function processStart(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // Fields after the command (which may hold spaces or parentheses): field 3 is the first; starttime is field 22.
    const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
    const boot = Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1]);
    // USER_HZ, the unit of starttime, is 100 on every Linux Paseo runs on.
    return Number.isFinite(ticks) && Number.isFinite(boot) && boot > 0 ? boot * 1_000 + ticks * 10 : null;
  } catch { return null; }
}
const existsProc = () => { try { readFileSync("/proc/self/cmdline"); return true; } catch { return false; } };
const stopping = () => new Error("Follow-up is stopping; nothing was saved.");

/**
 * a-developer-write-never-waits-on-a-tick: the developer's own requests (client RPCs, `asked` in index.server.ts) run
 * their store writes in this lane. Such a write commits even while an engine tick's batch holds changes, and its
 * caller gets the value as soon as the write is applied (scheduled for disk), without waiting for onChanged's fan-out
 * (scopes.json, the feeds); the fan-out still runs next in the queue, before any later write. 2026-12-21 audit: a
 * click's write during a tick waited for the whole tick (MAX_HOLD_MS, 10 s) before any surface saw it.
 */
const writeLane = new AsyncLocalStorage<"developer" | "agent">();
export function developerWrite<T>(fn: () => T): T { return writeLane.run("developer", fn); }
/**
 * an-agent-write-never-waits-on-a-tick: an agent's own calls (a task's status, a question, a brief) commit during a
 * tick too, so every surface shows them at once. Unlike a click's, the reply still comes after onChanged: the agent's
 * next step may read scopes.json. Inside a click's lane the click's rules stay.
 */
export function agentWrite<T>(fn: () => T): T { return writeLane.getStore() ? fn() : writeLane.run("agent", fn); }

export class Store {
  private tail: Promise<unknown> = Promise.resolve();
  private state: State | null = null;
  /** What state.json holds now, as length + SHA-1 (not the 1-2 MB text itself), to skip identical writes. */
  private written: string | null = null;
  /**
   * The state state.json holds, only to tell it from another by identity. Weak (the-saved-state-is-not-kept): after a
   * tick that only refreshed read timestamps the write waits up to volatileMs, and a strong reference kept a second
   * whole state alive until then. The state in memory is `state`.
   */
  private saved: WeakRef<State> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Pending read timestamps only (store-writes-only-real-changes): written by VOLATILE_WRITE_MS, a real change or close. */
  private volatileTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  /**
   * Set by close() (worker-stop-never-waits-on-a-stuck-pass). `closing`: new mutations are refused at once. `sealed`:
   * close stopped waiting on the queue at the deadline, so a mutation still running commits nothing.
   */
  private closing = false;
  private sealed = false;
  /**
   * nothing-from-before-the-lock-is-kept: true from awaitLock() (the worker, as it makes the store) or lock() until the
   * lock is held. Another worker may still save, so a read is answered from the file, never from here once
   * the lock is taken, and a mutation is refused. A store that is never locked (tools, tests) stays false.
   */
  private unowned = false;
  /** Counts the locks taken, so a read that began before one is never kept after it. */
  private era = 0;
  /**
   * Called inside each mutation with the new state, before it returns, so files derived from it (scopes.json)
   * are current as soon as the mutation is, independent of the batched state.json write. It runs inside the write
   * queue, so it must never await a write to this store: that write would wait on the queue it holds.
   */
  onChanged: (state: State) => Promise<void> = async () => {};
  /**
   * Inside batch() (a-tick-copies-the-state-at-most-once): mutations update the in-memory state only; the batch's end
   * saves and runs onChanged once. `held` says whether anything changed and whether all of it was read timestamps.
   */
  private holds = 0;
  private held: { volatile: boolean } | null = null;
  /**
   * A rule every workspace must meet when it is committed or loaded (a-task-ask-is-always-answerable: a task blocked on
   * the developer has its card). It runs on the store's own copy before it is frozen, only for workspaces the commit
   * changed, plus once for each workspace at load, so a rule no write path remembered still holds. Returns whether it
   * changed the workspace. The worker sets it; a bare store (tests, tools) has none.
   */
  normalize: ((w: Workspace) => boolean) | null = null;
  /** Workspaces the store owns: validated copies, frozen, never a caller's object (committed-workspaces-are-owned). */
  private owned = new WeakSet<Workspace>();
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * an-ack-never-waits-on-the-disk, for state.json's own write: a batched write that fails keeps the state in memory,
   * logs, and retries with backoff (it waited for the next change before, and said nothing). From SURFACE_AFTER failed
   * attempts it reports to `health`, the worker's error line, until a write lands.
   */
  health: WriteHealth | undefined;
  retryMs: (attempt: number) => number = retryBackoff;
  log: (line: string) => void = line => console.warn(line);
  /** Consecutive failed state.json writes; 0 once one lands. */
  attempts = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Writes to state.json, for tests and the resource check. */
  writes = 0;
  /** `writeMs` 0 writes through inside each mutation (tools, tests); the worker batches with 1000. */
  constructor(readonly directory: string, private writeMs = 0, private volatileMs = VOLATILE_WRITE_MS) {}
  private async load(): Promise<State> {
    if (this.unowned) return this.glance();
    if (this.state) return this.state;
    const era = this.era;
    const state = await this.parsed();
    // Begun before the lock was taken, landed after: the previous worker may have saved in between.
    if (era !== this.era || this.unowned) return this.load();
    if (!this.state) { this.state = state; this.saved = new WeakRef(state); for (const w of state.workspaces) this.owned.add(w); }
    return this.state;
  }
  private async parsed(): Promise<State> {
    let text: string | null = null;
    try { text = await readFile(this.path, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Saved follow-up state could not be read. Restore state.json before continuing."); }
    let state: State;
    try { state = text === null ? { version: 1, workspaces: [] } : stateSchema.parse(JSON.parse(text)); }
    catch { throw new Error("Saved follow-up state could not be read. Restore state.json before continuing."); }
    // Loaded state is validated whole; it is also what the next write's per-workspace validation compares against.
    if (this.normalize) for (const w of state.workspaces) this.normalize(w);
    return deepFreeze(state);
  }
  /** The file as it is while another worker may still save it: parsed once per save, shared by the calls in flight. */
  private async glance(): Promise<State> {
    const print = await stat(this.path).then(s => `${s.ino}:${s.mtimeMs}:${s.size}`, () => null);
    if (this.unowned && this.glanced?.print !== print) this.glanced = { print, state: this.parsed() };
    const mine = this.glanced;
    if (!this.unowned || !mine) return this.load();
    try { const state = await mine.state; return this.unowned ? state : this.load(); }
    catch (error) { if (this.glanced === mine) this.glanced = null; throw error; }
  }
  private glanced: { print: string | null; state: Promise<State> } | null = null;
  /** This store will be locked: until then nothing read is kept and nothing is written (`unowned`). */
  awaitLock(): void { this.unowned = true; awaitLock(this.directory); }
  /** A private, mutable copy of the saved state (the old per-call read). */
  async read(): Promise<State> { return structuredClone(await this.load()); }
  async mutate<T>(work: (state: State) => T | Promise<T>): Promise<T> {
    return this.apply(async current => {
      // a-mutation-copies-only-what-it-changes (server/cow.ts): the draft copies a workspace or field only when the
      // mutation reads it, and an unchanged workspace keeps its saved object, so the next save validates only the changed
      // ones and the engine still tells untouched workspaces by identity (a-send-never-clones-the-whole-state: 2026-11-13,
      // a whole-state mutate re-validated all 140 workspaces on the next save, ~47 MB per send window).
      const { draft, finish } = copyOnAccess(current, { workspaces: { kind: "array", id: (w: Workspace) => w.id } });
      const value = await work(draft);
      const { next, changed } = finish();
      return { value, next: changed ? next : null, volatile: changed && sameIgnoringReadTimes(next, current) };
    });
  }
  /**
   * A mutation of one workspace: only that workspace is copied, and nothing is written, re-validated or derived when
   * it comes back unchanged. The engine observes every active workspace on each tick, and copying the whole state for
   * each (then re-parsing it at the next write) was most of the idle worker's garbage (1.4.0-beta.23 scale check).
   */
  /**
   * The Assistant's record (invariant 1153), made on its first ask and kept pointing at the Assistant that runs now, so
   * an answer goes to it (an older Assistant's asks fall back to it as a workspace's do to its main agent).
   */
  async ensureAssistant(agentId: string, make: () => Workspace): Promise<Workspace> {
    return this.apply(async current => {
      const before = current.assistant;
      if (before && before.mainAgentId === agentId) return { value: before, next: null };
      const next = before ? { ...structuredClone(before), mainAgentId: agentId } : make();
      return { value: next, next: { ...current, assistant: next } };
    });
  }
  async mutateWorkspace<T>(id: string, work: (workspace: Workspace) => T | Promise<T>): Promise<T> {
    return this.apply(async current => {
      // The Assistant's record (invariant 1153): changed like any workspace, kept beside the list.
      if (id === ASSISTANT_KEY) {
        if (!current.assistant) throw new Error("The Assistant has no open asks.");
        const before = current.assistant;
        const draft = structuredClone(before);
        const value = await work(draft);
        return { value, next: sameJson(draft, before) ? null : { ...current, assistant: draft }, volatile: sameIgnoringReadTimes(draft, before) };
      }
      const index = current.workspaces.findIndex(w => w.id === id);
      if (index < 0) throw new Error("Workspace tracking is initializing; try again shortly.");
      const before = current.workspaces[index];
      const draft = structuredClone(before);
      const value = await work(draft);
      return { value, next: sameJson(draft, before) ? null : { ...current, workspaces: current.workspaces.with(index, draft) }, volatile: sameIgnoringReadTimes(draft, before) };
    });
  }
  /** Runs a mutation in order. A null `next` means nothing changed: the state, the pending write and derived files stay as they are. */
  private apply<T>(work: (current: State) => Promise<{ value: T; next: State | null; volatile?: boolean }>): Promise<T> {
    if (this.closing) return Promise.reject(stopping());
    if (this.unowned) return Promise.reject(unlocked());
    // a-developer-write-never-waits-on-a-tick: a click's write commits even inside a tick's batch, and its caller has
    // the value once the write is applied; onChanged still runs next in the queue, before any later write.
    // An agent's write commits there too, but its reply keeps the old order (an-agent-write-never-waits-on-a-tick).
    const lane = writeLane.getStore();
    let early: ((value: T) => void) | null = null;
    const replied = lane === "developer" ? new Promise<T>(resolve => { early = resolve; }) : null;
    const next = this.tail.then(async () => {
      if (this.sealed) throw stopping();
      const { value, next: draft, volatile } = await work(await this.load());
      const next = draft && this.own(draft);
      // Accepted before the worker stopped: it commits if it finished before the stop's deadline, and is dropped if
      // it finished after (its work awaited a daemon that answered late).
      if (this.sealed) throw stopping();
      if (next && this.holds && !lane) {
        this.state = next;
        this.held = { volatile: (this.held?.volatile ?? true) && !!volatile };
        // A batch stuck on the daemon doesn't hold changes for good: they commit at most MAX_HOLD_MS later.
        this.holdTimer ??= setTimeout(() => { this.holdTimer = null; void this.commitHeld(); }, MAX_HOLD_MS);
        (this.holdTimer as { unref?: () => void }).unref?.();
      } else if (next) {
        // Write-through keeps the old contract: a failed write leaves the saved state as it was. Changed workspaces are
        // already the store's own frozen copies (own, above); a workspace that fails validation rejects the commit.
        if (this.writeMs <= 0) this.state = await this.write(next);
        else { this.state = next; this.schedule(!!volatile); }
        if (early) { const out = detach(value); (early as (value: T) => void)(out); await this.onChanged(this.state).catch(() => undefined); return out; }
        await this.onChanged(this.state).catch(() => undefined);
      }
      return detach(value);
    });
    this.tail = next.catch(() => undefined);
    return replied ? Promise.race([replied, next]) : next;
  }
  /**
   * Runs `work` (the engine's tick) with its mutations committed together: each still applies in order and is seen by
   * the next read, but state.json is saved (or scheduled) and onChanged runs once, at the end. A 140-workspace tick
   * otherwise ran onChanged 140 times and saved once a second while it lasted (2026-11-12).
   */
  async batch<T>(work: () => Promise<T>): Promise<T> {
    this.holds++;
    // A tick a click or an agent starts (engine.nudge in a handler) is still a tick: its writes are held, not theirs.
    try { return await writeLane.exit(work); }
    finally { if (--this.holds === 0) await this.commitHeld(); }
  }
  /** Commits what a batch held, in the write queue (after every mutation the batch started). */
  private commitHeld(): Promise<void> {
    if (this.holdTimer) { clearTimeout(this.holdTimer); this.holdTimer = null; }
    const next = this.tail.then(async () => {
      const held = this.held; this.held = null;
      if (!held || this.sealed || !this.state) return;
      if (this.writeMs <= 0) this.state = await this.write(this.state);
      else this.schedule(held.volatile);
      await this.onChanged(this.state).catch(() => undefined);
    });
    this.tail = next.catch(() => undefined);
    return next.catch(() => undefined);
  }
  /** The state in memory now, frozen, without waiting for a commit on its way; null before the first load, or the lock. For a caller that can't await. */
  peek(): State | null { return this.unowned ? null : this.state; }
  /** The current state, shared and frozen. */
  async snapshot(): Promise<State> { await this.tail; return this.load(); }
  /** Writes pending changes now; call before reading state.json directly or on shutdown. */
  async flush(): Promise<void> {
    await this.tail;
    this.clearTimers();
    while (this.flushing) await this.flushing;
    const current = this.state;
    if (!current) return;
    this.flushing = this.write(current).then(saved => { if (this.state === current) this.state = saved; this.landed(); }, error => { this.failed(error); throw error; }).finally(() => { this.flushing = null; });
    await this.flushing;
  }
  private landed(): void {
    if (!this.attempts) return;
    this.log(`[follow-up] saved state.json after ${this.attempts} failed attempt${this.attempts === 1 ? "" : "s"}`);
    this.attempts = 0; this.health?.clear(this.path);
  }
  private failed(error: unknown): void {
    this.attempts++;
    const message = error instanceof Error ? error.message : String(error);
    this.log(`[follow-up] couldn't save state.json (attempt ${this.attempts}): ${message}; kept in memory, retrying`);
    if (this.attempts >= SURFACE_AFTER) this.health?.fail(this.path, this.attempts, message);
    if (this.closing || this.retryTimer) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.flush().catch(() => undefined); }, this.retryMs(this.attempts));
    (this.retryTimer as { unref?: () => void }).unref?.();
  }
  private get path(): string { return join(this.directory, "state.json"); }
  /**
   * The worker's last word on its state. Refuses new mutations at once; mutations already accepted commit if they
   * finish by `work`, and anything finishing later is dropped. Then it writes what is pending, by `save` (the end of
   * the stop's deadline). Given ms (or nothing), it splits a deadline that far from now. Never throws.
   */
  async close(within?: number | Deadline, save?: Deadline): Promise<void> {
    let work: Deadline;
    if (within === undefined || typeof within === "number") ({ work, save } = stopDeadline(within));
    else { work = within; save ??= within; }
    this.closing = true; this.wakeLock?.();
    await settleWithin(this.tail, work);
    this.sealed = true;
    // Pending read timestamps count too: close writes them (store-writes-only-real-changes).
    const pending = this.timer !== null || this.volatileTimer !== null || this.held !== null;
    this.clearTimers();
    if (this.flushing) await settleWithin(this.flushing, save);
    const current = this.state;
    if (pending && current) await settleWithin(this.write(current).then(saved => { if (this.state === current) this.state = saved; }), save);
  }
  /** A real change writes within writeMs; one that only refreshed read timestamps waits up to volatileMs. */
  private schedule(volatile = false): void {
    if (volatile) {
      if (this.timer) return; // a real change is already on its way and carries the timestamps
      this.volatileTimer ??= setTimeout(() => { this.volatileTimer = null; void this.flush().catch(() => undefined); }, this.volatileMs);
      (this.volatileTimer as { unref?: () => void }).unref?.();
      return;
    }
    this.timer ??= setTimeout(() => { this.timer = null; void this.flush().catch(() => undefined); }, this.writeMs);
    (this.timer as { unref?: () => void }).unref?.();
  }
  private clearTimers(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.volatileTimer) { clearTimeout(this.volatileTimer); this.volatileTimer = null; }
    if (this.holdTimer) { clearTimeout(this.holdTimer); this.holdTimer = null; }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
  }
  /** Validates (applying schema defaults), writes when changed and returns the saved state, frozen. */
  private async write(state: State): Promise<State> {
    if (state === this.saved?.deref()) return state;
    const parsed = this.validate(state);
    const text = JSON.stringify(parsed);
    const print = `${text.length}:${createHash("sha1").update(text).digest("base64")}`;
    if (print === this.written) { this.saved = new WeakRef(parsed); return parsed; }
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = join(this.directory, `state.${randomUUID()}.tmp`);
    try {
      const file = await open(temporary, "wx", 0o600);
      try { await file.writeFile(text); await file.sync(); }
      finally { await file.close(); }
      await rename(temporary, join(this.directory, "state.json"));
      this.written = print; this.saved = new WeakRef(parsed); this.writes++;
    } finally { await unlink(temporary).catch(() => undefined); }
    return parsed;
  }
  /**
   * The state as the schema reads it (defaults applied), frozen. Only workspaces that aren't the very objects last
   * validated are parsed, plus the small top-level fields: 2026-11-12, parsing the whole 1.7 MB state on every save was
   * the start-up's biggest allocator after the per-workspace copies. A corrupt workspace still throws before anything is
   * written. Unchanged workspaces keep their object, so the engine can tell an untouched one by identity.
   * Under FOLLOW_UP_STORE_FULL_VALIDATION (tests) every write is also parsed whole and must read the same.
   */
  private validate(state: State): State {
    const valid = this.owned;
    const { workspaces, ...top } = state;
    const head = topSchema.parse(top) as Record<string, unknown>;
    const checked = workspaces.map(w => valid.has(w) ? w : workspaceSchema.parse(w) as Workspace);
    const out = {} as Record<string, unknown>;
    for (const key of Object.keys(stateSchema.shape)) { const value = key === "workspaces" ? checked : head[key]; if (value !== undefined) out[key] = value; }
    const parsed = deepFreeze(out as State);
    if (process.env.FOLLOW_UP_STORE_FULL_VALIDATION && JSON.stringify(stateSchema.parse(state)) !== JSON.stringify(parsed)) throw new Error("Store: per-workspace validation disagrees with a full parse");
    return parsed;
  }
  /**
   * committed-workspaces-are-owned: a workspace a commit changed becomes the store's own validated, frozen copy here,
   * at the commit, not at the next save. A draft may hold objects its caller still owns (an observation's snapshot);
   * the copy is never one of them, so a later change by the caller can't reach the store, a write to a committed
   * workspace throws (strict code), and an unchanged workspace keeps its object across commits, which is what
   * ListCache and perSnapshot key on. The save's validation skips owned workspaces: they were parsed here.
   * In production that write is silently ignored, not thrown: Paseo's wrapper (compiler-build.js wrapCommonJsBundle)
   * evaluates the server bundle in sloppy mode, so only tests (strict) throw. Candidate upstream fix, one line: the
   * wrapper's body starts with "use strict".
   */
  private own(next: State): State {
    let changed = false;
    const workspaces = next.workspaces.map(w => {
      if (this.owned.has(w)) return w;
      changed = true;
      const parsed = workspaceSchema.parse(w) as Workspace;
      this.normalize?.(parsed);
      const copy = deepFreeze(parsed);
      this.owned.add(copy); return copy;
    });
    return changed ? { ...next, workspaces } : next;
  }
  /**
   * a-new-worker-starts-once-the-old-one-exits: the lock is this process's claim to be the only writer. While another
   * live worker holds it (Paseo started this one before the previous one finished stopping, 2026-11-16), lock waits
   * and claims it the moment that worker exits: every second for the first minute, then every 30 s, with no cap.
   * `onWait` reports the wait (the worker shows it as its status). Only a lock that names no owner is an error; an
   * owner that is gone, or whose pid now belongs to something that isn't a Paseo plugin process, left it stale.
   * close() ends the wait.
   */
  async lock({ onWait, owner = workerOwner, pollMs = LOCK_POLL_MS }: LockOptions = {}): Promise<() => Promise<void>> {
    // What this store accepted before anyone said it would be locked is saved first, then forgotten with the rest.
    if (!this.unowned) {
      for (let last: unknown = null; last !== this.tail;) { last = this.tail; await this.flush(); }
      this.unowned = true;
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, "worker.lock");
    const token = `${process.pid}:${randomUUID()}`;
    // a-written-claim-is-released (invariant 380): the store owns its release from before the claim is written, so a
    // stop that starts between the write and lock() returning (the caller hasn't got the release yet) still frees it.
    this.claim = { path, token };
    const claim = async () => {
      const file = await open(path, "wx", 0o600);
      try { await file.writeFile(token); } finally { await file.close(); }
      // A claim that lands after close() began is given back at once: stop may already be past its release.
      if (this.closing) { this.releaseLock(); throw stopping(); }
    };
    const started = Date.now();
    for (;;) {
      if (this.closing) throw stopping();
      try { await claim(); break; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      const prior = await readFile(path, "utf8").catch(() => null);
      if (prior === null) continue;
      const pid = Number(prior.split(":")[0]);
      if (!Number.isInteger(pid) || pid < 1) throw new Error("Worker lock has an invalid owner.");
      const lockedAt = await stat(path).then(s => s.mtimeMs, () => Infinity);
      if (owner(pid, lockedAt)) {
        onWait?.(pid);
        await this.lockPause(Date.now() - started < pollMs.fastForMs ? pollMs.fast : pollMs.slow);
        continue;
      }
      // Clearing a stale lock is itself claimed (worker.lock.recovery, holding the clearer's pid), so two starts can't
      // both clear it. A claim whose holder is gone or isn't a live worker, or that is older than RECOVERY_STALE_MS,
      // was left by a worker that died mid-clear: it is removed and the clear runs again.
      const recovery = await open(`${path}.recovery`, "wx", 0o600).catch(error => { if ((error as NodeJS.ErrnoException).code === "EEXIST") return null; throw error; });
      if (!recovery) {
        const held = await readFile(`${path}.recovery`, "utf8").catch(() => null);
        const since = await stat(`${path}.recovery`).then(s => s.mtimeMs, () => null);
        if (held === null || since === null) continue;
        const holder = Number(held);
        const young = Date.now() - since < RECOVERY_STALE_MS;
        const live = Number.isInteger(holder) && holder > 0 ? owner(holder, since) : held === "" && young;
        if (live && young) { onWait?.(Number.isInteger(holder) && holder > 0 ? holder : null); await this.lockPause(pollMs.fast); continue; }
        if (await readFile(`${path}.recovery`, "utf8").catch(() => null) === held) await unlink(`${path}.recovery`).catch(() => undefined);
        continue;
      }
      try {
        await recovery.writeFile(String(process.pid));
        if (await readFile(path, "utf8").catch(() => null) === prior) await unlink(path);
      } finally { await recovery.close(); await unlink(`${path}.recovery`); }
    }
    await lockHeld(this.directory, () => this.closing); // the files beside state.json are read anew too
    if (this.closing) { this.releaseLock(); throw stopping(); }
    this.state = this.saved = this.written = this.glanced = null;
    this.era++; this.unowned = false;
    return async () => this.releaseLock();
  }
  /** This store's worker.lock claim, known from before it is written (invariant 380). */
  private claim: { path: string; token: string } | null = null;
  /**
   * Gives back this store's lock claim, whether or not lock() has returned yet (invariant 380). Mandatory ownership
   * cleanup, even after the save deadline expires: synchronous, so no filesystem callback queues behind it that stop
   * could abandon just before process.exit() (invariant 40). Only removes this claim, never a replacement.
   */
  releaseLock(): void {
    const claim = this.claim;
    if (!claim) return;
    let held: string;
    try { held = readFileSync(claim.path, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (held === claim.token) unlinkSync(claim.path);
  }
  /** A wait between lock attempts that close() cuts short; it never keeps the process alive on its own. */
  private lockPause(ms: number): Promise<void> {
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.wakeLock = null; resolve(); }, ms);
      (timer as { unref?: () => void }).unref?.();
      this.wakeLock = () => { clearTimeout(timer); this.wakeLock = null; resolve(); };
    });
  }
  private wakeLock: (() => void) | null = null;
}

/**
 * How long read timestamps alone may wait in memory (store-writes-only-real-changes). 2026-11-12: 17 of 19 live
 * state.json writes (1.3 MB each) only moved PR read times. A crash loses at most this much of them, which costs
 * nothing: the completion gate and the Deployed label need a read under ~2 min, and the first tick after a start
 * reads every PR fresh.
 */
export const VOLATILE_WRITE_MS = 300_000;
const topSchema = stateSchema.omit({ workspaces: true });
/** The longest a batch (an engine tick) holds its changes before they commit anyway. */
export const MAX_HOLD_MS = 10_000;
/**
 * Read timestamps: when a PR or its deployment was last observed (observedAt), and when discovery last scanned a
 * workspace's history (inventory.scannedMessageAt; 2026-11-12 live: 4 of 7 state.json writes moved only that, and
 * nothing reads it back). Nothing else is volatile.
 */
const READ_TIMES = new Set(["observedAt", "scannedMessageAt"]);
/**
 * True when two values differ in read timestamps at most. Structural like sameJson: key order doesn't count (a parsed
 * snapshot's keys come in a different order from the saved, schema-ordered one).
 */
export function sameIgnoringReadTimes(a: unknown, b: unknown): boolean { return sameJson(a, b, READ_TIMES); }
