import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { z } from "zod";
import { writeAtomic } from "./write-behind";

/**
 * Files that hold words nobody else has, one record for each PR (`one-bad-record-takes-no-other-along`): each is judged by
 * itself, and one that can't be read is put aside whole, never dropped and never a reason to refuse the rest. 2026-12-28:
 * discarding one review left half a record, and after a restart every unsent review on that computer was gone.
 */
/** Where what can't be read is put: beside the file, a line of JSON for each, the newest last. */
export const asidePath = (path: string) => path.replace(/\.json$/, "") + ".unread.jsonl";

/** What a file holds; "" when there is none. Any other failure (too many open files, no access) is thrown: read as "nothing there", the next save would go over good words. */
const textOf = (path: string) => readFile(path, "utf8").catch(e => { if ((e as NodeJS.ErrnoException).code === "ENOENT") return ""; throw notRead(path, e); });
const notRead = (path: string, e: unknown) => new Error(`Follow-up couldn't read ${basename(path)} (${(e as NodeJS.ErrnoException).code ?? "unknown error"}). Nothing in it was changed. Try again.`);

/**
 * The records of `path`, and what its other keys (`also`) hold. A missing file has none. `found`: some were put aside, so the
 * file is to be written anew. Throws when the file can't be read or a bad record can't be put aside: the caller keeps nothing
 * as loaded and reads again at the next call, so no save goes over what is there.
 */
export async function readRecords<T>(path: string, schema: z.ZodType<T>, { also, log = line => console.warn(line) }: { also?: string; log?: (line: string) => void } = {}): Promise<{ records: Record<string, T>; rest: unknown; found: boolean }> {
  const records: Record<string, T> = {}, bad: string[] = []; let rest: unknown;
  const text = await textOf(path); if (!text) return { records, rest, found: false };
  let all: unknown; try { all = JSON.parse(text); } catch { all = null; }
  if (!all || typeof all !== "object" || Array.isArray(all)) bad.push(JSON.stringify({ file: text }));
  else for (const [key, raw] of Object.entries(all)) {
    if (key === also) { rest = raw; continue; }
    const p = schema.safeParse(raw);
    if (p.success) records[key] = p.data; else bad.push(JSON.stringify({ key, record: raw }));
  }
  if (!bad.length) return { records, rest, found: false };
  const to = asidePath(path), had = await textOf(to);
  // Already there from a start that ended before the file was written anew.
  const lines = [...new Set([...had.split("\n").filter(Boolean), ...bad])];
  await writeAtomic(to, `${lines.join("\n")}\n`).catch(e => { throw notRead(path, e); });
  // Never what it says or whose it is: those are somebody's words.
  log(`[follow-up] ${basename(path)}: ${bad.length} of its records can't be read; kept in ${basename(to)}`);
  return { records, rest, found: true };
}

/** Throws when a record that changed wouldn't be read back, before anything is kept or written. */
export function checkRecords<T extends object>(was: Record<string, T>, next: Record<string, T>, schema: z.ZodType<T>): void {
  for (const [key, r] of Object.entries(next)) if (r !== was[key] && !schema.safeParse(r).success) throw new Error("This couldn't be saved: Follow-up couldn't read it again. Nothing changed.");
}
