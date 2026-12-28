import { useEffect, useRef } from "react";
import * as plugin from "@getpaseo/plugin";
import * as sdk from "@getpaseo/plugin/client";
import { z } from "zod";
import { keepOn, onTrouble, trouble, type Disk } from "./kept";
import { textNow } from "./i18n";
import { pushToast } from "./toast-store";
import { lazySchema } from "../shared/lazy-schema";

/**
 * The words nobody has yet, on Paseo's phone app (`words-survive-closing`, invariant 1465.7). It has no page storage; what
 * outlives the app there is a device settings document, which Paseo keeps in the phone's own storage and sends nowhere.
 * Only a mounted surface can read and save it. It is read and written through `kept.ts`, as page storage is elsewhere.
 */
const SCHEMA = lazySchema(() => z.object({ entries: z.record(z.string(), z.string()).default({}) }));
type State = { status: string; values?: z.output<typeof SCHEMA>; revision?: string; save?(values: z.output<typeof SCHEMA>, revision: string): Promise<boolean>; reload?(): Promise<void> };
/** A larger document may not be read back on Android (2 MB a row, and a letter can take 2 bytes). */
const MOST = 900_000;

/**
 * The document as a storage. A change is there at once and saved right away; while one save runs only the newest state
 * waits behind it, never one save per letter. Nothing waits for a pause in typing, so closing the app has nothing to hurry.
 */
export function deviceDisk(current: () => State) {
  const has = new Map<string, string>(), changed = new Map<string, string | null>(); let running: Promise<void> | null = null, tries = 0, used: string | undefined, puts = 0, waits = false;
  const save = async () => {
    const s = current(); if (!changed.size || !s.save || s.revision == null || s.revision === used) return;
    const now = new Map(changed), entries = { ...s.values?.entries }, n = puts; used = s.revision;
    for (const [k, v] of now) if (v === null) delete entries[k]; else entries[k] = v;
    // It can't be written now: the next change tries again, with all that is not there yet.
    const failed = () => { trouble("write"); used = undefined; waits = puts === n; };
    if (JSON.stringify(entries).length > MOST) { failed(); return; }
    try {
      if (await s.save({ entries }, s.revision)) { tries = 0; for (const [k, v] of now) if (changed.get(k) === v) changed.delete(k); return; }
      // Refused: another copy of Follow-up saved first, so this change goes on top of theirs; or the phone can't write.
      used = undefined; await s.reload?.(); if (++tries > 3) failed();
    } catch { failed(); }
  };
  /** One at a time. What changed meanwhile goes with the revision that save made, which is drawn a moment later (`useLive`). */
  const flush = (): Promise<void> => running ??= save().finally(() => { running = null; const s = current(); if (changed.size && !waits && s.save && s.revision != null && s.revision !== used) return flush(); });
  const put = (k: string, v: string | null) => { if (v === null ? !has.has(k) : has.get(k) === v) return; if (v === null) has.delete(k); else has.set(k, v); changed.set(k, v); puts++; waits = false; void flush(); };
  const disk: Disk = { get length() { return has.size; }, key: i => [...has.keys()][i] ?? null, getItem: k => has.get(k) ?? null, setItem: put, removeItem: k => put(k, null) };
  return { disk, flush,
    /** The document as it is now: what this copy changed and hasn't saved yet stays. True: it says something this copy didn't know. */
    read(entries: Record<string, string>) {
      let news = false;
      for (const k of [...has.keys()]) if (!(k in entries) && !changed.has(k)) { has.delete(k); news = true; }
      for (const [k, v] of Object.entries(entries)) if (!changed.has(k) && has.get(k) !== v) { has.set(k, v); news = true; }
      return news;
    } };
}

onTrouble(t => pushToast("info", textNow()(t === "write" ? "prs.words.notKept" : "prs.words.notRead")));

const definition = (() => {
  try { if (typeof (globalThis as { localStorage?: Storage }).localStorage?.getItem === "function") return null; } catch { return null; }
  const define = (plugin as { defineSettings?: unknown }).defineSettings;
  try { return typeof define === "function" ? (define as (d: object) => unknown)({ id: "follow-up-words", scope: "device", version: 1, schema: SCHEMA }) : null; } catch { return null; }
})();
const useSettings = (sdk as { useSettings?: (definition: unknown) => State }).useSettings;
const surfaces: { current: State }[] = [], came = new Set<() => void>(); let arrived = false;
const words = deviceDisk(() => surfaces[surfaces.length - 1]?.current ?? { status: "loading" });
/** Runs `f` when what is on this phone was read, and when another copy of Follow-up changed it, never for this copy's own saves; elsewhere it was there from the start. */
export const whenWordsCame = (f: () => void) => { came.add(f); return () => { came.delete(f); }; };
function useLive() {
  const state = useSettings!(definition), live = useRef(state); live.current = state;
  useEffect(() => { surfaces.push(live); return () => { surfaces.splice(surfaces.indexOf(live), 1); }; }, []);
  useEffect(() => {
    if (state.status === "loading") return;
    // One that can't be read never stops the page: it starts over, and says so.
    let news = !arrived; arrived = true;
    if (state.status === "ready") news = words.read(state.values!.entries) || news; else { trouble("read"); if (state.status === "error") trouble("write"); }
    void words.flush(); if (news) came.forEach(f => f());
  }, [state.status, state.revision]);
}
const onPhone = !!definition && typeof useSettings === "function";
// What is typed before the document was read waits for it.
if (onPhone) keepOn(words.disk);
/** Mounted by every surface that shows or takes such words. */
export const useWordsDevice: () => void = onPhone ? useLive : () => undefined;
