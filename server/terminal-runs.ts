import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isTheCommand, leadWords, terminalEnds, terminalEvents, type TerminalEnd } from "../shared/terminal-run";
import { terminalName } from "../shared/terminal-command";
import { SHELL_FILES } from "./terminal-shell";

/**
 * Open in terminal reports the end (invariant 1530, `a-typed-command-reports-its-end`). The app opens the tab with the
 * start script this prepares (server/terminal-shell.ts); the shell writes when the ask's command starts and ends, and
 * the worker reads that file. It never presses Enter and reads no output.
 *
 * A run is a private folder, `terminal-runs/<id>/`: run.json (whose ask) and events (what the shell wrote). It lives
 * while its ask is open and its shell is, so a reload picks it up again. The file is read once a second, only while a
 * run exists.
 */
export type TerminalRun = { workspaceId: string; command: string; createdAt: number; /** Ends already told. */ told: number };
export interface TerminalRunsDeps {
  shell(): string | undefined;
  /** Whether an open ask still shows this command. Throws while that can't be read. */
  asked(run: TerminalRun): Promise<boolean>;
  worked(run: TerminalRun, end: TerminalEnd): Promise<void>;
  failed(run: TerminalRun, end: TerminalEnd): Promise<void>;
  now?(): number;
  alive?(pid: number): boolean;
}
export const RUN_POLL_MS = 1_000;
/** A failed command is often run again at once, fixed: the agent hears of it only when that didn't happen. */
export const RETRY_WAIT_MS = 15_000;
/** The tab's shell never came up (the tab was closed first). */
export const READY_WITHIN_MS = 60_000;
const ID = /^[0-9a-f-]{36}$/;

export class TerminalRuns {
  private readonly runs = new Map<string, TerminalRun>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private reading: Promise<void> | null = null;
  constructor(private readonly dir: string, private readonly o: TerminalRunsDeps) {}

  /** What the new tab starts, or null when the developer's shell can't report: the app then opens a plain terminal. */
  async prepare(input: { workspaceId: string; command: string }): Promise<{ command: string; args: string[] } | null> {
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
    const run: TerminalRun = { ...input, createdAt: this.now(), told: 0 };
    await mkdir(at, { recursive: true, mode: 0o700 });
    await writeFile(join(at, "events"), "", { mode: 0o600 });
    await this.save(id, run);
    this.runs.set(id, run); this.next();
    return { command: "/bin/sh", args: [join(this.dir, "shell", "launch.sh"), at, word, terminalName(input.command)] };
  }
  /** The runs an earlier worker left, picked up where it stopped. */
  async restore(): Promise<void> {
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
  private async drop(id: string): Promise<void> { this.runs.delete(id); await rm(join(this.dir, id), { recursive: true, force: true }).catch(() => undefined); }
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
    const text = await readFile(join(this.dir, id, "events"), "utf8").catch(() => null);
    if (text === null) return this.drop(id);
    const events = terminalEvents(text), ends = terminalEnds(events).filter(e => isTheCommand(run.command, e.command));
    const ready = events.find(e => e.kind === "ready");
    const gone = ready ? !this.alive(ready.pid) : this.now() - run.createdAt > READY_WITHIN_MS;
    const end = ends.at(-1);
    if (end && ends.length > run.told) {
      const last = events.at(-1)!;
      const again = last.kind === "start" && isTheCommand(run.command, last.command);
      // Only the newest run counts: an earlier one was run again since.
      if (end.code === 0) { if (await this.o.asked(run)) await this.o.worked(run, end); return this.drop(id); }
      if (!again && (gone || this.now() - end.endedAt >= RETRY_WAIT_MS)) {
        if (await this.o.asked(run)) await this.o.failed(run, end);
        run.told = ends.length; await this.save(id, run);
      }
      if (!gone || run.told < ends.length) return;
    }
    if (gone || !await this.o.asked(run)) await this.drop(id);
  }
  private alive(pid: number): boolean {
    if (this.o.alive) return this.o.alive(pid);
    try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
  }
}
