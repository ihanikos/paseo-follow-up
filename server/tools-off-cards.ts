import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { untilLock, type BeforeLock } from "./write-behind";
import { writeFileAtomic } from "./atomic-write";
import { isLoaded, type LoadSignals } from "./agent-load";
import type { ToolsOffCard } from "../shared/tools-off";

/** Most agents remembered as carded; the oldest drop first (an agent that old won't open for the first time again). */
export const CARDED_MAX = 500;

/**
 * The card in an agent's chat the first time its session opens without Follow-up's tools (tools-off-shows-where-you-look):
 * offered at session open, appended once the agent is loaded (the directory update is the retry signal, like the day's
 * card), and never again for that agent (`tools-off-cards.json`), however often its session reopens.
 */
export class ToolsOffCards {
  private pending = new Map<string, ToolsOffCard>();
  private carded: string[] = [];
  private running: Promise<void> | null = null;
  /** A notification that came during a pass: one more pass after it, for agents that pass's snapshot missed. */
  private again = false;
  private writing: Promise<void> = Promise.resolve();
  constructor(private file: string | null, private o: {
    loaded(id: string): Promise<LoadSignals | null>;
    append(agentId: string, card: ToolsOffCard): Promise<void>;
    enabled?(): Promise<boolean>;
  }) {
    if (!file) return;
    this.carded = this.read(file);
    const before = new Set(this.carded);
    // A card given before the lock was held can't be taken back: it joins what the previous worker saved last.
    this.lock = untilLock(dirname(file), () => {
      const mine = this.carded.filter(id => !before.has(id));
      this.carded = [...this.read(file).filter(id => !mine.includes(id)), ...mine].slice(-CARDED_MAX);
      if (mine.length) this.save();
    });
  }
  private lock: BeforeLock | null = null;
  private read(file: string): string[] {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as { carded?: unknown };
      return Array.isArray(raw.carded) ? raw.carded.filter((x): x is string => typeof x === "string").slice(-CARDED_MAX) : [];
    } catch { return []; /* none yet */ }
  }
  private save(): void {
    const file = this.file;
    if (file && !this.lock?.waiting) this.writing = this.writing.then(() => writeFileAtomic(file, JSON.stringify({ carded: this.carded }), { mode: 0o600 })).catch(() => undefined);
  }

  /** A session opened without Follow-up's tools: its card, unless this agent already had one. */
  offer(agentId: string, card: ToolsOffCard): Promise<void> {
    if (!agentId || this.carded.includes(agentId)) return Promise.resolve();
    this.pending.set(agentId, card);
    return this.changed();
  }
  /** Agents changed (one may be loaded now): append what waits. */
  changed(): Promise<void> {
    if (!this.pending.size) return Promise.resolve();
    if (this.running) { this.again = true; return this.running; }
    const pass = async () => { do { this.again = false; await this.deliver(); } while (this.again && this.pending.size); };
    return this.running = pass().finally(() => { this.running = null; });
  }
  private async deliver(): Promise<void> {
    // Cards in the chat off (off-means-fully-off): nothing is appended, and nothing waits for later.
    const off = async () => !!this.o.enabled && !await this.o.enabled().catch(() => true);
    if (await off()) { this.pending.clear(); return; }
    for (const [agentId, card] of [...this.pending]) {
      try {
        if (!isLoaded(await this.o.loaded(agentId))) continue;
        // Asked again right before each append: the setting can turn off while an agent loads.
        if (await off()) { this.pending.clear(); return; }
        await this.o.append(agentId, card);
        this.pending.delete(agentId);
        this.carded = [...this.carded.filter(id => id !== agentId), agentId].slice(-CARDED_MAX);
        this.save();
      } catch { /* not loaded after all, or no session yet: the next directory update tries again */ }
    }
  }
  /** Waits for the last write (tests). */
  flush(): Promise<void> { return this.writing; }
  /** Whether this agent's card is already in its chat. */
  has(agentId: string): boolean { return this.carded.includes(agentId); }
}
