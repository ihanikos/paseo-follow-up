import { usageKey, type Usage } from "./usage";

/**
 * home-feed-sends-what-moved: what `follow.home-feed` sends a client that asks for parts. The feed's first value is
 * whole (`seq` 0); each later one is a part: the fields that moved, and for the lists that grow with an install
 * (`LISTS`) the rows that moved, by id. The client puts a part on the copy it holds only when `seq` is the next one,
 * else it subscribes again and gets a whole value. The result equals the whole value the worker had.
 */
export const LISTS = ["context", "notes"] as const;
type ListName = typeof LISTS[number];
type Row = { id: string };
export type RowsPart = { set: Row[]; gone: string[] };
export type HomePart = { part: true; seq: number; fields: Record<string, unknown>; gone: string[]; rows: Partial<Record<ListName, RowsPart>> };

/** What a subscriber was last sent, as text, so a later in-place change to a field is still seen. */
export type HomeSent = { fields: Map<string, string>; rows: Map<ListName, Map<string, string>> };

const isList = (k: string): k is ListName => (LISTS as readonly string[]).includes(k);

/** Only `usage` is coarsened (usageKey), so its meters' small moves send nothing. */
export function homeSent(value: Record<string, unknown>): HomeSent {
  const fields = new Map<string, string>(), rows: HomeSent["rows"] = new Map();
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    if (isList(k) && Array.isArray(v)) rows.set(k, new Map((v as Row[]).map(r => [r.id, JSON.stringify(r)])));
    else fields.set(k, JSON.stringify(k === "usage" ? usageKey(v as Usage | null) : v));
  }
  return { fields, rows };
}

/** What moved between two values, or null when nothing did. */
export function homePart(was: HomeSent, now: HomeSent, value: Record<string, unknown>, seq: number): HomePart | null {
  const out: HomePart = { part: true, seq, fields: {}, gone: [], rows: {} };
  for (const [k, text] of now.fields) if (was.fields.get(k) !== text) out.fields[k] = value[k];
  for (const k of was.fields.keys()) if (!now.fields.has(k) && !now.rows.has(k as ListName)) out.gone.push(k);
  for (const [k, after] of now.rows) {
    const before = was.rows.get(k);
    if (!before) { out.fields[k] = value[k]; continue; }
    const set = (value[k] as Row[]).filter(r => before.get(r.id) !== after.get(r.id));
    const gone = [...before.keys()].filter(id => !after.has(id));
    // The client keeps its order and adds new rows last: a list in another order goes whole.
    const order = [...before.keys()].filter(id => after.has(id)).concat(set.filter(r => !before.has(r.id)).map(r => r.id));
    if (order.length !== after.size || [...after.keys()].some((id, i) => id !== order[i])) out.fields[k] = value[k];
    else if (set.length || gone.length) out.rows[k] = { set, gone };
  }
  for (const k of was.rows.keys()) if (!now.rows.has(k) && !now.fields.has(k)) out.gone.push(k);
  return Object.keys(out.fields).length || out.gone.length || Object.keys(out.rows).length ? out : null;
}

/** The held value with a part put on it. Everything that didn't move keeps its identity, so nothing drawn from it redraws. */
export function applyHomePart<T extends Record<string, unknown>>(held: T, part: { fields: Record<string, unknown>; gone: string[]; rows: Partial<Record<ListName, RowsPart>> }): T {
  const next: Record<string, unknown> = { ...held, ...part.fields };
  for (const k of part.gone) delete next[k];
  for (const k of LISTS) {
    const p = part.rows[k]; if (!p) continue;
    const moved = new Map(p.set.map(r => [r.id, r])), gone = new Set(p.gone);
    const kept = ((held[k] ?? []) as Row[]).filter(r => !gone.has(r.id)).map(r => { const n = moved.get(r.id); moved.delete(r.id); return n ?? r; });
    next[k] = [...kept, ...moved.values()];
  }
  return next as T;
}
