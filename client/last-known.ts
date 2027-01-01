import type { z } from "zod";
import { LARGE_KEEP_MS, LAST_KNOWN_MAX_AGE_MS, LAST_KNOWN_MAX_CHARS, LAST_KNOWN_MAX_LARGE_CHARS, LAST_KNOWN_MAX_TOTAL_CHARS, LAST_KNOWN_PREFIX, LEGACY_LAST_KNOWN_PREFIX, decodeLastKnown, decodeFleetMark, encodeFleetMark, fleetMarkKey, isFleetMarkKey, readFleetMarks, encodeLargeMark, encodeLastKnown, isLargeMark, fleetMarked, hostOfKey, hostShare, hostedKey as keyOn, isHostedKey, keptHost, lastKnownAllowed, routeHost } from "../shared/last-known";
import { largeStorage, pruneLarge, readLarge, writeLarge } from "./kept-large";
import { pageStorage, tabStorage } from "../shared/page-storage";

/**
 * a-client-restart-never-blanks-follow-up (invariant 213, shared/last-known.ts). A store registers what it would keep;
 * `keepLastKnown()` writes every store's value when the client stops, the page hides or the app goes to the
 * background, never on a feed push. `recallLastKnown()` hands one store's value to the next client's first frame.
 *
 * a-phone-open-draws-the-last-sidebar (invariant 873): where the records live. Web and desktop: localStorage, read
 * synchronously, so the first frame draws them. The phone (no localStorage): Follow-up's device settings document,
 * which only a mounted surface can read (client/kept-sync.ts); until it has loaded, `recallLastKnown` holds the store's
 * `late` callback and calls it once the document arrives, unless the store's own data came first (it cancels).
 * Storage failures (quota, private mode, no storage at all) keep nothing and draw as before.
 */

/** Live Follow-up clients on this page. On `globalThis`: Paseo evaluates the bundle again on each restart. */
type Alive = { count: number; /** Told when another copy starts (a-second-host-draws-only-its-own-rows). */ joined?: Set<() => void> };
const alive = (): Alive => ((globalThis as { __followUpClients?: Alive }).__followUpClients ??= { count: 0 });

/** The few calls the records need: localStorage's, or the phone's in-memory copy of the device document. */
export type KeptStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void; keys(): string[] };

const webStorage = (): KeptStorage | null => {
  try {
    const s = pageStorage();
    if (!s || typeof s.getItem !== "function") return null;
    return { getItem: k => s.getItem(k), setItem: (k, v) => s.setItem(k, v), removeItem: k => s.removeItem(k), keys: () => Array.from({ length: s.length }, (_, i) => s.key(i) ?? "").filter(Boolean) };
  } catch { return null; }
};

/**
 * The phone's copy of the device document, on `globalThis` so a restarted client (Paseo evaluates the bundle again)
 * finds what the app already loaded. `loaded` is false until a mounted surface read the document; `save` is the
 * mounted surface's writer (kept-sync.ts), null while none is mounted.
 */
type Device = { records: Map<string, string>; loaded: boolean; save: ((records: Record<string, string>) => void) | null; waiting: Set<() => void> };
const device = (): Device => ((globalThis as { __followUpKeptDevice?: Device }).__followUpKeptDevice ??= { records: new Map(), loaded: false, save: null, waiting: new Set() });
/** Whether this app keeps records in the device document (set by kept-sync.ts where the host offers one). */
let deviceExpected = false;
export function expectDeviceRecords(on: boolean): void { deviceExpected = on; }

const deviceStorage = (): KeptStorage => {
  const d = device();
  return { getItem: k => d.records.get(k) ?? null, setItem: (k, v) => { d.records.set(k, v); }, removeItem: k => { d.records.delete(k); }, keys: () => [...d.records.keys()] };
};

/** Where the records live on this app: localStorage, else the device document, else nowhere. */
const storage = (): KeptStorage | null => webStorage() ?? (deviceExpected ? deviceStorage() : null);
/** Whether `storage()` can be read now (the device document may still be loading). */
const readable = (): boolean => !!webStorage() || (deviceExpected && device().loaded);

/** The device document arrived (kept-sync.ts): what it holds becomes readable and waiting stores draw it. */
export function loadDeviceRecords(records: Record<string, string>): void {
  const d = device();
  if (d.loaded) return;
  for (const [k, v] of Object.entries(records)) if (k.startsWith(LAST_KNOWN_PREFIX) && !d.records.has(k)) d.records.set(k, v);
  d.loaded = true;
  const waiting = [...d.waiting]; d.waiting.clear();
  for (const w of waiting) { try { w(); } catch { /* one store's failure never blocks the others */ } }
}
/** The mounted surface that can save the device document (kept-sync.ts), or null when it unmounts. */
export function setDeviceSaver(save: Device["save"]): void { device().save = save; }
/** Tests: the phone app reopened (nothing loaded yet; the document is what the device kept). */
export function resetDeviceRecords(): void { const d = device(); d.records.clear(); d.loaded = false; d.save = null; d.waiting.clear(); }

/** `large`: past the size cap its record goes to IndexedDB; the value it returns changes whenever the store's does. */
type Large = { stamp: () => unknown };
const sources = new Map<string, () => unknown>();
const larges = new Map<string, Large & { timer: ReturnType<typeof setTimeout> | null; kept?: unknown; key?: string; at: number; big: boolean }>();
/**
 * This client's host: the serverId a mounted surface was given (`noteLastKnownHost`), else the one in the route when
 * the client started. Records carry it, and a client that knows its host draws only records kept for it.
 */
let host: string | null = null;
/** The host the one-host record is kept, read and compared under: the one this copy learned, else `host` (a guess until a surface names it). */
const ownHost = (): string | null => fleetHost ?? host;
const pathname = (): string | null => { try { return (globalThis as { location?: { pathname?: string } }).location?.pathname ?? null; } catch { return null; } };

/**
 * a-restart-with-two-hosts-draws-every-host. With several hosts on the page each copy (its own module, so its own
 * variables) keeps and draws under its own host, which it learns after it starts: never the route's, which is
 * whichever host is on screen. Stores that asked before it knew wait here (`late`), like the phone's records.
 */
let fleetHost: string | null = null;
/** Marks records kept by a copy sure of its host; the ones without it (2.12.0-beta.18 and older) are never read, and go at the next keep. */
const SURE = "own:";
const hostedKey = (id: string, name: string) => keyOn(id, SURE + name);
/** Whether the fleet marker was on when this client started (its records are waited for, not drawn at once). */
let markedAtStart: boolean | null = null;
const pending = new Set<() => boolean>();
const marker = (s: KeptStorage | null, now: number) => { try { return s ? readFleetMarks([...s.keys()], k => s.getItem(k), now) : new Map<string, number>(); } catch { return new Map<string, number>(); } };
/** Several hosts: this page now (two copies alive) or the last one on this device (the marker). */
const fleetMode = (): boolean => {
  if (alive().count > 1) return true;
  // The phone reads the marker once its records have loaded.
  if (markedAtStart === null && readable()) markedAtStart = fleetMarked(marker(storage(), Date.now()));
  return markedAtStart === true;
};
/**
 * a-second-host-draws-only-its-own-rows. The first copy to start on a page can't know that another follows, so it draws
 * the one-host record at once. On the first load after a second host was added that record is the first host's, and the
 * copy may be the second's. So what was drawn that way is taken back (`back`) when another copy starts, or when this
 * copy turns out to be another host's, and drawn again only on the host it was kept for (`of`).
 */
type Drawn = { of: string | null; value: unknown; out: boolean; back: () => void; late?: (value: never) => void };
const drawn = new Set<Drawn>();
const takeBack = () => {
  for (const d of [...drawn]) {
    if (d.of && d.of === fleetHost) { drawn.delete(d); continue; }
    // Alone on the page: only a host known to be another one's is a reason.
    if (!fleetMode() && !(d.of && fleetHost)) continue;
    drawn.delete(d); d.out = true;
    if (d.value != null) try { d.back(); } catch { /* one store's failure never blocks the others */ }
    if (!fleetHost && d.of) pending.add(again(d));
  }
};
const again = (d: Drawn) => () => {
  if (!fleetHost) return false;
  if (fleetHost === d.of) { d.out = false; if (d.value != null) d.late?.(d.value as never); }
  return true;
};
const tryPending = () => { for (const p of [...pending]) { try { if (p()) pending.delete(p); } catch { pending.delete(p); } } };

/** Counts this client as alive until the returned stop. One host: what was kept is drawn at once, as before. */
export function startLastKnownClient(): () => void {
  host = routeHost(pathname());
  fleetHost = null; pending.clear(); drawn.clear();
  dropLegacy();
  const a = alive();
  a.count++;
  markedAtStart = null;
  const joined = a.joined ??= new Set(); if (a.count > 1) for (const tell of [...joined]) tell();
  joined.add(takeBack);
  // A second host's copy arrived on a page whose records are one host's: they can't be told apart, so they go.
  if (!lastKnownAllowed(a.count) && readable() && !fleetMarked(marker(storage(), Date.now()))) clearSingle();
  return () => { a.count = Math.max(0, a.count - 1); joined.delete(takeBack); pending.clear(); drawn.clear(); };
}

/** This copy's host, learned after start (a workspace of its own in the app's list, or its place in the merged list). */
export function noteFleetHost(id: string | null | undefined): void {
  if (!id || fleetHost === id) return;
  fleetHost = id;
  takeBack(); tryPending();
}

/**
 * The store's last value, if one was kept on this device and still fits `schema`. Where the records are still loading
 * (the phone, before a surface mounted), or with several hosts before this copy knows its own, returns null and calls
 * `late` with the value once it can; the returned `cancel` (call it when the store's own data comes first, and when it
 * stops) drops that call. A record kept in IndexedDB comes through `late` too; `loading` settles once it did or can't.
 * `back` undoes what was drawn: the record was another host's, or this copy can't tell yet (then `late` may follow).
 */
export function recallLastKnown<S extends z.ZodTypeAny>(name: string, schema: S, late?: (value: z.output<S>) => void, back?: () => void, now = Date.now()): { value: z.output<S> | null; cancel: () => void; loading?: Promise<void> } {
  const none = { value: null, cancel: () => undefined };
  let loading: Promise<void> | undefined; let cancelled = false;
  const read = (key: string, at: number, id: string | null, give = late): z.output<S> | null => {
    try {
      const text = storage()?.getItem(key) ?? null;
      if (!late || !isLargeMark(text)) return decodeLastKnown(text, schema, at, LAST_KNOWN_MAX_AGE_MS, id);
      if (largeStorage()) loading = readLarge(key).then(kept => { if (cancelled) return; const v = decodeLastKnown(kept, schema, Date.now(), LAST_KNOWN_MAX_AGE_MS, id); if (v != null) give!(v); }).catch(() => undefined);
    } catch { /* storage unavailable */ }
    return null;
  };
  let mine: Drawn | null = null;
  const single = (at: number) => {
    const key = LAST_KNOWN_PREFIX + name; if (!back) return read(key, at, ownHost());
    let of: string | null = null; try { of = keptHost(storage()?.getItem(key) ?? null); } catch { /* storage unavailable */ }
    const d: Drawn = mine = { of, value: null, out: false, back, late };
    d.value = read(key, at, ownHost(), v => { d.value = v; if (!d.out) late?.(v); });
    drawn.add(d);
    return d.value as z.output<S> | null;
  };
  const hosted = (id: string, at: number) => read(hostedKey(id, name), at, id);
  const cancel = () => { cancelled = true; if (mine) { drawn.delete(mine); mine.value = null; } };
  if (readable() || !deviceExpected) {
    if (!fleetMode()) return { value: single(now), cancel, loading };
    if (fleetHost) return { value: hosted(fleetHost, now), cancel, loading };
  }
  if (!late) return none;
  // Resolved once the records are readable and, with several hosts, this copy knows its host.
  const attempt = () => {
    if (!readable()) return false;
    const at = Date.now();
    let v: z.output<S> | null;
    if (fleetMode()) { if (!fleetHost) return false; v = hosted(fleetHost, at); } else v = single(at);
    if (v != null) late(v);
    return true;
  };
  pending.add(attempt);
  if (deviceExpected && !device().loaded) device().waiting.add(tryPending);
  return { value: null, cancel: () => { cancel(); pending.delete(attempt); } };
}

/** The host a mounted surface of this client was given (`props.host.id`): what this client keeps is that host's. */
export function noteLastKnownHost(id: string | null | undefined): void { if (id) { host = id; noted = id; noteFleetHost(id); } }
/** Only a host a mounted surface named (never the route's, which is whichever host is on screen). */
let noted: string | null = null;
export const notedHost = (): string | null => noted;

/** Registers what `name` keeps; read only when the client stops, the page hides or the app goes to the background. */
export function registerLastKnown(name: string, read: () => unknown, large?: Large): () => void {
  sources.set(name, read);
  if (large) larges.set(name, { ...large, timer: null, at: 0, big: true });
  return () => { if (sources.get(name) !== read) return; sources.delete(name); const l = larges.get(name); if (l?.timer) clearTimeout(l.timer); larges.delete(name); };
}

/**
 * A `large` store changed: its record is kept again at most every `LARGE_KEEP_MS`, when the page is idle (serializing a
 * few MB on every change would be lag). A page that closes before IndexedDB is done then still has a recent copy.
 */
export function largeChanged(name: string): void {
  const l = larges.get(name); if (!l || l.timer || !l.big || !largeStorage()) return;
  l.timer = setTimeout(() => {
    const idle = (globalThis as { requestIdleCallback?: (run: () => void, o: { timeout: number }) => void }).requestIdleCallback;
    const keep = () => { l.timer = null; if (larges.get(name) !== l) return; const fleet = fleetMode(); if (fleet && !fleetHost) return; const id = ownHost(); l.big = keepLarge(name, fleet ? hostedKey(id!, name) : LAST_KNOWN_PREFIX + name, id, Date.now()) !== false; };
    if (idle) idle(keep, { timeout: 5_000 }); else keep();
  }, LARGE_KEEP_MS);
}

/**
 * Keeps a `large` store's record in IndexedDB, then its marker. True: IndexedDB has it or is writing it. False: it fits
 * localStorage. Null: not such a store, nothing held, or past even this cap. Unchanged since the last one: not
 * serialized again (the record's age is renewed hourly).
 */
function keepLarge(name: string, key: string, id: string | null, now: number): boolean | null {
  const l = larges.get(name); const read = sources.get(name); if (!l || !read || !largeStorage()) return null;
  const stamp = l.stamp();
  if (l.key === key && l.kept === stamp && Math.abs(now - l.at) < 3600_000) return true;
  const text = encodeLastKnown(read(), now, LAST_KNOWN_MAX_LARGE_CHARS, id);
  if (!text) return null;
  if (text.length <= LAST_KNOWN_MAX_CHARS) { l.key = undefined; return false; }
  l.kept = stamp; l.key = key; l.at = now;
  void writeLarge(key, text).then(ok => {
    if (!ok) { if (l.kept === stamp) l.key = undefined; return; }
    webStorage()?.setItem(key, encodeLargeMark(now, id));
    prune();
  }).catch(() => undefined);
  return true;
}
/** IndexedDB holds only what a marker names: a cleared, replaced or other host's record goes with its marker. */
const prune = () => { if (largeStorage()) void pruneLarge(k => { try { return isLargeMark(webStorage()?.getItem(k) ?? null); } catch { return true; } }).catch(() => undefined); };

/**
 * Writes every registered store's value. A value too large, past the total, or unreadable removes its record instead.
 * One host: records kept for another host are dropped once this host keeps something (one host's records at a time).
 * Several: each copy writes only its own host's records, within its share of the total, and marks the page as one
 * with several hosts.
 */
export function keepLastKnown(now = Date.now()): void {
  const s = storage(); if (!s) return;
  // The phone before its document loaded: writing now would save over what the device kept with nothing.
  if (!readable()) return;
  if (fleetMode()) { keepHosted(s, now); saveDevice(); return; }
  const id = ownHost(); let total = 0; let wrote = false; const marked = largeMarks(s);
  for (const [name, read] of sources) {
    const key = LAST_KNOWN_PREFIX + name;
    try {
      if (keepLarge(name, key, id, now)) { wrote = true; continue; }
      const text = encodeLastKnown(read(), now, LAST_KNOWN_MAX_CHARS, id);
      if (text && total + text.length <= LAST_KNOWN_MAX_TOTAL_CHARS) { s.setItem(key, text); total += text.length; wrote = true; }
      // Nothing to keep clears this host's record, never another host's (switching back draws that host's own).
      else if (text || !keptForOtherHost(s.getItem(key))) s.removeItem(key);
    } catch { try { s.removeItem(key); } catch { /* storage unavailable */ } }
  }
  if (wrote) {
    for (const k of s.keys()) if (k.startsWith(LAST_KNOWN_PREFIX) && (isHostedKey(k) || isFleetMarkKey(k) || (id && keptForOtherHost(s.getItem(k))))) s.removeItem(k);
  }
  if (largeMarks(s) < marked) prune();
  saveDevice();
}
const largeMarks = (s: KeptStorage): number => larges.size && largeStorage() ? s.keys().filter(k => k.startsWith(LAST_KNOWN_PREFIX) && isLargeMark(s.getItem(k))).length : 0;

/** Several hosts: this copy's records under its host's keys. A copy that doesn't know its host yet keeps nothing. */
function keepHosted(s: KeptStorage, now: number): void {
  const id = fleetHost; if (!id) return;
  try {
    const hosts = marker(s, now); hosts.set(id, now);
    const share = hostShare(Math.max(2, hosts.size));
    let total = 0; const marked = largeMarks(s);
    for (const [name, read] of sources) {
      const key = hostedKey(id, name);
      try {
        if (keepLarge(name, key, id, now)) continue;
        const text = encodeLastKnown(read(), now, LAST_KNOWN_MAX_CHARS, id);
        if (text && total + text.length <= share) { s.setItem(key, text); total += text.length; }
        else s.removeItem(key);
      } catch { try { s.removeItem(key); } catch { /* storage unavailable */ } }
    }
    // One host's records (unhosted) can't be told apart here, and a host gone from the marker keeps nothing.
    for (const k of s.keys()) {
      if (!k.startsWith(LAST_KNOWN_PREFIX)) continue;
      // A mark past its age goes (each entry its own key, so removing another host's stale one drops nothing live).
      if (isFleetMarkKey(k)) { if (decodeFleetMark(s.getItem(k), now) === null) s.removeItem(k); continue; }
      const of = hostOfKey(k);
      if (of === null ? !isHostedKey(k) : !hosts.has(of) || !k.includes(`:${SURE}`)) s.removeItem(k);
    }
    if (largeMarks(s) < marked) prune();
    s.setItem(fleetMarkKey(id), encodeFleetMark(now));
  } catch { /* storage unavailable */ }
}

/** Removes the one-host records (a second host arrived): another host's copy can't tell them from its own. */
function clearSingle(): void {
  const s = storage(); if (!s) return;
  try { for (const k of s.keys()) if (k.startsWith(LAST_KNOWN_PREFIX) && !isHostedKey(k) && !isFleetMarkKey(k)) s.removeItem(k); } catch { /* storage unavailable */ }
  prune(); saveDevice();
}

const keptForOtherHost = (text: string | null): boolean => { const kept = keptHost(text); const id = ownHost(); return !!kept && !!id && kept !== id; };

/** The phone: hands the records to the mounted surface's writer (a no-op on web, where localStorage already has them). */
const saveDevice = () => {
  if (webStorage() || !deviceExpected) return;
  const d = device(); if (!d.loaded || !d.save) return;
  try { d.save(Object.fromEntries(d.records)); } catch { /* kept in memory; the next keep tries again */ }
};

export function clearLastKnown(): void {
  const s = storage(); if (!s) return;
  try { for (const k of s.keys()) if (k.startsWith(LAST_KNOWN_PREFIX)) s.removeItem(k); } catch { /* storage unavailable */ }
  prune(); saveDevice();
}

/** The 2.9 and earlier records (sessionStorage, and any localStorage left over): never read again, so removed. */
function dropLegacy(): void {
  for (const get of [tabStorage, pageStorage]) {
    try {
      const s = get(); if (!s || typeof s.key !== "function") continue;
      for (let i = s.length - 1; i >= 0; i--) { const k = s.key(i); if (k?.startsWith(LEGACY_LAST_KNOWN_PREFIX) && !k.startsWith(LAST_KNOWN_PREFIX)) s.removeItem(k); }
    } catch { /* storage unavailable */ }
  }
}
