type Issue = { code?: unknown; path?: unknown; message?: unknown; maximum?: unknown; minimum?: unknown; origin?: unknown };
/** A zod error's issues, or those in its message (a JSON array with `code` and `path`) after it crossed an RPC as text. */
function schemaIssues(error: unknown): Issue[] | null {
  if (error && typeof error === "object" && (error as { name?: unknown }).name === "ZodError" && Array.isArray((error as { issues?: unknown }).issues)) return (error as { issues: Issue[] }).issues;
  const raw = (error instanceof Error ? error.message : typeof error === "string" ? error : "").replace(/^Request failed:\s*/i, "").replace(/\s*requestType=\S+.*$/s, "").trim();
  if (!/^\[\s*\{/.test(raw) || !/"code"\s*:/.test(raw) || !/"path"\s*:/.test(raw)) return null;
  try { const parsed: unknown = JSON.parse(raw); return Array.isArray(parsed) ? parsed as Issue[] : null; } catch { return []; }
}
export const isSchemaError = (error: unknown): boolean => schemaIssues(error) !== null;
/**
 * The worker has no such RPC (an older Follow-up): the plugin process answers "Unknown RPC method: <name>". Only this
 * lets a caller fall back to what an older worker sends; a timeout or any other failure is a failure.
 */
export const isMissingMethod = (error: unknown, method: string): boolean =>
  (error instanceof Error ? error.message : typeof error === "string" ? error : "").includes(`Unknown RPC method: ${method}`);
function issueText(i: Issue): string {
  const where = Array.isArray(i.path) && i.path.length ? i.path.map(String).join(".") : "the request";
  const list = i.origin === "array", str = i.origin === "string";
  if (i.code === "too_big" && typeof i.maximum === "number") return list ? `${where} has more than ${i.maximum} items` : str ? `${where} is longer than ${i.maximum} characters` : `${where} is above ${i.maximum}`;
  if (i.code === "too_small" && typeof i.minimum === "number") return list ? `${where} needs at least ${i.minimum} item${i.minimum === 1 ? "" : "s"}` : str ? `${where} is too short` : `${where} is below ${i.minimum}`;
  if (i.code === "invalid_type") return `${where} is missing or the wrong type`;
  return `${where} isn't valid`;
}
/**
 * A schema validator's issue list as one plain sentence (invariant pr-scale-lists-batch-not-throw): what didn't fit,
 * never the JSON. The full issues go to the plugin log (`plainError`), not onto a card, a pill or a tool result.
 */
export function schemaErrorText(error: unknown): string {
  const issues = schemaIssues(error) ?? [];
  const parts = [...new Set(issues.slice(0, 3).map(issueText))];
  return parts.length ? `Follow-up couldn't finish this: ${parts.join("; ")}${issues.length > 3 ? `; +${issues.length - 3} more` : ""}. The details are in the plugin log.` : "Follow-up couldn't finish this: some data didn't fit what it expects. The details are in the plugin log.";
}
/** The error to throw to a person or an agent: a schema error becomes one plain sentence (its issues logged); others pass. */
export function plainError(error: unknown, log: (detail: string) => void = d => console.error(d)): unknown {
  if (!isSchemaError(error)) return error;
  log(`[follow-up] schema error: ${error instanceof Error ? error.message : String(error)}`.slice(0, 4000));
  return new Error(schemaErrorText(error));
}

/** RPC errors arrive as "Request failed: <reason> requestType=... code=..."; people only need the reason. */
export function errorText(error: unknown): string {
  if (isSchemaError(error)) return schemaErrorText(error);
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return raw.replace(/^Request failed:\s*/i, "").replace(/\s*requestType=\S+.*$/s, "").trim() || "Something went wrong. Try again.";
}

/** Dispatch refused what it was given, before it recorded anything (no project, an unknown action): this work isn't there because of it. */
export class Refused extends Error {}
const NOT_STARTED = "Nothing started: ";
/**
 * An error of `follow.dispatch` as it goes out: a `Refused` one begins with "Nothing started", and whoever reads that knows it
 * for certain. No other may say it, whatever its own words are: "ACME-12 is starting already" can be this very start,
 * handed over a second time. A timeout, a lost connection or an older host never says it either.
 */
export const notStarted = (error: unknown): Error => { const why = errorText(error), bare = why.startsWith(NOT_STARTED) ? why.slice(NOT_STARTED.length) : why; return new Error(error instanceof Refused ? NOT_STARTED + bare : bare); };
/** The record's id for a start that another host queued under `id`: the same item again finds it, and it is never a plan's own id. */
export const handedOver = (id: string): string => `handed:${id}`;
/** A start the Assistant made for another host: its Undo there is the Assistant's (an-undo-loses-nothing). */
export const assistantStart = (id: string): string => `assistant:${id}`;
/** Why Dispatch refused, or null when the error doesn't say that nothing started. */
export const refusalOf = (error: string): string | null => { const why = errorText(error); return why.startsWith(NOT_STARTED) ? why.slice(NOT_STARTED.length) : null; };

/** A reason as one sentence with exactly one stop, so more text can follow it: "x." and "x" both become "x.". */
export function sentence(reason: string): string {
  const t = reason.trim();
  return /[.!?\u2026]$/.test(t) ? t : `${t}.`;
}

/** The server's refusals for an action on a brief card that isn't the live, open brief (server/inbox.ts briefAction). */
export const STALE_BRIEF = {
  replaced: "This brief was replaced by a newer one. Read the newest card.",
  answered: "This brief was already answered or read.",
} as const;
// Q35 answered or withdrawn elsewhere (server/questions.ts developerAnswer, recordAnswer).
const MOOT = [/^This brief was (replaced by a newer one|already answered or (?:signed off|read))\./, /^(?:Progress )?Q\d+ (is already (answered|withdrawn|dismissed)|was (withdrawn|dismissed|closed because its workspace was archived))\b/,
  // Dismiss (server/dismiss.ts, Inbox.dismiss): the item left Needs you by itself, or another surface dismissed it first.
  /^\S+ is already (gone from Needs you|dismissed)\./, /^This agent's ask is already gone from Needs you\./,
  // A shown card's Remove (follow.card-act): its agent or another surface removed it first.
  /^That card is already gone\./];

/**
 * A refusal that means the action is moot, not failed: what it acts on was already answered, replaced or withdrawn
 * somewhere else. The surface reconciles to the resolved state (runAction's `reconcile`); it never offers Retry.
 */
export function isMoot(error: unknown): boolean {
  const t = errorText(error);
  return MOOT.some(r => r.test(t));
}

/**
 * An answer refused because the card shows something else by now (server/questions.ts, server/held-plans.ts). The same
 * send is refused every time and a changed one was never seen, so the surface offers Open, never Retry.
 */
export const isStale = (error: unknown): boolean => /^Q\d+(?:'s text to send)? changed since you saw it/.test(errorText(error));

/** Which moot refusal it is, so a surface says it in its own words instead of echoing the server's. */
export function mootKind(error: unknown): "answered" | "withdrawn" | "replaced" | "dismissed" | "archived" | null {
  const t = errorText(error);
  if (/^Q\d+ (is already dismissed|was dismissed)\b/.test(t)) return "dismissed";
  if (/ was closed because its workspace was archived\b/.test(t)) return "archived";
  if (/^This brief was replaced by a newer one\./.test(t)) return "replaced";
  if (/^Q\d+ (is already withdrawn|was withdrawn)\b/.test(t)) return "withdrawn";
  return isMoot(error) ? "answered" : null;
}

/** The note a surface shows when an answer turned out moot: what happened, and that nothing was sent. */
export function mootNote(error: unknown, typed = false): string {
  const kept = typed ? "Your answer wasn't sent." : "Your pick wasn't sent.";
  switch (mootKind(error)) {
    case "withdrawn": return `The agent withdrew this question. ${kept}`;
    case "archived": return `This workspace was archived. ${kept} Unarchive it in Paseo to answer.`;
    case "dismissed": return `This question was removed. ${kept}`;
    case "replaced": return `A newer card replaced this one. ${kept}`;
    default: return `Already answered elsewhere. ${kept}`;
  }
}
