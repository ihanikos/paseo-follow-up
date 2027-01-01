import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import type { Act, Verb } from "./their-word";

/**
 * What the developer allowed an agent's shell once (docs/prs.md#the-shell): the step, the pull request and whom or what it
 * names, never the command's text. Only the worker writes it, on a press; no tool does.
 * Nothing in it goes into a log, a report or an answer. A file that can't be read allows nothing.
 */
export const PERMISSIONS_FILE = "step-permissions.json";
export const KEPT_MS = 7 * 86_400_000;
const MAX = 500;

type Once = { agent: string; verb: Verb; key: string; names: string[]; at: string };
/** When the developer allowed a step, by its pull request's key in small letters. */
export type Given = ReadonlyMap<string, number>;
/** A login or a label is the same in any case; a branch counts letter for letter. */
export const namesOf = (act: Act) => (act.names ?? []).map(n => act.verb === "retarget" ? n.is : n.is.toLowerCase()).sort();
const isOnce = (x: unknown): x is Once => { const o = x as Once | null; return !!o && typeof o.agent === "string" && typeof o.verb === "string" && typeof o.key === "string" && Array.isArray(o.names) && Number.isFinite(Date.parse(o.at)); };

export class StepPermissions {
  private rows: Once[] | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly path: string;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  constructor(directory: string, private now: () => number = Date.now) { this.path = join(directory, PERMISSIONS_FILE); }

  private turn<T>(work: () => Promise<T>): Promise<T> { const next = this.tail.then(work); this.tail = next.catch(() => undefined); return next; }
  private async load(): Promise<Once[]> {
    if (!this.rows) {
      const file = await readFile(this.path, "utf8").then(t => JSON.parse(t) as { once?: unknown }, () => null).catch(() => null);
      this.rows = Array.isArray(file?.once) ? file.once.filter(isOnce) : [];
      await chmod(this.path, 0o600).catch(() => undefined);
    }
    return this.rows.filter(r => this.holds(r));
  }
  /** What is over leaves the file when it ends, not at the next use. */
  start(): Promise<void> {
    return this.turn(async () => { const rows = await this.load(); if (rows.length < this.rows!.length) await this.save(rows); else this.arm(); });
  }
  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped || !this.rows?.length) return;
    const wait = Math.max(1_000, Math.min(...this.rows.map(r => this.ends(r))) - this.now());
    this.timer = setTimeout(() => void this.start().catch(() => { this.timer = null; }), Math.min(wait, 86_400_000));
    this.timer.unref?.();
  }
  private async save(rows: Once[]): Promise<void> {
    const kept = rows.slice(-MAX);
    await writeFileAtomic(this.path, JSON.stringify({ version: 1, once: kept }), { mode: 0o600, mkdir: true });
    this.rows = kept;
    this.arm();
  }
  private ends(r: Once): number { return Date.parse(r.at) + KEPT_MS; }
  private holds(r: Once): boolean { return this.now() < this.ends(r); }
  private find(rows: readonly Once[], agent: string, act: Act): Once[] {
    const names = JSON.stringify(namesOf(act));
    return act.targets.map(t => rows.find(r => r.agent === agent && r.verb === act.verb && r.key === t.key.toLowerCase() && JSON.stringify(r.names) === names)!);
  }

  /** When each pull request of this step was allowed, or null when one of them isn't. It uses nothing up. */
  look(agent: string, act: Act): Promise<Given | null> {
    return this.turn(async () => {
      const mine: readonly (Once | undefined)[] = this.find(await this.load(), agent, act);
      return mine.length && mine.every(Boolean) ? new Map(mine.map(r => [r!.key, Date.parse(r!.at)])) : null;
    });
  }
  /** They took it back for these pull requests, in words nobody can undo: it is gone for good. One given since stays. */
  drop(agent: string, act: Act, given: Given, keys: readonly string[]): Promise<void> {
    return this.turn(async () => {
      const rows = await this.load(), over = new Set(this.find(rows, agent, act).filter(r => r && keys.includes(r.key) && Date.parse(r.at) === given.get(r.key)));
      if (over.size) await this.save(rows.filter(r => !over.has(r)));
    });
  }
  /**
   * Uses up what allows this step, or null when something in it isn't allowed. One permission is one run: nothing here
   * learns whether the command worked, and the developer may have taken the step back since. Looking and using are one
   * turn, so two commands never run on one permission. `back` undoes it, for a command that is stopped after all.
   * `given`: what `look` found, so a press since then is looked at first.
   */
  take(agent: string, act: Act, given: Given): Promise<{ back(): Promise<void> } | null> {
    return this.turn(async () => {
      const rows = await this.load(), mine: readonly (Once | undefined)[] = act.targets.length ? this.find(rows, agent, act) : [undefined];
      if (!mine.every(r => r && Date.parse(r.at) === given.get(r.key))) return null;
      const used = rows.filter(r => mine.includes(r));
      await this.save(rows.filter(r => !used.includes(r)));
      return { back: () => this.turn(async () => { await this.save([...await this.load(), ...used.filter(r => this.holds(r))]); }) };
    });
  }
  give(agent: string, act: Act): Promise<void> {
    return this.turn(async () => {
      const at = new Date(this.now()).toISOString(), rows = await this.load(), old = new Set(this.find(rows, agent, act));
      await this.save([...rows.filter(r => !old.has(r)), ...act.targets.map((t): Once => ({ agent, verb: act.verb, key: t.key.toLowerCase(), names: namesOf(act), at }))]);
    });
  }
}
