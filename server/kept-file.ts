import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { backoffMs } from "../shared/channel";

/** A file that is there and couldn't be read. Says which file and what kind of error, never a path or what the file holds. */
export class NotRead extends Error {
  constructor(path: string, readonly code: string) { super(`Follow-up couldn't read ${basename(path)} (${code})`); this.name = "NotRead"; }
}

/**
 * What a file holds, null when there is none (a-failed-read-is-not-nothing). Any other failure (too many open files, the
 * disk, no access) throws NotRead: whoever runs from the file tries again, and never goes on as if nothing were set.
 */
export async function textIfThere(path: string): Promise<string | null> {
  try { return await readFile(path, "utf8"); } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    if (code === "ENOENT") return null;
    throw new NotRead(path, code);
  }
}
/** The same for a JSON file; null also for one that holds no JSON. */
export async function jsonIfThere<T>(path: string): Promise<T | null> {
  const text = await textIfThere(path);
  try { return text === null ? null : JSON.parse(text) as T; } catch { return null; }
}
/** What `fn` gives once the files it reads can be read: tried again after each NotRead, the wait longer each time up to a minute, until `signal` ends it. Any other error is thrown. */
export async function whenReadable<T>(fn: () => Promise<T>, signal: AbortSignal, min = 1_000): Promise<T> {
  for (let failures = 1; ; failures++) {
    try { return await fn(); } catch (error) {
      if (!(error instanceof NotRead) || signal.aborted) throw error;
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
        const timer = setTimeout(done, backoffMs(failures, { min, max: 60_000 }));
        (timer as { unref?: () => void }).unref?.();
        signal.addEventListener("abort", done, { once: true });
      });
      if (signal.aborted) throw error;
    }
  }
}
