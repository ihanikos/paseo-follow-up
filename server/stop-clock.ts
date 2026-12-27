import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import type { State } from "../shared/model";
import { emptyStopBook, parseStopBook, stopClock, type StopBook } from "../shared/stop-clock";
import { nothingMovingList, type ListWatch, type NothingMovingEntry } from "../shared/task-nudges";

/** One pass a minute at most: the clock is minutes long, and the engine ticks far more often. */
export const STOP_PASS_GAP_MS = 60_000;
/** The file keeps the name it had while stopped tasks woke agents, so an update keeps each task's clock. */
export const STOP_BOOK = "task-wakes.json";
/** What those wakes logged, with task titles in it: nothing reads or writes it any more, so it is removed. */
const OLD_LOGS = ["task-wakes.jsonl", "task-wakes.jsonl.1"];

/**
 * The worker's side of the list of tasks nothing moves (shared/task-nudges.ts has the rule). After each engine pass, at
 * most once a minute and only while the list is on, it keeps each stopped task's clock (shared/stop-clock.ts) in
 * `task-wakes.json` and builds each workspace's list. It sends nothing.
 */
export class StopClock {
  private book: StopBook | null = null;
  private saved = "";
  private readonly path: string;
  private lastPass = -Infinity;
  private running: Promise<void> | null = null;
  /** The main agents' lists by workspace, from the last pass. */
  private lists = new Map<string, NothingMovingEntry[]>();
  constructor(private directory: string, private deps: {
    snapshot: () => Promise<State>;
    /** The switch (feature task-nudges); off keeps no clock and no list. */
    enabled: () => Promise<boolean>;
    /** The open check watches. */
    watches: () => Promise<ListWatch[]>;
    /** A list changed. */
    changed: () => void;
    now?: () => number;
  }) { this.path = join(directory, STOP_BOOK); }

  /** After an engine pass. Never throws; a pass already running is not started twice. */
  evaluate(): Promise<void> {
    const now = (this.deps.now ?? Date.now)();
    if (this.running || now - this.lastPass < STOP_PASS_GAP_MS) return this.running ?? Promise.resolve();
    this.lastPass = now;
    this.running = this.pass(now).catch(error => console.warn(`[follow-up] couldn't list the tasks nothing moves: ${error instanceof Error ? error.message : String(error)}`)).finally(() => { this.running = null; });
    return this.running;
  }

  private async pass(now: number): Promise<void> {
    const saved = await this.load();
    // Off: no clock either, or a task that moved meanwhile would read as stopped all along once it is on again.
    if (!await this.deps.enabled().catch(() => true)) { await this.write(emptyStopBook()); this.setLists(new Map()); return; }
    const { workspaces } = await this.deps.snapshot();
    const book = stopClock(workspaces, saved, now);
    await this.write(book);
    const watches = await this.deps.watches().catch(() => []);
    this.setLists(new Map(workspaces.flatMap(w => { const list = nothingMovingList(w, { book, watches }, now); return list.length ? [[w.id, list] as const] : []; })));
  }

  /** Replaces the lists; tells the scope writer only when one changed. */
  private setLists(next: Map<string, NothingMovingEntry[]>): void {
    const same = next.size === this.lists.size && [...next].every(([k, v]) => JSON.stringify(v) === JSON.stringify(this.lists.get(k)));
    this.lists = next;
    if (!same) this.deps.changed();
  }
  /** The main agent's list for a workspace (scopes.json, workspace_status), from the last pass. */
  nothingMoving(workspaceId: string): NothingMovingEntry[] { return this.lists.get(workspaceId) ?? []; }

  /** The book, read once (an unreadable file starts a fresh one). */
  private async load(): Promise<StopBook> {
    if (this.book) return this.book;
    for (const name of OLD_LOGS) await rm(join(this.directory, name), { force: true }).catch(() => undefined);
    try { const text = await readFile(this.path, "utf8"); this.book = parseStopBook(JSON.parse(text)); this.saved = text; }
    catch { this.book = emptyStopBook(); this.saved = JSON.stringify(this.book); }
    return this.book;
  }
  /** Written atomically, only when it changed. */
  private async write(book: StopBook): Promise<void> {
    this.book = book;
    const text = JSON.stringify(book);
    if (text === this.saved) return;
    await writeFileAtomic(this.path, text, { mode: 0o600 });
    this.saved = text;
  }
}
