import { keptKeys, readKept, trouble, writeKept, written } from "./kept";
import { newOneShot } from "./one-shot";
import { parsePrKey } from "../shared/forge";
import { REVIEW_EVENTS, SUMMARY_MAX } from "../shared/pr-review";
import type { Verdict } from "../shared/review-session";

/**
 * What this page knows of a PR's words that the worker may not, the one place that holds it: a view only reads it, so one
 * drawn again finds it all, and an old one has no copy to put back. `text`: typed, and not known to be with the worker.
 * `told`: what the worker may have instead: what it had, then every text sent since it last confirmed one. `base`: what it had
 * when the typing began. `blind`: typed before the worker's own words were read, so they are put before it, never replaced by
 * it. `way`: a verdict given here is on its way, from before it is sent until the worker said what became of it (`over`): no
 * view saves that PR's words, all ask. `host`: the computer all of this goes to, whoever owns the PR by a later read of the
 * list: another one's answer proves nothing.
 *
 * It is on disk as well (`words-survive-closing`, invariant 1465.7), an entry for each PR and page load. A page writes and
 * clears only its own; one another page left is taken up where this one has nothing of that PR (`back`), and stays as it is
 * (`from`: it, and those it came from itself) until something is known or typed here. `at`: when it was last written. `maybe`: nobody can tell any more whether
 * they went out, so only the developer sends them again.
 */
export type Mine = { text?: string; told?: string[]; base?: string; blind?: boolean; way?: Way; host?: string; at?: number; back?: true; maybe?: true; from?: From[]; /** Other pages' copies of what these words went on from, still on disk because these couldn't be written: they go once these are. */ over?: From[] };
/** An entry of another page, as it was written last. `words`: it is the Summary typed on the PR's own page, and says these. */
export type From = { key: string; at?: number | undefined; words?: string };
/** `id`: its hold, this page's own name for it. `words`: went with it. `undo`: being taken back. `why`: nobody answered it, or no. `never`: it was never sent. */
export type Way = { id: string; verdict: Verdict; words: string; at: number; undo?: true; why?: string; never?: true };
const WORDS = "review-session-words", NO_WORDS: Record<string, Mine> = {}, PRE = "pr-review:words:", readers = new Set<() => void>();
export const allMine = () => readKept(WORDS, NO_WORDS);
export const readMine = (f: () => void) => { readers.add(f); return () => { readers.delete(f); }; };
const set = (all: Record<string, Mine>) => { writeKept(WORDS, all, NO_WORDS); readers.forEach(f => f()); };
/** Words of this page's own. A verdict without any that maybe went out (`unsure`) kept what the worker had by then: what it has now is shown, and never covered. */
export const typedHere = (m?: Mine) => m?.maybe && m.text === m.base ? undefined : m?.text;
/** The entry to go on from, with a verdict or by typing: what it only kept of the worker's is left out, or it would come back as typed here. */
export const goOn = (m?: Mine): Mine => m?.maybe && typedHere(m) === undefined ? { ...m, text: undefined, base: undefined, maybe: undefined } : m ?? {};
/** Every text the worker may have by now, once each: what it had first, and the last ones that were sent. One that is too long it never took, and it refuses all that is sent with it. */
export const alsoTold = (had: string[], text: string) => { const all = [...new Set([...had, text])].filter(x => x.length <= SUMMARY_MAX); return [...all.slice(0, 1), ...all.slice(1).slice(-19)]; };
/** This load of the page. */
const page = () => { const id = readKept("review-session-page", "") || newOneShot(); writeKept("review-session-page", id, ""); return `${PRE}${id}:`; };

/** What is on disk is anybody's: only what the session can draw and ask about is taken. */
const entry = (key: string): Mine | null => {
  try {
    const m = JSON.parse(written(key)!) as Mine, { way } = m;
    return typeof (m.text ?? way!.words) === "string" && (!way || typeof way.id === "string" && typeof way.words === "string" && REVIEW_EVENTS.includes(way.verdict)) && (!m.told || Array.isArray(m.told)) && (!m.from || Array.isArray(m.from)) ? m : null;
  } catch { return null; }
};
/** Still as it was found: what its page wrote since, or cleared, is that page's own. */
const same = (f: From) => { if (f.words !== undefined) return readKept<From | null>(f.key, null)?.words === f.words; const m = entry(f.key); return !!m && m.at === f.at; };

/** The one place that writes. `host` stays; an entry of another page is taken over once something changed here. `took`: so is this Summary. */
export const keep = (key: string, m: Mine, took?: From) => {
  const { [key]: was, ...rest } = allMine(), from = was?.from, over = [...from ?? was?.over ?? [], ...took ? [took] : []], none = m.text === undefined && !m.told && !m.way;
  if (from && !took && !none && m.text === was!.text && m.way?.id === was!.way?.id && m.way?.undo === was!.way?.undo && m.maybe === was!.maybe) {
    const next = { ...m, host: was!.host, at: was!.at, from };
    // That a save was tried is known here only, so it is written here; the words are still that page's, which may send them.
    if (`${m.told}` !== `${was!.told}`) writeKept(page() + key, { ...next, at: next.at = Date.now() }, null);
    set({ ...rest, [key]: next }); return;
  }
  const { from: _, over: __, ...next } = { ...m, ...(was?.host ? { host: was.host } : {}), at: Date.now() };
  if (was && !from && !took && !none && JSON.stringify({ ...was, at: 0 }) === JSON.stringify({ ...next, at: 0 })) return;
  // Without words of its own there is nothing to find again.
  const own = page() + key, put = next.text === undefined && !next.way ? null : next; writeKept(own, put, null);
  // The other page's copy goes once these are really on disk: with a full storage it is all there is.
  const safe = !over.length || !put || written(own) === JSON.stringify(put);
  if (safe) over.filter(same).forEach(f => writeKept(f.key, null, null));
  set(none ? rest : { ...rest, [key]: safe ? next : { ...next, over } });
};
/** Takes up what other loads of this page left, the newest of each PR; an older one's turn comes once that is done with. Two are never joined. */
export const adopt = () => {
  const all = allMine(), found: Record<string, Mine> = {}, own = page(), left: [string, string, Mine][] = [], first = new Set<string>();
  for (const at of keptKeys(PRE)) {
    if (at.startsWith(own)) continue;
    const key = at.slice(at.indexOf(":", PRE.length) + 1), m = parsePrKey(key) && entry(at);
    if (!m) { trouble("read"); writeKept(at, null, null); } else if (m.from && !m.from.every(same)) writeKept(at, null, null); else { left.push([at, key, m]); m.from?.forEach(f => first.add(f.key)); }
  }
  for (const [at, key, m] of left) if (!first.has(at) && !all[key] && !((found[key]?.at ?? 0) > (m.at ?? 0))) found[key] = { ...m, back: true, from: [{ key: at, at: m.at }, ...m.from ?? []] };
  if (Object.keys(found).length) set({ ...found, ...all });
};
/** Before anything is done with words of another page: it may have changed, sent or cleared them since. */
export const stillThere = (key: string) => { const { [key]: m, ...rest } = allMine(); if (m?.from && !m.from.every(same)) { writeKept(page() + key, null, null); set(rest); adopt(); } };
/** Older than the worker surely remembers what became of a review, or the clock was set back. */
export const tooOld = ({ at = 0 }: Mine) => { const now = Date.now(); return now < at || now > at + 24 * 3600_000; };
