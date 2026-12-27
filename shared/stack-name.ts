/**
 * A stack's one name (invariant 1003, docs/prs.md#group-by-stack): the line over its block, its place's hover, the
 * pane's Stack header and what agents read. Pure, over what the page's read already has.
 *
 * The letters of an issue key never name a stack (2026-12-27, the developer: "The stack name is bad"): a team that names
 * its branches by issue has stacks whose branches share nothing but "acme-120-", and cutting the digits off that left
 * "acme". So a key is taken out whole, and what is left names the stack only when it is words.
 */
import { refOf } from "./forge";
import type { InboxPr } from "./pr-inbox";

/** What an issue key is alone, with any separator or none: "acme-120", "ACME_120", "acme120". Never "v2" or "Phase 2". */
const BARE_KEY = /^[\p{L}][\p{L}\p{N}]{0,9}(?:[-_/.#]\d+|\d{2,})$/u;
/** The same at the start of a title: "ACME-120: ...", "[ACME-120] ...", "acme_120 - ...". */
const LEADING_KEY = /^[[(]?[\p{L}][\p{L}\p{N}]{0,9}[-_#]\d+[\])]?(?:\s*[:|\u2013\u2014-]\s*|\s+)/u;
const KIND = "feat|feature|fix|bug|bugfix|hotfix|chore|refactor|docs|tests?|ci|build|perf|style|wip";
const LEADING_KIND = new RegExp(`^(?:${KIND})(?:\\([^)]*\\))?!?:\\s*`, "i");
const KIND_WORD = new RegExp(`^(?:${KIND})$`, "i");
/** Words a phrase never ends on, so "Add the ..." and "Move x to ..." are not cut into names. */
const LINK_WORD = /^(?:an?|the|and|or|of|to|in|on|for|from|with|by|at|as|into|when|its?|[-\u2013\u2014:|,&+/]+)$/i;
const isNumber = (s: string | undefined) => !!s && /^\d+$/.test(s);

/** The name its agent registered (register_pr's `stack`), unless it is only an issue key. */
export const registeredName = (prs: readonly InboxPr[]): string | undefined => prs.map(p => p.stackName?.trim()).find(n => n && !BARE_KEY.test(n));
/** A branch-like name ("acme-120-new-logo"), which a name in words may replace; "Checkout" and "Roles rework" are words. */
export const isSlug = (name: string) => !/\s/.test(name) && /[-_/]/.test(name);

/** The stack's name: its agent's in plain words, else the model's (`stackTitle`), else its agent's slug, else its issue's title, else its branches' shared words, else its titles' shared words, else the bottom open PR's title. */
export function stackLabel(prs: readonly InboxPr[]): string {
  const open = prs.filter(p => p.state === "OPEN");
  const live = open.length ? open : prs;
  const registered = registeredName(live);
  const given = live.map(p => p.stackTitle).find(Boolean);
  if (registered && !(given && isSlug(registered))) return registered;
  if (given) return given;
  const issue = live[0]?.issue;
  if (issue && live.every(p => p.issue?.key === issue.key)) return issue.title;
  const titles = live.map(p => plainTitle(p.title));
  return sharedPrefix(prs.map(p => p.headRef)) ?? sharedPhrase(titles) ?? titles.find(Boolean) ?? (live[0] ? refOf(live[0].repo, live[0].number) : "");
}

/** A title without the issue key and the commit kind it starts with; "" when it is nothing but a key. */
export function plainTitle(title: string): string {
  let t = title.trim();
  for (let was = ""; was !== t;) { was = t; t = t.replace(LEADING_KEY, "").replace(LEADING_KIND, "").trim(); }
  return BARE_KEY.test(t) ? "" : t;
}

/** The words every title starts with, when they say something: two or more, or one that every title sets apart with a colon ("Exports: ..."). */
export function sharedPhrase(titles: readonly string[]): string | null {
  if (titles.length < 2) return null;
  const split = titles.map(t => t.split(/\s+/).filter(Boolean));
  let n = 0;
  while (split.every(w => w[n] !== undefined && w[n]!.toLowerCase() === split[0]![n]!.toLowerCase())) n++;
  let words = split[0]!.slice(0, n);
  const apart = /:$/.test(words.at(-1) ?? "");
  while (words.length && LINK_WORD.test(words.at(-1)!)) words = words.slice(0, -1);
  const phrase = words.join(" ").replace(/[\s:,;.\u2013\u2014-]+$/, "");
  return words.length > 1 || apart && phrase.length > 2 ? phrase : null;
}

/**
 * The words every branch starts with, whole ones ("kai/web-totals-1", "kai/web-totals-2" -> "kai/web-totals"), or null
 * when they name nothing: only the owner's folder or the change's kind, too short, or an issue key. A key inside is
 * taken out with all before it ("kai/acme-120-replay-api", "...-ui" -> "replay"). A word right before a number that isn't
 * shared ("acme-120", "acme-121") is a key's letters too, unless it ends two words or more and counts the stack's PRs.
 */
export function sharedPrefix(refs: readonly string[]): string | null {
  if (refs.length < 2) return null;
  const parts = refs.map(r => [...r.matchAll(/[\p{L}\p{N}]+/gu)].map(m => ({ word: m[0], at: m.index, end: m.index + m[0].length })));
  const first = parts[0]!; const ref = refs[0]!;
  let end = 0;
  while (parts.every(p => p[end] && p[end]!.word.toLowerCase() === first[end]?.word.toLowerCase())) end++;
  const next = parts.map(p => p[end]?.word);
  let from = 0;
  for (let i = 0; i < end; i++) if (isNumber(first[i]!.word) ? i > 0 && !isNumber(first[i - 1]!.word) : BARE_KEY.test(first[i]!.word)) from = i + 1;
  // The words of the last folder: the ones before it say whose it is.
  const words = () => { const slash = ref.slice(0, first[end - 1]!.end).lastIndexOf("/"); return first.slice(from, end).filter(w => w.at > slash && !isNumber(w.word) && !KIND_WORD.test(w.word)); };
  if (end > from && next.some(isNumber) && !isNumber(first[end - 1]!.word) && (words().length < 2 || next.some(n => isNumber(n) && Number(n) > 9))) end--;
  while (end > from && isNumber(first[end - 1]!.word)) end--;
  if (end <= from || !words().some(w => w.word.length > 2)) return null;
  const name = ref.slice(first[from]!.at, first[end - 1]!.end);
  return !from && refs.every(r => r.startsWith(`${name}/`)) ? null : name;
}
