import type { ImageUpload } from "../shared/images";
import { DraftSync, DRAFT_AGENTS, draftTextKey } from "../shared/reply-draft";
import { pageStorage } from "../shared/page-storage";

/**
 * The reply box's draft under the Chat section, per agent (a-reply-draft-is-kept, docs/client.md#the-reply-draft): what was
 * typed and pasted survives a fold, a remount, leaving and a reload, and clears on Send.
 *
 * The words are the agent's own composer draft wherever Paseo lets a plugin reach it (0.16+, `useComposers`, the public
 * API: `prompt` and `setPrompt`), so the box and the chat's composer show one text. Where it can't (an older Paseo, an
 * agent Paseo's composers don't cover) the words are kept here instead: memory, then this device's localStorage.
 * Images are always kept here, since a plugin can't read or add the composer's images: memory, then IndexedDB on the
 * web (localStorage is too small for them); a phone keeps them for the app session.
 */

type Kept = { text?: string; images?: ImageUpload[] };
const mem = new Map<string, Kept>();

function touch(agentId: string, patch: Kept): void {
  const next = { ...mem.get(agentId), ...patch };
  mem.delete(agentId); mem.set(agentId, next);
  while (mem.size > DRAFT_AGENTS) mem.delete(mem.keys().next().value!);
}


/** This agent's own kept words (the fallback when the composer can't be reached). */
export function ownText(agentId: string): string {
  const m = mem.get(agentId)?.text;
  if (m !== undefined) return m;
  try { return pageStorage()?.getItem(draftTextKey(agentId)) ?? ""; } catch { return ""; }
}
export function setOwnText(agentId: string, text: string): void {
  touch(agentId, { text });
  try { if (text) pageStorage()?.setItem(draftTextKey(agentId), text); else pageStorage()?.removeItem(draftTextKey(agentId)); } catch { /* memory only */ }
}

/** The images kept in memory for this agent, or undefined when none were read this session (then `loadImages`). */
export const keptImages = (agentId: string): ImageUpload[] | undefined => mem.get(agentId)?.images;

export function setImages(agentId: string, images: readonly ImageUpload[]): void {
  touch(agentId, { images: [...images] });
  void idb(db => { const s = db.transaction(STORE, "readwrite").objectStore(STORE); if (images.length) s.put([...images], agentId); else s.delete(agentId); });
}

/** The images kept on this device for the agent (IndexedDB on the web), read once per session. */
export async function loadImages(agentId: string): Promise<ImageUpload[]> {
  const m = keptImages(agentId);
  if (m) return m;
  const read = await idb<ImageUpload[] | undefined>(db => new Promise(resolve => {
    const r = db.transaction(STORE, "readonly").objectStore(STORE).get(agentId);
    r.onsuccess = () => resolve(Array.isArray(r.result) ? r.result as ImageUpload[] : undefined);
    r.onerror = () => resolve(undefined);
  }));
  const list = read ?? [];
  if (!mem.get(agentId)?.images) touch(agentId, { images: list });
  return mem.get(agentId)!.images!;
}

export { DraftSync };

// ---------- IndexedDB (web only; elsewhere a no-op) ----------

// The few IndexedDB shapes used here (the project builds without the DOM lib).
type IDBRequestLike<T> = { result: T; onsuccess: (() => void) | null; onerror: (() => void) | null };
type IDBStoreLike = { put(v: unknown, k: string): unknown; delete(k: string): unknown; get(k: string): IDBRequestLike<unknown> };
type IDBDatabase = { objectStoreNames: { contains(n: string): boolean }; createObjectStore(n: string): unknown; transaction(n: string, mode: "readonly" | "readwrite"): { objectStore(n: string): IDBStoreLike } };
type IDBFactory = { open(name: string, version: number): IDBRequestLike<IDBDatabase> & { onupgradeneeded: (() => void) | null } };

const DB = "follow-up-reply-drafts";
const STORE = "images";
let opening: Promise<IDBDatabase | null> | null = null;
function open(): Promise<IDBDatabase | null> {
  opening ??= new Promise(resolve => {
    try {
      const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
      if (!factory) { resolve(null); return; }
      const req = factory.open(DB, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return opening;
}
async function idb<T>(work: (db: IDBDatabase) => T | Promise<T>): Promise<T | undefined> {
  try { const db = await open(); return db ? await work(db) : undefined; } catch { return undefined; }
}
