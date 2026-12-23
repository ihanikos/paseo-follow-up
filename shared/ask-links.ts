import { changeKey, changeLabel, changeOfUrl, refsNamed, uniqueChanges, type Change } from "./change-refs";
import { fullRefOf } from "./forge";
import { linkify } from "./links";
import type { Workspace } from "./model";
import { trackedChanges } from "./presentation";

/**
 * Invariant an-ask-shows-its-links: the links an ask goes out with beside the ones its agent gave. The PRs and issues its
 * task's evidence and note link, its `afterPrs`, and a PR or issue its words name that another task here links. A tracked
 * PR the words name needs none: every surface links it from the workspace's own PRs. Only what Follow-up already holds is
 * read, never GitHub.
 */
export type AskLink = { url?: string; path?: string; card?: string; label?: string };
export type FoundLinks = {
  links: { url: string; label?: string }[];
  /** Something the words name, or a link, is there to open. */
  any: boolean;
  /** What the words name and nothing here has a link for. */
  missing: string[];
};
export const ASK_LINKS_MAX = 10;

/** Every web address a text holds, "owner/repo#83" as its page. */
const urlsIn = (text: string | null | undefined): string[] => linkify(text ?? "").flatMap(r => r.url ? [r.url] : []);
const changesIn = (texts: readonly (string | null | undefined)[]) => uniqueChanges(texts.flatMap(t => urlsIn(t).flatMap(u => changeOfUrl(u) ?? [])));
const ended = (p: Workspace["prs"][number] | undefined) => p?.snapshot?.state === "MERGED" || p?.snapshot?.state === "CLOSED";

/**
 * The links an earlier version of an ask had that its words still call for: a PR or an issue they name (or could name),
 * and, when they say links stand below (`allPages`), every page but a PR that has ended since.
 */
export function linksStillAsked<L extends { url?: string }>(w: Pick<Workspace, "prs">, words: string, links: readonly L[], allPages: boolean): L[] {
  if (!links.length) return [];
  const known = uniqueChanges([...trackedChanges(w.prs), ...links.flatMap(l => changeOfUrl(l.url) ?? [])]);
  const named = new Set(refsNamed(words, known).flatMap(r => r.found ? [r.found] : r.among).map(changeKey));
  return links.filter(l => {
    const c = changeOfUrl(l.url);
    if (c && named.has(changeKey(c))) return true;
    return allPages && !!l.url && !(c && ended(w.prs.find(p => p.key.toLowerCase() === changeKey(c))));
  });
}

export function askLinksFor(w: Pick<Workspace, "prs" | "obligations">, ask: {
  /** The ask's own words. */ words: readonly (string | null | undefined)[];
  /** The task it is about: its evidence, note and PRs. */ task?: { evidence?: string; note?: string; afterPrs?: readonly string[] } | null;
  given?: readonly AskLink[];
  /** The words say links stand under the ask: any page the task links counts, not only a PR or an issue. */ allPages?: boolean;
}): FoundLinks {
  const words = ask.words.filter(Boolean).join("\n");
  const given = ask.given ?? [], sources = [ask.task?.evidence, ask.task?.note];
  const tracked = trackedChanges(w.prs), byKey = new Map(w.prs.map(p => [p.key.toLowerCase(), p]));
  const inWords = new Set(urlsIn(words)), own = changesIn(sources);
  const after = tracked.filter(c => ask.task?.afterPrs?.some(k => k.toLowerCase() === changeKey(c)));
  const known = uniqueChanges([...tracked, ...given.flatMap(l => changeOfUrl(l.url) ?? []), ...changesIn([words]), ...own]);
  let refs = refsNamed(words, known);
  const lost = refs.some(r => !r.among.length || r.unsure);
  // Nothing nearer has that number: what the workspace's other tasks link.
  const wide = lost ? uniqueChanges([...known, ...changesIn(w.obligations.flatMap(o => [o.evidence, o.note]))]) : known;
  if (lost) { const again = refsNamed(words, wide); refs = refs.map((r, i) => r.among.length && !(r.unsure && again[i]?.found) ? r : again[i] ?? r); }
  const named = refs.flatMap(r => r.found ?? []), namedKeys = new Set(named.map(changeKey));
  const show = uniqueChanges([
    // Said to stand below: a tracked PR too, though its number is a link in the words.
    ...named.filter(c => ask.allPages || !byKey.has(changeKey(c))),
    // A PR that ended is history in the evidence, unless the words name it.
    ...[...own, ...after].filter(c => !namedKeys.has(changeKey(c)) && !ended(byKey.get(changeKey(c)))),
    // "#83" that fits several: no guess, so each is there to open.
    ...refs.flatMap(r => r.found || r.among.length > 4 ? [] : r.among),
  ]);
  const twins = (c: Change) => show.some(o => changeKey(o) !== changeKey(c) && changeLabel(o) === changeLabel(c));
  const have = new Set(given.flatMap(l => { const c = changeOfUrl(l.url); return c ? [changeKey(c)] : []; })), haveUrls = new Set([...inWords, ...given.flatMap(l => l.url ? [l.url] : [])]);
  const links: { url: string; label?: string }[] = show.filter(c => !have.has(changeKey(c)) && !haveUrls.has(c.url)).map(c => ({ url: c.url, label: twins(c) ? fullRefOf(c.repo, c.number) : changeLabel(c) }));
  if (ask.allPages) for (const url of new Set(sources.flatMap(urlsIn))) if (!changeOfUrl(url) && !haveUrls.has(url)) links.push({ url });
  return { links: links.slice(0, Math.max(0, ASK_LINKS_MAX - given.length)), any: !!links.length || !!named.length || !!given.length || !!inWords.size, missing: [...new Set(refs.filter(r => !r.among.length).map(r => r.text.replace(/\s+/g, " ")))] };
}
