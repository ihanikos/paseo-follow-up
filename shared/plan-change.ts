/**
 * What a planned agent action returns (invariant 264, `a-planned-action-returns-only-what-changes`): the dry run shows
 * the rows the change touches as they are now, and the confirm shows each changed value before → after. Neither
 * echoes a whole settings config: set_pr_workflow once echoed every repository's Shipping PRs row twice per change.
 * A before or a result this small is shown whole, as it always was.
 */
export const PLAN_WHOLE_MAX = 1_500;
/** At most this many changed values; the rest are counted. */
export const PLAN_CHANGES_MAX = 40;
/** A value longer than this (as JSON) is cut. */
const VALUE_MAX = 300;
/** Fields that name a row in a list, in the order a row is keyed by. */
const ROW_KEYS = ["repo", "id", "key", "agentId", "workspaceId", "name", "version"] as const;

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const jsonSize = (v: unknown): number => JSON.stringify(v ?? null)?.length ?? 0;
const rowKey = (row: unknown): string | null => {
  if (!record(row)) return null;
  for (const k of ROW_KEYS) if (typeof row[k] === "string" || typeof row[k] === "number") return String(row[k]);
  return null;
};
export const clip = (v: unknown): unknown => { const text = JSON.stringify(v ?? null); return text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX - 1)}…` : v; };

/** Every string an input names (a repository, an id, a key), lower-cased, a few levels deep. */
function named(input: unknown, out = new Set<string>(), depth = 0): Set<string> {
  if (depth > 3) return out;
  if (typeof input === "string" && input.trim()) out.add(input.trim().toLowerCase());
  else if (Array.isArray(input)) for (const v of input) named(v, out, depth + 1);
  else if (record(input)) for (const v of Object.values(input)) named(v, out, depth + 1);
  return out;
}

/**
 * The part of `before` a change touches: list rows named by a value of the input (a row whose repo, id or key the
 * input names) and fields the input sets by name, nested objects searched once. What it leaves out is counted under
 * `unchanged`, so the agent knows there is more and can read it with the read tool.
 */
export function touchedBefore(before: unknown, input: Record<string, unknown>): unknown {
  if (jsonSize(before) <= PLAN_WHOLE_MAX || !record(before)) return before;
  const names = named(input); const keys = new Set(Object.keys(input));
  let left = 0;
  const pick = (from: Record<string, unknown>, depth: number): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(from)) {
      if (Array.isArray(v)) {
        const rows = v.filter(row => { const key = rowKey(row); return key !== null && names.has(key.toLowerCase()); });
        if (rows.length) out[k] = rows;
        left += v.length - rows.length;
      } else if (keys.has(k)) out[k] = v;
      else if (record(v) && depth < 1) { const sub = pick(v, depth + 1); if (Object.keys(sub).length) out[k] = sub; else left++; }
      else left++;
    }
    return out;
  };
  const shown = pick(before, 0);
  return left ? { ...shown, unchanged: `${left} more ${left === 1 ? "row or field" : "rows and fields"} this change doesn't touch` } : shown;
}

export type Changed = { at: string; before: unknown; after: unknown };
/** Each value that differs, by path: `repos[acme/app].review`. Lists of keyed rows match by key, not position. */
export function changedValues(before: unknown, after: unknown, at = "", out: Changed[] = []): Changed[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return out;
  const here = at || "(all)";
  if (Array.isArray(before) && Array.isArray(after)) {
    const keyed = [...before, ...after].every(row => rowKey(row) !== null);
    if (keyed) {
      const was = new Map(before.map(row => [rowKey(row)!, row])); const now = new Map(after.map(row => [rowKey(row)!, row]));
      for (const key of new Set([...was.keys(), ...now.keys()])) changedValues(was.get(key) ?? null, now.get(key) ?? null, `${at}[${key}]`, out);
      return out;
    }
    if (before.length === after.length) { before.forEach((row, i) => changedValues(row, after[i], `${at}[${i}]`, out)); return out; }
    out.push({ at: here, before, after }); return out;
  }
  if (record(before) && record(after)) {
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) changedValues(before[k] ?? null, after[k] ?? null, at ? `${at}.${k}` : k, out);
    return out;
  }
  out.push({ at: here, before, after });
  return out;
}

/**
 * A confirmed planned action's result: small results whole; otherwise the values that changed against what the read
 * showed just before it ran, capped. Without a before (a tool with no read of its own), the result as it is.
 */
export function confirmedResult(tool: string, before: unknown, result: unknown): unknown {
  if (jsonSize(result) <= PLAN_WHOLE_MAX) return result;
  // Without a before to compare with, the result goes on as it is: the reply's own bounding (`boundReply`) still fits it
  // to TOOL_BUDGET, and a workspace in it comes as workspace_status's summary.
  if (before === undefined || before === null) return result;
  const all = changedValues(before, result);
  const changed = all.slice(0, PLAN_CHANGES_MAX).map(c => ({ at: c.at, before: clip(c.before), after: clip(c.after) }));
  return { done: true, tool, changed, ...(all.length > changed.length ? { more: all.length - changed.length } : {}), ...(all.length ? {} : { note: "Nothing changed." }) };
}
