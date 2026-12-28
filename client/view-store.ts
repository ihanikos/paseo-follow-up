import { useEffect, useRef, useSyncExternalStore } from "react";
import * as plugin from "@getpaseo/plugin";
import * as sdk from "@getpaseo/plugin/client";
import { z } from "zod";
import { useKeptDevice } from "./last-known-device";
import { useWordsDevice } from "./kept-device";
import { isViewKey, localViewStorage, setDeviceBackend, setViewStatus, subscribeView, viewChanged, viewSnapshot, type KeyValue } from "../shared/settings-nav";
import { lazySchema } from "../shared/lazy-schema";

/**
 * The device settings document `follow-up-view` (Paseo 0.16, `scope: "device"`): view state only, keyed by the same
 * names the localStorage cache uses (`view-state-is-per-device-settings-are-per-host`). The 0.16 app stores a device
 * document with AsyncStorage: localStorage on web and desktop (no change there), native storage on the phone, where it
 * survives reopening the app. On 0.15, `defineSettings({ scope: "device" })` throws and nothing here runs: view state
 * stays in localStorage or memory, as before.
 */
export const VIEW_SCHEMA = lazySchema(() => z.object({ migrated: z.boolean().default(false), entries: z.record(z.string(), z.string()).default({}) }));
export type ViewValues = z.output<typeof VIEW_SCHEMA>;

type Define = (definition: { id: string; scope: "device"; version: number; schema: typeof VIEW_SCHEMA }) => unknown;
/** The definition, or null where the host can't keep device settings (0.15 SDK throws, or no defineSettings). */
export function viewDefinition(define: unknown = (plugin as { defineSettings?: unknown }).defineSettings): unknown | null {
  if (typeof define !== "function") return null;
  try { return (define as Define)({ id: "follow-up-view", scope: "device", version: 1, schema: VIEW_SCHEMA }); } catch { return null; }
}

/**
 * The first values a device saves: its document if it already migrated, else the document's entries over every view
 * key in the localStorage cache, marked migrated. Seeding runs once per device and never overwrites a saved document.
 */
export function seedValues(values: ViewValues, cache: { keys(): string[]; get(key: string): string | null }): { values: ViewValues; changed: boolean } {
  if (values.migrated) return { values, changed: false };
  const entries: Record<string, string> = {};
  for (const key of cache.keys()) if (isViewKey(key)) { const v = cache.get(key); if (v != null) entries[key] = v; }
  return { values: { migrated: true, entries: { ...entries, ...values.entries } }, changed: true };
}

type State = { status: string; values?: ViewValues; revision?: string; save?(values: ViewValues, revision: string): Promise<boolean>; reload?(): Promise<void> };

/** A KeyValue over the loaded document: reads its entries, writes save the whole document (coalesced). */
export function documentBackend(initial: ViewValues, persist: (values: ViewValues) => void): KeyValue & { replace(values: ViewValues): void } {
  let values = initial;
  return {
    get: key => values.entries[key] ?? null,
    set(key, value) { if (values.entries[key] === value) return; values = { ...values, entries: { ...values.entries, [key]: value } }; persist(values); },
    replace(next) { values = next; },
  };
}

/**
 * The device document as one host's copy of Follow-up sees it (`shared-browser-storage-is-written-per-entry`). The
 * document is per plugin, not per host: with two hosts on one page each host's copy of this module keeps it in sync,
 * so a write saves only the keys it changed, on top of the latest saved document (a refused save reloads and tries
 * again), and reads take the latest document with this copy's unsaved writes over it. A copy never saves the whole
 * document it once read, which would drop what the other host's copy wrote since.
 */
export function documentSync(current: () => State) {
  /** Writes not yet seen in the document: the value, and the revision it was saved on once the save went through. */
  const unsaved = new Map<string, { value: string; savedOn?: string; seed?: boolean }>();
  let saving: Promise<void> = Promise.resolve();
  const base = (): ViewValues => current().values ?? { migrated: false, entries: {} };
  const view = (): ViewValues => {
    const doc = current();
    // A save is in once the document has moved past the revision it was made on.
    for (const [k, u] of unsaved) if (u.savedOn != null && doc.revision !== u.savedOn) unsaved.delete(k);
    if (!unsaved.size) return base();
    const b = base();
    return { ...b, entries: { ...b.entries, ...Object.fromEntries([...unsaved].map(([k, u]) => [k, u.value])) } };
  };
  /** Drops a seeded value from the overlay once the document decides that key (a user write since stays). */
  const unseed = (key: string) => { if (unsaved.get(key)?.seed) unsaved.delete(key); };
  const save = (patch: { migrated?: boolean; entries: Record<string, string>; seed?: boolean }) => {
    saving = saving.then(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const s = current(); if (!s.save || s.revision == null) return;
        const b = s.values ?? { migrated: false, entries: {} };
        // A seed is rechecked on every attempt: once another copy migrated the document it is dropped, and the
        // document's own entries win over the cache's (it may be newer). User writes are patches over the document.
        if (patch.seed && b.migrated) { for (const k of Object.keys(patch.entries)) unseed(k); viewChanged(); return; }
        const entries = patch.seed ? { ...patch.entries, ...b.entries } : { ...b.entries, ...patch.entries };
        if (patch.seed) for (const k of Object.keys(b.entries)) unseed(k);
        const next = { ...b, ...(patch.migrated ? { migrated: true } : {}), entries };
        if (await s.save(next, s.revision)) {
          for (const [k, v] of Object.entries(patch.entries)) { const u = unsaved.get(k); if (u?.value === v) u.savedOn = s.revision; }
          return;
        }
        // Refused: someone (the other host's copy) saved first. Reload and put this change on top of theirs.
        await s.reload?.(); await new Promise(r => setTimeout(r, 0));
      }
    }).catch(() => undefined);
  };
  const backend: KeyValue = {
    get: key => view().entries[key] ?? null,
    set(key, value) { if (backend.get(key) === value) return; unsaved.set(key, { value }); save({ entries: { [key]: value } }); },
  };
  return {
    backend,
    /** Seeding: the cache's keys and the migrated mark, saved over whatever the document holds by then. */
    seed(values: ViewValues) { for (const [k, v] of Object.entries(values.entries)) if (!unsaved.has(k)) unsaved.set(k, { value: v, seed: true }); save({ migrated: values.migrated, entries: values.entries, seed: true }); },
    /** The document changed (a save, a reload, the other host's write): readers re-render. */
    refresh: () => viewChanged(),
    /** Resolves when every save so far has landed (tests). */
    settled: () => saving,
  };
}

const localKeys = () => { try { const s = (globalThis as { localStorage?: Storage }).localStorage; return s ? Array.from({ length: s.length }, (_, i) => s.key(i) ?? "").filter(Boolean) : []; } catch { return []; } };

// One owner: the first mounted Follow-up surface syncs the document; the rest only read through deviceStorage. When the
// owner unmounts, the next surface takes over; the backend stays in place meanwhile, so reads never fall back.
let owner: symbol | null = null;
const ownerListeners = new Set<() => void>();
const notifyOwner = () => { for (const l of ownerListeners) l(); };
const subscribeOwner = (l: () => void) => { ownerListeners.add(l); return () => { ownerListeners.delete(l); }; };
const ownerSnapshot = () => owner;
const definition = viewDefinition();
const useSettings = (sdk as { useSettings?: (definition: unknown) => State }).useSettings;
/** True where this app keeps the device document: a reader that needs it (What's new "seen") waits for it to load. */
export const viewDocumentExpected = !!definition && typeof useSettings === "function";
if (viewDocumentExpected) setViewStatus("loading");

function useViewSyncLive() {
  const state = useSettings!(definition);
  const me = useRef<symbol>(Symbol("view-sync")).current;
  const current = useSyncExternalStore(subscribeOwner, ownerSnapshot, ownerSnapshot);
  useEffect(() => {
    if (owner == null) { owner = me; notifyOwner(); }
    return () => { if (owner === me) { owner = null; notifyOwner(); } };
  }, [me, current]);
  const mine = current === me;
  // The latest save and revision, read when a write lands (writes chain, so each saves on the revision before it).
  const live = useRef(state); live.current = state;
  const ready = state.status === "ready" && !!state.values && !!state.save;
  useEffect(() => {
    if (!mine) return;
    if (live.current.status === "error") { setViewStatus("failed"); return; }
    if (!ready) return;
    // Saves go key by key on the latest document (documentSync): the other host's copy may write it too.
    const sync = documentSync(() => live.current);
    const seeded = seedValues(live.current.values!, { keys: localKeys, get: key => localViewStorage.get(key) });
    setDeviceBackend(sync.backend);
    if (seeded.changed) sync.seed(seeded.values);
  }, [mine, ready, state.status]);
  // A save from this copy or the other host's lands as a new revision: re-read what the document holds.
  useEffect(() => { if (mine && ready) viewChanged(); }, [mine, ready, state.revision]);
}

/** Mount once per Follow-up surface. On 0.15 (no device settings) it does nothing. */
export const useViewSync: () => void = viewDocumentExpected ? useViewSyncLive : () => undefined;

/** useViewSync as a component, for surfaces that mount it beside their body; it also reads the phone's last-known records (invariant 873). */
export function ViewSync() { useViewSync(); useKeptDevice(); useWordsDevice(); return null; }

/** Re-render on any view-state change (the document arriving, or a write). */
export const useViewVersion = (): number => useSyncExternalStore(subscribeView, viewSnapshot, viewSnapshot);
