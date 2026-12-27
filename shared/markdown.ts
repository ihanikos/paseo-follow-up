/**
 * The Markdown agents actually write, parsed into blocks and inline spans for client/rich-text.tsx (`RichText
 * markdown`): paragraphs, headings, bullet and numbered lists, fenced code, quotes, rules; inline code, bold, italic,
 * strikethrough, `[label](url)` links and `![alt](src)` images (an image span: its alt text with the source, for any
 * source; client/text-image.tsx draws it as a thumbnail or a quiet "Image" chip, never the raw link), and GitHub's
 * extras PR descriptions use (invariant 374, `pr-bodies-read-githubs-markdown`): tables (alignment from the delimiter
 * row), task list boxes, and `<details>` with its `<summary>` as a fold. Pure and small on purpose: no HTML is ever
 * produced, and `<details>`/`<summary>` are the only tags read as structure (an agent's `<b>` stays the literal text
 * `<b>`), nothing is dropped (every word of the source is in some span), and anything this doesn't recognise reads
 * as the text it is. Bare URLs and `owner/repo#123` are linked later, by
 * shared/links.ts, inside each plain span.
 */

/** `image`: the source of a `![alt](src)` span (`text` is its alt, or "Image" when it has none). `file`: local `file://` path with optional `:line` suffix. */
export type MdSpan = { text: string; code?: true; bold?: true; italic?: true; strike?: true; url?: string; file?: string; image?: string };
/** A table column's alignment, from its delimiter cell (`:--`, `:-:`, `--:`); null when it gives none. */
export type MdAlign = "left" | "center" | "right" | null;
export type MdBlock =
  | { kind: "paragraph"; spans: MdSpan[] }
  /** `level`: its `#` count (1-6); h1-h3 draw a step above the text (invariant 426). */
  | { kind: "heading"; spans: MdSpan[]; level: number }
  /** `task`: a task list item's box (`- [ ]` open, `- [x]` done), read-only. */
  | { kind: "list"; ordered: boolean; items: { marker: string; spans: MdSpan[]; depth: number; task?: "open" | "done" }[] }
  /** Every row has the head's column count (short rows padded with empty cells, as GitHub does). */
  | { kind: "table"; align: MdAlign[]; head: MdSpan[][]; rows: MdSpan[][][] }
  /** `<details>`: a fold, its `<summary>` the line that opens it ("Details" without one); `open` when the tag says so. */
  | { kind: "details"; summary: MdSpan[]; blocks: MdBlock[]; open: boolean }
  | { kind: "code"; text: string; lang: string }
  | { kind: "quote"; blocks: MdBlock[] }
  | { kind: "rule" };

export const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+\s*)?$/;
/** Whether a block's source is a heading, by the parser's own rule: "   ## Tests" is one, "#hashtag" isn't. */
export const isHeading = (source: string): boolean => HEADING.test(source.split("\n", 1)[0]!);
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const DELIMITER = /^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const DETAILS = /^ {0,3}<details(\s[^>]*)?>/i;
const TASK = /^\[([ xX])\](?:\s+(.*))?$/;

/** A table row's cells: the outer pipes dropped, split on each pipe a backslash doesn't escape (`\|` reads as `|`). */
export function tableCells(line: string): string[] {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|") && !t.endsWith("\\|")) t = t.slice(0, -1);
  const cells: string[] = []; let cur = "";
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "\\" && t[i + 1] === "|") { cur += "|"; i++; continue; }
    if (t[i] === "|") { cells.push(cur.trim()); cur = ""; continue; }
    cur += t[i];
  }
  cells.push(cur.trim());
  return cells;
}

/** A table starts at `i` when its line has a pipe and the next line is a delimiter row with as many cells. */
function tableAt(lines: string[], i: number): number {
  const head = lines[i]!; const delim = lines[i + 1];
  if (!head.includes("|") || delim === undefined || !DELIMITER.test(delim) || !delim.includes("|")) return 0;
  const n = tableCells(head).length;
  return tableCells(delim).length === n ? n : 0;
}

/** The text after a `<details>` tag split at its matching `</details>` (nested ones counted); unclosed runs to the end. */
function detailsBody(text: string): { inner: string; after: string } {
  const tag = /<(\/?)details\b[^>]*>/gi;
  let depth = 1; let m: RegExpExecArray | null;
  while ((m = tag.exec(text))) {
    depth += m[1] ? -1 : 1;
    if (!depth) return { inner: text.slice(0, m.index), after: text.slice(m.index + m[0].length) };
  }
  return { inner: text, after: "" };
}

/** The line that closes the fence opened on line `at` (or the end of the text). */
export function fenceEnd(lines: readonly string[], at: number, fence: RegExpExecArray): number {
  const close = new RegExp(`^ {0,3}${fence[1]![0]}{${fence[1]!.length},}\\s*$`);
  let i = at + 1;
  while (i < lines.length && !close.test(lines[i]!)) i++;
  return i;
}

/** Markdown text to blocks. Line-based: a blank line ends a paragraph or list, a fence runs to its closing fence (or the end). */
export function parseMarkdown(source: string): MdBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let para: string[] = [];
  let list: Extract<MdBlock, { kind: "list" }> | null = null;
  const flush = () => {
    if (para.length) blocks.push({ kind: "paragraph", spans: parseInline(para.join("\n")) });
    para = []; list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const end = fenceEnd(lines, i, fence);
      blocks.push({ kind: "code", text: lines.slice(i + 1, end).join("\n"), lang: fence[2] ?? "" });
      i = end;
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    const details = DETAILS.exec(line);
    if (details) {
      // A fold: its summary line, then its body read as Markdown, then the rest of the text after </details>.
      flush();
      const { inner, after } = detailsBody([line.slice(details[0].length), ...lines.slice(i + 1)].join("\n"));
      const summary = /^\s*<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i.exec(inner);
      const title = summary ? summary[1]!.replace(/\s+/g, " ").trim() : "";
      blocks.push({ kind: "details", summary: parseInline(title || "Details"), blocks: parseMarkdown(summary ? inner.slice(summary[0].length) : inner), open: /\bopen\b/i.test(details[1] ?? "") });
      blocks.push(...parseMarkdown(after));
      return blocks;
    }
    const columns = tableAt(lines, i);
    if (columns) {
      flush();
      const align = tableCells(lines[i + 1]!).map((d): MdAlign => d.startsWith(":") ? (d.endsWith(":") ? "center" : "left") : d.endsWith(":") ? "right" : null);
      const row = (l: string) => { const c = tableCells(l).slice(0, columns); while (c.length < columns) c.push(""); return c.map(x => parseInline(x)); };
      const table: Extract<MdBlock, { kind: "table" }> = { kind: "table", align, head: row(line), rows: [] };
      for (i += 2; i < lines.length && lines[i]!.trim() && lines[i]!.includes("|") && !FENCE.test(lines[i]!); i++) table.rows.push(row(lines[i]!));
      i--;
      blocks.push(table);
      continue;
    }
    if (RULE.test(line) && !(para.length && /^ {0,3}-+\s*$/.test(line))) { flush(); blocks.push({ kind: "rule" }); continue; }
    const heading = HEADING.exec(line);
    if (heading) { flush(); blocks.push({ kind: "heading", spans: parseInline(heading[2]!), level: heading[1]!.length }); continue; }
    const quote = QUOTE.exec(line);
    if (quote) {
      flush();
      const body = [quote[1]!];
      while (i + 1 < lines.length && QUOTE.test(lines[i + 1]!)) body.push(QUOTE.exec(lines[++i]!)![1]!);
      blocks.push({ kind: "quote", blocks: parseMarkdown(body.join("\n")) });
      continue;
    }
    const item = ITEM.exec(line);
    // A bullet, or a numbered list starting at 1, may start right under a paragraph line ("Changes:\n- one").
    if (item && (list || !para.length || !/\d/.test(item[2]!) || /^1[.)]$/.test(item[2]!))) {
      const ordered = /\d/.test(item[2]!);
      const depth = Math.min(3, Math.floor(item[1]!.replace(/\t/g, "  ").length / 2));
      if (!list || (list.ordered !== ordered && depth === 0)) {
        flush();
        list = { kind: "list", ordered, items: [] };
        blocks.push(list);
      }
      const task = TASK.exec(item[3]!);
      list.items.push({ marker: ordered ? item[2]!.replace(")", ".") : "•", spans: parseInline(task ? task[2] ?? "" : item[3]!), depth, ...(task ? { task: task[1] === " " ? "open" as const : "done" as const } : {}) });
      continue;
    }
    if (list) {
      // A wrapped item: the line continues the last item's text.
      const last = list.items[list.items.length - 1]!;
      last.spans = parseInline(`${spansSource(last.spans)} ${line.trim()}`);
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

/** A span list back to source-ish text, only to re-parse an item that wraps onto a second line. */
function spansSource(spans: MdSpan[]): string {
  return spans.map(s => {
    if (s.image) { const img = `![${s.text.replace(/[\\\]]/g, "\\$&")}](${s.image.replace(/[\\()]/g, "\\$&")})`; return s.url ? `[${img}](${s.url})` : img; }
    if (s.file) {
      const m = /^(.*?):(\d+)(?:-(\d+))?$/.exec(s.file);
      const rawPath = m ? m[1]! : s.file;
      const frag = m ? `#L${m[2]}${m[3] ? `-L${m[3]}` : ""}` : "";
      const encodedPath = rawPath.replace(/[% ()<>#?]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
      const uri = `${encodedPath.startsWith("/") ? "file://" : "file:///"}${encodedPath}${frag}`;
      return `[${s.text.replace(/[\\\]]/g, "\\$&")}](${uri})`;
    }
    let t = s.code ? `\`${s.text}\`` : s.text;
    if (s.url && s.url !== s.text) t = `[${t}](${s.url})`;
    if (s.strike) t = `~~${t}~~`;
    if (s.italic) t = `*${t}*`;
    if (s.bold) t = `**${t}**`;
    return t;
  }).join("");
}

type Style = Omit<MdSpan, "text">;
const SAFE_URL = /^(https?:\/\/|mailto:)/i;
const FILE_URL = /^file:\/\/\//i;
/** Matches a single inline `[label](file:///...)` link for cursor advancement in InlineMarkdown. */
export const FILE_LINK = /\[(?:[^\[\]\\]|\\.)+\]\(\s*<?file:\/\/\/[^\s()<>]*(?:\([^\s()]*\))?[^\s()<>]*>?(?:\s+"[^"]*")?\s*\)/i;

function formatFileChip(rawLabel: string, rawHref: string): { text: string; file: string } {
  const withoutScheme = rawHref.replace(/^file:\/\//i, "");
  const split = /^([^#]*?)(?:#L(\d+)(?:-L?(\d+))?)?$/i.exec(withoutScheme);
  let rawPath = split?.[1] ?? withoutScheme;
  if (/^\/[A-Za-z]:[\\/]/.test(rawPath)) rawPath = rawPath.slice(1);
  let decoded = rawPath;
  try { decoded = decodeURIComponent(rawPath); } catch { /* keep raw if percent-encoding is malformed */ }
  const lineSuffix = split?.[2] ? (split[3] ? `${split[2]}-${split[3]}` : split[2]) : "";
  const file = lineSuffix ? `${decoded}:${lineSuffix}` : decoded;
  const clean = rawLabel.trim().replace(/^`([^`]+)`$/, "$1").replace(/\\(.)/g, "$1").trim();
  const labelPath = clean.replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/i, "");
  const rawish = !clean || /^file:\/\//i.test(clean) || labelPath === decoded || ((clean.match(/[\\/]/g)?.length ?? 0) >= 3 && (clean.startsWith("/") || clean.length > 48));
  const base = decoded.split(/[\\/]/).filter(Boolean).pop() ?? decoded;
  const stem = rawish ? base : clean;
  const hasLine = /(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/i.test(stem);
  const text = lineSuffix && !hasLine ? `${stem}:${lineSuffix}` : stem;
  return { text, file };
}

const LINK_TAIL = /^\(\s*<?([^\s()<>]+(?:\([^\s()]*\))?[^\s()<>]*)>?(?:\s+"[^"]*")?\s*\)/;
/** Per parse: where the `]` balancing the `[` at a position is, or null when none does. */
type Brackets = Map<number, number | null>;
/**
 * A `[words](url)` link at `i`, as a RegExpExecArray-like `[whole, words, url]`, or null. The words run to the `]`
 * that balances the opening `[` (escapes and code spans skipped), so they may hold brackets, an image or a line break.
 * One walk records the answer for every `[` it passes (a later walk from one of them would take the same steps), so a
 * run of brackets that never close costs one walk, not one per bracket.
 */
function linkAt(text: string, i: number, brackets: Brackets = new Map()): [string, string, string] | null {
  if (!brackets.has(i)) {
    const open: number[] = [];
    let j = i;
    for (; j < text.length; j++) {
      const ch = text[j]!;
      if (ch === "\\") { j++; continue; }
      if (ch === "`") { TICKS.lastIndex = j; const ticks = TICKS.exec(text)![0]; const end = text.indexOf(ticks, j + ticks.length); j = (end > j ? end : j) + ticks.length - 1; continue; }
      if (ch === "\n" && text[j + 1] === "\n") break;
      if (ch === "[") { if (brackets.has(j)) { const close = brackets.get(j); if (close == null) break; j = close; continue; } open.push(j); }
      else if (ch === "]" && open.length) { brackets.set(open.pop()!, j); if (!open.length) break; }
    }
    for (const k of open) brackets.set(k, null);
  }
  const close = brackets.get(i);
  if (close == null) return null;
  const words = text.slice(i + 1, close);
  const tail = LINK_TAIL.exec(text.slice(close + 1));
  return words.trim() && tail ? [text.slice(i, close + 1 + tail[0].length), words, tail[1]!] : null;
}
const TICKS = /`+/y;

/**
 * Inline Markdown to spans. Code spans first (nothing inside them is Markdown), then links, then emphasis. Markers
 * without a partner stay as written, so "2 * 3" or a lone backtick reads as typed.
 */
export function parseInline(text: string, style: Style = {}): MdSpan[] {
  const out: MdSpan[] = [];
  const push = (t: string, s: Style) => {
    if (!t) return;
    const prev = out[out.length - 1];
    if (prev && sameStyle(prev, s)) prev.text += t; else out.push({ text: t, ...s });
  };
  let i = 0; let plain = "";
  const memo = new Map() as Memo;
  const brackets: Brackets = new Map();
  const emit = () => { push(plain, style); plain = ""; };
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\" && i + 1 < text.length && /[\\`*_~[\]()#>!-]/.test(text[i + 1]!)) { plain += text[i + 1]; i += 2; continue; }
    if (ch === "`") {
      const ticks = /^`+/.exec(text.slice(i))![0];
      const end = text.indexOf(ticks, i + ticks.length);
      if (end > i) {
        emit();
        const inner = text.slice(i + ticks.length, end);
        push(inner.length > 2 && inner.startsWith(" ") && inner.endsWith(" ") ? inner.slice(1, -1) : inner, { ...style, code: true });
        i = end + ticks.length; continue;
      }
      plain += ticks; i += ticks.length; continue;
    }
    if (ch === "!" && text[i + 1] === "[") {
      const img = imageAt(text, i);
      if (img) {
        emit();
        out.push({ text: img.alt, ...style, image: img.src });
        i = img.end; continue;
      }
    }
    if (ch === "[" && !style.url) {
      const m = linkAt(text, i, brackets);
      if (m && SAFE_URL.test(m[2]!)) {
        emit();
        // Invariant 422 (`a-link-holds-any-words`): the words may hold an image and run over lines, as review bots
        // write them (`[` newline, image, words, newline, `](url)`); a line break inside reads as a space.
        const words = m[1]!.replace(/\s*\n\s*/g, " ").trim();
        for (const s of parseInline(words, { ...style, url: m[2]! })) push(s.text, s);
        i += m[0].length; continue;
      }
      if (m && FILE_URL.test(m[2]!)) {
        emit();
        const chip = formatFileChip(m[1]!, m[2]!);
        out.push({ text: chip.text, ...style, file: chip.file });
        i += m[0].length; continue;
      }
    }
    const em = emphasis(text, i, memo);
    if (em) {
      emit();
      const add: Style = em.kind === "bold" ? { bold: true } : em.kind === "italic" ? { italic: true } : em.kind === "both" ? { bold: true, italic: true } : { strike: true };
      for (const s of parseInline(em.inner, { ...style, ...add })) push(s.text, s);
      i = em.end; continue;
    }
    plain += ch; i++;
  }
  emit();
  return out;
}

function sameStyle(a: Style, b: Style): boolean {
  return !a.image && !b.image && !a.file && !b.file && !!a.code === !!b.code && !!a.bold === !!b.bold && !!a.italic === !!b.italic && !!a.strike === !!b.strike && a.url === b.url;
}

/**
 * `![alt](src)` (an optional `"title"` after the source) at `i`. Any source: a URL, a file:// URI, a bare path, a
 * Windows path with escaped backslashes (Paseo's form for an attachment, `\\` and `\)` escaped). Escapes are undone
 * in both parts. Null when it isn't one, so the text reads as typed.
 */
const IMAGE = /^!\[((?:[^\[\]\\\n]|\\.)*)\]\(\s*<?((?:\\.|[^\s()<>\\]|\([^\s()]*\))+)>?(?:\s+"[^"\n]*")?\s*\)/;
export function imageAt(text: string, i = 0): { alt: string; src: string; end: number } | null {
  const m = IMAGE.exec(text.slice(i));
  if (!m) return null;
  const unescape = (t: string) => t.replace(/\\(.)/g, "$1");
  return { alt: unescape(m[1]!).trim() || "Image", src: unescape(m[2]!), end: i + m[0].length };
}

/** The text with each `![alt](src)` read as its alt words: for one-line strings (a title, an accessibility label) that aren't drawn by RichText. */
export function imagesAsWords(text: string): string {
  if (!text.includes("![")) return text;
  let out = ""; let i = 0;
  while (i < text.length) {
    const at = text.indexOf("![", i);
    if (at < 0) { out += text.slice(i); break; }
    const img = at > 0 && text[at - 1] === "\\" ? null : imageAt(text, at);
    if (!img) { out += text.slice(i, at + 2); i = at + 2; continue; }
    out += text.slice(i, at) + img.alt; i = img.end;
  }
  return out;
}

/** An image span drawn as a picture of its own (a thumbnail or its chip); one inside a link is part of the link's words (invariant 422). */
export const ownImage = (s: MdSpan): boolean => !!s.image && !s.url;

/** True when the text holds an image span RichText must draw (not its raw link). */
export const hasImage = (text: string): boolean => text.includes("![") && imagesAsWords(text) !== text;

type Emphasis = { kind: "bold" | "italic" | "both" | "strike"; inner: string; end: number } | null;
/**
 * `***x***`, `**x**`, `__x__`, `*x*`, `_x_` or `~~x~~` starting at `i`, nested as GitHub nests them (invariant 422's
 * class, `a-link-holds-any-words`): a marker run is one unit; an opener opens on a word and a closer closes on one; an
 * opener met inside is matched first, so `*Generated by **Word***` is italic around bold; a closer run longer than its
 * opener closes with its leading markers (the rest close an outer one); `***x** y*` is italic around bold. `n` forces
 * the opener's length (that split). `memo` holds every answer per position for one parse, and a walk that finds no
 * closer marks every position it passed: a walk is the same from any position on, so a later opener of that marker
 * that reaches one stops there. Unclosed markers cost one walk in all, never one per opener (linear, not quadratic).
 */
const EMPHASIS_DEPTH = 32;
type Memo = Map<number | string, Emphasis | true>;
/** The length of the run of `text[i]` starting at `i` (no copy of the text, so a long text costs nothing per marker). */
function runAt(text: string, i: number): number {
  let k = i; while (k < text.length && text[k] === text[i]) k++;
  return k - i;
}
function emphasis(text: string, i: number, memo: Memo = new Map(), n?: number, depth = 0): Emphasis {
  const key = i * 4 + (n ?? 0);
  if (memo.has(key)) return memo.get(key) as Emphasis;
  // Deeper than any real text nests: read as typed (a run of unclosed openers can't grow the stack).
  if (depth > EMPHASIS_DEPTH) return null;
  const found = emphasisAt(text, i, memo, n, depth);
  memo.set(key, found);
  return found;
}
function emphasisAt(text: string, i: number, memo: Memo, forced: number | undefined, depth: number): Emphasis {
  const ch = text[i]!;
  if (ch !== "*" && ch !== "_" && ch !== "~") return null;
  const run = runAt(text, i);
  if (ch === "~" && run !== 2) return null;
  const n = forced ?? (ch === "~" ? 2 : Math.min(run, 3));
  const after = text[i + run];
  if (!after || /\s/.test(after)) return null;
  // `_` inside a word (snake_case) is not emphasis.
  if (ch === "_" && i > 0 && /\w/.test(text[i - 1]!)) return null;
  const kind = (k: number) => ch === "~" ? "strike" as const : k === 3 ? "both" as const : k === 2 ? "bold" as const : "italic" as const;
  // From right after the opening marker, so a code span that starts there (`**`x`**`) is skipped whole.
  const passed: number[] = [];
  const dead = (j: number) => `${ch}${n}:${j}`;
  for (let j = i + n; j < text.length;) {
    if (j > i + run) { if (memo.has(dead(j))) break; passed.push(j); }
    if (text[j] === "\\") { j += 2; continue; }
    const code = codeSpanEnd(text, j);
    if (code > j) { j = code; continue; }
    if (text[j] !== ch) { j++; continue; }
    const m = runAt(text, j);
    // The rest of the opener's own run is never a closer: it can only open a nested one.
    const canClose = j > i + n && !/\s/.test(text[j - 1]!) && !(ch === "_" && j + m < text.length && /\w/.test(text[j + m]!));
    const canOpen = j + m < text.length && !/\s/.test(text[j + m]!);
    if (canClose && (ch === "~" ? m === 2 : m >= n)) return { kind: kind(n), inner: text.slice(i + n, j), end: j + n };
    if (canClose && ch !== "~" && n === 3) return emphasis(text, i, memo, 3 - m, depth);
    if (canOpen && ch !== "~") {
      const inner = emphasis(text, j, memo, undefined, depth + 1);
      if (inner) { j = inner.end; continue; }
    }
    j += m;
  }
  // No closer from here on, for this marker and length: every position this walk passed leads nowhere.
  for (const j of passed) memo.set(dead(j), true);
  return null;
}

/** The end of the code span opening at `i` (a run of backticks and its matching run), or `i` when none opens there. */
function codeSpanEnd(text: string, i: number): number {
  if (text[i] !== "`") return i;
  const ticks = /^`+/.exec(text.slice(i))![0];
  const end = text.indexOf(ticks, i + ticks.length);
  return end > i ? end + ticks.length : i + ticks.length;
}

/** The words a reader sees, one line per block (tests: nothing dropped; a summary line). */
/** A Markdown source as the words it shows (a review quote is matched against these, shared/pr-review.ts). */
export const markdownText = (source: string): string => markdownPlain(parseMarkdown(source));

export function markdownPlain(blocks: MdBlock[]): string {
  const spans = (s: MdSpan[]) => s.map(x => x.text).join("");
  return blocks.map(b => {
    switch (b.kind) {
      case "paragraph": case "heading": return spans(b.spans);
      case "list": return b.items.map(it => `${it.task ? taskGlyph(it.task) : it.marker} ${spans(it.spans)}`).join("\n");
      case "table": return [b.head, ...b.rows].map(r => r.map(spans).join(" | ")).join("\n");
      case "details": return [spans(b.summary), markdownPlain(b.blocks)].filter(Boolean).join("\n");
      case "code": return b.text;
      case "quote": return markdownPlain(b.blocks);
      case "rule": return "";
    }
  }).join("\n");
}

/** A task box as one glyph, for the one-line and plain views (the block view draws a box). */
export const taskGlyph = (task: "open" | "done") => task === "done" ? "☑" : "☐";

/**
 * A table fits its width as a grid when each column gets at least TABLE_MIN_COLUMN px; narrower, its rows stack as
 * "head: cell" lines (invariant 155: wrap, never scroll sideways). Before it's measured (0), the grid.
 */
export const TABLE_MIN_COLUMN = 110;
export const tableFits = (width: number, columns: number): boolean => width <= 0 || width >= columns * TABLE_MIN_COLUMN;

/** True when the text has Markdown worth parsing; plain text keeps RichText's one-<Text> path. */
export function looksLikeMarkdown(text: string): boolean {
  return /[`*_~]|\[[^\]]*\]\(|^\s*(#{1,6}\s|>|[-*+]\s|\d+[.)]\s|<details\b)|\|\s*:?-+:?\s*(\||$)/m.test(text);
}
