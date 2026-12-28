import { mkdir, readdir, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SavedOutput } from "../shared/terminal-output";

/**
 * The saved output of commands Run ran (`the-agent-gets-the-output`): one private file each, beside Follow-up's data,
 * on the computer that ran the command. Deleted 24 hours after it ended, and at once when its workspace is archived.
 */
export const OUTPUT_KEPT_MS = 24 * 3_600_000;
const SWEEP_MS = 30 * 60_000;

export class TerminalOutput {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}
  private of(workspaceId: string): string { return join(this.dir, encodeURIComponent(workspaceId).replaceAll(".", "%2E")); }

  async save(workspaceId: string, name: string, out: { text: string; cut: boolean }): Promise<SavedOutput> {
    const dir = this.of(workspaceId), path = join(dir, `${name}.txt`);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(path, `${out.text}\n`, { mode: 0o600 });
    this.next(); return { ...out, path };
  }
  /** Its workspace was archived. */
  async forget(workspaceId: string): Promise<void> { await rm(this.of(workspaceId), { recursive: true, force: true }); }
  /** Deletes what is older than a day; looks again only while anything is left. */
  async sweep(): Promise<void> {
    let left = 0;
    for (const w of await readdir(this.dir).catch(() => [] as string[])) {
      const dir = join(this.dir, w);
      for (const f of await readdir(dir).catch(() => [] as string[])) {
        const at = await stat(join(dir, f)).then(s => s.mtimeMs, () => null);
        if (at !== null && at <= this.now() - OUTPUT_KEPT_MS) await rm(join(dir, f), { force: true }).catch(() => undefined); else left++;
      }
      // Only an empty folder goes.
      await rmdir(dir).catch(() => undefined);
    }
    if (left) this.next();
  }
  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }
  private next(): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; void this.sweep().catch(() => undefined); }, SWEEP_MS); this.timer.unref?.();
  }
}
