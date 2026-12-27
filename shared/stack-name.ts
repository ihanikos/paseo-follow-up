/**
 * A stack's one name (invariant 1003, docs/prs.md#group-by-stack): the line over its block, its place's hover, the
 * pane's Stack header and what agents read. Pure, over what the page's read already has.
 *
 * The letters of an issue key never name a stack (2026-12-27, the developer: "The stack name is bad"): a team that names
 * its branches by issue has stacks whose branches share nothing but "acme-120-", and cutting the digits off that left
 * "acme". So a key is taken out whole, and what is left names the stack only when it is words.
 */
import { REF_SOURCE, refOf } from "./forge";
import { prKey, stacksOf, type InboxPr } from "./pr-inbox";

/** What an issue key is alone, with any separator or none: "acme-120", "ACME_120", "acme120". Never "v2" or "Phase 2". */
const BARE_KEY = /^[\p{L}][\p{L}\p{N}]{0,9}(?:[-_/.#]\d+|\d{2,})$/u;
const KEY = `[\\p{L}][\\p{L}\\p{N}]{0,9}[-_#]\\d+|${REF_SOURCE}`;
/** The same at the start of a title: "ACME-120: ...", "[ACME-120] ...", "acme_120 - ...", "ACME-120, ACME-121: ...", "#412: ...". */
const LEADING_KEY = new RegExp(`^[[(]?(${KEY})[\\])]?(?:\\s*[:,/&+|\\u2013\\u2014-]\\s*|\\s+|$)`, "u");
/** A key in brackets further on: "feat(ACME-120): ...", "Smoke test (ACME-120)". */
const BRACKET_KEY = /[[(]([A-Z][A-Z0-9]{0,9}-\d+)[\])]/g;
const KIND = "feat|feature|fix|bug|bugfix|hotfix|chore|refactor|docs|tests?|ci|build|perf|style|wip";
const LEADING_KIND = new RegExp(`^(?:${KIND})(?:\\([^)]*\\))?!?:\\s*`, "i");
const KIND_WORD = new RegExp(`^(?:${KIND})$`, "i");
/** Words a phrase never ends on, so "Add the ..." and "Move x to ..." are not cut into names. */
const LINK_WORD = /^(?:an?|the|and|or|of|to|in|on|for|from|with|by|at|as|into|when|its?|[-\u2013\u2014:|,&+/]+)$/i;
/** A phrase led by one of these says what a pull request does, not what the stack is about ("Add map ..."). */
const VERB = /^(?:add|allow|avoid|build|bump|change|check|clean|create|delete|drop|enable|disable|draw|extract|fix|handle|hide|improve|keep|let|make|merge|move|read|refactor|remove|rename|replace|run|save|send|set|show|skip|split|start|stop|store|support|switch|test|turn|update|use|wire|write)$/i;
/** Words before a number that are no project's letters: "phase-2-api", "SHA-256 for tiles". */
const NOT_KEY = /^(?:phase|step|part|stage|round|batch|wave|sprint|version|v|release|pr|top|day|tier|level|utf|sha|md|crc|aes|rsa|tls|ssl|http|ipv|iso|rfc|cve|ecma|es|wcag|pep|usb|gpt|covid|node|python)$/i;
const lettersOf = (key: string) => key.replace(/[-_/.#]?\d+$/, "");
/** A key and nothing else: "acme-120", not "SHA-256". */
const isBareKey = (s: string) => BARE_KEY.test(s) && !NOT_KEY.test(lettersOf(s));
/** A branch's key: at the start of one of its folders, past a date (Graphite's "03-14-") and the change's kind. */
const BRANCH_KEY = new RegExp(`(?:^|/)(?:\\d\\d-\\d\\d-)?(?:(?:${KIND})[-_])?([a-z][a-z0-9]{0,9})[-_](\\d+)(?![a-z0-9])`, "gi");
/** Shared keys longer than this together: only the first is shown. */
const KEYS_CHARS = 24;
const isNumber = (s: string | undefined) => !!s && /^\d+$/.test(s);

/** The name its agent registered (register_pr's `stack`), unless it is only an issue key. */
export const registeredName = (prs: readonly InboxPr[]): string | undefined => prs.map(p => p.stackName?.trim()).find(n => n && !isBareKey(n));
/** A branch-like name ("acme-120-new-logo"), which a name in words may replace; "Checkout" and "Roles rework" are words. */
export const isSlug = (name: string) => !/\s/.test(name) && /[-_/]/.test(name);

/**
 * The stack's name: what all its PRs have in common, first the issue key ("ACME-120: ..."), then a name: its agent's in plain words,
 * else the model's (`given`), else the words its titles share, else its agent's slug, else its issue's title, else its branches' shared words, else the bottom open PR's title.
 */
export function nameOfStack(prs: readonly InboxPr[], given?: string, projects: ReadonlySet<string> = projectsOf(prs)): string {
  const open = prs.filter(p => p.state === "OPEN");
  const live = open.length ? open : prs;
  const keys = sharedKeys(prs, projects);
  const registered = registeredName(live);
  if (registered && !isSlug(registered)) return withKeys(keys, registered);
  // A model's name comes before shared words: it was asked for the whole stack, which shared none, and stays while the stack lands.
  const titles = live.map(p => plainTitle(p.title));
  const name = given ?? sharedName(prs) ?? registered ?? issueOf(live)?.title ?? sharedPrefix(prs.map(p => p.headRef)) ?? sharedPhrase(titles) ?? titles.find(Boolean) ?? "";
  return withKeys(keys, name) || (live[0] ? refOf(live[0].repo, live[0].number) : "");
}
/** The page's rows, each PR of a stack with its stack's name. Worked out here once, by the worker: the page only shows it. `given`: the model's names, by PR key (server/stack-names.ts). */
export function nameStacks(prs: readonly InboxPr[], given?: ReadonlyMap<string, string> | null): InboxPr[] {
  const stacks = stacksOf(prs); const projects = projectsOf(prs); const names = new Map<string, string>();
  return prs.map(p => {
    const s = stacks.get(prKey(p)); if (!s || s.prs.length < 2) return p;
    if (!names.has(s.id)) names.set(s.id, nameOfStack(s.prs, given?.get(prKey(p)), projects));
    return { ...p, stackLabel: names.get(s.id)! };
  });
}
const issueOf = (prs: readonly InboxPr[]) => { const issue = prs[0]?.issue; return issue && prs.every(p => p.issue?.key === issue.key) ? issue : undefined; };
/** The words every title of the stack starts with, when they are a name by themselves: nothing is left to word. */
export const sharedName = (prs: readonly InboxPr[]): string | null => sharedPhrase(prs.map(p => plainTitle(p.title)), true);

/** One spelling per key, to compare: "acme_120" is "ACME-120". */
const sameKey = (key: string) => key.toUpperCase().replace(/_/g, "-");
/** Takes the keys and the commit kind a title starts with off it, telling each key. With only a space after it, a key is in capitals: "Mid-10 rows" is words. */
function cutKeys(title: string, onKey?: (key: string) => void): string {
  let t = title.trim();
  for (let was = ""; was !== t;) { was = t; t = t.replace(LEADING_KEY, (all: string, key: string) => {
    if (NOT_KEY.test(lettersOf(key)) || all.length < t.length && all.trimEnd() === key && key !== key.toUpperCase()) return all;
    onKey?.(key); return "";
  }).replace(LEADING_KIND, "").trim(); }
  return t;
}
/** The issue keys in a title, each under its one spelling. */
export function titleKeys(title: string): Map<string, string> {
  const out = new Map<string, string>();
  const take = (key: string) => { if (!out.has(sameKey(key))) out.set(sameKey(key), key); };
  cutKeys(title, take);
  for (const m of title.matchAll(BRACKET_KEY)) if (!NOT_KEY.test(lettersOf(m[1]!))) take(m[1]!);
  return out;
}
/** The letters of every issue key these PRs' titles and linked issues have ("ACME"): what confirms a branch's. */
const projectsOf = (prs: readonly InboxPr[]): ReadonlySet<string> =>
  new Set(prs.flatMap(p => [...titleKeys(p.title).keys(), ...p.issue ? [sameKey(p.issue.key)] : []]).map(lettersOf).filter(Boolean));
/** A branch's keys. One digit counts parts more often than issues ("kai/tiles-2-a"), so such a key needs its letters confirmed. */
const branchKeys = (ref: string, projects: ReadonlySet<string>) => [...ref.matchAll(BRANCH_KEY)]
  .filter(m => !KIND_WORD.test(m[1]!) && !NOT_KEY.test(m[1]!) && (Number(m[2]) > 9 || projects.has(m[1]!.toUpperCase()))).map(m => sameKey(`${m[1]}-${m[2]}`));

/** The issue keys every PR of the stack has: in its titles, as the first one writes them; else its linked issue's; else in its branches (`projects`: letters known to be a key's, from the whole page). */
export function sharedKeys(prs: readonly InboxPr[], projects: ReadonlySet<string> = projectsOf(prs)): string[] {
  if (!prs.length) return [];
  const inTitles = prs.map(p => titleKeys(p.title));
  const keys = [...inTitles[0]!].filter(([id]) => inTitles.every(k => k.has(id))).map(([, key]) => key);
  if (keys.length) return keys;
  const issue = issueOf(prs);
  if (issue) return [issue.key];
  const inRefs = prs.map(p => branchKeys(p.headRef, projects));
  return [...new Set(inRefs[0]!)].filter(k => inRefs.every(r => r.includes(k)));
}

/** Whether `name` says `key`, in any spelling. */
export const saysKey = (name: string, key: string) => new RegExp(`(?<![\\p{L}\\p{N}])${sameKey(key).replace("-", "[-_]")}(?!\\p{N})`, "iu").test(name);
/** `name` with the shared keys in front, but none it already says. */
function withKeys(keys: readonly string[], name: string): string {
  const left = keys.filter(k => !saysKey(name, k));
  const front = left.join(", ").length > KEYS_CHARS ? left[0]! : left.join(", ");
  return front && name ? `${front}: ${name}` : front || name;
}

/** `name` without the leading key it repeats from `keys`. */
export function withoutKey(name: string, keys: ReadonlySet<string>): string {
  const m = LEADING_KEY.exec(name); if (!m || !keys.has(sameKey(m[1]!))) return name;
  const rest = name.slice(m[0].length); return rest.charAt(0).toUpperCase() + rest.slice(1);
}
/** A title without the issue key and the commit kind it starts with; "" when it is nothing but a key. */
export function plainTitle(title: string): string {
  const t = cutKeys(title);
  return isBareKey(t) ? "" : t;
}

/** The words every title starts with, when they say something: two or more, or one that every title sets apart with a colon ("Exports: ..."). `alone`: only when they are a name by themselves, set apart in every title ("Brisk orchard 2 #18", "... #19") or not a verb's. */
export function sharedPhrase(titles: readonly string[], alone = false): string | null {
  if (titles.length < 2) return null;
  const split = titles.map(t => t.split(/\s+/).filter(Boolean));
  let n = 0;
  while (split.every(w => w[n] !== undefined && w[n]!.toLowerCase() === split[0]![n]!.toLowerCase())) n++;
  let words = split[0]!.slice(0, n);
  const apart = /:$/.test(words.at(-1) ?? "");
  const ends = apart || /^[|\u2013\u2014-]$/.test(words.at(-1) ?? "") || split.every(w => w[n] === undefined || /^[^\p{L}]/u.test(w[n]!));
  if (alone && !ends && VERB.test(words[0] ?? "")) return null;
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
