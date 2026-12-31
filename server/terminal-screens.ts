import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { addressBack, endsAt, plainRows, signInSeen, screenChange, screenOf, SCREEN_MAX, SCREEN_ROWS, type DrawnRow, type Run, type Screen, type ScreenEvent } from "../shared/terminal-screen";
import type { Daemon } from "./daemon";
import { ANSWER_WITHIN_MS, answerLocally } from "./local-answer";
import { paseoGhostty } from "./terminal-ghostty";

/**
 * Draws the terminals that cards show (`run-on-the-card`): Paseo's live stream of one terminal goes into a headless
 * terminal, and the cards get its rows with colours and the cursor. Only while a card with a running command is on
 * screen: the first card of a terminal opens its stream, the last one closes it, and with no card anywhere the
 * terminal code itself is let go. A worker nobody pressed Run in never loads any of it.
 *
 * The terminal code is Paseo's own, whichever its daemon keeps every terminal in: @xterm/headless up to 0.22,
 * libghostty-vt from 0.23 (server/terminal-ghostty.ts). Where neither is there or draws as we expect, the rows come
 * from Paseo's `captureTerminal` instead: plain text, no colours and no cursor.
 *
 * A flood of output never goes through here: past FLOOD_BYTES in FLOOD_MS the stream is let go for REST_MS, and the
 * next one starts with Paseo's own picture of the screen.
 */
export const FLOOD_BYTES = 128 * 1024, FLOOD_MS = 100, REST_MS = 250;
/** At most one push per frame; the first letter after a quiet moment goes at once. */
export const FRAME_MS = 40;
export const PLAIN_POLL_MS = 250, RETRY_MS = 1_000;

type Cell = { getWidth(): number; getChars(): string; getFgColor(): number; getBgColor(): number; isFgPalette(): boolean; isFgRGB(): boolean; isBgPalette(): boolean; isBgRGB(): boolean; isBold(): number; isDim(): number; isItalic(): number; isUnderline(): number; isInverse(): number; isInvisible(): number };
type Line = { isWrapped: boolean; getCell(x: number, cell?: Cell): Cell | undefined; translateToString(trim: boolean): string };
type Terminal = { write(data: Uint8Array, done?: () => void): void; dispose(): void; buffer: { active: { length: number; baseY: number; cursorX: number; cursorY: number; getLine(y: number): Line | undefined; getNullCell(): Cell } }; onRender?: unknown };
export type TerminalClass = new (o: { rows: number; cols: number; scrollback: number; allowProposedApi: boolean }) => Terminal;

type Replay = { type: "begin"; rows?: number; cols?: number } | { type: "data"; data: Uint8Array } | { type: "end" };
type StreamEvent = { type: "output"; data: Uint8Array } | { type: "replay"; replay: Replay };
type Observed = { ready: Promise<{ error?: string | null }>; subscribe(listener: { snapshot(): void; update(message: { type?: string }): void; error?(): void }): unknown; release(): Promise<unknown> };
type Streaming = Daemon & {
  observeTerminal?(id: string, receive: (e: StreamEvent) => void, o: { restore: { mode: "visible-snapshot"; scrollbackLines: number } }): Observed;
  captureTerminal(id: string, o: { start: number }): Promise<{ lines?: readonly string[] }>;
};
export type Connect = <T>(work: (client: Daemon) => Promise<T>) => Promise<T>;

/** One terminal being drawn, and the code that makes one of a size. */
export type Drawing = { write(data: Uint8Array, done?: () => void): void; draw(): { rows: DrawnRow[]; cursor: [number, number] }; dispose(): void };
export type TerminalCode = (rows: number, cols: number) => Drawing;

export const xterm = (Terminal: TerminalClass): TerminalCode => (rows, cols) => {
  const t = new Terminal({ rows, cols, scrollback: SCREEN_MAX, allowProposedApi: true });
  return { write: (data, done) => t.write(data, done), draw: () => drawnRows(t), dispose: () => t.dispose() };
};
/** Read each time it is wanted and held by nothing else, so it can be freed. */
async function paseoXterm(from: string): Promise<TerminalCode> {
  const source = await readFile(createRequire(from).resolve(["@xterm", "headless"].join("/")), "utf8"), module = { exports: {} as { Terminal: TerminalClass } };
  new Function("module", "exports", "require", source)(module, module.exports, createRequire(from));
  return xterm(module.exports.Terminal);
}
/** Paseo's own terminal code. Null: missing, or none that draws as we expect. */
export async function paseoTerminal(from = process.argv[1]!): Promise<TerminalCode | null> {
  for (const load of [paseoXterm, paseoGhostty]) try { const code = await load(from); if (await draws(code)) return code; } catch { /* The next one, or plain rows. */ }
  return null;
}
/** Another version still counts when it draws one coloured, wrapped line and its cursor right. */
async function draws(code: TerminalCode): Promise<boolean> {
  const t = code(3, 4);
  try {
    await new Promise<void>((done, no) => { setTimeout(() => no(new Error("no answer")), 1_000).unref?.(); t.write(new TextEncoder().encode("ab\x1b[31mcdef\x1b[0m"), done); });
    return JSON.stringify(t.draw()) === JSON.stringify({ rows: [{ runs: [{ t: "ab" }, { t: "cd", f: 1 }], wrap: false }, { runs: [{ t: "ef", f: 1 }], wrap: true }], cursor: [1, 2] });
  } finally { t.dispose(); }
}

/** The terminal's 16 colours, on a dark theme and on a light one: Paseo doesn't tell a plugin its own. */
export const TERMINAL_COLOURS = ["#5c6370 #e06c75 #98c379 #e5c07b #61afef #c678dd #56b6c2 #d0d3d6 #7f8691 #ef8b80 #b0dc80 #f4d080 #90bff5 #d6a4ee #8adada #ffffff", "#24292f #b3261e #1c6b43 #7d5a00 #1f5fb0 #8a3fa8 #0f6b74 #57606a #6e7781 #a3332a #20744a #8a6100 #1f6fc4 #9a4dbb #15808a #24292f"].map(c => c.split(" "));
const LEVEL = (v: number) => v ? 55 + v * 40 : 0;
const hex = (...v: number[]) => "#" + v.map(n => n.toString(16).padStart(2, "0")).join("");
export function colour(n: number, rgb: boolean): number | string {
  if (rgb) return hex(n >> 16 & 255, n >> 8 & 255, n & 255);
  if (n < 16) return n;
  if (n > 231) return hex(...Array<number>(3).fill(8 + (n - 232) * 10));
  const c = n - 16; return hex(LEVEL(Math.floor(c / 36)), LEVEL(Math.floor(c / 6) % 6), LEVEL(c % 6));
}
/** The terminal's newest rows as runs of text in one look, blank rows at the end left out, and the cursor. */
export function drawnRows(term: Terminal): { rows: DrawnRow[]; cursor: [number, number] } {
  const b = term.buffer.active, cell = b.getNullCell(), cursorRow = b.baseY + b.cursorY;
  let end = b.length; while (end > cursorRow + 1 && !b.getLine(end - 1)?.translateToString(true)) end--;
  let from = Math.max(0, end - SCREEN_MAX); while (from > 0 && b.getLine(from)?.isWrapped && end - from < SCREEN_MAX + SCREEN_ROWS) from--;
  const rows: DrawnRow[] = []; let cursorAt = b.cursorX;
  for (let y = from; y < end; y++) {
    const line = b.getLine(y)!, runs: Run[] = []; let look = "", used = 0;
    const here = y === cursorRow; let marked = false;
    for (let x = 0, width = line.translateToString(true).length, seen = 0; seen < width; x++) {
      const c = line.getCell(x, cell); if (!c) break; if (!c.getWidth()) continue;
      // The cursor as a place in the text: a wide character is one character over two columns.
      if (here && !marked && x + c.getWidth() > b.cursorX) { cursorAt = seen; marked = true; } used = x + c.getWidth();
      const chars = c.isInvisible() ? " " : c.getChars() || " "; seen += (c.getChars() || " ").length;
      let f = c.isFgRGB() || c.isFgPalette() ? colour(c.getFgColor(), c.isFgRGB()) : undefined, bg = c.isBgRGB() || c.isBgPalette() ? colour(c.getBgColor(), c.isBgRGB()) : undefined;
      if (c.isInverse()) [f, bg] = [bg ?? "back", f ?? "text"];
      const s = (c.isBold() ? 1 : 0) | (c.isDim() ? 2 : 0) | (c.isItalic() ? 4 : 0) | (c.isUnderline() ? 8 : 0), now = `${f} ${bg} ${s}`;
      if (runs.length && now === look) runs.at(-1)!.t += chars;
      else runs.push({ t: chars, ...(f !== undefined ? { f } : {}), ...(bg !== undefined ? { b: bg } : {}), ...(s ? { s } : {}) });
      look = now;
    }
    if (here && !marked) cursorAt = runs.reduce((n, r) => n + r.t.length, 0) + Math.max(0, b.cursorX - used);
    rows.push({ runs, wrap: line.isWrapped && y > from });
  }
  return { rows, cursor: [cursorRow - from, cursorAt] };
}

type Push = (e: ScreenEvent) => Promise<void>;
class Drawn {
  private readonly cards = new Map<Push, Screen | null>();
  private last: Screen | null = null;
  private frame: ReturnType<typeof setTimeout> | null = null; private at = 0;
  private done: () => void = () => undefined; private readonly ended = new Promise<void>(r => { this.done = r; });
  private closed = false;
  constructor(private readonly id: string, private readonly connect: Connect, private readonly code: () => Promise<TerminalCode | null>, private readonly signIn: (id: string) => void, private readonly over: (id: string, address: string) => boolean, private readonly came: (id: string) => string[]) { void this.run(); }
  /** The first sign-in seen on it: decided here once, so no card judges it again. */
  private sign: string | null = null;
  add(push: Push): void { this.cards.set(push, null); if (this.last) this.send(this.last); }
  /** True when that was its last card. */
  remove(push: Push): boolean { this.cards.delete(push); return !this.cards.size; }
  close(): void { this.closed = true; if (this.frame) clearTimeout(this.frame); this.done(); }

  /** The printed address of the sign-in that still ends on this computer. */
  get back(): string | null { return this.last?.back ?? null; }
  /** Its sign-in is over: nothing to open there any more. */
  again(): void { if (this.last) this.send(this.last); }
  private send(now: Screen): void {
    if (now.site && this.over(this.id, now.site)) now = { ...now, site: null, code: null };
    if (now.back && this.over(this.id, now.back)) now = { ...now, back: null };
    const came = [...new Set(this.came(this.id).map(a => endsAt(a)!))]; if (came.length) now = { ...now, came };
    const was = this.sign; this.sign = signInSeen(was, now.rows, this.last ? screenChange(this.last, now)?.drop ?? 0 : 0);
    if (was === null && this.sign !== null) this.signIn(this.id);
    this.last = now;
    for (const [push, before] of this.cards) { const e = screenChange(before, now, this.sign); if (e) { this.cards.set(push, now); void push(e).catch(() => undefined); } }
  }
  private soon(draw: () => Screen): void {
    if (this.frame || this.closed) return;
    const go = () => { this.frame = null; this.at = performance.now(); if (!this.closed) this.send(draw()); };
    this.frame = setTimeout(go, Math.max(0, this.at + FRAME_MS - performance.now())); this.frame.unref?.();
  }
  private pause(ms: number): Promise<void> { return new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); void this.ended.then(() => { clearTimeout(t); r(); }); }); }
  /** One stream after another until the last card leaves: after a flood, a dropped connection, a Paseo that restarted. */
  private async run(): Promise<void> {
    const code = await this.code();
    while (!this.closed) {
      const rest = await this.connect(client => code && typeof (client as Streaming).observeTerminal === "function" ? this.stream(client as Streaming, code) : this.plain(client as Streaming)).catch(() => RETRY_MS);
      if (!this.closed) await this.pause(rest);
    }
  }
  private async stream(client: Streaming, code: TerminalCode): Promise<number> {
    let term: Drawing | null = null, got = 0, since = 0, end: (rest: number) => void = () => undefined; const over = new Promise<number>(r => { end = r; });
    const draw = () => { const d = term ? term.draw() : null; return d ? screenOf(d.rows, d.cursor) : this.last ?? screenOf([], null); };
    const write = (data: Uint8Array) => { const to = term; to?.write(data, () => { if (to === term) this.soon(draw); }); };
    const observed = client.observeTerminal!(this.id, e => {
      if (e.type === "replay") {
        if (e.replay.type === "begin") { term?.dispose(); term = code(e.replay.rows ?? SCREEN_ROWS, e.replay.cols ?? 80); }
        else if (e.replay.type === "data") write(e.replay.data);
        return;
      }
      const now = performance.now(); if (now - since > FLOOD_MS) { since = now; got = 0; }
      if ((got += e.data.length) > FLOOD_BYTES) end(REST_MS); else write(e.data);
    }, { restore: { mode: "visible-snapshot", scrollbackLines: SCREEN_MAX } });
    try {
      observed.subscribe({ snapshot() {}, update: m => { if (m.type === "terminal_stream_exit") end(RETRY_MS); }, error: () => end(RETRY_MS) });
      const failed = await Promise.race([observed.ready, this.ended]); if (failed?.error) return RETRY_MS;
      return await Promise.race([over, this.ended.then(() => 0)]);
    } finally {
      await observed.release().catch(() => undefined);
      if (this.frame) { clearTimeout(this.frame); this.frame = null; }
      const old = term as Drawing | null; term = null; old?.dispose();
    }
  }
  private async plain(client: Streaming): Promise<number> {
    const lines = [...(await client.captureTerminal(this.id, { start: -SCREEN_MAX })).lines ?? []]; while (lines.length && !lines.at(-1)) lines.pop();
    this.send(screenOf(plainRows(lines), null));
    return PLAIN_POLL_MS;
  }
}

export class TerminalScreens {
  private readonly drawn = new Map<string, Drawn>();
  private code: Promise<TerminalCode | null> | null = null;
  constructor(private readonly connect: Connect, private readonly load: () => Promise<TerminalCode | null> = paseoTerminal,
    /** Told once when a terminal shows a sign-in: only that it did. */ private readonly signIn: (id: string) => void = () => undefined,
    /** Whether an address there is a sign-in that is over. */ private readonly over: (id: string, address: string) => boolean = () => false,
    /** The printed addresses there that ended on this computer and are over. */ private readonly came: (id: string) => string[] = () => [], private readonly within = ANSWER_WITHIN_MS) {}
  signInOver(id: string): void { this.drawn.get(id)?.again(); }
  /** Terminals drawn now, and whether the terminal code is held. */
  get size(): number { return this.drawn.size; }
  get loaded(): boolean { return !!this.code; }
  /** One card, until the returned cleanup runs (server/subscription.ts). */
  serve(id: string, push: Push): () => void {
    let d = this.drawn.get(id);
    if (!d) this.drawn.set(id, d = new Drawn(id, this.connect, () => this.code ??= this.load(), this.signIn, this.over, this.came));
    d.add(push);
    return () => { if (!d.remove(push) || this.drawn.get(id) !== d) return; d.close(); this.drawn.delete(id); if (!this.drawn.size) this.code = null; };
  }
  /** The sign-ins being answered, by terminal and printed address, never what was pasted. Kept here, since a card can close and open meanwhile; each ends within `within`. */
  private readonly asking = new Map<string, Promise<boolean>>();
  /**
   * The address a sign-in ended on, pasted, only for a terminal some card shows now and where the address on it ends.
   * The printed address it answered, true for one that came back before, null when the command didn't take it. Pasted
   * again meanwhile, it gets the same answer.
   */
  async answer(id: string, pasted: string): Promise<string | true | null> {
    const d = this.drawn.get(id); if (!d) return null;
    const printed = d.back, now = printed && addressBack(pasted, endsAt(printed)), state = (url: string) => new URL(url).searchParams.get("state");
    // Two sign-ins of one command can end on the same port: their printed `state` tells whose this is.
    if (this.came(id).some(a => { const was = addressBack(pasted, endsAt(a)); return was && (!now || state(was) !== state(printed) && state(was) === state(a)); })) return true;
    if (!now) return null;
    const key = JSON.stringify([id, printed]); let asked = this.asking.get(key);
    if (!asked) this.asking.set(key, asked = answerLocally(pasted, endsAt(printed), this.within).finally(() => this.asking.delete(key)));
    return await asked ? printed : null;
  }
  stop(): void { for (const d of this.drawn.values()) d.close(); this.drawn.clear(); this.code = null; }
}
