import { z } from "zod";
import { lazySchema } from "../shared/lazy-schema";
import { prInboxViewSchema, type PrInboxView } from "../shared/pr-inbox";
import { recallLastKnown, registerLastKnown } from "./last-known";

/**
 * a-click-draws-in-its-frame (invariant 1143, F6 of the 2026-12-21 click-timing audit): Home → Pull requests drew its
 * rows only after the page's read (203 ms at 0 ms RTT, 452 ms at 300 ms), since the client kept no copy of the list.
 * The page's last read is kept through the last-known seam (client/last-known.ts, invariants 213 and 873: kept when the
 * client stops or hides, per host with several) and drawn as the page's first frame while its read runs.
 *
 * Only what the first frame draws (invariant 885): the rows, the developer's logins, read marks, sections, whom Add
 * reviewers names and when it was read (the "Updated … ago" line says how old it is). Never the actions' state: a kept
 * copy never acts (invariant 489). While it is on screen (`isKeptPrs`) a press is held, drawn as pending, and runs once
 * when the server's read lands, if its PR is as it was pressed (`offerOf`); a section edit is drawn and saved then. A PR
 * opened from it opens at once, and its read mark goes out when that read lands.
 */
const NAME = "prs";
const keptSchema = lazySchema(() => z.object({ hosts: z.string().nullable(), view: prInboxViewSchema }));
type Kept = { hosts: string | null; view: PrInboxView };

/**
 * The copy as kept: what the rows and the header draw. Never what the actions read (outcomes, the worker's boot) nor a
 * past read's error or limit line: the header then says only how old the copy is ("Updated … ago", from its `at`).
 */
export function keptPrsView(v: PrInboxView): PrInboxView {
  const { outcomes: _o, boot: _b, turn: _t, reading: _r, error: _e, waitUntil: _w, ...drawn } = v;
  return { ...drawn, error: null, waitUntil: null, outcomes: {} };
}

const shown = new WeakSet<object>();
/** The page is drawing the kept copy, not the server's: no action runs from it. */
export const isKeptPrs = (v: unknown): boolean => !!v && shown.has(v as object);

let latest: Kept | null = null;
let recalled: Kept | null | undefined;
const listeners = new Set<() => void>();
const recall = (): Kept | null => recalled !== undefined ? recalled : (recalled = recallLastKnown(NAME, keptSchema, v => { recalled = v; for (const l of listeners) l(); }, () => { recalled = null; for (const l of listeners) l(); }).value);
let registered = false;
const register = () => { if (!registered) { registered = true; registerLastKnown(NAME, () => latest ?? recall()); } };

/** The server's read landed: this is what the next client draws first. `hosts`: the fleet's (prsPageKey), null with one host. */
export function notePrsRead(hosts: string | null, v: PrInboxView): void {
  // No read, no claim: a worker still starting (`at` null), or an empty list beside an error or a limit, was never read.
  // Kept, the next visit would say no PR needs the developer; and it would replace the last good copy.
  if (v.at === null || (!v.prs.length && (v.error || v.waitUntil))) return;
  latest = { hosts, view: keptPrsView(v) }; register();
}

/** The kept copy for this page (same hosts), marked as kept; null when none fits. One object per recall, so memos hold. */
export function keptPrs(hosts: string | null): PrInboxView | null {
  register();
  // This session's own last read first (the page's cache dropped it), else the one kept from the last session.
  const k = latest ?? recall();
  if (!k || k.hosts !== hosts) return null;
  // Several hosts, kept before each row named its own (invariant 938): its workspaces would open on the wrong one.
  if (hosts !== null && k.view.prs.some(p => !p.host)) return null;
  shown.add(k.view);
  return k.view;
}
/** A kept copy that arrives after the page mounted (the phone's records, a second host learning its id). */
export function onKeptPrs(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** Tests: forget the session's read and what was recalled (the seam's records stay). */
export function resetKeptPrs(): void { latest = null; recalled = undefined; registered = false; listeners.clear(); }
