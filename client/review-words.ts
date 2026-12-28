import { keptKeys, readKept, trouble, writeKept, written } from "./kept";
import { newOneShot } from "./one-shot";
import { REVIEW_EVENTS } from "../shared/pr-review";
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
 * (`from`) until something is known or typed here. `at`: when it was last written. `maybe`: nobody can tell any more whether
 * they went out, so only the developer sends them again.
 */
export type Mine = { text?: string; told?: string[]; base?: string; blind?: boolean; way?: Way; host?: string; at?: number; back?: true; maybe?: true; from?: { key: string; raw: string } };
/** `id`: its hold, this page's own name for it. `words`: went with it. `undo`: being taken back. `why`: nobody answered it, or no. `never`: it was never sent. */
export type Way = { id: string; verdict: Verdict; words: string; at: number; undo?: true; why?: string; never?: true };
const WORDS = "review-session-words", NO_WORDS: Record<string, Mine> = {}, PRE = "pr-review:words:", readers = new Set<() => void>();
export const allMine = () => readKept(WORDS, NO_WORDS);
export const readMine = (f: () => void) => { readers.add(f); return () => { readers.delete(f); }; };
const set = (all: Record<string, Mine>) => { writeKept(WORDS, all, NO_WORDS); readers.forEach(f => f()); };
/** This load of the page. */
const page = () => { const id = readKept("review-session-page", "") || newOneShot(); writeKept("review-session-page", id, ""); return `${PRE}${id}:`; };

/** The one place that writes. `host` stays; an entry of another page is taken over once something changed here. */
export const keep = (key: string, m: Mine) => {
  const { [key]: was, ...rest } = allMine(), from = was?.from, none = m.text === undefined && !m.told && !m.way;
  if (from && !none && m.text === was!.text && m.way?.id === was!.way?.id && m.maybe === was!.maybe) { set({ ...rest, [key]: { ...m, host: was!.host, at: was!.at, from } }); return; }
  const { from: _, ...next } = { ...m, ...(was?.host ? { host: was.host } : {}), at: Date.now() };
  writeKept(page() + key, none ? null : next, null);
  // Only as it was found: what that page wrote since is its own.
  if (from && written(from.key) === from.raw) writeKept(from.key, null, null);
  set(none ? rest : { ...rest, [key]: next });
};
/** What is on disk is anybody's: only what the session can draw and ask about is taken. */
const entry = (raw: string): Mine | null => {
  try {
    const m = JSON.parse(raw) as Mine, { way } = m;
    return typeof (m.text ?? way!.words) === "string" && (!way || typeof way.id === "string" && typeof way.words === "string" && REVIEW_EVENTS.includes(way.verdict)) && (!m.told || Array.isArray(m.told)) ? m : null;
  } catch { return null; }
};
/** Takes up what other loads of this page left, the newest of each PR; an older one's turn comes once that is done with. Two are never joined. */
export const adopt = () => {
  const all = allMine(), found: Record<string, Mine> = {}, own = page();
  for (const at of keptKeys(PRE)) {
    if (at.startsWith(own)) continue;
    const raw = written(at), m = raw && entry(raw), key = at.slice(at.indexOf(":", PRE.length) + 1);
    if (raw && !m) { trouble("read"); writeKept(at, null, null); }
    if (m && !all[key] && !((found[key]?.at ?? 0) > (m.at ?? 0))) found[key] = { ...m, back: true, from: { key: at, raw: raw! } };
  }
  if (Object.keys(found).length) set({ ...found, ...all });
};
/** Before anything is done with words of another page: it may have changed or cleared them since. */
export const stillThere = (key: string) => { const { [key]: m, ...rest } = allMine(); if (m?.from && written(m.from.key) !== m.from.raw) { set(rest); adopt(); } };
/** Older than the worker surely remembers what became of a review, or the clock was set back. */
export const tooOld = ({ at = 0 }: Mine) => { const now = Date.now(); return now < at || now > at + 24 * 3600_000; };
