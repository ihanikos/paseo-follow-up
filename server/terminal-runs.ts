import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isTheCommand, leadWords, shellReports, terminalEnds, terminalEvents, type TerminalEnd, type TerminalEvent } from "../shared/terminal-run";
import { checkedCommand, commandKey, terminalName } from "../shared/terminal-command";
import { endsAt, isSignIn, SCREEN_ROWS, siteName } from "../shared/terminal-screen";
import { outputOf, promptOf, withoutSecrets, type RunFrom, type SavedOutput } from "../shared/terminal-output";
import { CANT_RUN, type LastingApi } from "./lasting-api";
import { SHELL_FILES } from "./terminal-shell";
import { psFacts } from "./store";
import { cacheAge } from "../shared/cache-age";
import { keepsRunning, SignInWait } from "../shared/terminal-asks";
import { AskWatch } from "./terminal-asks";

/**
 * Open in terminal reports the end (invariant 1537, `a-typed-command-reports-its-end`). The app opens the tab with the
 * start script this prepares (server/terminal-shell.ts); the shell writes when the ask's command starts and ends, and
 * the worker reads that file. It reads output only of a Run the developer shares (`the-agent-gets-the-output`), and presses Enter only for the card's Run (`run-on-the-card`), where
 * the worker makes the terminal itself.
 *
 * A run is a private folder, `terminal-runs/<id>/`: run.json (whose ask) and events (what the shell wrote). It lives
 * while its ask is open and its shell is, so a reload picks it up again. The file is read once a second, only while a
 * run exists.
 */
export type TerminalRun = { workspaceId: string; command: string; createdAt: number; /** Ends already told. */ told: number; /** A sign-in on it is over. */ over?: boolean; /** Run on the card: the terminal the worker made for it. */ terminal?: string; /** It worked, or the developer stopped it: its tab closes soon. */ worked?: boolean; /** When Stop was first pressed. */ halted?: number; /** Its output goes to the agent, and the prompt it was typed at. */ share?: boolean; from?: RunFrom; /** It showed a sign-in, so its tab is never run in again. */ signIn?: boolean; /** When it was started from the card, whether it waits for the developer, and whether the agent heard that it still runs. */ at?: number; asks?: boolean; still?: boolean; /** Its ask says Running: how many lines the shell had written when its words were typed. */ marked?: number; /** Which process its shell is, not only its number. */ born?: string };
/** The slice of Paseo's terminals Run uses: over the worker's own connection (server/lasting-api.ts), never a request's, since a run is read and its tab closed long after Run was answered. */
export type RunTerminals = LastingApi["terminals"];
export interface TerminalRunsDeps {
  shell(): string | undefined;
  /** Whether an open ask still shows this command. Throws while that can't be read. */
  asked(run: TerminalRun): Promise<boolean>;
  /** `output`: the command's lines, null when it isn't shared or a sign-in was there. */
  worked(run: TerminalRun, end: TerminalEnd, output: SavedOutput | null): Promise<void>;
  failed(run: TerminalRun, end: TerminalEnd, output: SavedOutput | null): Promise<void>;
  save?(run: TerminalRun, end: TerminalEnd, output: { text: string; cut: boolean }): Promise<SavedOutput>;
  /** Run on the card: it started, and its terminal closed before it ended. */
  started?(run: TerminalRun, at: number): Promise<void>;
  lost?(run: TerminalRun, startedAt: number): Promise<void>;
  /** No ask says it runs any more, open or closed (one closed meanwhile can come back). How it ended was told before, if anybody knows. */
  settled?(run: TerminalRun): Promise<void>;
  /** The developer stopped it: Stop on the card, or Ctrl+C in its terminal. */
  stopped?(run: TerminalRun, startedAt: number, output: SavedOutput | null): Promise<void>;
  /** It waits for the developer now, or no longer does (`run.asks`). */
  asks?(run: TerminalRun): Promise<void>;
  /** It still runs: told once a run. */
  still?(run: TerminalRun, startedAt: number, output: SavedOutput | null): Promise<void>;
  /** A sign-in there was finished, or the command went on without it. */ signInOver?(terminal: string): void;
  watch?(shell: number, command: string, lines: () => Promise<readonly string[] | null>, signIn: SignInWait): Pick<AskWatch, "look" | "quiet">;
  terminals?(): RunTerminals | null;
  now?(): number;
  alive?(pid: number): boolean;
  born?(pid: number): Promise<string | null>;
}
export const RUN_POLL_MS = 1_000;
/** A failed command is often run again at once, fixed: the agent hears of it only when that didn't happen. */
export const RETRY_WAIT_MS = 15_000;
/** Run waits this long for its shell. */
const START_WITHIN_MS = 10_000, START_POLL_MS = 50, PROMPT_WITHIN_MS = 1_000;
/** A Run whose start the shell hasn't told by then: its ask doesn't say Running any more (`running-means-heard`). */
export const STARTED_WITHIN_MS = 5_000;
/** A second Stop, once Ctrl+C had this long, closes the terminal. */
const STOP_AGAIN_MS = 2_000;
/** What a shell reports for a command that Ctrl+C ended. */
const CTRL_C = 130;
/** The tab's shell never came up (the tab was closed first). */
export const READY_WITHIN_MS = 60_000;
/** A Run's tab stays this long after it worked, so its last lines can be read. */
export const CLOSE_AFTER_MS = 10_000;
/** A command that keeps running (a server) has started once it printed and went quiet; one that never goes quiet, after the longer wait. */
const STARTED_MS = 5_000, STARTED_AT_LATEST_MS = 30_000;
/** Any other command: the agent hears that it still runs, in case it never ends. */
export const STILL_MS = 2 * 60_000;
/** Ctrl+U first: anything already typed at that prompt is not run with it. Refuses what the card can't show: Enter is pressed for them. */
const typed = (command: string) => `\x15${checkedCommand(command)}\r`;
const starts = (run: TerminalRun, e: TerminalEvent | undefined): e is Extract<TerminalEvent, { kind: "start" }> => e?.kind === "start" && isTheCommand(run.command, e.command);
/** A process's own mark: after a computer restart another program can have its number. */
async function bornAt(pid: number): Promise<string | null> {
  try {
    const [boot, stat] = await Promise.all([readFile("/proc/sys/kernel/random/boot_id", "utf8"), readFile(`/proc/${pid}/stat`, "utf8")]);
    return `${boot.trim()} ${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}`;
  } catch { return process.platform === "linux" ? null : String(psFacts(pid)?.started ?? "") || null; }
}
const ID = /^[0-9a-f-]{36}$/;

export class TerminalRuns {
  private readonly runs = new Map<string, TerminalRun>();
  private readonly watches = new Map<string, Pick<AskWatch, "look" | "quiet">>();
  private readonly signIns = new Map<string, SignInWait>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private reading: Promise<void> | null = null;
  constructor(private readonly dir: string, private readonly o: TerminalRunsDeps) {}

  /** What the new tab starts, or null when the developer's shell can't report: the app then opens a plain terminal. */
  async prepare(input: { workspaceId: string; command: string }): Promise<{ command: string; args: string[] } | null> { return (await this.make(input))?.start ?? null; }
  /** Whether Run works here: this shell tells when a command ends. */
  get canRun(): boolean { return shellReports(this.o.shell(), process.platform); }
  /** Run on the card: one terminal per ask, however often and from wherever it is pressed. */
  run(input: { workspaceId: string; command: string; cols: number; share?: boolean }): Promise<string> {
    const key = commandKey(input.workspaceId, input.command);
    const now = this.starting.get(key) ?? this.begin(input).finally(() => this.starting.delete(key));
    this.starting.set(key, now); return now;
  }
  /** Stop on the card. The run remembers it, so however the command then ends, the developer ended it. */
  async halt({ workspaceId, command }: { workspaceId: string; command: string }): Promise<void> {
    const [id, run] = [...this.runs].find(([, r]) => r.terminal && !r.worked && r.workspaceId === workspaceId && r.command === command) ?? [], tab = run && this.o.terminals?.()?.ref(run.terminal!);
    if (!id || !run || !tab) throw new Error("This command doesn't run any more.");
    if (run.halted && this.now() - run.halted > STOP_AGAIN_MS) return void await tab.kill().catch(() => undefined);
    run.halted ??= this.now(); await this.save(id, run); await tab.write("\x03");
  }
  private readonly starting = new Map<string, Promise<string>>();
  private async begin({ workspaceId, command, cols, share }: { workspaceId: string; command: string; cols: number; share?: boolean }): Promise<string> {
    const terminals = this.o.terminals?.(); if (!terminals || !this.canRun) throw new Error(CANT_RUN);
    checkedCommand(command); // An ask stored before the tool refused such characters: no terminal opens for it.
    const known = [...this.runs].find(([, r]) => r.terminal && !r.worked && r.workspaceId === workspaceId && r.command === command);
    if (known) {
      const [id, run] = known, events = await this.events(id) ?? [], last = events.at(-1), ready = events.find(e => e.kind === "ready");
      const up = !!ready && await this.up(id, run, ready.pid);
      if (up && starts(run, last)) { if (run.marked === undefined) await this.mark(id, run, events.length - 1, last.at); return run.terminal!; }
      if (up && run.marked !== undefined) return run.terminal!; // Typed a moment ago.
      // Run again in the same tab, unless the developer went on with something else there. A sign-in's rows never come
      // back on the card, and a line that never started may still stand there: both get a new tab.
      if (up && (last?.kind === "ready" || last?.kind === "end" && (run.signIn || isSignIn(command)))) await terminals.ref(run.terminal!).kill().catch(() => undefined);
      else if (up && last?.kind === "end") { try { await this.shares(id, run, share); await this.type(id, run, events.length); return run.terminal!; } catch (error) { await this.drop(id).catch(() => undefined); throw error; } }
      await this.drop(id);
    }
    const made = await this.make({ workspaceId, command }); if (!made) throw new Error("The command couldn't be started.");
    try {
      const { id: terminal } = await terminals.create({ workspaceId, name: terminalName(command), ...made.start, size: { rows: SCREEN_ROWS, cols } });
      made.run.terminal = terminal; await this.save(made.id, made.run);
      for (let t = 0; !(await this.events(made.id))?.some(e => e.kind === "ready"); t += START_POLL_MS) {
        if (t >= START_WITHIN_MS || this.stopped) { await terminals.ref(terminal).kill().catch(() => undefined); throw new Error("The terminal didn't start. Use Open in terminal."); }
        await new Promise(r => setTimeout(r, START_POLL_MS));
      }
      const events = await this.events(made.id) ?? [];
      await this.up(made.id, made.run, events.find(e => e.kind === "ready")!.pid);
      await this.shares(made.id, made.run, share);
      await this.type(made.id, made.run, events.length);
      return terminal;
      // What couldn't be settled now stays, and the next look settles it.
    } catch (error) { await this.drop(made.id).catch(() => undefined); throw error; }
  }
  /** The ask says Running, then the words and Enter. `seen`: the lines the shell had written by then. */
  private async type(id: string, run: TerminalRun, seen: number): Promise<void> {
    const words = typed(run.command);
    await this.mark(id, run, seen, this.now());
    await writeFile(join(this.dir, id, "typed"), run.command, { mode: 0o600 });
    await this.o.terminals!()!.ref(run.terminal!).write(words);
  }
  /**
   * `running-means-heard`: an ask says Running only while a run is here that will hear its end. The run remembers it said
   * so (`marked`) before the ask does, and only `settle` takes it back, after every end: `drop` can't forget a run whose
   * ask still says Running, and `look` settles one whose start never came.
   */
  private async mark(id: string, run: TerminalRun, seen: number, at: number): Promise<void> { run.marked = seen; run.at = at; delete run.asks; await this.save(id, run); await this.o.started?.(run, at); }
  private async settle(id: string, run: TerminalRun): Promise<void> {
    if (run.marked === undefined) return;
    await rm(join(this.dir, id, "typed"), { force: true });
    await this.o.settled?.(run);
    delete run.marked;
  }
  /** Before the words are typed: whether this run's output is the agent's, and where it will begin. Nothing is read when it isn't. */
  private async shares(id: string, run: TerminalRun, share = false): Promise<void> {
    run.share = share && !isSignIn(run.command); delete run.from; run.at = this.now(); delete run.asks; delete run.still; delete run.halted; this.watches.delete(id);
    // Run again in the same tab: what stands there is from the last time.
    delete run.over; this.signIns.get(id)?.over();
    // The shell reports it is ready just before it draws its prompt.
    for (let t = 0; run.share && !run.from && t < PROMPT_WITHIN_MS && !this.stopped; t += START_POLL_MS) {
      const lines = await this.lines(run); if (!lines) break;
      const from = promptOf(lines); if (from.prompt) run.from = from; else await new Promise(r => setTimeout(r, START_POLL_MS));
    }
    await this.save(id, run);
  }
  private async lines(run: TerminalRun, start = 0): Promise<readonly string[] | null> {
    try { return (await this.o.terminals?.()?.ref(run.terminal!).capture?.({ start }))?.lines ?? null; } catch { return null; }
  }
  /** One read of the tab, once the command ended, and none when anything else was typed there since. */
  private async output(id: string, run: TerminalRun, end: TerminalEnd): Promise<SavedOutput | null> {
    if (!run.share || !run.terminal || run.signIn || isSignIn(end.command) || !this.o.save) return null;
    const lines = await this.lines(run), last = (await this.events(id))?.at(-1);
    if (!lines || last?.kind !== "end" || last.at !== end.endedAt) return null;
    const out = outputOf(lines, run.from, end.command);
    if (!out) { run.signIn = true; await this.save(id, run); return null; }
    return out.text ? this.o.save(run, end, { ...out, text: withoutSecrets(out.text) }).catch(() => null) : null;
  }
  /** Its sign-in came back: it waits for nobody, also when the command prints nothing about it, unless it printed another one since. */
  async answered(terminal: string, printed: string): Promise<void> {
    for (const [id, run] of this.runs) if (run.terminal === terminal) { const s = this.signIns.get(id) ?? new SignInWait(run.command, run.over); this.signIns.set(id, s); s.over(printed); run.over = !s.open; await this.save(id, run); this.o.signInOver?.(terminal); }
  }
  /** Whether this address on that terminal is a sign-in that is over. */
  signInOver(terminal: string, address: string): boolean { return [...this.runs].some(([id, r]) => r.terminal === terminal && !!this.signIns.get(id)?.past.has(address)); }
  /** The printed addresses of that terminal's sign-ins that ended on this computer and are over. */
  cameBack(terminal: string): string[] { return [...this.runs].flatMap(([id, r]) => r.terminal === terminal ? [...this.signIns.get(id)?.past ?? []].filter(k => siteName(k) && endsAt(k)) : []); }
  /** This terminal showed a sign-in. */
  async signedIn(terminal: string): Promise<void> { for (const [id, run] of this.runs) if (run.terminal === terminal && !run.signIn) { run.signIn = true; await this.save(id, run); } }
  /**
   * Whether an ask's command, run on a card or opened in a terminal, still has an end to tell: its Run starts or was
   * typed, its tab opened and it didn't run yet, it runs, or it ended and that isn't told. Once its tab is gone, only
   * what the next look tells. It only reads, since a look can end the run meanwhile. Asked of the run and not of the
   * card: a later card for the same command hears this end too.
   */
  async pending(workspaceId: string, command: string): Promise<boolean> {
    await this.restoring;
    if (this.starting.has(commandKey(workspaceId, command))) return true;
    for (const [id, run] of this.runs) {
      if (run.worked || run.workspaceId !== workspaceId || run.command !== command) continue;
      const events = await this.events(id); if (!events) { if (run.marked !== undefined) return true; continue; }
      const ends = terminalEnds(events).filter(e => isTheCommand(command, e.command)), untold = ends.length > run.told, runs = starts(run, events.at(-1));
      // Closed while it ran again: a success before that is told, a failure isn't.
      if (await this.gone(id, run, events, false) ? (!runs ? untold : untold ? ends.at(-1)!.code === 0 : !!run.terminal) : untold || runs || (run.terminal ? run.marked !== undefined && this.now() - run.at! < STARTED_WITHIN_MS : !ends.length)) return true;
    }
    return false;
  }
  /** Whether a card's command still has a run that will hear its end. */
  hears(terminal: string): boolean { return [...this.runs.values()].some(r => r.terminal === terminal && r.marked !== undefined); }
  private async events(id: string): Promise<TerminalEvent[] | null> { const text = await readFile(join(this.dir, id, "events"), "utf8").catch(() => null); return text === null ? null : terminalEvents(text); }

  private async make(input: { workspaceId: string; command: string }): Promise<{ id: string; run: TerminalRun; start: { command: string; args: string[] } } | null> {
    const shell = this.o.shell();
    if (this.stopped || !shell || process.platform === "win32" || !["bash", "zsh"].includes(basename(shell))) return null;
    const word = leadWords(input.command)[0], id = randomUUID(), at = join(this.dir, id);
    if (!word) return null;
    for (const [name, text] of Object.entries(SHELL_FILES)) {
      const path = join(this.dir, "shell", name);
      if (await readFile(path, "utf8").catch(() => null) === text) continue;
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, text, { mode: 0o600 });
    }
    const run: TerminalRun = { workspaceId: input.workspaceId, command: input.command, createdAt: this.now(), told: 0 };
    await mkdir(at, { recursive: true, mode: 0o700 });
    await writeFile(join(at, "events"), "", { mode: 0o600 });
    await this.save(id, run);
    this.runs.set(id, run); this.next();
    return { id, run, start: { command: "/bin/sh", args: [join(this.dir, "shell", "launch.sh"), at, word, terminalName(input.command)] } };
  }
  /** The runs an earlier worker left, picked up where it stopped. */
  restore(): Promise<void> { return this.restoring = this.readBack(); }
  private restoring: Promise<void> | null = null;
  private async readBack(): Promise<void> {
    for (const id of (await readdir(this.dir).catch(() => [] as string[])).filter(n => ID.test(n))) {
      const run = await readFile(join(this.dir, id, "run.json"), "utf8").then(t => JSON.parse(t) as TerminalRun).catch(() => null);
      if (run?.command && run.workspaceId) this.runs.set(id, run); else await this.drop(id);
    }
    this.next();
  }
  async stop(): Promise<void> { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; await this.reading; }
  get open(): number { return this.runs.size; }

  private now(): number { return this.o.now?.() ?? Date.now(); }
  private save(id: string, run: TerminalRun): Promise<void> { return writeFile(join(this.dir, id, "run.json"), JSON.stringify(run), { mode: 0o600 }); }
  private async drop(id: string): Promise<void> { const run = this.runs.get(id); if (run) await this.settle(id, run); this.runs.delete(id); this.same.delete(id); this.watches.delete(id); this.signIns.delete(id); await rm(join(this.dir, id), { recursive: true, force: true }).catch(() => undefined); }
  private next(): void {
    if (this.stopped || this.timer || !this.runs.size) return;
    this.timer = setTimeout(() => { this.timer = null; void this.read().finally(() => this.next()); }, RUN_POLL_MS);
    this.timer.unref?.();
  }
  /** One look at every run. Anything that fails is looked at again on the next. */
  read(): Promise<void> {
    return this.reading ??= (async () => {
      for (const [id, run] of [...this.runs]) if (!this.stopped) await this.look(id, run).catch(() => undefined);
    })().finally(() => { this.reading = null; });
  }
  private async look(id: string, run: TerminalRun): Promise<void> {
    const events = await this.events(id);
    if (events === null) { if (run.marked !== undefined && await this.o.asked(run)) await this.o.lost?.(run, run.at!); return this.drop(id); }
    const ends = terminalEnds(events).filter(e => isTheCommand(run.command, e.command));
    const ready = events.find(e => e.kind === "ready");
    const gone = await this.gone(id, run, events);
    const end = ends.at(-1), last = events.at(-1);
    if (run.worked) {
      if (!gone && last?.kind === "end" && cacheAge(this.now(), last.at) < CLOSE_AFTER_MS) return;
      // Closed only while nothing else was typed there since.
      if (!gone && last?.kind === "end") await this.o.terminals?.()?.ref(run.terminal!).kill().catch(() => undefined);
      return this.drop(id);
    }
    if (end && ends.length > run.told) {
      const again = starts(run, last);
      if (run.terminal && !again && (run.halted || end.code === CTRL_C)) {
        if (await this.o.asked(run)) await this.o.stopped?.(run, end.startedAt, await this.output(id, run, end));
        run.worked = true; await this.settle(id, run); return this.save(id, run);
      }
      // Only the newest run counts: an earlier one was run again since.
      if (end.code === 0) { if (await this.o.asked(run)) await this.o.worked(run, end, await this.output(id, run, end)); if (!run.terminal) return this.drop(id); run.worked = true; await this.settle(id, run); return this.save(id, run); }
      // A Run is run again from its card, which says it failed at once.
      if (!again && (gone || run.terminal || this.now() - end.endedAt >= RETRY_WAIT_MS)) {
        if (await this.o.asked(run)) await this.o.failed(run, end, await this.output(id, run, end));
        run.told = ends.length; await this.settle(id, run); await this.save(id, run);
      }
      if (!gone || run.told < ends.length) return;
    }
    const runs = !!run.terminal && starts(run, last);
    if (gone && runs && await this.o.asked(run)) await (run.halted ? this.o.stopped?.(run, last.at, null) : this.o.lost?.(run, last.at));
    if (gone || !await this.o.asked(run)) return this.drop(id);
    if (runs) { if (run.marked === undefined) await this.mark(id, run, events.length - 1, last.at); await this.runsOn(id, run, ready!, last); }
    else if (run.marked !== undefined && this.now() - run.at! >= STARTED_WITHIN_MS) { await this.settle(id, run); await this.save(id, run); }
  }
  /** While it runs: whether it waits for the developer, and once, that it still runs. */
  private async runsOn(id: string, run: TerminalRun, ready: Extract<TerminalEvent, { kind: "ready" }>, start: Extract<TerminalEvent, { kind: "start" }>): Promise<void> {
    let watch = this.watches.get(id), signIn = this.signIns.get(id);
    if (!signIn) this.signIns.set(id, signIn = new SignInWait(run.command, run.over));
    if (!watch) this.watches.set(id, watch = (this.o.watch ?? ((pid, command, lines, signIn) => new AskWatch(pid, command, lines, undefined, signIn)))(ready.pid, run.command, () => this.lines(run, -SCREEN_ROWS), signIn));
    const over = signIn.past.size, asks = await watch.look();
    if (signIn.past.size !== over) { run.over = true; await this.save(id, run); this.o.signInOver?.(run.terminal!); }
    // A new one since: after a restart it still waits.
    else if (run.over && signIn.open) { run.over = false; await this.save(id, run); }
    // It ended while we looked: its end is told next, never that it asks.
    if ((await this.events(id))?.at(-1)?.kind !== "start") return;
    if (asks !== !!run.asks) { run.asks = asks; await this.save(id, run); await this.o.asks?.(run); }
    const ms = this.now() - start.at;
    if (run.still || asks || isSignIn(run.command) || run.signIn || !(keepsRunning(run.command) ? watch.quiet && ms >= STARTED_MS || ms >= STARTED_AT_LATEST_MS : ms >= STILL_MS)) return;
    const lines = run.share && this.o.save ? await this.lines(run) : null, out = lines && outputOf(lines, run.from, run.command);
    if (lines && !out) { run.signIn = true; return this.save(id, run); }
    if (await this.o.asked(run)) await this.o.still?.(run, start.at, out?.text ? await this.o.save!(run, { command: start.command, startedAt: start.at, endedAt: start.at, code: 0 }, { ...out, text: withoutSecrets(out.text) }).catch(() => null) : null);
    run.still = true; await this.save(id, run);
  }
  private async gone(id: string, run: TerminalRun, events: readonly TerminalEvent[], keep = true): Promise<boolean> {
    const ready = events.find(e => e.kind === "ready");
    return ready ? !await this.up(id, run, ready.pid, keep) : this.now() - run.createdAt > READY_WITHIN_MS;
  }
  /** Whether the tab's shell is still there: that process, not another one with its number. Compared once a worker, since a number is only given again after it ended. `keep`: remember what was found. */
  private async up(id: string, run: TerminalRun, pid: number, keep = true): Promise<boolean> {
    if (!this.alive(pid)) return false;
    if (this.same.has(id)) return true;
    const born = await (this.o.born ?? bornAt)(pid);
    if (born && run.born && born !== run.born) return false;
    if (!keep) return true;
    this.same.add(id); if (born && !run.born) { run.born = born; await this.save(id, run); }
    return true;
  }
  private readonly same = new Set<string>();
  private alive(pid: number): boolean {
    if (this.o.alive) return this.o.alive(pid);
    try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
  }
}
