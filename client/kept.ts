import { useCallback, useEffect, useRef, useState, type Dispatch as SetState, type SetStateAction } from "react";

/** The setter useKept hands back, as useState's. */
export type SetKept<T> = SetState<SetStateAction<T>>;

/**
 * What a developer has open or typed, kept outside the component (`open-work-survives-a-view-rebuild`).
 *
 * Paseo rebuilds Follow-up's view whenever the window crosses its compact breakpoint (768 px): a phone or tablet
 * rotated, a desktop window narrowed. Every component under the view mounts again, so state held in it (an open sheet,
 * a half-typed answer) is gone. `useKept` is `useState` whose value lives in this module, which loads once per app, so
 * a remount under the same key reads it back. Memory only: a reload starts clean. Words for a review last over one too
 * (`WRITTEN`), in the page's own storage, or on Paseo's phone app in a document of its own on that phone
 * (client/kept-device.ts): they are the only copy until they are added or sent.
 *
 * Keys name the place and the thing: `${surface}:${workspaceId}:${what}`, so two surfaces (the side panel and the tab)
 * or two workspaces never share a sheet or a draft. A null key is plain local state. Setting the value back to the
 * initial one (a sheet closed, a draft sent and cleared) forgets the entry.
 */
const kept = new Map<string, unknown>();
/** Who shows a key: a write from anywhere else reaches them, as a slow answer that clears words a page opened since still shows. */
const shown = new Map<string, Set<() => void>>();
/** Those the storage didn't take: here is the only place that has them. */
const onlyHere = new Set<string>();
const WRITTEN = /^(pr-review:|prs:.*:(line-)?reply(ing)?$)/, ON_DISK = "follow-up:written:";
export type Disk = { length: number; key(i: number): string | null; getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
/** What went wrong with the storage: words aren't written, or some that were can't be read. */
export type Trouble = "write" | "read";
let device: Disk | null = null, tell: (t: Trouble) => void = () => undefined; const told = new Set<Trouble>();
/** Where there is no page storage: the phone's document, and who says it when something fails. */
export const keepOn = (d: Disk | null) => { device = d; };
export const onTrouble = (f: (t: Trouble) => void) => { tell = f; };
/** Said once per load, and never in the way of typing or sending (`words-survive-closing`). */
export const trouble = (t: Trouble) => { if (told.has(t)) return; told.add(t); tell(t); };
/** `f` over the page's storage; nothing where there is none, it is full or it is shut off. */
const disk = <T>(f: (d: Disk) => T, failed?: Trouble): T | undefined => { let d: Disk | null | undefined; try { d = (globalThis as { localStorage?: Disk }).localStorage ?? device; return d ? f(d) : undefined; } catch { if (failed && (d || failed === "write")) trouble(failed); return undefined; } };
/** An entry as it is on disk now, whoever wrote it. */
export const written = (key: string): string | null => disk(d => d.getItem(ON_DISK + key), "read") ?? null;

export function readKept<T>(key: string, initial: T): T {
  if (!kept.has(key) && WRITTEN.test(key)) { const v = disk(d => d.getItem(ON_DISK + key), "read"); if (v) try { kept.set(key, JSON.parse(v)); } catch { trouble("read"); disk(d => d.removeItem(ON_DISK + key)); } }
  return kept.has(key) ? kept.get(key) as T : initial;
}

export function writeKept<T>(key: string, value: T, initial: T): void {
  const none = Object.is(value, initial);
  if (none) kept.delete(key); else kept.set(key, value);
  // Cleared stays cleared here, also where the storage doesn't let go of it.
  if (WRITTEN.test(key)) { onlyHere.add(key); disk(d => { if (none) { kept.set(key, value); d.removeItem(ON_DISK + key); kept.delete(key); } else d.setItem(ON_DISK + key, JSON.stringify(value)); onlyHere.delete(key); }, "write"); }
  shown.get(key)?.forEach(f => f());
}

// Another window of this browser wrote or cleared words: its copy is on disk, so the one here goes, and both show one text. Those that couldn't be written stay.
(globalThis as { addEventListener?: (type: "storage", f: (e: { key: string | null }) => void) => void }).addEventListener?.("storage", ({ key }) => {
  if (!key?.startsWith(ON_DISK)) return; const k = key.slice(ON_DISK.length); if (onlyHere.has(k)) return; kept.delete(k); shown.get(k)?.forEach(f => f());
});

/** The keys under a prefix that hold something, those of an earlier load of the page too. */
export function keptKeys(prefix: string): string[] {
  const out = new Set([...kept.keys()].filter(k => k.startsWith(prefix)));
  disk(d => { for (let i = 0; i < d.length; i++) { const k = d.key(i); if (k?.startsWith(ON_DISK + prefix)) out.add(k.slice(ON_DISK.length)); } }, "read");
  return [...out];
}

/** Forget everything kept under a key prefix (tests; a workspace that's gone). */
export function forgetKept(prefix = ""): void {
  for (const k of keptKeys(prefix)) { kept.delete(k); disk(d => d.removeItem(ON_DISK + k)); }
}

export function useKept<T>(key: string | null, initial: T | (() => T)): [T, SetKept<T>] {
  const [first] = useState(() => typeof initial === "function" ? (initial as () => T)() : initial);
  const [held, setHeld] = useState(() => ({ key, value: key === null ? first : readKept(key, first) }));
  // A new key (another workspace or question in the same component): its own kept value.
  const value = held.key === key ? held.value : key === null ? first : readKept(key, first);
  // The newest value, set or rendered, so a set reads what the one before it wrote.
  const latest = useRef({ key, value }); latest.current = { key, value };
  const set = useCallback<SetKept<T>>(next => {
    // Computed and kept now, never inside setHeld's updater: React runs that on the next render, and a component that
    // unmounts in the same go (Dispatch clears its words and closes after a send) has none, so the write was lost
    // (`a-clear-before-close-is-kept`).
    const base = latest.current.key === key ? latest.current.value : key === null ? first : readKept(key, first);
    const v = typeof next === "function" ? (next as (p: T) => T)(base) : next;
    latest.current = { key, value: v };
    if (key !== null) writeKept(key, v, first);
    setHeld({ key, value: v });
  }, [key, first]);
  useEffect(() => {
    if (key === null) return;
    const all = shown.get(key) ?? new Set(), hear = () => { const v = readKept(key, first); if (Object.is(latest.current.value, v)) return; latest.current = { key, value: v }; setHeld({ key, value: v }); };
    shown.set(key, all.add(hear)); hear(); return () => { all.delete(hear); if (!all.size) shown.delete(key); };
  }, [key, first]);
  return [value, set];
}
