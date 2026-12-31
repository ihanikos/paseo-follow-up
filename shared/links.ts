import { clipText, ELLIPSIS } from "./clip-text";
import { changeLabel, refsNamed, type Change } from "./change-refs";
import { GITHUB_KEY_IN_TEXT, prOfUrl, prUrl, REF_SOURCE, refOf } from "./forge";
/**
 * Links inside text an agent or the developer wrote (a question, a brief, a task's evidence, a Done summary). Pure, so
 * every surface and the tests share one rule; client/rich-text.tsx renders the result. No markdown: only bare
 * http(s) URLs and GitHub PR keys (`owner/repo#123`) become links.
 */
export type TextRun = { text: string; url?: string; /** A screen reader's name for the link ("Open pull request #12"). */ label?: string };
/**
 * A tracked PR a bare "#123" (or, for a GitLab merge request, "!123") can stand for (shared/presentation.ts
 * prLinksByNumber). `ref`: how it reads (shared/forge.ts `refOf`); a GitLab MR's is "!123", and a bare "#123" there
 * is an issue, so it links only by "!123" (forge-refs, invariant 346).
 */
export type NumberedPr = { url: string; label: string; ref?: string };
/**
 * The same map with everything an ask can name (an-ask-shows-its-links): then "acme-sandbox #83" links too, and a number
 * that two of them share links nowhere.
 */
export type KnownPrs = ReadonlyMap<number, NumberedPr> & { changes?: readonly Change[];
  /** A pull request's own words (a-prs-text-links-what-it-names): each ref and issue key they name, and its address (server/pr-text-links.ts). */ words?: Record<string, string>;
  /** How links look in this text, over the underline. */ look?: object };

// A URL runs to the next whitespace or bracket/quote that can't be part of it; trailing punctuation is trimmed below.
const URL = /https?:\/\/[^\s<>"'`]+/gi;
// #123 or !123 on its own: not part of a word, a path, an owner/repo key or a URL fragment, and not followed by more digits.
const BARE_PR = new RegExp(`(?<![\\w./-])(${REF_SOURCE})(?![\\w#])`, "g");
// The same, or an issue key in capitals.
const WORD = new RegExp(`(?<![\\w./-])(?:${REF_SOURCE}|[A-Z]\\w*-\\d+)(?![\\w#-])`, "g");
const TRAILING = /[.,;:!?\u2026]+$/;

/** Drops sentence punctuation and an unbalanced closing bracket from the end of a matched URL. */
function trimUrl(raw: string): string {
  let url = raw.replace(TRAILING, "");
  for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]] as const) {
    while (url.endsWith(close) && url.split(open).length < url.split(close).length) url = url.slice(0, -1).replace(TRAILING, "");
  }
  return url;
}

/** The text split into plain runs and link runs, in order. Joining every run's `text` gives the input back. */
export function linkify(input: string, prs?: KnownPrs): TextRun[] {
  const text = input ?? "";
  const hits: { start: number; end: number; url: string; label?: string }[] = [];
  for (const m of text.matchAll(URL)) {
    const url = trimUrl(m[0]);
    if (/^https?:\/\/[^/\s]+/i.test(url)) hits.push({ start: m.index!, end: m.index! + url.length, url });
  }
  if (prs?.changes) for (const r of refsNamed(text, prs.changes)) {
    if (r.found && !hits.some(h => r.start < h.end && r.end > h.start)) hits.push({ start: r.start, end: r.end, url: r.found.url, label: r.found.label ?? `Open ${changeLabel(r.found)}` });
  }
  for (const m of text.matchAll(GITHUB_KEY_IN_TEXT)) {
    const start = m.index!, end = start + m[0].length;
    if (hits.some(h => start < h.end && end > h.start)) continue;
    hits.push({ start, end, url: prs?.words?.[m[0]] ?? prUrl(`${m[1]}/${m[2]}`, m[3]!) });
  }
  if (prs?.words) for (const m of text.matchAll(WORD)) {
    const url = prs.words[m[0]]; const start = m.index!, end = start + m[0].length;
    if (url && !hits.some(h => start < h.end && end > h.start)) hits.push({ start, end, url });
  }
  // A bare "#123" links only when it names a PR this workspace tracks (a-row-that-names-a-pr-opens-it-in-one-click).
  if (prs?.size && !prs.changes) for (const m of text.matchAll(BARE_PR)) {
    const pr = prs.get(Number(m[1]!.slice(1))); const start = m.index!, end = start + m[0].length;
    // The sigil must be the PR's own: "!12" names a GitLab merge request, "#12" a GitHub PR (on GitLab, an issue).
    if (!pr || (m[1]![0] === "!") !== (pr.ref?.startsWith("!") ?? false) || hits.some(h => start < h.end && end > h.start)) continue;
    hits.push({ start, end, url: pr.url, label: pr.label });
  }
  hits.sort((a, b) => a.start - b.start);
  const runs: TextRun[] = [];
  let at = 0;
  for (const h of hits) {
    if (h.start > at) runs.push({ text: text.slice(at, h.start) });
    runs.push({ text: text.slice(h.start, h.end), url: h.url, ...(h.label ? { label: h.label } : {}) });
    at = h.end;
  }
  if (at < text.length || !runs.length) runs.push({ text: text.slice(at) });
  return runs;
}

/** `clipText` for words that are shown with their links: a link that doesn't fit whole is left out, never cut to another address. */
export function clipLinked(text: string, max: number, prs?: KnownPrs): string {
  const cut = clipText(text, max);
  if (cut === text) return text;
  const kept = cut.length - ELLIPSIS.length;
  let from = 0;
  for (const run of linkify(text, prs)) {
    const end = from + run.text.length;
    if (run.url && from < kept && end > kept) { const before = text.slice(0, from).trimEnd(); return before && `${before}${ELLIPSIS}`; }
    from = end;
  }
  return cut;
}

/** Whether the text has anything to link, so a surface can skip the extra elements when it doesn't. */
export const hasLinks = (text: string | null | undefined, prs?: KnownPrs) => !!text && linkify(text, prs).some(r => r.url);

/**
 * A pasted PR URL as its short link, "#123" ("!123" on GitLab), in the Markdown RichText draws. A link that is already
 * Markdown keeps its words and address; only words that are themselves the PR's URL become its short name.
 */
export const shortPrLinks = (text: string) => text.replace(/\[([^\][]*)\](\([^\s()]*\))|https?:\/\/[^\s<>"'`[\](),]*[\w/]/gi, (all: string, words?: string, to?: string) => {
  const p = /\s/.test(words ?? "") ? null : prOfUrl(words ?? all);
  return p ? `[${refOf(p.repo, p.number)}]${to ?? `(${all})`}` : all;
});

/** A PR's `words` for its title, without the bare numbers: "#10" there is nearly always a part's, never a PR (a-prs-text-links-what-it-names). */
export const titleLinks = (words: KnownPrs["words"]): KnownPrs["words"] => words && Object.fromEntries(Object.entries(words).filter(([w]) => !/^[#!]/.test(w)));
