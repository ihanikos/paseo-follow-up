import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import { archiveReviewViewSchema } from "./archive-review";
import { STILL_NEEDED_MAX } from "./still-needed-setting";

/**
 * What another plugin needs the developer for (`follow.attention-set`, invariant 262
 * `another-plugin-s-ask-is-one-needs-you-row`): a plugin hands Follow-up the few things only a person can fix (a guard
 * that couldn't resume, a disk nearly full), and each shows as one Needs-you row with one button that runs the owning
 * plugin's own RPC. Follow-up never names a caller: a plugin is its id, and the row says what the plugin wrote.
 *
 * - Each call replaces that source's whole set; `[]` clears it. Source plus key dedupes.
 * - Every item expires `ttlMs` after the call unless the source sends it again, so a plugin that stops can't leave a
 *   row behind.
 * - An item about a workspace Follow-up tracks is that workspace's Needs-you item (`Workspace.alerts`); any other (no
 *   workspace, or one Follow-up doesn't track) is a Home-level row at the head of Needs you, never a made-up workspace.
 * - The button calls `action.plugin`/`action.rpc` with `action.input` from Follow-up's server, only when the plugin is
 *   the source. A failed call shows on the row; the row stays until the source clears it.
 * - `opens: "link"`: the RPC answers `{ url }` (https only) and the press opens it in the browser; an agent's press
 *   gets the url as text. `field`: one input on the row, its value merged into the input under `field.name` for that
 *   one call and never kept (every value is treated as a secret). `dismissRpc`: the row's Remove also tells the plugin.
 *
 * Pure: the worker (server/alerts.ts) holds the sets, and every surface reads these helpers.
 */

export const ALERT_TTL = { min: 60_000, max: 3_600_000, default: 900_000 } as const;
export const ALERT_ITEMS_MAX = 20;
/** Most sources Follow-up keeps at once; a new source past it replaces the one heard from longest ago. */
export const ALERT_SOURCES_MAX = 32;
const ACTION_INPUT_BYTES = 4096;
/** The longest line one of Follow-up's own rows holds. */
export const ROW_DETAIL_MAX = 700;

export const pluginIdSchema = lazySchema(() => z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/));
const words = (max: number) => z.string().trim().min(1).max(max);

/** Longest value a row's field takes (a pasted code or link). */
export const FIELD_VALUE_MAX = 4000;
/** Longest link a button may open. */
export const LINK_MAX = 4000;
const rpcName = () => z.string().trim().min(1).max(120);
const fieldSchema = lazySchema(() => z.strictObject({
  /** The key the value goes under in the action's input. */
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/),
  label: words(40),
  placeholder: z.string().trim().max(80).optional(),
  /** Masked as typed. Masked or not, the value is never kept, logged or echoed. */
  secret: z.boolean().optional(),
  /** The button's words once the field has text ("Finish"); `action.label` stays the words while it is empty. */
  submitLabel: words(40).optional(),
}));
export type AlertField = z.infer<typeof fieldSchema>;
const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const actionSchema = lazySchema(() => z.strictObject({
  label: words(40), plugin: pluginIdSchema, rpc: rpcName(),
  input: z.unknown().optional(),
  /** "link": the RPC answers `{ url }` (https), and the press opens it. */
  opens: z.literal("link").optional(),
  /** One input on the row, merged into `input` under `field.name` for that one call. */
  field: fieldSchema.optional(),
  /** Called (same plugin) when the developer or an agent removes the row; without it Remove only hides the row. */
  dismissRpc: rpcName().optional(),
}).refine(a => a.input === undefined || jsonBytes(a.input) <= ACTION_INPUT_BYTES, `action.input must be JSON of at most ${ACTION_INPUT_BYTES} bytes`)
  .refine(a => !a.field || a.input === undefined || isPlainObject(a.input), "With a field, action.input must be an object (the value is added under field.name)."));

const jsonBytes = (value: unknown): number => {
  try {
    const s = JSON.stringify(value);
    if (s === undefined) return Infinity;
    // UTF-8 length without Buffer (shared code also runs in the app).
    let n = 0;
    for (const ch of s) { const c = ch.codePointAt(0)!; n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; }
    return n;
  } catch { return Infinity; }
};

export const alertItemSchema = lazySchema(() => z.strictObject({
  key: words(120),
  workspaceId: z.string().min(1).max(200).optional(),
  agentId: z.string().min(1).max(200).optional(),
  title: words(120),
  detail: z.string().trim().max(240).optional(),
  severity: z.enum(["warning", "critical"]),
  action: actionSchema.optional(),
}));

/** The contract (~/attention-contract.md): fixed; adopters code against it. */
export const attentionSetInput = lazySchema(() => z.strictObject({
  source: pluginIdSchema,
  ttlMs: z.number().int().min(ALERT_TTL.min).max(ALERT_TTL.max).optional(),
  items: z.array(alertItemSchema).max(ALERT_ITEMS_MAX),
}).refine(i => new Set(i.items.map(x => x.key)).size === i.items.length, "Each item's key must be unique within the set.")
  .refine(i => i.items.every(x => !x.action || x.action.plugin === i.source), "An item's action must call the plugin that sends it (action.plugin equals source)."));
export type AttentionSetInput = z.infer<typeof attentionSetInput>;
export const attentionSetOutput = lazySchema(() => z.object({ accepted: z.number().int(), expiresAt: z.string() }));

/** One item as Follow-up keeps it. `since` is when it first came (a resend keeps it); `failed`, the button's last failure. */
/** An old ask in the Still needed? row (shared/still-needed.ts), by its id in shared/outdated-closes.ts: a workspace's question or an agent's card. */
export const stillNeededAskSchema = lazySchema(() => z.object({
  id: z.string(), workspaceId: z.string().nullable(), agentId: z.string().nullable(), questionId: z.string().nullable(), title: z.string(),
  /** What is under its title, in the worker's words: "Parcels", a middle dot, "asked 3 weeks ago", and what is known about it on a line of its own. */
  where: z.string(),
}));
export type StillNeededAsk = z.infer<typeof stillNeededAskSchema>;
export const alertSchema = lazySchema(() => z.object({
  source: pluginIdSchema, key: z.string().max(120),
  workspaceId: z.string().max(200).nullable(), agentId: z.string().max(200).nullable(),
  // A plugin sends at most 240 characters; Follow-up's own rows (a secret's whole reason) hold more.
  title: z.string().max(120), detail: z.string().max(ROW_DETAIL_MAX).nullable(),
  severity: z.enum(["warning", "critical"]),
  action: z.object({ label: z.string().max(40), plugin: pluginIdSchema, rpc: z.string().max(120), input: z.unknown().optional(),
    opens: z.literal("link").optional(), field: z.object({ name: z.string().max(64), label: z.string().max(40), placeholder: z.string().max(80).optional(), secret: z.boolean().optional(), submitLabel: z.string().max(40).optional() }).optional(),
    dismissRpc: z.string().max(120).optional() }).nullable(),
  since: z.string(), expiresAt: z.string(),
  failed: z.object({ at: z.string(), text: z.string().max(300) }).nullable().default(null),
  /** A Home row's or the Assistant's own row's Reply (shared/item-reply.ts), stamped by the worker: somebody can answer it, and when the developer last did. */
  canReply: z.boolean().optional(), repliedAt: z.string().optional(),
  /**
   * Follow-up's own Still needed? row only (shared/still-needed.ts, one-row-for-old-tasks): the quiet tasks its expand
   * lists, each with Keep and Drop. Never set from another plugin's call (applySet builds no such field).
   */
  tasks: z.array(z.object({ workspaceId: z.string().max(200), workspaceTitle: z.string().max(2000), obligationId: z.string().max(200), revision: z.number().int().nonnegative(), title: z.string().max(2000), quietDays: z.number().int().nonnegative(), repliedAt: z.string().optional(), ask: stillNeededAskSchema.optional() })).max(50).optional(),
  /** The same row's old asks (old-asks-join-still-needed), each drawn whole. */
  asks: z.array(stillNeededAskSchema).max(STILL_NEEDED_MAX).optional(),
  /** Follow-up's own weekly archive review only (shared/archive-review.ts): the card. Never set from another plugin's call. */
  review: archiveReviewViewSchema.optional(),
}));
export type Alert = z.infer<typeof alertSchema>;

/** An alert's id across sources: `<source>/<key>`. */
export const alertId = (a: Pick<Alert, "source" | "key">) => `${a.source}/${a.key}`;
/** The Needs-you item key for a workspace's alert (`dismiss_item`, `Workspace.dismissed`). */
export const alertNeedKey = (a: Pick<Alert, "source" | "key">) => `alert:${alertId(a)}`;
/** Parses `alert:<source>/<key>` or `<source>/<key>`. */
export function parseAlertId(id: string): { source: string; key: string } | null {
  const m = /^(?:alert:)?([a-z0-9][a-z0-9-]{0,63})\/(.+)$/.exec(id);
  return m ? { source: m[1]!, key: m[2]! } : null;
}

/** Live: not past its expiry at `now`. */
export const alertLive = (a: Pick<Alert, "expiresAt">, now: number) => Date.parse(a.expiresAt) > now;

/** Critical first, then the oldest: the order rows and the agent's list read. */
export const alertOrder = (a: Alert, b: Alert) =>
  Number(b.severity === "critical") - Number(a.severity === "critical") || a.since.localeCompare(b.since) || alertId(a).localeCompare(alertId(b));

/**
 * One source's call applied to what is held: every item of that source goes, the call's items come in with
 * `expiresAt = now + ttl`. An item sent again (same source and key) keeps its `since`, and its `failed` while it reads
 * the same (a new title is a new fact, so the old failure no longer describes it). Other sources' items are untouched.
 */
export function applySet(held: readonly Alert[], input: AttentionSetInput, now: number): Alert[] {
  const ttl = input.ttlMs ?? ALERT_TTL.default;
  const expiresAt = new Date(now + ttl).toISOString();
  const before = new Map(held.filter(a => a.source === input.source).map(a => [a.key, a]));
  const next = input.items.map((i): Alert => {
    const was = before.get(i.key);
    const same = !!was && was.title === i.title && was.severity === i.severity;
    return {
      source: input.source, key: i.key, workspaceId: i.workspaceId ?? null, agentId: i.agentId ?? null,
      title: i.title, detail: i.detail?.trim() || null, severity: i.severity,
      action: i.action ? { label: i.action.label, plugin: i.action.plugin, rpc: i.action.rpc, ...(i.action.input !== undefined ? { input: i.action.input } : {}),
        ...(i.action.opens ? { opens: i.action.opens } : {}), ...(i.action.field ? { field: i.action.field } : {}), ...(i.action.dismissRpc ? { dismissRpc: i.action.dismissRpc } : {}) } : null,
      since: was?.since ?? new Date(now).toISOString(), expiresAt,
      failed: same ? was!.failed : null,
    };
  });
  return [...held.filter(a => a.source !== input.source), ...next];
}

/**
 * What a Home-level row says. Its title is what the plugin wrote; the line is its detail, the workspace it names when
 * Follow-up doesn't track it, and a failed button's reason. The plugin's id stays in the screen-reader label only.
 */
/** Why the item's button failed, as every surface says it (its row, the card that carries it). */
export const alertFailed = (a: Pick<Alert, "failed">): string | null => a.failed ? `Didn't work: ${a.failed.text}` : null;
export function alertRowWords(a: Alert, workspaceTitle?: string | null): { title: string; line: string | null; failed: string | null; label: string } {
  const where = a.workspaceId ? (workspaceTitle ? `In ${workspaceTitle}` : null) : null;
  const line = [a.detail, where].filter(Boolean).join(" · ") || null;
  const failed = alertFailed(a);
  const label = [a.severity === "critical" ? `Urgent: ${a.title}` : a.title, line, failed, a.source === "follow-up" ? null : `From the ${a.source} plugin`].filter(Boolean).join(". ");
  return { title: a.title, line, failed, label };
}

/** A failed call's reason, as one short sentence for the row. */
export function actionFailure(result: { status: "absent"; reason: string } | { status: "unknown"; reason: string; message: string }, plugin: string): string {
  if (result.status === "absent") return result.reason === "no-method" ? `${plugin} is too old for this button. Open it to fix this there.` : `${plugin} isn't running. Open it to fix this there.`;
  if (result.reason === "timeout") return `${plugin} didn't answer in time.`;
  const m = result.message.replace(/\s+/g, " ").trim();
  return (m.length > 200 ? `${m.slice(0, 199)}…` : m) || `${plugin} couldn't do it.`;
}

/** The input one press sends: `action.input`, plus the field's value under its name when one was typed. */
export function pressInput(action: NonNullable<Alert["action"]>, value: string | undefined): unknown {
  const base = action.input ?? {};
  if (value === undefined || !action.field) return base;
  return { ...(isPlainObject(base) ? base : {}), [action.field.name]: value };
}

/** Hides every copy of a typed value in `text` (a plugin's error may echo its input): the value never reaches a row, a result or a log. */
export function withoutValue(text: string, value: string | undefined): string {
  if (!value) return text;
  let out = text;
  for (const v of new Set([value, value.trim(), encodeURIComponent(value), JSON.stringify(value).slice(1, -1)])) if (v) out = out.split(v).join("[hidden]");
  return out;
}

/** A link a button may open: https, at most LINK_MAX long. Anything else is null. */
export function safeLink(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > LINK_MAX) return null;
  try { const u = new URL(value); return u.protocol === "https:" && !!u.hostname ? u.toString() : null; } catch { return null; }
}

/**
 * What a link button's reply means: the url to open, or why nothing opens. A reply without a url is fine when a field
 * value went with the call (the plugin took the input instead). A url that carries the typed value is refused, so the
 * value can't come back as a link.
 */
export function linkReply(reply: unknown, plugin: string, value: string | undefined): { url: string } | { url: null; failed: string | null } {
  const raw = isPlainObject(reply) ? reply.url : undefined;
  if (raw === undefined || raw === null) return { url: null, failed: value ? null : `${plugin} didn't send a link.` };
  const url = safeLink(raw);
  if (!url) return { url: null, failed: `${plugin} sent a link that isn't https, so it wasn't opened.` };
  if (value && (url.includes(value) || url.includes(encodeURIComponent(value)))) return { url: null, failed: `${plugin} sent back what you typed in its link, so it wasn't opened.` };
  return { url };
}

/**
 * What the button is while the field holds `value`: empty, it is the action (`action.label`, and a link button opens
 * its link); with text, it submits the field (`field.submitLabel`, else `fallback`, the app's "Submit") and opens
 * nothing. Enter in the field presses the same button.
 */
export function pressShape(action: { label: string; opens?: "link"; field?: { submitLabel?: string } }, value: string, fallback: string): { label: string; link: boolean; submits: boolean } {
  const submits = !!action.field && !!value.trim();
  return { label: submits ? action.field!.submitLabel ?? fallback : action.label, link: action.opens === "link" && !submits, submits };
}
