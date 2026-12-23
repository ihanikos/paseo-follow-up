import { backoffMs } from "../shared/channel";

/**
 * A channel's notes about what didn't arrive (invariant 1282, `nothing-sent-to-the-line-disappears`), sent one at a
 * time in order. The line saves each with the message it is about, so a failed post or a restart never loses one: it
 * goes again with backoff until the service takes it, or refuses it for good.
 */
export type LineNotesOptions<N extends { key: string }> = {
  /** The saved notes, oldest first. */
  list: () => Promise<N[]>;
  /** Forget one, saved. */
  drop: (key: string) => Promise<void>;
  /** Post one: false when the line isn't connected (it waits for the next message or start). A throw is judged by `worthRetry`. */
  send: (note: N) => Promise<boolean>;
  worthRetry: (error: unknown) => boolean;
  retryMs: number;
  log?: (line: string) => void;
};
export class LineNotes<N extends { key: string }> {
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly o: LineNotesOptions<N>) {}

  /** Send what's saved; a call while it runs makes it look once more. */
  kick(): void {
    if (this.stopped) return;
    if (this.running) { this.again = true; return; }
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.running = this.run().then(() => { this.failures = 0; }, error => { this.o.log?.(`a note couldn't be sent yet: ${String((error as Error)?.message ?? error).slice(0, 200)}`); this.retry(); })
      .finally(() => { this.running = null; if (this.again) { this.again = false; this.kick(); } });
  }
  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  private async run(): Promise<void> {
    for (;;) {
      const note = this.stopped ? undefined : (await this.o.list())[0];
      if (!note) return;
      try { if (!await this.o.send(note)) return; } catch (error) {
        if (this.o.worthRetry(error)) throw error;
        this.o.log?.(`a note was refused: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      }
      if (this.stopped) return; // the next worker owns the file
      await this.o.drop(note.key);
    }
  }
  private retry(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => { this.timer = null; this.kick(); }, backoffMs(++this.failures, { min: this.o.retryMs, max: 60_000 }));
    (this.timer as { unref?: () => void }).unref?.();
  }
}

/** The parts that didn't arrive as one sentence's subject: "An image (plan.png) and a file". At most 5 are named. */
export function partsList(parts: readonly string[], more = 5): string {
  const named = parts.length > more + 1 ? [...parts.slice(0, more), `${parts.length - more} more`] : [...parts];
  const text = named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}` : named[0] ?? "";
  return text.charAt(0).toUpperCase() + text.slice(1);
}
