// The Progress reader's file side (docs/outside-runs.md): where Progress keeps a workspace's run, and its read, with
// one stat per call and a read only of what was appended since. Read-only (an-outside-run-is-read-only): this module
// opens files to read and nothing else; tests/outside-run-read-only.test.ts checks both the code and a real read.
// `findRoot` and `progressFolder` port Progress 1.17.1's server/paths.ts findRoot and server/progress-file.ts
// outsideDirectory (MIT; its copyright and license are in THIRD_PARTY_NOTICES.md).
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { ProgressLog, reduceProgressRun, type ProgressRun } from "../../shared/progress-run.mjs";
import { cacheAge } from "../../shared/cache-age";
import { ownCopy } from "../own-bytes";

export const PROGRESS_FILE = "progress.jsonl";
/** Progress's per-user folder on this computer. */
export const progressState = (home = homedir()) => join(home, ".local", "state", "paseo-progress");
/** How often a host without Progress's state folder looks again (Progress used for the first time). */
export const PROGRESS_STATE_RECHECK_MS = 30_000;

/** Progress's findRoot: the nearest directory with a `.git` entry (a folder, or a linked worktree's file), else the directory. */
export function findRoot(cwd: string): string {
  let directory = resolve(cwd);
  for (;;) {
    if (existsSync(join(directory, ".git"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return resolve(cwd);
    directory = parent;
  }
}
/** Progress's folder for a worktree: <state>/<name>-<sha1(real path)[0:8]>. */
export function progressFolder(root: string, home = homedir()): string {
  let real = root;
  try { real = realpathSync(root); } catch { /* gone: the path as given, as Progress does */ }
  return join(progressState(home), `${basename(real)}-${createHash("sha1").update(real).digest("hex").slice(0, 8)}`);
}

/** Bytes kept past the last newline at most: a line longer than this is not one Progress writes. */
const REST_MAX = 1_000_000;
/** Bytes before the read offset kept to check, on the next read, that the file only grew. */
const SEAM = 256;
type Tail = {
  ino: number; dev: number; size: number; mtimeMs: number; offset: number; rest: Buffer; seam: Buffer;
  log: ProgressLog; reduced: Map<string, { version: number; run: ProgressRun | null }>;
};

/**
 * One file's log, fed from its last offset only while the file only grew (`a-rewritten-run-file-reads-whole`). Progress
 * appends, but since 1.19 it also replaces the file whole (a newer ticker or progress report replaces the earlier line,
 * renamed into place, often longer). Another file (inode or device), a shrink, an mtime change at the same size, or
 * bytes before the offset that changed all read it again from the start.
 */
async function feed(path: string, tail: Tail | undefined): Promise<Tail | null> {
  const s = await stat(path).catch(() => null);
  if (!s?.isFile()) return null;
  const same = !!tail && tail.ino === s.ino && tail.dev === s.dev;
  if (same && tail.size === s.size && tail.mtimeMs === s.mtimeMs) return tail;
  const fresh = (): Tail => ({ ino: s.ino, dev: s.dev, size: 0, mtimeMs: 0, offset: 0, rest: Buffer.alloc(0), seam: Buffer.alloc(0), log: new ProgressLog(), reduced: new Map() });
  let t: Tail = same && s.size > tail.offset + tail.rest.length ? tail : fresh();
  const handle = await open(path, "r");
  try {
    if (t.seam.length) {
      const seen = Buffer.alloc(t.seam.length);
      const { bytesRead } = await handle.read(seen, 0, seen.length, t.offset + t.rest.length - t.seam.length);
      if (bytesRead !== seen.length || !seen.equals(t.seam)) t = fresh();
    }
    const from = t.offset + t.rest.length;
    const length = s.size - from;
    if (length > 0) {
      const chunk = Buffer.alloc(length);
      const { bytesRead } = await handle.read(chunk, 0, length, from);
      const read = chunk.subarray(0, bytesRead);
      const all = Buffer.concat([t.rest, read]);
      const end = all.lastIndexOf(0x0a);
      // A newline never falls inside a UTF-8 character, so cutting at the last one leaves whole characters on both sides.
      if (end >= 0) t.log.feed(all.subarray(0, end).toString("utf8").split("\n"));
      // Both are kept until the file grows again: in memory of their own (a-kept-buffer-owns-its-memory).
      t.rest = ownCopy(end >= 0 ? all.subarray(end + 1) : all);
      if (t.rest.length > REST_MAX) t.rest = Buffer.alloc(0);
      t.offset = from + bytesRead - t.rest.length;
      t.seam = ownCopy(Buffer.concat([t.seam, read]).subarray(-SEAM));
    }
  } finally { await handle.close(); }
  t.size = s.size; t.mtimeMs = s.mtimeMs;
  return t;
}

/** A saved answer in Progress's answers.json, as 1.17.1 writes it. */
export type ProgressSaved = { root: string; workspaceId: string; questionId: string; askedAt: string; answer: { choice: string } | { words: string }; state: "queued" | "held" | "sent" };
const KEYS = ["answer", "askedAt", "questionId", "root", "state", "workspaceId"].join(",");
function savedEntry(v: unknown): v is ProgressSaved {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const e = v as Record<string, unknown>;
  if (Object.keys(e).sort().join(",") !== KEYS) return false;
  const answer = e.answer as Record<string, unknown> | null;
  const answerOk = !!answer && typeof answer === "object" && Object.keys(answer).length === 1 && (typeof answer.choice === "string" || typeof answer.words === "string");
  return answerOk && ["root", "workspaceId", "questionId", "askedAt"].every(k => typeof e[k] === "string") && ["queued", "held", "sent"].includes(e.state as string);
}

/**
 * Reads Progress's files for the workspaces Follow-up tracks. Per call: one stat of the run file (a read only when its
 * size or time moved, from the last offset) and the reduced latest run of the workspace's view, reused while the file
 * is unchanged. It keeps each file's per-workspace latest runs (ProgressLog), never the whole file.
 */
export class ProgressReader {
  private tails = new Map<string, Tail>();
  private answersCache: { ino: number; size: number; mtimeMs: number; value: ProgressSaved[] | "unknown" } | null = null;
  /** Whether Progress's state folder exists on this host, re-checked at most every PROGRESS_STATE_RECHECK_MS. */
  private installed: { at: number; exists: boolean } | null = null;
  constructor(readonly home = homedir()) {}

  /**
   * No Progress, no cost: without Progress's state folder on the host (it was never used here), nothing is looked up,
   * no run file path is named (scopes.json gets no runFile) and the hook takes no tree print. One cached stat.
   */
  async used(now = Date.now()): Promise<boolean> {
    if (this.installed && cacheAge(now, this.installed.at) < PROGRESS_STATE_RECHECK_MS) return this.installed.exists;
    const exists = await stat(progressState(this.home)).then(s => s.isDirectory(), () => false);
    this.installed = { at: now, exists };
    return exists;
  }

  /** The run file for a workspace's folders (its root agents' cwds): the first that exists. */
  async read(workspaceId: string, cwds: readonly string[]): Promise<{ run: ProgressRun | null; file: string } | { unknown: string; file: string } | { missing: string } | null> {
    if (!await this.used()) return null;
    let first: string | null = null;
    for (const cwd of cwds) {
      const file = join(progressFolder(findRoot(cwd), this.home), PROGRESS_FILE);
      first ??= file;
      const tail = await feed(file, this.tails.get(file)).catch(() => null);
      if (!tail) { this.tails.delete(file); continue; }
      this.tails.set(file, tail);
      if (tail.log.unknown) return { unknown: tail.log.unknown, file };
      const hit = tail.reduced.get(workspaceId);
      if (hit && hit.version === tail.log.version) return { run: hit.run, file };
      const run = reduceProgressRun(tail.log.view(workspaceId));
      tail.reduced.set(workspaceId, { version: tail.log.version, run });
      return { run, file };
    }
    // No run file yet: where the first one would be, so a turn that starts the run is still told apart.
    return first ? { missing: first } : null;
  }
  /** Forgets files no tracked workspace points at any more. */
  keep(files: ReadonlySet<string>): void { for (const f of this.tails.keys()) if (!files.has(f)) this.tails.delete(f); }

  /**
   * Progress's answers.json (the developer's answers from Progress's own pill and panel, until the agent records them).
   * "unknown" when its shape isn't 1.17's: only the answered-in-Progress check turns off. A missing file is no answers.
   */
  async answers(): Promise<ProgressSaved[] | "unknown"> {
    const path = join(progressState(this.home), "answers.json");
    const s = await stat(path).catch(() => null);
    if (!s) { this.answersCache = null; return []; }
    if (this.answersCache && this.answersCache.ino === s.ino && this.answersCache.size === s.size && this.answersCache.mtimeMs === s.mtimeMs) return this.answersCache.value;
    let value: ProgressSaved[] | "unknown";
    try {
      const raw = JSON.parse(await readFile(path, "utf8"));
      value = Array.isArray(raw) && raw.every(savedEntry) ? raw : "unknown";
    } catch { value = "unknown"; }
    this.answersCache = { ino: s.ino, size: s.size, mtimeMs: s.mtimeMs, value };
    return value;
  }

  /** Progress's own question mode (its settings mirror); Progress's default when the mirror is missing or unreadable. */
  async questionMode(): Promise<"stop" | "work-around" | "keep-building"> {
    try {
      const mode = JSON.parse(await readFile(join(progressState(this.home), "settings.json"), "utf8"))?.questionMode;
      return mode === "stop" || mode === "keep-building" || mode === "work-around" ? mode : "work-around";
    } catch { return "work-around"; }
  }
}
