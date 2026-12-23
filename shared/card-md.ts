/**
 * The Markdown a card's text block holds (shared/cards.ts `text`), parsed to data the view draws natively: paragraphs,
 * bullet and numbered lists, fenced code, bold, italics, inline code and links. Raw HTML is never parsed: it stays text. A link keeps
 * its address so the view can show it; only http(s) links are links (javascript:, data: and the rest stay text).
 */
import { FENCE, fenceEnd, parseInline } from "./markdown";
import { linkify } from "./links";

export type Run = { text: string; bold?: boolean; italic?: boolean; code?: boolean; url?: string; file?: string };
export type MdBlock = { kind: "p"; runs: Run[] } | { kind: "li"; marker: string; runs: Run[] } | { kind: "h"; runs: Run[] } | { kind: "code"; text: string; lang?: string };

export function parseMd(md: string): MdBlock[] {
  const out: MdBlock[] = [];
  let para: string[] = [];
  const flush = () => { if (para.length) { out.push({ kind: "p", runs: inline(para.join(" ")) }); para = []; } };
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trimEnd();
    const fence = FENCE.exec(line);
    if (fence) { flush(); const end = fenceEnd(lines, i, fence); out.push({ kind: "code", text: lines.slice(i + 1, end).join("\n"), ...(fence[2] ? { lang: fence[2] } : {}) }); i = end; continue; }
    if (!line.trim()) { flush(); continue; }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const numbered = /^\s*(\d{1,3})[.)]\s+(.*)$/.exec(line);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (bullet) { flush(); out.push({ kind: "li", marker: "•", runs: inline(bullet[1]) }); }
    else if (numbered) { flush(); out.push({ kind: "li", marker: `${numbered[1]}.`, runs: inline(numbered[2]) }); }
    else if (heading) { flush(); out.push({ kind: "h", runs: inline(heading[1]) }); }
    else para.push(line.trim());
  }
  flush();
  return out;
}

const safe = (url: string) => { try { return ["http:", "https:"].includes(new URL(url).protocol) ? url : null; } catch { return null; } };

/**
 * Inline marks, read by the one inline Markdown parser (shared/markdown.ts `parseInline`, invariant 187): `code`,
 * [label](url), **bold**, *italic* / _italic_, and bare URLs (shared/links.ts) in the plain words.
 */
export function inline(text: string): Run[] {
  const runs: Run[] = [];
  for (const s of parseInline(text)) {
    const look: Omit<Run, "text"> = { ...(s.bold ? { bold: true } : null), ...(s.italic ? { italic: true } : null), ...(s.code ? { code: true } : null) };
    if (s.image && !s.url) { runs.push({ text: s.text, ...look }); continue; }
    if (s.file) { runs.push({ text: s.text, ...look, file: s.file }); continue; }
    if (s.url) { const url = safe(s.url); runs.push(url ? { text: s.text, ...look, url } : { text: s.text, ...look }); continue; }
    if (s.code) { runs.push({ text: s.text, ...look }); continue; }
    for (const r of linkify(s.text)) { const url = r.url && safe(r.url); runs.push(url ? { text: r.text, ...look, url } : { text: r.text, ...look }); }
  }
  return runs;
}
