/**
 * Each agent's line in the agents tree: what it is doing now, in words that already exist (docs/client.md#the-agents-pill,
 * invariant `the-agents-pill-counts-the-whole-tree`). The first source that has one, cheapest first:
 *
 *  1-4. `workOf` (shared/now.ts), so the tree, the panel and Home never disagree: work Follow-up sent it, its stated
 *       milestone, the task it owns, its one open PR. Read from the store the worker holds.
 *  5.   The first sentence of its latest reply: from its provider transcript's last 64 KB on disk, or, with no transcript
 *       on disk, a loaded agent's own timeline tail (the directory refuses an unloaded one, since reading an unloaded
 *       agent's timeline loads it for an hour; invariant 1). Cached by file, size and mtime (a timeline by its activity
 *       time), so a refresh costs one `stat` per row and a finished agent is read once.
 *  6.   Nothing: the client shows the state alone.
 *
 * No model call, no background job: lines are read only while the tree is open, for the agents it lists.
 */
import { stat } from "node:fs/promises";
import { firstSentence } from "../shared/agent-tree";
import { cacheAge } from "../shared/cache-age";
import { workOf, type NowWorkspace } from "../shared/now";
import type { AgentTreeNode } from "../shared/inbox";
import { tailLines, transcriptFile, transcriptTurnItems, type AgentRecordLite, type TranscriptRoots } from "./transcript";

/** How much of a transcript a line reads: plenty for one reply. */
export const LINE_TAIL_BYTES = 64 * 1024;
/** The most rows one read gives a line to (the tree folds the rest). */
export const LINES_MAX = 60;
/** How long an agent's transcript path is trusted before it is looked up again (a resumed session can move it). */
const FILE_TTL_MS = 10 * 60_000;
/** The most agents whose line is cached. */
export const CACHE_MAX = 500;

type Cached = { file: string; size: number; mtimeMs: number; line: string | null };

export type LineReaderOptions = {
  /** The agent as Paseo has it (`AgentRecords.known`): null for none, an error when Paseo couldn't be read. */
  record: (agentId: string) => Promise<AgentRecordLite | null>;
  roots?: TranscriptRoots;
  /** The tracked workspaces, for sources 1-4. */
  workspaces: () => Promise<readonly (NowWorkspace & { id: string })[]>;
  now?: () => number;
  /**
   * A loaded agent's recent timeline items, oldest first, or [] when it isn't loaded (the directory's `tail`, which
   * never wakes one). Read only when its transcript isn't on disk, and again only when its activity time moved.
   */
  loadedTail?: (agentId: string) => Promise<readonly unknown[]>;
  /** Tests: count transcript reads. */
  onRead?: (agentId: string) => void;
};

export function lineReader(o: LineReaderOptions) {
  const now = o.now ?? Date.now;
  const files = new Map<string, { file: string | null; at: number }>();
  const tails = new Map<string, Cached>();

  async function fileOf(agentId: string): Promise<string | null> {
    const hit = files.get(agentId);
    if (files.size > CACHE_MAX) files.clear();
    if (hit && cacheAge(now(), hit.at) < FILE_TTL_MS) return hit.file;
    let file: string | null;
    // A read that failed says nothing about the agent, so it is never kept as "no transcript".
    try { const record = await o.record(agentId); file = record ? await transcriptFile(record, o.roots) : null; } catch { return null; }
    files.set(agentId, { file, at: now() });
    return file;
  }

  /** Source 5: the first sentence of its latest reply, re-read only when the transcript changed. */
  async function replyLine(agentId: string): Promise<string | null> {
    const file = await fileOf(agentId);
    if (!file) return null;
    let s: { size: number; mtimeMs: number };
    try { s = await stat(file); } catch { files.delete(agentId); return null; }
    const cached = tails.get(agentId);
    if (cached && cached.file === file && cached.size === s.size && cached.mtimeMs === s.mtimeMs) return cached.line;
    o.onRead?.(agentId);
    let line: string | null = null;
    try {
      const { items } = transcriptTurnItems(await tailLines(file, LINE_TAIL_BYTES));
      const reply = items.findLast(i => i.type === "assistant_message" && typeof i.text === "string" && i.text.trim());
      line = firstSentence(reply?.text);
    } catch { line = null; }
    tails.delete(agentId);
    tails.set(agentId, { file, size: s.size, mtimeMs: s.mtimeMs, line });
    // Bounded: the oldest entries go first (a Map keeps insertion order).
    for (const key of tails.keys()) { if (tails.size <= CACHE_MAX) break; tails.delete(key); }
    return line;
  }

  const timelines = new Map<string, { at: string | null; line: string | null }>();
  /** Source 5 for an agent without a transcript on disk: the loaded agent's own timeline, by activity time. */
  async function loadedLine(node: AgentTreeNode): Promise<string | null> {
    if (!o.loadedTail) return null;
    const hit = timelines.get(node.agentId);
    if (hit && hit.at === node.lastActivityAt) return hit.line;
    o.onRead?.(node.agentId);
    const items = await o.loadedTail(node.agentId).catch(() => []);
    const reply = [...items].reverse().find((i): i is { type: string; text: string } => !!i && typeof i === "object" && (i as { type?: unknown }).type === "assistant_message" && typeof (i as { text?: unknown }).text === "string" && !!(i as { text: string }).text.trim());
    // Not loaded (nothing read): keep the last line it had, and look again when it moves.
    const line = reply ? firstSentence(reply.text) : hit?.line ?? null;
    timelines.delete(node.agentId); timelines.set(node.agentId, { at: node.lastActivityAt, line });
    for (const key of timelines.keys()) { if (timelines.size <= CACHE_MAX) break; timelines.delete(key); }
    return line;
  }

  /** Sources 1-4, from the store: the same line the panel and Home show for this agent. */
  function workLine(w: (NowWorkspace & { id: string }) | undefined, node: AgentTreeNode): string | null {
    if (!w) return null;
    const role = w.mainAgentId === node.agentId ? "main" : "contributor";
    const status = node.status === "running" || node.status === "initializing" ? "running" : node.status === "closed" ? "closed" : "idle";
    const work = workOf(w, { agentId: node.agentId, role, status, title: null });
    // The title is already the row's name; never repeat it as its line.
    return work && work.source !== "title" ? work.text : null;
  }

  return {
    /** Lines for the nodes, live ones first, at most LINES_MAX of them. */
    async lines(nodes: readonly AgentTreeNode[]): Promise<Map<string, string | null>> {
      const byId = new Map((await o.workspaces().catch(() => [])).map(w => [w.id, w]));
      const order = [...nodes].sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed")).slice(0, LINES_MAX);
      const out = new Map<string, string | null>();
      await Promise.all(order.map(async node => {
        const line = workLine(node.workspaceId ? byId.get(node.workspaceId) : undefined, node)
          ?? (await fileOf(node.agentId) ? await replyLine(node.agentId).catch(() => null) : await loadedLine(node));
        out.set(node.agentId, line);
      }));
      return out;
    },
    /** Forget an agent (archived). */
    forget(agentId: string) { files.delete(agentId); tails.delete(agentId); timelines.delete(agentId); },
    size: () => tails.size,
  };
}
export type LineReader = ReturnType<typeof lineReader>;
