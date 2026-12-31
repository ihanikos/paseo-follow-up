import { appendFile, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { waitWakeText } from "../shared/agent-text.mjs";
import type { State, Workspace } from "../shared/model";
import type { RepairAgent } from "../shared/owner-repairs";
import type { QueueItem } from "../shared/queue";
import { autoOff, planWakes, WAKE_TASKS_SHOWN, WAKES_PER_PASS, wakeFact, wakeGate, wakeOf, type Wake, type WakeMode } from "../shared/wait-wakes";
import { writeFileAtomic } from "./atomic-write";
import type { MessageQueue, Resolution } from "./message-queue";

/** One pass a minute at most: the wait is five minutes, and the engine ticks far more often. */
export const WAKE_PASS_GAP_MS = 60_000;
export const WAKE_LOG = "wait-wakes.jsonl";
export const WAKE_BOOK = "wait-wakes.json";
/** The log rolls to `.1` past this size. */
export const WAKE_LOG_MAX_BYTES = 4 << 20;
/** What was said is kept this long: past WAKE_MAX_AGE_MS its fact is never said anyway. */
const SAID_KEPT_MS = 7 * 86_400_000;

/** `item`: the queue id of the message that said it. `main`: its own agent couldn't take it, so the main agent hears it. */
type Said = { at: string; item?: string; main?: true };
/** `since`: when the mode in use began; only facts that came true after it are said. */
type Book = { version: 1; mode: WakeMode; since: string | null; said: Record<string, Said> };

/**
 * A waiting task wakes its own agent (shared/wait-wakes.ts has the rule). After an engine pass, at most once a minute,
 * every new fact goes to the agent of the task that waited for it, once, joined with whatever else came true for that
 * agent. An agent in a turn is left alone until it is free; one that is archived or gone hands its facts to the main
 * agent. In its dry run (it ships on) the same path runs, and every text goes to `wait-wakes.jsonl` instead.
 */
export class WaitWakes {
  private queue: MessageQueue | null = null;
  private lastPass = -Infinity;
  private running: Promise<void> | null = null;
  private book: Book = { version: 1, mode: "off", since: null, said: {} };
  /** What the file holds; empty until it was read (load, by start-up, with the lock held), and until then nothing is saved. */
  private saved = "";
  private loading: Promise<void> | null = null;
  private reading: Promise<void> | null = null;
  readonly logPath: string;
  private readonly bookPath: string;
  constructor(directory: string, private deps: {
    snapshot: () => Promise<State>;
    mode: () => Promise<WakeMode>;
    /** Null: archived, gone, failed or out of use. Throws while Paseo can't be asked. */
    agent: (agentId: string) => Promise<RepairAgent | null>;
    /** Auto-send is held everywhere (setup). */
    held: () => boolean;
    /** Which published version each awaited PR is in (server/pr-releases.ts). `wakes`: off, only what waits for a release needs it. */
    releases: (state: State, wakes: boolean) => Promise<void>;
    now?: () => number;
  }) { this.logPath = join(directory, WAKE_LOG); this.bookPath = join(directory, WAKE_BOOK); }
  private now(): number { return (this.deps.now ?? Date.now)(); }

  /** Since when facts really go to their agents: what the main agent's message leaves out (TaskWording.wakesSince). */
  liveSince = (): number | null => this.book.mode === "live" && this.book.since ? Date.parse(this.book.since) : null;

  /** Reads the book, and starts a new `since` when the mode changed. Before the first pass, so no fact goes both ways. */
  load(): Promise<void> {
    return this.loading ??= (async () => {
      // A read that fails with anything but "not there" is tried again: taken as empty, the next save would go over what was said.
      const text = await readFile(this.bookPath, "utf8").catch(e => { if ((e as NodeJS.ErrnoException).code === "ENOENT") return ""; throw e; });
      let b: Partial<Book> | null = null; try { b = JSON.parse(text) as Partial<Book>; } catch { /* a new book */ }
      if (b?.version === 1 && b.said && typeof b.said === "object") this.book = { version: 1, mode: b.mode ?? "off", since: b.since ?? null, said: b.said };
      this.saved = JSON.stringify(this.book);
      await this.setMode();
    })().catch(error => { this.loading = null; throw error; });
  }
  /** The mode in use, taken over from the settings (a change counts from now on). */
  async setMode(): Promise<WakeMode> {
    const mode = await this.deps.mode();
    if (mode !== this.book.mode) { this.book.mode = mode; this.book.since = mode === "off" ? null : new Date(this.now()).toISOString(); await this.save(); }
    return mode;
  }

  /** After an engine pass. Never throws; a pass already running is not started twice. */
  evaluate(): Promise<void> {
    const now = this.now();
    if (this.running || now - this.lastPass < WAKE_PASS_GAP_MS) return this.running ?? Promise.resolve();
    this.lastPass = now;
    this.running = this.pass().catch(error => console.warn(`[follow-up] couldn't wake the waiting tasks' agents: ${error instanceof Error ? error.message : String(error)}`)).finally(() => { this.running = null; });
    return this.running;
  }

  /** Beside the pass, one read at a time: a slow GitHub holds nothing up, and what it says counts from the next pass on. */
  private readReleases(wakes: boolean): void {
    this.reading ??= (async () => this.deps.releases(await this.deps.snapshot(), wakes))()
      .catch(error => console.warn(`[follow-up] couldn't read which release a PR is in: ${error instanceof Error ? error.message : String(error)}`)).finally(() => { this.reading = null; });
  }

  /** One pass now (tests, and evaluate). */
  async pass(): Promise<void> {
    await this.load();
    const mode = await this.setMode();
    // Also with wakes off: a task that waits for the release comes due, and closes, by it (shared/task-due.ts, shared/landed-closes.ts).
    this.readReleases(mode !== "off");
    if (mode === "off" || !this.book.since) return;
    if (this.deps.held()) return;
    const now = this.now(), { workspaces } = await this.deps.snapshot();
    const plan = planWakes(workspaces, this.hidden(), now, Date.parse(this.book.since));
    for (const x of plan.passed) this.say([x]);
    // The main agent's own go in its Auto-send message; the dry run says what that will add.
    if (mode === "dry-run" && plan.main.length) for (const mine of byAgent(plan.main, x => x.mainAgentId).values()) { await this.log({ dryRun: true, how: "auto-send", agentId: mine[0]!.mainAgentId, wakes: mine, text: waitWakeText({ lines: mine.map(x => x.line) }) }); this.say(mine); }
    let started = 0;
    const agents = new Map<string, RepairAgent | null | undefined>();
    const read = async (id: string) => { if (!agents.has(id)) agents.set(id, await this.deps.agent(id).catch(() => undefined)); return agents.get(id); };
    // Its own agent, else the main agent. An agent Paseo can't be asked about waits for the next pass.
    const to = new Map<string, { agentId: string; forMain: boolean; wakes: Wake[] }>();
    for (const x of plan.due) {
      const own = this.book.said[x.said]?.main ? null : await read(x.owner);
      if (own === undefined) continue;
      const agentId = own ? x.owner : x.mainAgentId, key = `${agentId}:${!own}`;
      const entry = to.get(key) ?? { agentId, forMain: !own, wakes: [] };
      entry.wakes.push(x); to.set(key, entry);
    }
    // The longest wait first, so a release that wakes many starts with those that waited most.
    for (const { agentId, forMain, wakes } of [...to.values()].sort((a, b) => a.wakes[0]!.at - b.wakes[0]!.at)) {
      if (started >= WAKES_PER_PASS) break;
      const agent = await read(agentId);
      if (!agent || agent.busy || this.onQueue(agentId)) continue;
      const mine = wakes.slice(0, WAKE_TASKS_SHOWN), text = this.text(mine, wakes.length - mine.length, forMain);
      if (mode === "dry-run") { await this.log({ dryRun: true, how: forMain ? "to-main" : "own", agentId, wakes: mine, text }); this.say(mine); started++; continue; }
      if (!this.queue) break;
      const id = `waited:${agentId}:${now.toString(36)}`;
      this.queue.enqueue({ id, kind: "waited", key: mine[0]!.workspaceId, ref: { agentId, tasks: mine.map(x => `${x.workspaceId}/${x.taskId}`).join(","), ...(forMain ? { forMain: "1" } : {}) }, messageId: id.replace(/:/g, "-"), text, priority: "idle", state: "queued" });
      this.say(mine, id); started++;
      agents.set(agentId, { ...agent, busy: true });
    }
    for (const [k, s] of Object.entries(this.book.said)) if (now - Date.parse(s.at) > SAID_KEPT_MS) delete this.book.said[k];
    await this.save();
  }

  /** What was said, without the facts that go to the main agent now. */
  private hidden(): Record<string, Said> { return Object.fromEntries(Object.entries(this.book.said).filter(([, s]) => !s.main || s.item)); }
  private say(wakes: readonly Wake[], item?: string): void {
    const at = new Date(this.now()).toISOString();
    for (const x of wakes) this.book.said[x.said] = { at, ...(item ? { item } : {}), ...(this.book.said[x.said]?.main ? { main: true as const } : {}) };
  }
  private text(wakes: readonly Wake[], more: number, forMain: boolean): string { return waitWakeText({ lines: wakes.map(x => x.line), more, forMain }); }
  private onQueue(agentId: string): boolean { return !!this.queue?.list().items.some(i => i.kind === "waited" && i.ref.agentId === agentId && ["queued", "sending", "uncertain"].includes(i.state)); }

  /** The queue's `waited` channel: looked at again when it goes, never into a running turn. */
  attachQueue(queue: MessageQueue): void {
    this.queue = queue;
    queue.register("waited", {
      resolve: async (item): Promise<Resolution> => {
        // The agent runs in whatever workspace it was started in, so none is asked for.
        const target = { target: { workspaceId: null, recipients: [item.ref.agentId!] } };
        // Sent already, maybe: only the arrival check decides (a-message-is-saved-before-sent-and-arrives-once).
        if (item.state !== "queued") return target;
        let agent: RepairAgent | null;
        try { agent = await this.deps.agent(item.ref.agentId!); }
        catch { return { defer: "Paseo unreachable" }; }
        if (!agent) return { cancel: UNAVAILABLE };
        if (agent.busy) return { defer: WAITS };
        const still = await this.still(item);
        if (!still.length) return { cancel: MOVED };
        item.text = this.text(still, 0, !!item.ref.forMain);
        return target;
      },
      beforeResend: async item => {
        const agent = await this.deps.agent(item.ref.agentId!);
        if (!agent) return UNAVAILABLE;
        // The queue keeps it and looks again. Only the turn: anything else that holds it might never clear.
        if (agent.turn) throw new Error(WAITS);
        return (await this.still(item)).length ? null : MOVED;
      },
      project: item => this.project(item),
    });
  }
  /** The message's tasks that still wait and whose fact nobody wrote about since. */
  private async still(item: QueueItem): Promise<Wake[]> {
    const since = this.liveSince();
    if (since === null || this.deps.held()) return [];
    const { workspaces } = await this.deps.snapshot(), now = this.now();
    return item.ref.tasks!.split(",").flatMap(t => {
      const [workspaceId, taskId] = t.split("/");
      const w = workspaces.find((w: Workspace) => w.id === workspaceId), o = w?.obligations.find(o => o.id === taskId);
      const f = w && o && wakeGate(w) === "go" && !autoOff(o, w) ? wakeFact(o, w, now, since) : null;
      return f ? [wakeOf(w!, o!, f)] : [];
    });
  }
  private async project(item: QueueItem): Promise<void> {
    if (!["sent", "failed", "cancelled"].includes(item.state)) return;
    await this.load().catch(() => undefined); // the queue goes on without it
    const mine = Object.entries(this.book.said).filter(([, s]) => s.item === item.id);
    if (item.state === "sent") { await this.log({ dryRun: false, how: item.ref.forMain ? "to-main" : "own", agentId: item.ref.agentId!, keys: mine.map(([k]) => k), text: item.text }); return; }
    for (const [k, s] of mine) {
      // Its own agent can't take it: the main agent's from now on. The main agent couldn't either: nobody is left.
      if (item.state === "failed" || item.reason === UNAVAILABLE) { if (!s.main && !item.ref.forMain) this.book.said[k] = { at: s.at, main: true }; }
      // It changed before it went: planned anew if there is still something to say.
      else delete this.book.said[k];
    }
    await this.save();
  }
  /** Messages that reached their agent and were stopped before they ran (server/stopped-prompts.ts): said again. */
  async neverRan(items: readonly { id: string }[]): Promise<void> {
    await this.load(); // start-up's read may have failed: a book that isn't read would keep the fact as said
    for (const [k, s] of Object.entries(this.book.said)) if (s.item && items.some(i => i.id === s.item)) { if (s.main) this.book.said[k] = { at: s.at, main: true }; else delete this.book.said[k]; }
    await this.save();
  }

  private async save(): Promise<void> {
    const text = JSON.stringify(this.book);
    if (!this.saved || text === this.saved) return; // an empty book never goes over one that wasn't read
    await writeFileAtomic(this.bookPath, text, { mode: 0o600 });
    this.saved = text;
  }
  private async log(row: { dryRun: boolean; how: string; agentId: string; text: string; keys?: string[]; wakes?: readonly Wake[] }): Promise<void> {
    const { wakes, ...rest } = row, at = this.now();
    const size = await stat(this.logPath).then(s => s.size, () => 0);
    if (size > WAKE_LOG_MAX_BYTES) await rename(this.logPath, `${this.logPath}.1`).catch(() => undefined);
    const tasks = wakes?.map(x => ({ workspaceId: x.workspaceId, taskId: x.taskId, key: x.key, factAt: new Date(x.at).toISOString() }));
    await appendFile(this.logPath, `${JSON.stringify({ at: new Date(at).toISOString(), ...rest, ...(tasks ? { tasks } : {}) })}\n`, { mode: 0o600 }).catch(() => undefined);
  }
}
const byAgent = <T>(list: readonly T[], of: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of list) m.set(of(x), [...(m.get(of(x)) ?? []), x]); return m; };
const WAITS = "waits for the agent's turn to end";
const UNAVAILABLE = "The task's agent isn't available, so the main agent gets it.";
const MOVED = "The task moved on before it went.";
