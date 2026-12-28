import { useSyncExternalStore } from "react";
import type { ImageUpload } from "../shared/images";
import { answerLanded, type AnswerHow } from "../shared/optimistic-answers";
import { isMoot } from "../shared/errors";
import { questionDraftKey, seedDraft } from "../shared/question-draft";
import { getDraft, setDraft } from "./question-draft";
import { dropUnsent, keepUnsent } from "./unsent-images";

/**
 * Answers the developer sent that the client's copy doesn't show yet (answering-is-optimistic, invariant 138). Every
 * surface reads its workspaces through this store's overlay (shared/optimistic-answers.ts, applied by the live store and
 * useWorkspace), so an entry in flight reads as answered everywhere the moment Send, Done, a lettered tap, Copy or Put
 * in chat is pressed. A reply confirms it (kept overlaid until the client's copy shows it, so nothing flickers back); a
 * failure keeps the pick, the words and the reason, so the question is open again with "Not sent · Retry"; the
 * server's copy settles it (recorded, or answered or withdrawn elsewhere: `settlePendingAnswers`).
 *
 * Web and desktop keep entries in localStorage, so a reload in the middle of a send loses nothing. Phones (React
 * Native, no localStorage) keep them in memory for the session.
 */
/**
 * `images`: how many pasted images went with it. The images themselves are kept in memory (client/unsent-images.ts,
 * too large for localStorage) under `answerImagesKey`; after a reload only the count is left, and the reason says so.
 */
export type PendingAnswer = { choice: string; words?: string; at: number; error?: string; images?: number; action?: AnswerHow;
  /** The server replied: it has the answer. Kept (still overlaid) only until the client's copy shows it, so nothing flickers back. */
  confirmed?: boolean };
/** How long a confirmed answer is overlaid at most: the worker pushes its copy within moments; this only bounds a missed push. */
export const CONFIRMED_KEEP_MS = 30_000;

/**
 * A reload in the middle of a send (answering-is-optimistic): the answer stays in flight, hidden like any other, until
 * the server's copy shows it recorded (`settlePendingAnswers`) or this long has passed, then it comes back as not sent.
 * The worker records an answer before it replies (invariant 36), so a send that reached it shows within a list read.
 */
export const RELOAD_GRACE_MS = 20_000;
export const RELOADED = "Follow-up was reloaded before Paseo confirmed it";

/**
 * One localStorage key per answer (`shared-browser-storage-is-written-per-entry`). With two hosts on one page Paseo
 * evaluates this module once per host, each copy with its own `entries`, over one localStorage: a copy writes and removes
 * only the entries it changed, never its whole map, so neither drops the other host's answers in flight.
 */
const PREFIX = "follow-up:pending-answer:";
/** Where 2.7.2 and earlier kept every answer as one map; read once, moved to per-answer keys. */
const LEGACY_KEY = "follow-up:pending-answers";
const DAY_MS = 24 * 3_600_000;
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem?(k: string): void; key?(i: number): string | null; length?: number };
const storage = (): Store | null => { try { const s = (globalThis as { localStorage?: Store }).localStorage; return typeof s?.getItem === "function" ? s : null; } catch { return null; } };

/** Every answer kept on this device, whichever host's copy wrote it. */
function readKept(s: Store): Record<string, PendingAnswer> {
  const kept: Record<string, PendingAnswer> = {};
  const legacy = s.getItem(LEGACY_KEY);
  let moved: Record<string, PendingAnswer> = {};
  if (legacy) {
    // The old map goes only once every answer in it is in its own key: a failed write keeps it for the next load.
    let copied = true;
    try { moved = JSON.parse(legacy) as Record<string, PendingAnswer>; } catch { moved = {}; }
    for (const [k, p] of Object.entries(moved)) { try { s.setItem(PREFIX + k, JSON.stringify(p)); } catch { copied = false; } }
    if (copied) s.removeItem?.(LEGACY_KEY);
  }
  for (let i = 0; i < (s.length ?? 0); i++) {
    const k = s.key?.(i); if (!k?.startsWith(PREFIX)) continue;
    try { kept[k.slice(PREFIX.length)] = JSON.parse(s.getItem(k) ?? "") as PendingAnswer; } catch { kept[k.slice(PREFIX.length)] = null as unknown as PendingAnswer; }
  }
  // An answer the old map held but no key does (its write failed) is still restored from the map.
  for (const [k, p] of Object.entries(moved)) if (!(k in kept)) kept[k] = p;
  return kept;
}

/** Removes the kept records `restore` dropped (expired, confirmed or unreadable), and only those. */
function dropRejected(s: Store, kept: Record<string, PendingAnswer>, restored: Record<string, PendingAnswer>) {
  for (const k of Object.keys(kept)) if (!(k in restored)) { try { s.removeItem?.(PREFIX + k); } catch { /* stays until the next load */ } }
}

let entries: Record<string, PendingAnswer> = (() => {
  try {
    const s = storage(); if (!s) return {};
    // A reload mid-send: an entry without a reply stays in flight for RELOAD_GRACE_MS (expireReloaded), then not sent.
    const kept = readKept(s); const restored = restore(kept, Date.now());
    dropRejected(s, kept, restored);
    return restored;
  } catch { return {}; }
})();

/**
 * Entries read back after a reload. One still in flight stays in flight (hidden) while it is younger than
 * RELOAD_GRACE_MS; an older one, or one that failed, is not sent. Images they carried are gone (never silently).
 */
export function restore(parsed: Record<string, PendingAnswer>, now: number): Record<string, PendingAnswer> {
  return Object.fromEntries(Object.entries(parsed).filter(([, p]) => p && typeof p.choice === "string" && now - p.at < DAY_MS)
    // A confirmed answer is the server's: nothing to keep across a reload.
    .filter(([, p]) => !p.confirmed)
    .map(([k, p]) => {
      if (!p.error && now - p.at < RELOAD_GRACE_MS) return [k, p];
      return [k, unsentAfterReload(p, p.error ?? RELOADED)];
    }));
}
function unsentAfterReload(p: PendingAnswer, why: string): PendingAnswer {
  if (!p.images) return { ...p, error: why };
  const { images: n, ...rest } = p;
  return { ...rest, error: `${why.replace(/\.$/, "")}. ${n === 1 ? "Its image wasn't" : `Its ${n} images weren't`} kept; paste ${n === 1 ? "it" : "them"} again.` };
}
const listeners = new Set<() => void>();
const key = (workspaceId: string, questionId: string) => `${workspaceId}/${questionId}`;
/** Writes only the entries that changed from `entries` to `next` (added, replaced or removed). */
function commit(next: Record<string, PendingAnswer>) {
  const before = entries; entries = next;
  try {
    const s = storage();
    if (s) for (const k of new Set([...Object.keys(before), ...Object.keys(next)])) {
      if (before[k] === next[k]) continue;
      if (next[k]) s.setItem(PREFIX + k, JSON.stringify(next[k])); else s.removeItem?.(PREFIX + k);
    }
  } catch { /* Memory still holds it. */ }
  for (const l of listeners) l();
}
/** Whether the device still keeps this answer: another host's copy may have settled it since this copy read it. */
function stillKept(k: string): boolean {
  try { const s = storage(); return !s || s.getItem(PREFIX + k) != null; } catch { return true; }
}

export const pendingAnswer = (workspaceId: string, questionId: string): PendingAnswer | undefined => entries[key(workspaceId, questionId)];
/** Where the unsent answer's images are kept (client/unsent-images.ts), and where QuestionBody's model reads them back. */
export const answerImagesKey = (workspaceId: string, questionId: string) => `answer:${key(workspaceId, questionId)}`;
export function setPendingAnswer(workspaceId: string, questionId: string, answer: { choice: string; words?: string; images?: readonly ImageUpload[]; action?: AnswerHow }) {
  keepUnsent(answerImagesKey(workspaceId, questionId), answer.images);
  commit({ ...entries, [key(workspaceId, questionId)]: { choice: answer.choice, words: answer.words, at: Date.now(), ...(answer.images?.length ? { images: answer.images.length } : {}), ...(answer.action && answer.action !== "send" ? { action: answer.action } : {}) } });
}
/**
 * The server replied with the answer recorded. The entry stays overlaid until the client's copy shows it
 * (settlePendingAnswers), so the question never flickers back open between the reply and the next push; its images
 * are dropped now (the server has them). Bounded by CONFIRMED_KEEP_MS in case no copy arrives.
 */
export function confirmPendingAnswer(workspaceId: string, questionId: string) {
  dropUnsent(answerImagesKey(workspaceId, questionId));
  const k = key(workspaceId, questionId); const p = entries[k]; if (!p || p.error) return;
  const next = { ...p, confirmed: true };
  commit({ ...entries, [k]: next });
  const t = setTimeout(() => { if (entries[k] === next) { const { [k]: _, ...rest } = entries; commit(rest); } }, CONFIRMED_KEEP_MS) as { unref?: () => void }; t.unref?.();
}
/** The toast's Retry: the same answer goes again, so it is in flight (hidden) again until the server replies. */
export function retryPendingAnswer(workspaceId: string, questionId: string) {
  const k = key(workspaceId, questionId); const p = entries[k]; if (!p?.error) return;
  const { error: _, ...rest } = p; commit({ ...entries, [k]: { ...rest, at: Date.now() } });
}
/** The server's copy has these answers (or answered or closed the question elsewhere): nothing is left to keep. */
export function settlePendingAnswers(keys: readonly string[]) {
  const gone = keys.filter(k => k in entries); if (!gone.length) return;
  for (const k of gone) dropUnsent(`answer:${k}`);
  commit(Object.fromEntries(Object.entries(entries).filter(([k]) => !gone.includes(k))));
}
/** The entries a reload left in flight that never showed up in the server's copy come back as not sent. */
export function expireReloaded(now = Date.now()) {
  const late = Object.entries(entries).filter(([, p]) => !p.error && !p.confirmed && !inFlightHere.has(p) && now - p.at >= RELOAD_GRACE_MS);
  if (!late.length) return;
  // A reload reads every host's answers; one another host's copy settled meanwhile leaves, never comes back as not sent.
  const gone = new Set(late.filter(([k]) => !stillKept(k)).map(([k]) => k));
  const next = Object.fromEntries(Object.entries(entries).filter(([k]) => !gone.has(k)));
  for (const [k, p] of late) if (!gone.has(k)) next[k] = unsentAfterReload(p, RELOADED);
  commit(next);
}
/** Entries this page sent (their RPC is still running here); only the ones a reload carried over can expire. */
const inFlightHere = new WeakSet<PendingAnswer>();
export function markSentHere(workspaceId: string, questionId: string) { const p = entries[key(workspaceId, questionId)]; if (p) inFlightHere.add(p); }
export function clearPendingAnswer(workspaceId: string, questionId: string) {
  dropUnsent(answerImagesKey(workspaceId, questionId));
  const k = key(workspaceId, questionId); if (!(k in entries)) return;
  const { [k]: _, ...rest } = entries; commit(rest);
}
export function failPendingAnswer(workspaceId: string, questionId: string, error: string) {
  // One the server already confirmed stays (a later answer in the same batch failing doesn't undo this one).
  const k = key(workspaceId, questionId); const p = entries[k]; if (!p || p.confirmed) return;
  commit({ ...entries, [k]: { ...p, error } });
}

/** An answer that wasn't sent becomes the question's draft, as its card shows it, before a pick from outside the card changes that. */
export function draftUnsent(workspaceId: string, questionId: string) {
  const p = entries[key(workspaceId, questionId)], draft = questionDraftKey(workspaceId, questionId);
  if (p?.error && !getDraft(draft)) setDraft(draft, seedDraft(p));
}

/** The question's unsent answer, if any; re-renders when it changes. */
export function usePendingAnswer(workspaceId: string, questionId: string): PendingAnswer | undefined {
  return useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l); }; }, () => entries[key(workspaceId, questionId)], () => undefined);
}
export function usePendingAnswers(): Record<string, PendingAnswer> {
  return useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l); }; }, () => entries, () => entries);
}
export const pendingKey = key;
/** Every entry, for the overlay (shared/optimistic-answers.ts withPendingAnswers). */
export const pendingAnswers = () => entries;
export function subscribePendingAnswers(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
// A page loaded with answers a reload left in flight checks them once their grace is over.
if (Object.values(entries).some(p => !p.error)) { const t = setTimeout(() => expireReloaded(), RELOAD_GRACE_MS + 50) as { unref?: () => void }; t.unref?.(); }

/**
 * a-failed-send-reconciles-with-the-server: every answer path sends through this. A send that throws is never "not
 * sent" on its own say: a reply lost or timed out on a flaky connection can follow an answer the worker recorded
 * (it records before it replies, invariant 36). So the server's copy is read first (a few tries while the connection
 * comes back) and decides: this answer recorded is a success; answered otherwise or withdrawn is the moot refusal the
 * caller already reconciles; only no answer there (or no read at all) lets the failure stand. Retry goes through here
 * too, so a Retry of an answer that landed reads as sent, and the worker refuses a second record (`developerAnswer`).
 */
export type ServerQuestion = { id: string; answer?: { choice: string; words?: string | null } | null; closed?: unknown };
/** The server's copy of a workspace's questions (follow.get through readWorkspace), null when it has none. */
export type AnswerRead = (workspaceId: string) => Promise<{ questions?: readonly ServerQuestion[] } | null>;
/** Reads of the server's copy after a failed send: again only when a read itself fails (the connection still down). */
export const LANDED_READ_DELAYS_MS = [0, 1_500, 3_000];
export async function sendAnswerChecked<T>(send: () => Promise<T>, read: AnswerRead, sent: { workspaceId: string; questionId: string; choice: string; words?: string },
  landed: (question: ServerQuestion) => T, delays: readonly number[] = LANDED_READ_DELAYS_MS): Promise<T> {
  try { return await send(); }
  catch (error) {
    for (const wait of delays) {
      if (wait) await new Promise(r => { const t = setTimeout(r, wait) as { unref?: () => void }; t.unref?.(); });
      let copy: { questions?: readonly ServerQuestion[] } | null;
      try { copy = await read(sent.workspaceId); } catch { continue; }
      const q = copy?.questions?.find(x => x.id === sent.questionId) ?? null;
      const verdict = answerLanded(q, sent);
      if (verdict === "landed") return landed(q!);
      if (verdict === "moot") throw isMoot(error) ? error : new Error(q?.closed ? `${sent.questionId} was withdrawn.` : `${sent.questionId} is already answered.`);
      // A read that answered is the server's word: no answer there, so the failure stands.
      break;
    }
    throw error;
  }
}
