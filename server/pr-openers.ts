import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { State, Workspace } from "../shared/model";
import { mergedKey } from "../shared/forge";
import { finishedPr } from "../shared/finished";
import { textIfThere } from "./kept-file";
import { openedKeys, openedPrs } from "./submissions";
import { WriteBehind } from "./write-behind";

export const OPENERS_FILE = "pr-openers.json";
/** What the agent hook appends when a command opened a PR: `{"a":"<agent>","l":["<link>"]}` a line. */
export const OPENED_FILE = "opened-prs.jsonl";
/** A PR nobody registered by then has no repairs here; one that was carries its opener itself (Pr.openedBy). */
export const OPENER_KEPT_MS = 60 * 86_400_000;
export const OPENERS_MAX = 5_000;
type Openers = Record<string, { agentId: string; at: number }>;

/**
 * Which agent opened each PR (a-repair-goes-to-the-prs-agent), in any workspace or none, with or without a task: said by
 * the agent hook when the command runs, by the end of the turn, and by the histories discovery reads anyway. Kept beside
 * the workspaces, since a PR is often registered later and by another agent. The first one said stays: a PR is opened once.
 */
export class PrOpeners {
  private value: Openers | null = null;
  readonly persist: WriteBehind<Openers>;
  constructor(private directory: string, private now: () => number = Date.now) {
    this.persist = new WriteBehind({ path: join(directory, OPENERS_FILE), encode: v => JSON.stringify(v), forget: () => { this.value = null; } });
  }
  async flush(): Promise<void> { await this.persist.flush(); }
  /** Only a missing file is an empty one: any other failure throws, so no save goes over the 60 days it holds, and the next call reads again. */
  private async load(): Promise<Openers> {
    if (this.value) return this.value;
    const path = join(this.directory, OPENERS_FILE);
    const text = await this.persist.read().catch(e => { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; });
    let file: unknown = null;
    if (text !== null) try { file = JSON.parse(text); } catch { await rename(path, `${path}.unread`); console.warn(`[follow-up] ${OPENERS_FILE} isn't valid JSON; kept as ${OPENERS_FILE}.unread`); }
    const read: Openers = {};
    if (file && typeof file === "object") for (const [k, v] of Object.entries(file as Openers)) if (typeof v?.agentId === "string" && typeof v.at === "number") read[k] = { agentId: v.agentId, at: v.at };
    return this.value ??= read;
  }
  async note(agentId: string, keys: readonly string[]): Promise<void> {
    if (!keys.length) return;
    const read = await this.load();
    // Another call may have noted some while this one waited, and the first one said stays.
    const all = this.value ?? read, news = keys.map(mergedKey).filter(k => !all[k]);
    if (!news.length) return;
    const from = this.now() - OPENER_KEPT_MS;
    const kept = Object.entries(all).filter(([, v]) => v.at > from).slice(-(OPENERS_MAX - news.length));
    this.value = { ...Object.fromEntries(kept), ...Object.fromEntries(news.map(k => [k, { agentId, at: this.now() }])) };
    this.persist.set(this.value);
  }
  /** A turn, or a history, of this agent. */
  read(agentId: string, items: readonly unknown[]): Promise<void> { return this.note(agentId, openedPrs(items)); }
  /**
   * What the hook saw since the last look. Moved aside first, so a line appended meanwhile lands in a fresh file. A list
   * that couldn't be read then stays there for the next look (a-failed-read-is-not-nothing), and goes once it is noted.
   */
  async take(): Promise<void> {
    // While the record can't be read, what the hook said stays where it is.
    await this.load();
    const path = join(this.directory, "hook-state", OPENED_FILE), aside = `${path}.reading`;
    await this.takeIn(aside);
    if (await rename(path, aside).then(() => true, () => false)) await this.takeIn(aside);
  }
  private async takeIn(aside: string): Promise<void> {
    const text = await textIfThere(aside);
    if (text === null) return;
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const j = JSON.parse(line) as { a?: unknown; l?: unknown };
        if (typeof j.a === "string" && j.a && Array.isArray(j.l)) await this.note(j.a, openedKeys(j.l.filter((l): l is string => typeof l === "string")));
      } catch { /* a torn line */ }
    }
    await rm(aside, { force: true });
  }
  /** Puts the opener on each followed open PR that lacks it. True when one was. */
  async stamp(state: Pick<State, "workspaces">, mutate: (id: string, work: (w: Workspace) => void) => Promise<unknown>): Promise<boolean> {
    await this.take();
    const all = await this.load();
    const lacks = (p: Workspace["prs"][number]) => !p.openedBy && !finishedPr(p) && !!all[mergedKey(p.key)];
    const due = state.workspaces.filter(w => w.enable_tracking && !w.archived && w.prs.some(lacks));
    for (const { id } of due) await mutate(id, w => { for (const p of w.prs) if (lacks(p)) p.openedBy = all[mergedKey(p.key)]!.agentId; });
    return !!due.length;
  }
}
