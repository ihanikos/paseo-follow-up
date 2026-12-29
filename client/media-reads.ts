/**
 * The pictures on cards, read through one line: at most `atOnce` calls at a time, in the order they came on screen, and
 * one nobody shows any more leaves the line. What was read is kept by size, the least recently shown dropped first
 * (a-view-reads-the-pictures-it-shows). 2026-12-29: a made-up view of 72 pictures sent 72 calls at once, every time it opened.
 */
type Read = { promise: Promise<string>; users: number; chars: number; start: (() => void) | null; reading: boolean };
export type Held = { promise: Promise<string>; release: () => void };

export class MediaReads {
  private all = new Map<string, Read>();
  private line: string[] = [];
  private running = 0;
  constructor(private atOnce = 4, private keep = 24 << 20) {}

  hold(key: string, read: () => Promise<string>): Held {
    let r = this.all.get(key);
    if (r) { this.all.delete(key); this.all.set(key, r); }
    else {
      const made: Read = r = { promise: null as never, users: 0, chars: 0, start: null, reading: false };
      made.promise = new Promise<string>((ok, no) => {
        made.start = () => { made.reading = true; this.running++; read().then(uri => { made.chars = uri.length; ok(uri); }, e => { if (this.all.get(key) === made) this.all.delete(key); no(e); }).finally(() => { this.running--; this.trim(); this.next(); }); };
      });
      made.promise.catch(() => undefined);
      this.all.set(key, made); this.line.push(key);
    }
    r.users++;
    const mine = r;
    this.next();
    let held = true;
    return { promise: mine.promise, release: () => {
      if (!held) return;
      held = false; mine.users--;
      if (!mine.users && !mine.reading) { this.all.delete(key); this.line = this.line.filter(k => k !== key); }
      this.trim();
    } };
  }
  /** What was read already, for a larger picture to stand in for until its own arrives. */
  peek(key: string): Promise<string> | null { const r = this.all.get(key); return r?.chars ? r.promise : null; }

  private next(): void {
    while (this.running < this.atOnce && this.line.length) { const r = this.all.get(this.line.shift()!); r?.start?.(); }
  }
  private trim(): void {
    let chars = 0;
    for (const r of this.all.values()) chars += r.chars;
    for (const [key, r] of this.all) { if (chars <= this.keep) return; if (!r.users && r.chars) { this.all.delete(key); chars -= r.chars; } }
  }
}
