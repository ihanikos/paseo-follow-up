import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { untilLock, type BeforeLock } from "./write-behind";
import { SCALE } from "../shared/scale";
import { helperOnlyWorkspaces, seeAgent, type HelperAgentFacts, type HelperMemo } from "../shared/helper-workspaces";

/** Workspaces the memo keeps, oldest seen first out. */
export const HELPER_MEMO_MAX = SCALE.helperWorkspaces;

/**
 * The worker's memo of helper and real agents per workspace (shared/helper-workspaces.ts), kept in
 * `helper-workspaces.json` so a restart still knows the shared helper workspace after its helpers were archived.
 * Fed by every agent the directory sees (full lists, single fetches, creations). `onChange` hears when the set of
 * helper-only workspaces may have moved (Home's feed pushes it).
 */
export class HelperWorkspaces {
  private memo: HelperMemo = {};
  private writing = Promise.resolve();
  constructor(private directory: string | null, private onChange: () => void = () => {}, private limit: number = HELPER_MEMO_MAX) {
    if (!directory) return;
    this.memo = this.read(directory);
    const before = this.memo;
    // An agent seen before the lock was held may be gone by now: its mark joins what the previous worker saved last.
    this.lock = untilLock(directory, () => {
      const mine = Object.entries(this.memo).filter(([id, m]) => before[id] !== m), memo: Record<string, { helper: boolean; real: boolean }> = { ...this.read(directory) };
      for (const [id, m] of mine) memo[id] = { helper: m.helper || !!memo[id]?.helper, real: m.real || !!memo[id]?.real };
      this.memo = this.kept(memo);
      if (mine.length) void this.save();
    });
  }
  private lock: BeforeLock | null = null;
  private read(directory: string): HelperMemo {
    try {
      const raw = JSON.parse(readFileSync(join(directory, "helper-workspaces.json"), "utf8")) as { workspaces?: unknown };
      const kept: Record<string, { helper: boolean; real: boolean }> = {};
      if (raw.workspaces && typeof raw.workspaces === "object") for (const [id, m] of Object.entries(raw.workspaces as Record<string, unknown>)) {
        const mark = m as { helper?: unknown; real?: unknown };
        if (mark && typeof mark === "object") kept[id] = { helper: mark.helper === true, real: mark.real === true };
      }
      return kept;
    } catch { return {}; /* none yet */ }
  }
  /** Within the limit, the oldest seen first out. */
  private kept(memo: HelperMemo): HelperMemo {
    const ids = Object.keys(memo);
    return ids.length > this.limit ? Object.fromEntries(ids.slice(ids.length - this.limit).map(id => [id, memo[id]!])) : memo;
  }
  /** Agents seen (any list, any state). Writes and tells `onChange` only when a workspace's mark moved. */
  see(agents: readonly (HelperAgentFacts & { workspaceId?: string | null })[]): void {
    let memo = this.memo;
    for (const a of agents) memo = seeAgent(memo, a);
    if (memo === this.memo) return;
    this.memo = this.kept(memo);
    void this.save();
    this.onChange();
  }
  /** The helper-only workspaces (background rows), given the directory's live agents and the workspaces Follow-up tracks. */
  hidden(live: Parameters<typeof helperOnlyWorkspaces>[1] = [], tracked: Iterable<string> = []): string[] { return helperOnlyWorkspaces(this.memo, live, tracked); }
  snapshot(): HelperMemo { return this.memo; }
  private save(): Promise<void> {
    const directory = this.directory;
    if (!directory || this.lock?.waiting) return Promise.resolve();
    this.writing = this.writing.then(async () => {
      const temporary = join(directory, `helper-workspaces.${randomUUID()}.tmp`);
      await writeFile(temporary, JSON.stringify({ version: 1, workspaces: this.memo }), { mode: 0o600 });
      await rename(temporary, join(directory, "helper-workspaces.json"));
    }).catch(() => undefined);
    return this.writing;
  }
  /** Waits for the last write (tests). */
  flush(): Promise<void> { return this.writing; }
}
