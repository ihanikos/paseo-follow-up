import { z } from "zod";
import type { ReadTool } from "./brief-sources";
import { lazySchema } from "./lazy-schema";

/**
 * A source's saved steps (docs/morning-brief.md#ask): what Follow-up reads from it, as data. Plain code runs them every
 * morning; a model only writes them, once, and again when one breaks.
 *
 * - `args` always holds the last values used, so every step can run as it is.
 * - `from` says where a value comes from: an earlier step's reply (`step`, `path`), or the clock (`time`). Follow-up's
 *   own code finds both by looking for the value; a model never names one, so an id can only be one the server gave.
 * - `was` is set when the value sits inside a longer text (a query): the words the model wrote, which never change. That
 *   text is built anew each time from `wrote`, the arguments as the model wrote them, all its parts at once, so two
 *   dates in one query stay two. `is` is what a looked-up part is now.
 * - A normal morning runs the `read` steps. The `lookup` steps run again only when a read fails or the steps are old.
 */
export type Path = (string | number)[];
export type PlanRef = { at: Path; was?: string; is?: string } & ({ step: number; path: Path } | { time: "since" | "now"; as: TimeShape });
export type TimeShape = "date-time" | "date" | "seconds" | "milliseconds";
export type PlanStep = { use: "lookup" | "read"; tool: string; args: Record<string, unknown>; wrote?: Record<string, unknown>; from?: PlanRef[] };
/** `says`: what it reads, in the model's one plain line. */
export type SourcePlan = { v: 2; at: string; hash: string; says: string | null; steps: PlanStep[] };

/** Steps kept per source, and references per step. */
export const PLAN_STEPS_MAX = 9;
/** How deep a value may sit in a reply, and values one call takes from earlier ones. */
const PATH_MAX = 12, REFS_MAX = 20, KEY_MAX = 200, ARG_TEXT_MAX = 500;
const path = lazySchema(() => z.array(z.union([z.string().max(200), z.number().int().nonnegative()])).max(PATH_MAX));
export const planStepSchema = lazySchema(() => z.object({
  use: z.enum(["lookup", "read"]), tool: z.string().max(200), args: z.record(z.string(), z.unknown()), wrote: z.record(z.string(), z.unknown()).optional(),
  from: z.array(z.union([
    z.object({ at: path, was: z.string().max(200).optional(), is: z.string().max(ARG_TEXT_MAX).optional(), step: z.number().int().nonnegative(), path }),
    z.object({ at: path, was: z.string().max(200).optional(), time: z.enum(["since", "now"]), as: z.enum(["date-time", "date", "seconds", "milliseconds"]) }),
  ])).max(REFS_MAX).optional(),
}));

/**
 * A reply as data: its JSON, or one JSON a line (a server that answers in several text blocks). Any other text is its
 * words, each under its own name, so an id a plain sentence gives counts too and is gone once the text no longer says it.
 */
export function replyJson(text: string): unknown {
  const json = (s: string): unknown => { try { const v: unknown = JSON.parse(s); return v !== null && typeof v === "object" ? v : undefined; } catch { return undefined; } };
  const whole = json(text);
  if (whole !== undefined) return whole;
  const lines = text.split("\n").filter(l => l.trim()).map(json);
  if (lines.length && !lines.includes(undefined)) return lines;
  const words = text.split(/[\s"'`,;|=()<>[\]{}]+/).map(w => w.replace(/^[:*]+|[.:*]+$/g, "")).filter(w => w && w.length <= 200);
  return { words: Object.fromEntries(words.slice(0, 5_000).map(w => [w, w])) };
}

/** Every text and number in a value with its path, in order; bounded, so a huge reply can't stall the worker. */
function* leaves(v: unknown, at: Path = [], budget = { left: 20_000 }): Generator<{ path: Path; value: string | number }> {
  if (budget.left-- <= 0 || at.length > 12) return;
  if (typeof v === "string" || typeof v === "number") { yield { path: at, value: v }; return; }
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) yield* leaves(v[i], [...at, i], budget); return; }
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) yield* leaves(x, [...at, k], budget);
}
/** Every text in a value, its keys too, at any depth: what an argument could carry, or a reply could offer. */
export function texts(v: unknown): string[] {
  const out: string[] = []; const todo: unknown[] = [v];
  while (todo.length) {
    const x = todo.pop();
    if (typeof x === "string") out.push(x);
    else if (x && typeof x === "object") { if (!Array.isArray(x)) out.push(...Object.keys(x)); for (const y of Object.values(x)) todo.push(y); }
  }
  return out;
}
/** Where a reply holds exactly this value (the shallowest place), or null. */
export function findValue(reply: unknown, value: string | number): Path | null {
  let best: Path | null = null;
  for (const l of leaves(reply)) if (String(l.value) === String(value) && (!best || l.path.length < best.length)) best = l.path;
  return best;
}
export const valueAt = (v: unknown, p: Path): unknown => p.reduce<unknown>((x, k) => x !== null && typeof x === "object" && Object.prototype.hasOwnProperty.call(x, k) ? (x as Record<string | number, unknown>)[k] : undefined, v);
function putAt<T extends Record<string, unknown>>(root: T, p: Path, value: unknown): T {
  const [k, ...rest] = p;
  if (k === undefined) return root;
  const copy = (Array.isArray(root) ? [...root] : { ...root }) as Record<string | number, unknown>;
  copy[k] = rest.length ? putAt((copy[k] ?? {}) as Record<string, unknown>, rest, value) : value;
  return copy as T;
}

// ---------- the clock ----------

export type Clock = { since: number; now: number };
const SECOND = 1_000;
export function timeText(ms: number, as: TimeShape): string | number {
  const iso = new Date(ms).toISOString();
  return as === "date" ? iso.slice(0, 10) : as === "seconds" ? Math.floor(ms / SECOND) : as === "milliseconds" ? ms : iso;
}
const DATES = /\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g;
/** Which moment a date the model wrote is: the window's start or its end, whole or as its day; null for any other date. */
function momentOf(text: string, clock: Clock): { time: "since" | "now"; as: TimeShape } | null {
  if (text.replace(DATES, "") !== "") return null;
  for (const time of ["since", "now"] as const) {
    if (text.length === 10) { if (text === timeText(clock[time], "date")) return { time, as: "date" }; }
    else if (Math.abs(Date.parse(text) - clock[time]) < SECOND) return { time, as: "date-time" };
  }
  return null;
}
function momentOfNumber(n: number, clock: Clock): { time: "since" | "now"; as: TimeShape } | null {
  for (const time of ["since", "now"] as const) {
    if (Math.abs(n - clock[time]) < SECOND) return { time, as: "milliseconds" };
    if (Math.abs(n - clock[time] / SECOND) < 1) return { time, as: "seconds" };
  }
  return null;
}

// ---------- saving a step ----------

/** An input that holds an id: its value must come from somewhere real (`ownValue`). */
export const isIdInput = (name: string) => /(?:^|_)(?:id|ids|uuid|guid|key|keys)$/i.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2"));
/** Whether `text` has `value` standing on its own, not inside a longer word, id or number. */
const alone = (value: string) => `(?<![\\w-]|\\d\\.)${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-]|\\.\\d)`;
const standsIn = (text: string, value: string) => value.trim() !== "" && new RegExp(alone(value)).test(text);
/** What a server says of its tools: their names, descriptions and inputs. */
const ownText = (t: ReadTool) => [t.name, t.description, ...Object.values(t.params ?? {}).flatMap(p => [p.description, ...(p.enum ?? []).map(String)])];
const allowed = (tool: ReadTool, input: string, value: string | number) => tool.params?.[input]?.enum?.some(e => String(e) === String(value)) ?? false;
/** An id the server itself offers: one of the input's allowed values, or one that stands in any of its read tools' text ("me", "the signed-in user's id is …"). */
const offeredId = (tools: readonly ReadTool[], tool: ReadTool, input: string, value: string | number) =>
  allowed(tool, input, value) || tools.some(t => ownText(t).some(x => standsIn(x, String(value))));

// Any address: with a scheme (http: alone counts, as a browser reads it), or starting with two slashes.
const ADDRESS = /(?:https?:|[a-z][a-z0-9+.-]*:[\\/]{2}|(?<!\S)[\\/]{2})[^\s"'<>]+/gi;
const isAddressInput = (name: string) => /(?:^|_)(?:url|urls|uri|uris|link|links|href|website|domain|host)$/i.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2"));
const bare = (s: string) => s.replace(/[.,;:!?)\]}]+$/, "");
/**
 * The first address in a call that nobody gave: neither a reply shown to the planner nor the tools' own text has exactly
 * it. Once a model has read a reply, an address it wrote itself could carry that text out: the server may open it.
 */
export function madeUpAddress(tools: readonly ReadTool[], args: Record<string, unknown>, replies: readonly string[]): string | null {
  const given = new Set<string>();
  for (const t of [...tools.flatMap(ownText), ...replies, ...replies.flatMap(r => texts(replyJson(r)))]) { given.add(t.trim()); for (const a of t.match(ADDRESS) ?? []) given.add(a).add(bare(a)); }
  const known = (a: string) => given.has(a) || given.has(bare(a));
  // Checked as written and as a URL parser reads it, which drops control characters ("h\tttps:").
  const plain = (s: string) => s.replace(/\p{Cc}/gu, "");
  for (const t of texts(args).flatMap(x => plain(x) === x ? [x] : [x, plain(x)])) {
    const found = t.match(ADDRESS) ?? [];
    // A value that is an address is one whole: words after a known one would travel with it.
    if (found.length && t.trim().startsWith(found[0]!) && !known(t.trim())) return t.trim();
    const other = found.find(a => !known(a)); if (other) return other;
  }
  for (const [k, v] of namedTexts(args)) if (isAddressInput(k) && v.trim() && !known(v.trim())) return v.trim();
  return null;
}
/** Each text of an argument with the name of the input it is under. */
function namedTexts(v: unknown, name = ""): [string, string][] {
  if (typeof v === "string") return [[name, v]];
  if (Array.isArray(v)) return v.flatMap(x => namedTexts(x, name));
  return v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => namedTexts(x, k)) : [];
}

/**
 * One call as a saved step: every id it shares with an earlier reply, and every time it takes from the clock, gets its
 * `from`. An id that is neither in a reply nor in the server's own text is refused with the input's name: a made-up id
 * is never sent. A plain word or number is only itself, even when a reply has it too ("open").
 */
export function toStep(use: PlanStep["use"], tool: ReadTool, tools: readonly ReadTool[], args: Record<string, unknown>, earlier: readonly { step: number; reply: unknown }[], clock: Clock): { ok: true; step: PlanStep } | { ok: false; input: string } {
  const from: PlanRef[] = [];
  const keyOf = (p: Path) => p.filter((k): k is string => typeof k === "string");
  for (const { path: at, value } of leaves(args)) {
    const names = keyOf(at);
    const input = names.at(-1) ?? "";
    const id = isIdInput(input);
    const text = String(value);
    const own = id ? offeredId(tools, tool, names[0] ?? input, value) : allowed(tool, names[0] ?? input, value);
    if (id) {
      const e = [...earlier].reverse().find(x => findValue(x.reply, value));
      if (e) from.push({ at, step: e.step, path: findValue(e.reply, value)! });
      else if (!own) return { ok: false, input };
      continue;
    }
    const when = typeof value === "number" ? momentOfNumber(value, clock) : momentOf(value, clock);
    if (when) { from.push({ at, ...when }); continue; }
    if (own || typeof value === "number" || !/\d/.test(text)) continue;
    // The whole value is an id a reply gave, under an id's name ("P1" as a priority is only itself).
    const e = [...earlier].reverse().find(x => { const p = findValue(x.reply, value); return p && isIdInput(keyOf(p).at(-1) ?? ""); });
    if (e && !(text.match(DATES) ?? []).length) { from.push({ at, step: e.step, path: findValue(e.reply, value)! }); continue; }
    // Times and ids inside a longer text (a query). Only ids long enough not to match by chance.
    const parts = new Map<string, PlanRef>();
    for (const d of text.match(DATES) ?? []) { const m = momentOf(d, clock); if (m) parts.set(d, { at, was: d, ...m }); }
    for (const x of [...earlier].reverse()) for (const l of leaves(x.reply)) {
      const part = String(l.value);
      if (part.length >= 4 && part.length <= KEY_MAX && /\d/.test(part) && !parts.has(part) && isIdInput(keyOf(l.path).at(-1) ?? "") && standsIn(text, part)) parts.set(part, { at, was: part, is: part, step: x.step, path: l.path });
    }
    from.push(...parts.values());
  }
  const kept = from.filter(f => !("path" in f) || f.path.every(k => typeof k === "number" || k.length <= KEY_MAX)).slice(0, REFS_MAX);
  return { ok: true, step: { use, tool: tool.name, args, ...(kept.some(f => f.was !== undefined) ? { wrote: args } : {}), ...(kept.length ? { from: kept } : {}) } };
}

// ---------- running saved steps ----------

/**
 * The step with today's values. A time is today's. An id keeps its value while the new reply still has it (a reordered
 * list never switches someone to another one), else it is what the reply holds at `path` now; null: neither.
 */
export function withValues(step: PlanStep, replies: ReadonlyMap<number, unknown>, clock: Clock): PlanStep | null {
  let args = step.args;
  const from: PlanRef[] = []; const inText = new Map<string, { at: Path; parts: Map<string, string> }>();
  for (const ref of step.from ?? []) {
    const before = ref.was === undefined ? valueAt(args, ref.at) : ref.is ?? ref.was;
    let next: unknown = before;
    if ("time" in ref) next = timeText(clock[ref.time], ref.as);
    else if (replies.has(ref.step)) {
      const reply = replies.get(ref.step);
      if (!(typeof before === "string" || typeof before === "number") || !findValue(reply, before)) next = valueAt(reply, ref.path);
      if (typeof next !== "string" && typeof next !== "number") return null;
    }
    if (ref.was === undefined) { args = putAt(args, ref.at, next); from.push(ref); continue; }
    const key = JSON.stringify(ref.at);
    if (!inText.has(key)) inText.set(key, { at: ref.at, parts: new Map() });
    inText.get(key)!.parts.set(ref.was, String(next));
    from.push("time" in ref ? ref : { ...ref, is: String(next) });
  }
  for (const { at, parts } of inText.values()) {
    const wrote = valueAt(step.wrote ?? step.args, at);
    if (typeof wrote !== "string") return null;
    const any = [...parts.keys()].sort((a, b) => b.length - a.length).map(alone).join("|");
    args = putAt(args, at, wrote.replace(new RegExp(any, "g"), was => parts.get(was) ?? was));
  }
  return { ...step, args, ...(from.length ? { from } : {}) };
}

/** Why a step wasn't run: the reply it takes a value from no longer has one. */
export const VALUE_GONE = "What it needs from an earlier step isn't there any more.";
export type StepResult = { step: number; tool: string; args: Record<string, unknown>; reply: string; error: string | null };
/**
 * The saved steps, run by plain code: the reads with today's times; `lookups` also runs the lookups first, in order,
 * and takes their new values. `call` is the one read (checked and read-only on its own). Returns the steps as run, to keep.
 */
export async function runSteps(steps: readonly PlanStep[], opts: { clock: Clock; lookups: boolean; call: (tool: string, args: Record<string, unknown>) => Promise<string> }): Promise<{ steps: PlanStep[]; reads: StepResult[]; broken: StepResult | null }> {
  const replies = new Map<number, unknown>();
  const out = [...steps];
  const one = async (i: number): Promise<StepResult> => {
    const step = withValues(steps[i], replies, opts.clock);
    if (!step) return { step: i, tool: steps[i].tool, args: steps[i].args, reply: "", error: VALUE_GONE };
    out[i] = step;
    try { return { step: i, tool: step.tool, args: step.args, reply: await opts.call(step.tool, step.args), error: null }; }
    catch (e) { return { step: i, tool: step.tool, args: step.args, reply: "", error: String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200) }; }
  };
  if (opts.lookups) for (let i = 0; i < steps.length; i++) if (steps[i].use === "lookup") {
    const r = await one(i);
    if (r.error) return { steps: out, reads: [], broken: r };
    replies.set(i, replyJson(r.reply));
  }
  const reads = await Promise.all(steps.flatMap((s, i) => s.use === "read" ? [one(i)] : []));
  return { steps: out, reads, broken: reads.find(r => r.error) ?? null };
}
