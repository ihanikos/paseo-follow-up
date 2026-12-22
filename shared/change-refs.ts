import { bareRef, forgeOf, fullRefOf, githubIssueOfUrl, NAMED_REF_IN_TEXT, prKeyOf, prOfUrl, refOf } from "./forge";

/**
 * Invariant an-ask-shows-its-links: a PR or an issue an ask names ("#83", "acme-sandbox #83", "owner/repo#83") is a link
 * when what Follow-up already holds says which one it is. A number two repositories share is never guessed. Pure: the
 * server reads it to fill an ask's links, `linkify` to draw them, and nothing here reads GitHub.
 */
export type Change = { repo: string; number: number; url: string; /** A screen reader's name for the link. */ label?: string };

export const changeKey = (c: Pick<Change, "repo" | "number">) => prKeyOf(c.repo, c.number).toLowerCase();
const lastOf = (repo: string) => repo.slice(repo.lastIndexOf("/") + 1);
/** How a link nobody labelled reads: "acme-sandbox #83", its repository's name included. */
export const changeLabel = (c: Pick<Change, "repo" | "number">) => `${lastOf(c.repo)} ${refOf(c.repo, c.number)}`;

/** The PR or issue a URL opens, or null. */
export function changeOfUrl(url: string | null | undefined): Change | null {
  if (!url) return null;
  const pr = prOfUrl(url);
  if (pr) return { repo: pr.repo, number: pr.number, url };
  try { const issue = githubIssueOfUrl(new URL(url)); return issue && { ...issue, url }; } catch { return null; }
}

/** Whether a link says no more than which PR or issue it is, so text that names the same one says it already. */
export function plainChangeLink(link: { url?: string | null; label?: string | null }): Change | null {
  const c = changeOfUrl(link.url); const label = link.label?.trim();
  return c && (!label || [changeLabel(c), fullRefOf(c.repo, c.number), refOf(c.repo, c.number), bareRef(c.number)].includes(label)) ? c : null;
}

/** One change per repository and number; the first given wins. */
export function uniqueChanges(changes: readonly Change[]): Change[] {
  const seen = new Set<string>();
  return changes.filter(c => !seen.has(changeKey(c)) && !!seen.add(changeKey(c)));
}

/**
 * `found`: the change it names. Null with `among`: it could be any of those; null with none: nothing known has that number.
 * `unsure`: the word before it may be a repository nothing here knows ("other-repo #83") or just a word ("docs-only #83").
 */
export type NamedRef = { number: string; sigil: string; start: number; end: number; text: string; found: Change | null; among: Change[]; unsure?: true };

/** What stands between two refs of one list, whose repository is said once: "acme-sandbox #83, #84 and #85". */
const LISTED = /^\s*(?:[,&+/]|(?:,\s*)?(?:and|or))\s*(?:(?:PRs?|MRs?|issues?)\s+)?$/i;
/** A hyphenated word that is no repository's name: "re-check #83", "follow-up #83". */
const HYPHENED = /^(?:re|pre|post|un|non|co|auto|force|squash|fast|cherry)-|-(?:up|off|in|out|on|back|merge|check)$/i;

/** Every PR or issue `text` names, in order, matched against `known`. A URL's own "#fragment" is the caller's to skip. */
export function refsNamed(text: string, known: readonly Change[]): NamedRef[] {
  const out: NamedRef[] = [];
  if (!/[#!]\d/.test(text)) return out;
  const named = (name: string) => { const n = name.toLowerCase(); return (c: Change) => { const r = c.repo.toLowerCase(); return r === n || r.endsWith(`/${n}`); }; };
  let last: { end: number; repo: string | null; unsure: boolean } | null = null;
  for (const m of text.matchAll(NAMED_REF_IN_TEXT)) {
    const [whole, name, gap, sigil, number] = m;
    const end = m.index + whole.length, at = end - sigil!.length - number!.length;
    const listed: string | null = last && LISTED.test(text.slice(last.end, at)) ? last.repo : null;
    const says: string | null = name && !(listed && gap !== undefined) ? name : null;
    // "page.html#83" is a place in a file.
    if (says && gap === undefined && !says.includes("/") && says.includes(".") && !known.some(named(says))) continue;
    const isRepo: boolean = !!says && (gap === undefined || says.includes("/") || known.some(named(says)));
    // "other-repo #83" and "docs-only #83" read the same, so it links nowhere and each PR with that number is one it could be.
    const stranger: boolean = !!says && !isRepo && /[-_]/.test(says) && !HYPHENED.test(says);
    const repo: string | null = isRepo || stranger ? says : listed;
    const unsure: boolean = stranger || (!isRepo && !!listed && last!.unsure);
    const among = known.filter(c => c.number === Number(number) && (sigil === "!") === (forgeOf(c.repo) === "gitlab") && (!repo || unsure || named(repo)(c)));
    const start = isRepo ? m.index : at;
    // "...acme-sandbox #85..., then label #85 only": the number the text already placed.
    const before = repo ? undefined : out.find(r => r.number === number && r.sigil === sigil);
    if (before) { out.push({ ...before, start, end }); last = { end, repo: null, unsure: false }; continue; }
    out.push({ number: number!, sigil: sigil!, start, end, text: repo && !isRepo ? `${repo} ${sigil}${number}` : text.slice(start, end), found: among.length === 1 && !unsure ? among[0]! : null, among, ...(unsure ? { unsure: true as const } : {}) });
    last = { end, repo, unsure };
  }
  return out;
}

/** "(links below)", "the PRs I listed below": the words send the reader under the text, so every link stands there. */
const LINKS_UNDER = /\b(?:links?|linked|urls?|PRs?|MRs?|requests?|issues?|tickets?)\b[^.?!()\n]{0,30}\bbelow\b/i;

/** The links `text` doesn't name: one that only says which PR or issue it is goes when the text names, and so links, the same one. */
export function unnamedLinks<L extends { url?: string | null; label?: string | null }>(text: string, links: readonly L[], known: readonly Change[]): L[] {
  if (LINKS_UNDER.test(text)) return [...links];
  const named = new Set(known.length ? refsNamed(text, known).flatMap(r => r.found ? [changeKey(r.found)] : []) : []);
  return links.filter(l => { const c = named.size ? plainChangeLink(l) : null; return !c || !named.has(changeKey(c)); });
}
