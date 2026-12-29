/**
 * The pictures on cards, read through one line: at most `atOnce` calls at a time, in the order they came on screen, and
 * one nobody shows any more leaves the line. What was read is kept by size, the least recently shown dropped first
 * (a-view-reads-the-pictures-it-shows). 2026-12-29: a made-up view of 72 pictures sent 72 calls at once, every time it opened.
 */
type Read = { promise: Promise<string>; users: number; chars: number; /** Set while it waits in line. */ start: (() => void) | null };
export type Held = { promise: Promise<string>; release: () => void };

export class MediaReads {
  /** The line and what is kept, in one: the longest untouched first. */
  private all = new Map<string, Read>();
  private running = 0;
  constructor(private atOnce = 4, private keep = 24 << 20) {}

  hold(key: string, read: () => Promise<string>): Held {
    const r: Read = this.all.get(key) ?? { promise: null!, users: 0, chars: 0, start: null };
    r.promise ??= new Promise<string>((ok, no) => {
      r.start = () => {
        r.start = null; this.running++;
        read().then(uri => { r.chars = uri.length; ok(uri); }, e => { this.all.delete(key); no(e); }).finally(() => { this.running--; this.next(); });
      };
    });
    this.all.delete(key); this.all.set(key, r); r.users++;
    this.next();
    let held = 1;
    return { promise: r.promise, release: () => {
      r.users -= held; held = 0;
      if (!r.users && r.start) this.all.delete(key);
      this.next();
    } };
  }
  /** What was read already, for a larger picture to stand in for until its own arrives. */
  peek(key: string): Promise<string> | null { const r = this.all.get(key); return r?.chars ? r.promise : null; }

  /** Starts what may start, then drops what nobody shows until the rest fits. */
  private next(): void {
    let chars = 0;
    for (const r of this.all.values()) { if (this.running < this.atOnce) r.start?.(); chars += r.chars; }
    for (const [key, r] of this.all) if (chars > this.keep && !r.users && r.chars) { this.all.delete(key); chars -= r.chars; }
  }
}
