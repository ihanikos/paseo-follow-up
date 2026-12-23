import { LAST_SEEN_KEY, NOTES_SEEN_KEY, deviceSeenFrom, highestSeen, type ReleaseNotesView } from "../shared/changelog";
import { deviceStorage, localViewStorage, viewStatus } from "../shared/settings-nav";
import { isNewer } from "../shared/version";

/**
 * closed-notes-stay-closed: the newest version whose notes this device is done with, and which surface shows What's new.
 *
 * The mark is one for every host the app shows, so it only goes up: a host on an older version never lowers it. It has
 * a key of its own (NOTES_SEEN_KEY), because Follow-up up to 2.10.1 sets LAST_SEEN_KEY to whatever its host runs, and a
 * host still on one of those would lower a shared key on every visit. That older key is read, never written.
 *
 * Both live on the page, not in this module: every host's copy of Follow-up is its own module (client/one-shot.ts), so
 * two copies open one window, and a close holds in the other copy before its device document has caught up.
 */
type Page = { seen: string | null; owner: object | null; version: number; listeners: Set<() => void> };
const page = (): Page => ((globalThis as Record<symbol, unknown>)[Symbol.for("paseo-follow-up.whats-new")] ??= { seen: null, owner: null, version: 0, listeners: new Set() }) as Page;
const changed = () => { const p = page(); p.version++; for (const l of [...p.listeners]) l(); };

export const subscribeNotes = (l: () => void) => { const { listeners } = page(); listeners.add(l); return () => { listeners.delete(l); }; };
export const notesPageVersion = () => page().version;

/** Where view state outlives the app: the device document, or localStorage on web and desktop. */
const localStore = () => { try { return typeof (globalThis as { localStorage?: Storage }).localStorage?.getItem === "function"; } catch { return false; } };
export const persistent = () => viewStatus() === "ready" || localStore();

/** The document and the localStorage cache can each be behind the other (another copy, another window): the newest wins. */
const stored = () => highestSeen({ marks: [deviceStorage.get(NOTES_SEEN_KEY), localViewStorage.get(NOTES_SEEN_KEY), page().seen], older: [deviceStorage.get(LAST_SEEN_KEY), localViewStorage.get(LAST_SEEN_KEY)] });

/**
 * The newest version this device has seen the notes of; null when none, undefined while the device document is still
 * loading. A native app that keeps nothing falls back to the host's record: What's new then shows once per host there,
 * not on every launch.
 */
export const seenOnDevice = (view: Pick<ReleaseNotesView, "hostSeen">): string | null | undefined =>
  deviceSeenFrom({ status: viewStatus(), local: localStore(), stored, hostSeen: highestSeen({ marks: [view.hostSeen, page().seen] }) });

/** This device is done with the notes up to `version`. A lower version than the mark changes nothing. */
export function raiseSeen(version: string): void {
  const was = highestSeen({ marks: [deviceStorage.get(NOTES_SEEN_KEY), localViewStorage.get(NOTES_SEEN_KEY), page().seen] });
  if (was && !isNewer(version, was)) return;
  page().seen = version;
  deviceStorage.set(NOTES_SEEN_KEY, version);
  changed();
}

/** One What's new per page: the first surface that has notes to show holds it until it closes them or goes away. */
export const holdsNotes = (me: object) => page().owner === me;
export function claimNotes(me: object): void { if (page().owner === null) { page().owner = me; changed(); } }
export function releaseNotes(me: object): void { if (page().owner === me) { page().owner = null; changed(); } }
