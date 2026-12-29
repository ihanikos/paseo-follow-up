import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import type { Act, Verb } from "./their-word";

/**
 * What the developer allowed an agent's shell once (docs/prs.md#the-shell): the step, the pull request and whom or what it
 * names, never the command's text. Only the worker writes it, on a press or when their own word was read; no tool does.
 * Nothing in it goes into a log, a report or an answer. A file that can't be read allows nothing.
 */
export const PERMISSIONS_FILE = "step-permissions.json";
export const KEPT_MS = 7 * 86_400_000;
/** A word was used up and its command didn't run (another step in it was stopped): how long it still holds. */
const WORD_MS = 30 * 60_000;
/** A command that failed may run again just as it was: nothing else is allowed by what is used. */
const AGAIN_MS = 10 * 60_000;
const MAX = 500;

type Once = { agent: string; verb: Verb; key: string; names: string[]; from: "card" | "word"; at: string; used?: { at: string; command: string } };
const namesOf = (act: Act) => (act.names ?? []).map(n => n.is.toLowerCase()).sort();
const isOnce = (x: unknown): x is Once => { const o = x as Once | null; return !!o && typeof o.agent === "string" && typeof o.verb === "string" && typeof o.key === "string" && Array.isArray(o.names) && Number.isFinite(Date.parse(o.at)); };

export class StepPermissions {
  private rows: Once[] | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly path: string;
  constructor(directory: string, private now: () => number = Date.now) { this.path = join(directory, PERMISSIONS_FILE); }

  private turn<T>(work: () => Promise<T>): Promise<T> { const next = this.tail.then(work); this.tail = next.catch(() => undefined); return next; }
  private async load(): Promise<Once[]> {
    if (!this.rows) {
      const file = await readFile(this.path, "utf8").then(t => JSON.parse(t) as { once?: unknown }, () => null).catch(() => null);
      this.rows = Array.isArray(file?.once) ? file.once.filter(isOnce) : [];
      await chmod(this.path, 0o600).catch(() => undefined);
    }
    return this.rows = this.rows.filter(r => this.holds(r));
  }
  private async save(rows: Once[]): Promise<void> {
    const kept = rows.slice(-MAX);
    await writeFileAtomic(this.path, JSON.stringify({ version: 1, once: kept }), { mode: 0o600, mkdir: true });
    this.rows = kept;
  }
  private holds(r: Once): boolean {
    const now = this.now();
    return r.used ? now - Date.parse(r.used.at) < AGAIN_MS : now - Date.parse(r.at) < (r.from === "word" ? WORD_MS : KEPT_MS);
  }
  private find(rows: readonly Once[], agent: string, act: Act, command: string | null): Once[] {
    const names = JSON.stringify(namesOf(act));
    return act.targets.map(t => rows.find(r => r.agent === agent && r.verb === act.verb && r.key === t.key.toLowerCase() && JSON.stringify(r.names) === names && (!r.used || r.used.command === command))!);
  }

  /**
   * Uses up what allows this step for this command, or null when something in it isn't allowed. Looking and using are one
   * turn, so two commands never run on one permission. `back` undoes it, for a command that is stopped after all.
   */
  take(agent: string, act: Act, command: string): Promise<{ back(): Promise<void> } | null> {
    return this.turn(async () => {
      const rows = await this.load(), mine: readonly (Once | undefined)[] = act.targets.length ? this.find(rows, agent, act, command) : [undefined];
      if (!mine.every(Boolean)) return null;
      const at = new Date(this.now()).toISOString(), was = new Map(rows.filter(r => mine.includes(r)).map(r => [{ ...r, used: { at, command } } as Once, r]));
      await this.save([...rows.filter(r => !mine.includes(r)), ...was.keys()]);
      return { back: () => this.turn(async () => { await this.save((await this.load()).map(r => was.get(r) ?? r)); }) };
    });
  }
  /** `command`: it is that one's, which is about to run. */
  give(agent: string, act: Act, from: Once["from"], command?: string): Promise<void> {
    return this.turn(async () => {
      const at = new Date(this.now()).toISOString(), rows = await this.load(), old = new Set(this.find(rows, agent, act, null));
      await this.save([...rows.filter(r => !old.has(r)), ...act.targets.map((t): Once => ({ agent, verb: act.verb, key: t.key.toLowerCase(), names: namesOf(act), from, at, ...(command ? { used: { at, command } } : {}) }))]);
    });
  }
}
