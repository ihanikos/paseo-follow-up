import { loadImages, setImages } from "./reply-draft";
import { useCallback, useSyncExternalStore } from "react";
import { MEMORY_DRAFT, replyDraftMax } from "../shared/item-reply";
import { DRAFTS_KEPT, draftExpired, emptyDraft, patchDraft, readDraft, type QuestionDraft } from "../shared/question-draft";
import { pageStorage } from "../shared/page-storage";

/**
 * The one store of answers in progress (`an-answer-in-progress-is-never-lost`, AGENTS.md invariant 205), keyed by
 * question (`questionDraftKey`) or, for a brief's decision with no tracked question, by decision (`decisionDraftKey`).
 * Every surface that answers a question reads and writes it here, never in its own component state, so the chat's card
 * and the workspace view show one draft, and a surface that unmounts and comes back (the chat item remounting, the view
 * rebuilt, the panel closed and opened) finds it as it was. Memory first, then this device's localStorage, so a reload
 * keeps it too. A Send clears it (the pending answer holds the payload from then on: client/pending-answers.ts).
 * Pasted images ride the same key through the image field's own draft (client/reply-draft.ts, IndexedDB on the web).
 * Where there is no localStorage (Paseo's phone app) the draft lives in memory for the app session; no read or write
 * here ever throws. A surface that shows a question no longer open (answered, withdrawn, removed) drops its draft
 * (`clearDraft`), and anything untouched for `DRAFT_MAX_AGE_MS` is dropped when read, so storage never grows.
 *
 * 2026-12-02, the developer: "when I'm writing an answer, or choosing one, and the question disappears from chat for
 * some reason and then comes back, or from the view, it doesn't save the answer". The panel's form kept its pick and
 * words in memory but reset them to the server's copy on every mount, its note field was plain component state, and
 * the chat's card kept its own stores keyed by the brief, so the two never showed the same draft.
 */
const mem = new Map<string, QuestionDraft | null>();
const listeners = new Set<() => void>();
/**
 * Every write bumps its key's revision, and forgetting the memory copy bumps the epoch: what a multi-draft reader's
 * snapshot compares (useDrafts). Never the drafts' times: two writes in one millisecond, or a clock that stands still
 * or steps back (invariant 309), leave `at` unchanged, and the card kept its old render (a note that never opened).
 */
const revs = new Map<string, number>();
let epoch = 0;
const PREFIX = "follow-up:answer-draft:";

let prunedOnce = false;

/** Memory's copy when there is one, so an unchanged draft is the same object (a stable useSyncExternalStore snapshot). */
function load(key: string): QuestionDraft | undefined {
  if (mem.has(key)) return mem.get(key) ?? undefined;
  // Once per session, on the first read from the device: expired drafts and those past the cap go.
  if (!prunedOnce) { prunedOnce = true; const s = pageStorage(); if (s) try { prune(s); } catch { /* memory only */ } }
  let d: QuestionDraft | undefined;
  try { const raw = pageStorage()?.getItem(PREFIX + key); d = raw ? readDraft(JSON.parse(raw), replyDraftMax(key)) : undefined; } catch { d = undefined; }
  if (d && draftExpired(d, Date.now())) { try { pageStorage()?.removeItem(PREFIX + key); } catch { /* memory only */ } d = undefined; }
  mem.set(key, d ?? null);
  return d;
}

function save(key: string, d: QuestionDraft | undefined): void {
  // A key first written adds a draft to the device, so that is when the cap is checked; an update (a keystroke) never scans.
  const added = !mem.get(key) && !!d;
  mem.delete(key); mem.set(key, d ?? null);
  revs.set(key, (revs.get(key) ?? 0) + 1);
  // The oldest drafts go first, in memory and on the device. A dropped memory copy is a change for its readers: the next
  // read goes to the device, which may have pruned it.
  while (mem.size > DRAFTS_KEPT * 2) {
    const old = mem.keys().next().value!;
    mem.delete(old);
    revs.set(old, (revs.get(old) ?? 0) + 1);
  }
  // A secret row's Reply is never written to the device (a-reply-never-carries-a-secret).
  const s = key.startsWith(MEMORY_DRAFT) ? null : pageStorage(); if (!s) return;
  try {
    if (!d) { s.removeItem(PREFIX + key); return; }
    s.setItem(PREFIX + key, JSON.stringify(d));
    if (added) prune(s);
  } catch { /* memory only */ }
}

function prune(s: Storage): void {
  const kept: { k: string; at: number }[] = [];
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i); if (!k?.startsWith(PREFIX)) continue;
    try { kept.push({ k, at: readDraft(JSON.parse(s.getItem(k) ?? ""))?.at ?? 0 }); } catch { kept.push({ k, at: 0 }); }
  }
  kept.sort((a, b) => a.at - b.at);
  const now = Date.now();
  // Expired and malformed drafts go, then the oldest past the cap.
  const drop = kept.filter((x, i) => draftExpired(x, now) || i < kept.length - DRAFTS_KEPT);
  for (const { k } of drop) s.removeItem(k);
}

function emit(): void { for (const l of listeners) l(); }

export function subscribeDrafts(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }

export function getDraft(key: string): QuestionDraft | undefined { return load(key); }

/** Changes a draft; one that ends up holding nothing is forgotten. */
export function setDraft(key: string, patch: Partial<Omit<QuestionDraft, "at">>, at = Date.now()): void {
  const prev = load(key);
  const next = patchDraft(prev, patch, at, replyDraftMax(key));
  if (prev && prev.choice === next.choice && prev.words === next.words && prev.noteOpen === next.noteOpen && prev.on === next.on && prev.passed === next.passed) return;
  save(key, emptyDraft(next) ? undefined : next);
  emit();
}

/**
 * Sent (or answered elsewhere): the draft goes. `before` (this device's clock): only a draft last changed by then, so a
 * send never takes what another copy of the card typed while it was in flight. `words`: only while it still holds the
 * words sent, which also tells apart a change in the press's own millisecond. `upTo` (a brief's own time, the daemon's
 * clock): only a draft written on that brief or an older one (`on`), so a card settled earlier never takes a draft written
 * on a newer card for the same ask (a-re-sent-ask-keeps-its-draft).
 */
export function clearDraft(key: string, { before, words, upTo }: { before?: number; words?: string; upTo?: number } = {}): void {
  const d = load(key);
  if (!d || before !== undefined && d.at > before || words !== undefined && d.words !== words || upTo !== undefined && d.on !== undefined && d.on > upTo) return;
  save(key, undefined);
  emit();
}

/**
 * An item has a new name: its draft goes along with its images. Not while the new name's field is open, and once that one
 * holds words or images of its own the old draft stays under its old name for good, so sending those never brings it back.
 * `sure`: whether the draft, last changed at `at`, is known to be this item's and not answered since.
 */
export async function moveDraft(from: string, to: string, sure: (at: number) => boolean = () => true): Promise<void> {
  const waits = () => { const d = load(from); return !!d && !d.passed && sure(d.at); };
  if (!waits()) return;
  const [images, there] = await Promise.all([loadImages(from), loadImages(to)]); // the rows can change meanwhile
  if (!waits()) return;
  const now = load(to);
  if (now?.words.trim() || there.length) setDraft(from, { passed: true }, load(from)!.at);
  if (now || there.length) return;
  const { at, ...draft } = load(from)!;
  if (images.length) { setImages(to, images); setImages(from, []); }
  setDraft(to, draft, at); clearDraft(from);
}

/** Tests: forget the memory copy (as a reload does), and with `device` the device's copy too. */
export function forgetDrafts({ device = false } = {}): void {
  mem.clear(); prunedOnce = false; epoch++;
  const s = pageStorage();
  if (device && s) try { for (let i = s.length - 1; i >= 0; i--) { const k = s.key(i); if (k?.startsWith(PREFIX)) s.removeItem(k); } } catch { /* nothing kept */ }
  emit();
}

/**
 * A draft and its setter. The snapshot is this key's draft alone, so typing in one question re-renders that question's
 * surfaces and no other (Home's pane with many asks, the view, the pill).
 */
export function useDraft(key: string): [QuestionDraft | undefined, (patch: Partial<Omit<QuestionDraft, "at">>) => void] {
  const get = useCallback(() => load(key), [key]);
  const draft = useSyncExternalStore(subscribeDrafts, get, get);
  const set = useCallback((patch: Partial<Omit<QuestionDraft, "at">>) => setDraft(key, patch), [key]);
  return [draft, set];
}

/**
 * A card that reads several drafts (a brief with several decisions) re-renders when one of those changes, and no other;
 * it reads them with getDraft. The snapshot is the drafts' revisions (and the epoch), a string, so it compares by value.
 */
export function useDrafts(keys: readonly string[]): void {
  const sig = keys.join("\n");
  const get = useCallback(() => `${epoch}:${sig.split("\n").map(k => revs.get(k) ?? 0).join(",")}`, [sig]);
  useSyncExternalStore(subscribeDrafts, get, get);
}
