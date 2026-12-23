import { clipText } from "./clip-text";
import { z } from "zod";
import { lazySchema } from "./lazy-schema";

/**
 * Secret requests (docs/needs-you.md#secret-requests, invariants 459 and 460): an agent asks for a secret with
 * `request_secrets`, and each secret it names is one Follow-up Needs-you row with a masked field (the row field another
 * plugin's ask uses, shared/alerts.ts `field`). Write puts the value in a 0600 file on the agent's host through the
 * kit's secret core, the same store and layout as Attach Secrets, and the agent gets only the path.
 *
 * The value is in the field, the one press's input (`follow.alert-act`'s `value`) and the file. Nothing here holds it:
 * a request records the name, kind, who asked and why, and after Write the path.
 *
 * Inspired by the Blind Secrets plugin (https://paseo.sh/plugins/grigoreo-fox/blind-secrets).
 */

/** The row key's prefix: `follow-up/secret:<request id>`. */
export const SECRET_KEY_PREFIX = "secret:";
export const SECRET_SOURCE = "follow-up";
/** The press's RPC: handled inside Follow-up, never reachable from another plugin or an agent. */
export const SECRET_WRITE_RPC = "follow.secret-write";
export const SECRET_KINDS = ["text", "pem", "json"] as const;
export type SecretKind = (typeof SECRET_KINDS)[number];
/** At most this many secrets in one ask. */
export const SECRETS_PER_ASK = 8;

/** How long a written secret's file lives (Settings -> Agents); every one also goes when its workspace is archived. */
export const SECRET_LIFETIMES = ["1d", "7d", "30d", "archive"] as const;
export type SecretLifetime = (typeof SECRET_LIFETIMES)[number];
export const DEFAULT_SECRET_LIFETIME: SecretLifetime = "30d";
const DAY = 24 * 60 * 60_000;
/** "archive": no day count, so the store's lifetime is ten years and the archive removes it. */
export const secretLifetimeMs = (l: SecretLifetime): number => ({ "1d": DAY, "7d": 7 * DAY, "30d": 30 * DAY, archive: 3650 * DAY })[l];
export const secretLifetimeOf = (v: unknown): SecretLifetime => (SECRET_LIFETIMES as readonly string[]).includes(v as string) ? v as SecretLifetime : DEFAULT_SECRET_LIFETIME;

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const secretAskSchema = lazySchema(() => z.strictObject({
  name: z.string().regex(NAME, "A secret's name is letters, digits and _ (STRIPE_SECRET_KEY), starting with a letter or _, at most 64."),
  kind: z.enum(SECRET_KINDS).optional(),
  label: z.string().trim().min(1).max(60).optional(),
}));
export const requestSecretsInput = lazySchema(() => z.strictObject({
  agentId: z.string().min(1).max(200),
  why: z.string().trim().min(1).max(300),
  secrets: z.array(secretAskSchema).min(1).max(SECRETS_PER_ASK)
    .refine(s => new Set(s.map(x => x.name)).size === s.length, "Each secret's name once."),
}));
export type RequestSecretsInput = z.infer<typeof requestSecretsInput>;
export const secretRequestSchema = lazySchema(() => z.object({
  id: z.string().regex(/^[a-z0-9]{6,32}$/),
  workspaceId: z.string().max(200), agentId: z.string().max(200),
  /** Who asked: the workspace's main agent or a contributor (the row names a contributor). */
  askedBy: z.enum(["main", "contributor"]), agentTitle: z.string().max(120).nullable(),
  name: z.string().regex(NAME), kind: z.enum(SECRET_KINDS), label: z.string().max(60).nullable(),
  why: z.string().max(300),
  askedAt: z.string(),
  state: z.enum(["open", "written", "declined", "closed"]),
  settledAt: z.string().nullable(),
  /** After Write: the file. Never the value. */
  path: z.string().max(1000).nullable(),
  /** Why it closed without a file: "removed", "workspace archived". */
  reason: z.string().max(200).nullable(),
}));
export type SecretRequest = z.infer<typeof secretRequestSchema>;
export const secretRequestsFile = lazySchema(() => z.object({ version: z.literal(1), requests: z.array(secretRequestSchema).max(500) }));

export const isSecretRowKey = (key: string) => key.startsWith(SECRET_KEY_PREFIX);
export const secretRowKey = (id: string) => `${SECRET_KEY_PREFIX}${id}`;
/** The request id an alert id (`follow-up/secret:<id>`) or need key (`alert:follow-up/secret:<id>`) names, or null. */
export function secretRequestIdOf(id: string): string | null {
  const m = /^(?:alert:)?follow-up\/secret:([a-z0-9]{6,32})$/.exec(id);
  return m ? m[1]! : null;
}

const clip = (s: string, n: number) => clipText(s, n);

/** Where a request's value goes: this host by name and the store's folder as the row shows it (`~/.paseo/secrets`). */
export type SecretWhere = { host: string; root: string; /** The Assistant's own request. */ assistant?: boolean };

/**
 * The row's second line: who asked (every row, main agent or contributor), their why, and where the value goes: the
 * store's folder, a new folder Write draws its name for (so `...`), the file named after the secret, and the host by name.
 */
export function secretRowDetail(r: Pick<SecretRequest, "why" | "askedBy" | "agentTitle" | "kind" | "name">, where: SecretWhere): string {
  // Who asked, after the why: an agent's title is often a sentence of its own, so it reads as a name only after one.
  const who = where.assistant ? " Asked by the Assistant." : r.askedBy === "main" ? " Asked by the main agent." : ` Asked by ${r.agentTitle ?? "a contributor"}.`;
  const kind = r.kind === "pem" ? " PEM." : r.kind === "json" ? " JSON." : "";
  const fixed = `${who}${kind} Saved to ${where.root}/…/${r.name} on ${where.host}. The agent never sees the value.`;
  const why = clip(r.why.replace(/\s+/g, " ").trim(), 240 - fixed.length - 2);
  // The why is the agent's own words, often without a full stop; the fixed sentences follow it.
  return `${why}${/[.!?\u2026]$/.test(why) ? "" : "."}${fixed}`.slice(0, 240);
}

/** An open request as its Needs-you row (a Follow-up-owned alert with a masked field). */
export function secretRow(r: SecretRequest, where: SecretWhere) {
  return {
    key: secretRowKey(r.id), workspaceId: r.workspaceId, agentId: r.agentId,
    title: clip(r.label ? `${r.name} · ${r.label}` : r.name, 120),
    detail: secretRowDetail(r, where), severity: "warning" as const,
    action: { label: "Write", plugin: SECRET_SOURCE, rpc: SECRET_WRITE_RPC, input: { request: r.id },
      field: { name: "value", label: r.name, placeholder: r.label ? `Paste ${r.label}` : `Paste ${r.name}`, secret: true, submitLabel: "Write" } },
  };
}

/**
 * A PEM pasted into a one-line masked field arrives without its line breaks (a browser's password input drops them).
 * Puts them back: the BEGIN line, the body in 64-character lines, the END line and a final newline. Anything else is
 * returned as it came.
 */
export function restorePem(value: string): string {
  if (value.includes("\n")) return value;
  const m = /^\s*(-----BEGIN [A-Z0-9 ]+-----)\s*([A-Za-z0-9+/=\s]+?)\s*(-----END [A-Z0-9 ]+-----)\s*$/.exec(value);
  if (!m) return value;
  const body = m[2]!.replace(/\s+/g, "").match(/.{1,64}/g) ?? [];
  return `${m[1]}\n${body.join("\n")}\n${m[3]}\n`;
}

/** The path as the row and the agent's message show it: from ~ when under the home folder. */
export const shownPath = (path: string, home: string) => path.startsWith(home + "/") ? `~${path.slice(home.length)}` : path;
