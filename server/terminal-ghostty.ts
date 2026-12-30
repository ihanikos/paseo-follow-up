import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { SCREEN_MAX, SCREEN_ROWS, type DrawnRow, type Run } from "../shared/terminal-screen";
import { colour, type Drawing, type TerminalCode } from "./terminal-screens";

/**
 * Paseo 0.23's terminal code for the cards (`run-on-the-card`): libghostty-vt, which its server package carries as a
 * WebAssembly file with a small module around it. The module has no cells to read, only the screen written out again as
 * terminal text, so `replayRows` reads that: always whole rows, their looks, and the cursor's place at the end.
 */
type Ghostty = { write(data: string): void; serializeReplay(o: { scrollbackLines: number }): Uint8Array; getTotalRows(): number; formatPlainRange(o: { startRow: number; endRow: number; unwrap: boolean }): string[]; dispose(): void };
type GhosttyModule = { createTerminal(o: { rows: number; cols: number; scrollbackLines: number; scrollbackMaxBytes: number; palette: unknown; callbacks: unknown }): Ghostty };

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1f1e6}-\u{1f1ff}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
/** Columns a character takes. */
const width = (c: string) => /[\p{Mn}\p{Me}\p{Cf}]/u.test(c) ? 0 : WIDE.test(c) ? 2 : 1;
const columns = (t: string) => { let n = 0; for (const c of t) n += width(c); return n; };

type Look = { f?: number | string; b?: number | string; s: number; inverse: boolean; hidden: boolean };
const PLAIN: Look = { s: 0, inverse: false, hidden: false };
function restyle(look: Look, params: string): Look {
  const p = (params || "0").split(";").map(x => x.split(":").map(Number)); let l = { ...look };
  for (let i = 0; i < p.length; i++) {
    const [n = 0, sub] = p[i]!;
    if (n === 0) l = { ...PLAIN };
    else if (n === 1) l.s |= 1; else if (n === 2) l.s |= 2; else if (n === 3) l.s |= 4;
    else if (n === 4 && sub !== 0 || n === 21) l.s |= 8;
    else if (n === 7) l.inverse = true; else if (n === 8) l.hidden = true;
    else if (n >= 30 && n <= 37) l.f = n - 30; else if (n >= 90 && n <= 97) l.f = n - 82;
    else if (n >= 40 && n <= 47) l.b = n - 40; else if (n >= 100 && n <= 107) l.b = n - 92;
    else if (n === 38 || n === 48 || n === 58) {
      const own = p[i]!.length > 1, v = own ? p[i]!.slice(1) : p.slice(i + 1, i + 5).map(x => x[0]!), rgb = v[0] === 2, at = own ? v.slice(-3) : v.slice(1, 4);
      const c = rgb ? colour(at[0]! << 16 | at[1]! << 8 | at[2]!, true) : colour(v[1]!, false);
      if (!own) i += rgb ? 4 : 2;
      if (n === 38) l.f = c; else if (n === 48) l.b = c;
    }
  }
  return l;
}

const PART = /\x1b\[([0-?]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]|[^\x1b]+/g;
/** The rows of a screen written out as terminal text, one row per line, and the cursor: its row on the screen and its column, both from 1. */
export function replayRows(text: string): { rows: Run[][]; cursor: [number, number] } {
  let rows: Run[][] = [[]], look = PLAIN, cursor: [number, number] | null = null;
  const put = (t: string, l: Look) => {
    if (!t) return;
    const [f, b] = l.inverse ? [l.b ?? "back", l.f ?? "text"] : [l.f, l.b], row = rows.at(-1)!, last = row.at(-1), shown = l.hidden ? " ".repeat(t.length) : t;
    if (last && last.f === f && last.b === b && (last.s ?? 0) === l.s) last.t += shown;
    else row.push({ t: shown, ...(f !== undefined ? { f } : {}), ...(b !== undefined ? { b } : {}), ...(l.s ? { s: l.s } : {}) });
  };
  for (const [all, params, kind] of text.matchAll(PART)) {
    if (kind === "m") look = restyle(look, params!);
    // Each screen starts at the top left; the full-screen one comes after the one behind it.
    else if (kind === "H" && !params) { rows = [[]]; cursor = null; }
    else if (kind === "H") { const [r, c] = params!.split(";").map(Number); cursor = [r || 1, c || 1]; }
    else if (kind === "C" && !cursor) put(" ".repeat(Number(params) || 1), PLAIN);
    else if (all[0] === "\x1b") continue;
    // The last letter of a full row, printed again: the cursor waits behind it.
    else if (cursor) cursor = [cursor[0], cursor[1] + columns(all)];
    else all.split("\r\n").forEach((t, i) => { if (i) rows.push([]); put(t, look); });
  }
  return { rows, cursor: cursor ?? [1, 1] };
}

const textOf = (row: Run[]) => row.map(r => r.t).join("");
function drawing(term: Ghostty, height: number, cols: number): Drawing {
  const text = new TextDecoder();
  // Wrapped rows are written out as one line while the terminal wraps, so that is off for the moment of reading.
  const screen = () => {
    const on = new TextDecoder().decode(term.serializeReplay({ scrollbackLines: 0 })).includes("\x1b[?7l");
    if (!on) term.write("\x1b[?7l");
    try { return replayRows(new TextDecoder().decode(term.serializeReplay({ scrollbackLines: SCREEN_MAX + SCREEN_ROWS }))); } finally { if (!on) term.write("\x1b[?7h"); }
  };
  return {
    write(data, done) { term.write(text.decode(data, { stream: true })); done?.(); },
    dispose: () => term.dispose(),
    draw() {
      const { rows, cursor: [r, c] } = screen(), before = term.getTotalRows() - rows.length, cursorRow = Math.max(0, rows.length - height + r - 1);
      let end = rows.length; while (end > cursorRow + 1 && !textOf(rows[end - 1]!)) end--;
      const wraps = (y: number) => y > 0 && !!textOf(rows[y]!) && columns(textOf(rows[y - 1]!)) >= cols - 1 && term.formatPlainRange({ startRow: before + y - 1, endRow: before + y, unwrap: true }).length === 1;
      let from = Math.max(0, end - SCREEN_MAX); while (from > 0 && wraps(from) && end - from < SCREEN_MAX + SCREEN_ROWS) from--;
      let at = 0, x = 0; for (const ch of textOf(rows[cursorRow] ?? [])) { if (x + width(ch) >= c) break; x += width(ch); at += ch.length; }
      const line = textOf(rows[cursorRow] ?? []); if (at === line.length) at += Math.max(0, c - 1 - x);
      return { rows: rows.slice(from, end).map((runs, i): DrawnRow => ({ runs, wrap: i > 0 && wraps(from + i) })), cursor: [cursorRow - from, at] };
    },
  };
}

/** Paseo's own libghostty-vt, from the install this worker runs in. Throws where it isn't there. */
export async function paseoGhostty(from: string): Promise<TerminalCode> {
  const at = join(dirname(createRequire(from).resolve(["@getpaseo", "server"].join("/"))), "..", "terminal", "ghostty-vt", "index.js");
  const { loadGhosttyVtModule } = await import(pathToFileURL(at).href) as { loadGhosttyVtModule(): Promise<GhosttyModule> }, ghostty = await loadGhosttyVtModule();
  const none = { red: 0, green: 0, blue: 0 }, nothing = () => undefined;
  // It only draws: what a program asks of its terminal is answered by Paseo's own.
  return (rows, cols) => drawing(ghostty.createTerminal({ rows, cols, scrollbackLines: SCREEN_MAX + SCREEN_ROWS, scrollbackMaxBytes: 1 << 20, palette: { foreground: none, background: none, cursor: none, colorScheme: "dark" }, callbacks: { onWritePty: nothing, onTitleChange: nothing, onUnknownOsc: nothing } }), rows, cols);
}
