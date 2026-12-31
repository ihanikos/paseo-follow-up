/**
 * The terminal on the card (`run-on-the-card`): what the worker sends a card of a running command's screen. The worker
 * draws (server/terminal-screens.ts), the card paints (client/run-terminal.tsx). Pure: rows, links and the diff.
 */

/** Text in one look. Colour: 0-15 is the theme's own, else "#rrggbb". `s`: 1 bold, 2 dim, 4 italic, 8 underlined. `u`: the whole address this text is part of. */
export type Run = { t: string; f?: number | string; b?: number | string; s?: number; u?: string };
export type Row = Run[];
/** `wrap`: the row goes on from the one above (one long line). */
export type DrawnRow = { runs: Row; wrap: boolean; /** It may go on in the next row, nobody can tell: an address up to its end is no link. */ cut?: boolean };
export type Screen = { rows: Row[]; /** Row and column, or null while hidden. */ cursor: [number, number] | null; /** The newest https address on screen, whole. */ site: string | null; /** A one-time code the tool printed to be typed on that page. */ code: string | null; /** The newest address on screen that ends on the computer the command runs on (`endsAt`), whole. */ back: string | null; /** Where sign-ins that came back ended, such as localhost:8085: the same address pasted again is never typed. */ came?: string[] };
/** One push: `drop` rows leave the top, then `set` replaces rows by index and `n` is how many there are. */
export type ScreenEvent = { drop: number; n: number; set: [number, Row][]; cursor: Screen["cursor"]; site: string | null; code: string | null; /** Where that sign-in ends, such as localhost:8085. */ back: string | null; came?: string[]; /** How many of the rows the card may still show once the command ended (`keptRows`), and whether a sign-in was seen. */ keep: number; sign: boolean };

/** The rows a card gets: the screen and what just scrolled off it. Open in terminal has the rest. */
export const SCREEN_ROWS = 24, SCREEN_MAX = 120;

const ADDRESS = /https?:\/\/[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/gi;
const CODE = /\bcode\b[^\n:]{0,20}:\s*([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/;
const textOf = (row: Row) => row.map(r => r.t).join("");

/**
 * Rows from plain lines, which don't say where one line wrapped. Two rows of the widest length are the terminal's own
 * width, so the text goes on under them; one alone may just be the longest line. Half an address is never a link.
 */
export function plainRows(lines: readonly string[]): DrawnRow[] {
  const width = Math.max(20, ...lines.map(t => t.length)), sure = lines.filter(t => t.length === width).length > 1;
  const goesOn = (i: number) => lines[i]?.length === width && /^(?!https?:)\S/i.test(lines[i + 1] ?? "");
  return lines.map((t, i) => ({ runs: t ? [{ t }] : [], wrap: sure && goesOn(i - 1), ...(!sure && goesOn(i) ? { cut: true } : {}) }));
}

/** Each address on the screen is one link, however many rows it wraps over: its runs all carry the whole address. */
export function screenOf(drawn: readonly DrawnRow[], cursor: Screen["cursor"]): Screen {
  const rows: Row[] = []; let site: string | null = null, code: string | null = null, back: string | null = null;
  for (let i = 0; i < drawn.length;) {
    let j = i + 1; while (j < drawn.length && drawn[j]!.wrap) j++;
    const line = drawn.slice(i, j).map(r => r.runs), text = line.map(textOf).join("");
    const links = [...text.matchAll(ADDRESS)].map(m => ({ from: m.index, to: m.index + m[0].length, url: m[0] })).filter(l => l.to < text.length || !drawn[j - 1]!.cut);
    for (const l of links) if (siteName(l.url)) { site = l.url; if (endsAt(l.url)) back = l.url; }
    code = CODE.exec(text)?.[1] ?? code;
    let at = 0;
    for (const row of line) rows.push(!links.length ? row : row.flatMap(run => {
      const start = at, end = at += run.t.length, cuts = new Set([start, end]);
      for (const l of links) for (const x of [l.from, l.to]) if (x > start && x < end) cuts.add(x);
      const points = [...cuts].sort((a, b) => a - b);
      return points.slice(1).map((to, k) => { const from = points[k]!, link = links.find(l => from >= l.from && from < l.to); return { ...run, t: run.t.slice(from - start, to - start), ...(link ? { u: link.url } : {}) }; });
    }));
    i = j;
  }
  return { rows, cursor, site, code, back };
}

/** The real host an https address opens, or null: only https gets a button. "https://bank.example@evil.example" is evil.example. */
export function siteName(url: string | null): string | null {
  try { const u = new URL(url ?? ""); return u.protocol === "https:" && u.hostname ? u.host : null; } catch { return null; }
}

/** The address, when it is plain http to a port of this very computer. */
function local(address: string | null): URL | null {
  try { const u = new URL(address ?? ""); return u.protocol === "http:" && /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) && u.port && !u.username && !u.password ? u : null; } catch { return null; }
}
/** Where a sign-in's address sends the browser in the end, when that is a port of the computer the command runs on. */
export function endsAt(url: string): string | null { const { searchParams: q } = new URL(url); return local(q.get("redirect_uri") ?? q.get("redirect_url"))?.host ?? null; }
/** What was pasted, when it is the address a sign-in came back on: the same port as the command printed (`back`). */
export function addressBack(pasted: string, back: string | null): string | null {
  const u = /\s/.test(pasted.trim()) ? null : local(pasted.trim());
  return u && u.search && back && u.port === local(`http://${back}`)?.port ? u.href : null;
}

const SIGN_IN = /(?:^|[/.?&=_-])(?:o?auth2?|authorize|re-?auth|log-?in|sign-?in|sso|saml|device|activate|verify)(?:[/.?&=_-]|$)/i;
/** A page to sign in on, by its host and path. */
function signsIn(url: string): boolean { try { const u = new URL(url); return SIGN_IN.test(`${u.hostname}${u.pathname}`); } catch { return false; } }
/** A command that is a sign-in itself: `gcloud auth login`, `aws sso login --profile dev`. */
export function isSignIn(command: string): boolean {
  const words = command.trim().split(/\s+/), flag = words.findIndex(w => /^["'-]/.test(w));
  return (flag < 0 ? words : words.slice(0, flag)).some(w => /^\/?(?:log-?in|sign-?in|re-?auth|sso)$/i.test(w));
}
const signKey = (row: Row): string | null => row.find(r => r.u && signsIn(r.u))?.u ?? CODE.exec(textOf(row))?.[1] ?? null;
/** The first sign-in seen on a terminal, kept after its row scrolled away: everything below it may hold a pasted code. */
export function signInSeen(before: string | null, rows: readonly Row[], drop: number): string | null {
  const keys = rows.map(signKey), first = keys.find(k => k !== null) ?? null;
  // Its address may still be growing on the same rows; one that left the top is never replaced by a later one.
  return before === null || !keys.includes(before) && !drop && first ? first : before;
}
/** An address that asks somebody to sign in, by its own words: any other page may only be named by the command. */
const ASKS_TO_SIGN_IN = /[?&](?:client_id|redirect_ur[il]|response_type|code_challenge|user_code)=/i;
/**
 * The sign-ins these plain lines hand over, top to bottom: a whole address or a one-time code, and the words printed
 * after it, letters only, so a spinner or a counter there changes nothing. `any`: every https address counts, for a
 * command that is a sign-in itself. `cols`: the terminal's width; without it, two rows of the widest length tell it.
 */
export function signInsShown(lines: readonly string[], any: boolean, cols?: number): { key: string; after: string }[] {
  const widest = Math.max(20, ...lines.map(l => l.length)), width = cols ?? (lines.filter(l => l.length === widest).length > 1 ? widest : 0), found: { key: string; after: string }[] = [];
  const after = (row: number, rest: string) => [rest, ...lines.slice(row + 1)].join(" ").replace(/[^\p{L}]+/gu, " ").trim();
  for (let i = 0; i < lines.length; i++) {
    let row = i, text = lines[i]!; const at = text.search(/https?:\/\/\S*$/i);
    if (at >= 0) while (lines[row]!.length === width && /^\S/.test(lines[row + 1] ?? "")) text += lines[++row]!;
    for (const m of text.matchAll(ADDRESS)) if (siteName(m[0]) && (any || ASKS_TO_SIGN_IN.test(m[0]))) found.push({ key: m[0], after: after(row, text.slice(m.index + m[0].length)) });
    const code = CODE.exec(text); if (code) found.push({ key: code[1]!, after: after(row, text.slice(code.index + code[0].length)) });
    i = row;
  }
  return found;
}
/** Whether plain lines hold a sign-in, also where its address goes on in the next row. */
export function signsInAnywhere(lines: readonly string[], command: string): boolean {
  const seen = (text: string) => CODE.test(text) || [...text.matchAll(ADDRESS)].some(m => signsIn(m[0]));
  return isSignIn(command) || lines.some((line, i) => seen(line) || i > 0 && lines[i - 1]!.length > 19 && seen(lines[i - 1]! + line));
}
/** How many rows a card still shows once the command ended: none from a sign-in's address on. */
export function keptRows(rows: readonly Row[], sign: string | null): number {
  let n = sign === null ? rows.length : Math.max(0, rows.findIndex(r => signKey(r) === sign));
  while (n && !textOf(rows[n - 1]!).trim()) n--;
  return n;
}

/** What moved since the last push; null when nothing did. `sign`: the first sign-in seen there so far (`signInSeen`). */
export function screenChange(before: Screen | null, now: Screen, sign: string | null = null): ScreenEvent | null {
  const was = before?.rows.map(r => JSON.stringify(r)) ?? [], is = now.rows.map(r => JSON.stringify(r));
  // Scrolled: the old rows are here again, some rows further up.
  let drop = 0;
  if (was.length && is.length && was[0] !== is[0]) for (let k = 1; k < was.length; k++) if (was[k] === is[0] && was.slice(k, k + 5).every((r, i) => r === is[i])) { drop = k; break; }
  const set = is.flatMap((r, i): [number, Row][] => was[i + drop] === r ? [] : [[i, now.rows[i]!]]);
  const same = before && !drop && !set.length && was.length === is.length && before.site === now.site && before.code === now.code && before.back === now.back && before.came?.join() === now.came?.join() && JSON.stringify(before.cursor) === JSON.stringify(now.cursor);
  return same ? null : { drop, n: is.length, set, cursor: now.cursor, site: now.site, code: now.code, back: now.back && endsAt(now.back), ...(now.came && { came: now.came }), keep: keptRows(now.rows, sign), sign: sign !== null };
}
/** The card's side of `screenChange`. Rows that didn't change stay the same objects, so only changed ones are painted. */
export function applyChange(rows: readonly Row[], e: ScreenEvent): Row[] {
  const next = rows.slice(e.drop, e.drop + e.n); while (next.length < e.n) next.push([]);
  for (const [i, row] of e.set) next[i] = row;
  return next;
}

const KEYS: Record<string, string> = { Enter: "\r", Backspace: "\x7f", Tab: "\t", Escape: "\x1b", ArrowUp: "\x1b[A", ArrowDown: "\x1b[B", ArrowRight: "\x1b[C", ArrowLeft: "\x1b[D", Home: "\x1b[H", End: "\x1b[F", PageUp: "\x1b[5~", PageDown: "\x1b[6~", Delete: "\x1b[3~" };
/** What a key press sends, or null when it isn't the terminal's (a system shortcut, a lone Shift, paste). */
export function keyInput(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; isComposing?: boolean }): string | null {
  if (e.metaKey || e.isComposing) return null;
  const one = [...e.key].length === 1;
  // AltGr on Windows is Ctrl and Alt together, and types a character.
  if (e.ctrlKey && !e.altKey) return e.key.toLowerCase() === "v" ? null : e.key === " " ? "\0" : /^[a-z@[\\\]^_]$/i.test(e.key) ? String.fromCharCode(e.key.toUpperCase().charCodeAt(0) & 31) : null;
  if (e.shiftKey && e.key === "Tab") return "\x1b[Z";
  if (one) return e.altKey && !e.ctrlKey && /[a-z.]/.test(e.key) ? `\x1b${e.key}` : e.key;
  return Object.hasOwn(KEYS, e.key) ? KEYS[e.key]! : null;
}
