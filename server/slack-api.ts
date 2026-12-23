/**
 * The few Slack Web API calls Follow-up makes (docs/channels.md#slack). Outbound HTTPS only: messages come in over a
 * Socket Mode WebSocket (`server/slack-socket.ts`), so the host needs no public URL, port or tunnel.
 *
 * Each call carries a token in its Authorization header, never in a URL. Errors carry Slack's error code with every
 * token cut out. Tests point `base` at a local fake (tests/support/fake-slack.ts); nothing in tests or CI calls the
 * real Slack.
 */
import { backoffMs } from "../shared/channel";

export const SLACK_API = "https://slack.com/api";

/** Error codes that mean the token is wrong, revoked or of the wrong kind: nothing runs until it changes. */
const UNAUTHORIZED = new Set(["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "not_allowed_token_type", "no_permission", "missing_scope", "team_access_not_granted"]);

/**
 * Slack's JSON answer as a typed result: the body when `ok`, else `refused` with Slack's error code (null when the
 * answer had none or wasn't JSON). Exported for tests.
 */
export type SlackReply<T> = { body: T } | { refused: string | null };
export function slackReply<T>(json: unknown): SlackReply<T> {
  if (!json || typeof json !== "object") return { refused: null };
  const { ok, error: code } = json as { ok?: unknown; error?: unknown };
  return ok === true ? { body: json as T } : { refused: typeof code === "string" ? code : null };
}

/** A refused or failed call. `status` 0 means no HTTP answer (network, timeout, abort). */
export class SlackError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAfterS: number | null = null) {
    super(status ? `Slack answered ${status === 200 ? "" : `${status} `}${code}` : code);
    this.name = "SlackError";
  }
  get unauthorized() { return UNAUTHORIZED.has(this.code); }
}

/** Worth another try: no answer, a 5xx, a 429 or Slack's own transient errors. */
export function worthRetry(error: unknown): boolean {
  if (!(error instanceof SlackError)) return true;
  return error.status === 0 || error.status === 429 || error.status >= 500 || ["ratelimited", "internal_error", "fatal_error", "service_unavailable", "request_timeout"].includes(error.code);
}

/** `fn` again after a failure worth retrying, with backoff (or Slack's Retry-After), up to `tries` times. */
export async function withSlackRetries<T>(fn: () => Promise<T>, o: { tries?: number; minMs?: number; stopped?: () => boolean } = {}): Promise<T> {
  const tries = o.tries ?? 4;
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); } catch (error) {
      if (attempt >= tries || !worthRetry(error) || o.stopped?.()) throw error;
      const asked = error instanceof SlackError && error.retryAfterS ? error.retryAfterS * 1000 : 0;
      const wait = Math.max(backoffMs(attempt, { min: o.minMs ?? 1_000, max: 30_000 }), asked);
      await new Promise(resolve => { const t = setTimeout(resolve, wait); (t as { unref?: () => void }).unref?.(); });
      if (o.stopped?.()) throw error;
    }
  }
}

/** Text with every copy of each secret cut out, for errors and logs. */
export function redactAll(text: string, secrets: readonly (string | null | undefined)[]): string {
  return secrets.reduce<string>((t, s) => s ? t.split(s).join("<token>") : t, text);
}

/** `scopes`: what the token may do, from the answer's x-oauth-scopes header (null when Slack didn't say). */
export type SlackAuth = { team: string; team_id: string; user_id: string; bot_id?: string; scopes?: string[] | null };
export type SlackPosted = { channel: string; ts: string };
export type SlackBlock = Record<string, unknown>;
export type PostArgs = { channel: string; text: string; /** False: `text` (the notification) is read as it is, without markup. */ mrkdwn?: false; thread_ts?: string; blocks?: SlackBlock[]; unfurl_links?: boolean; unfurl_media?: boolean };

export type SlackApi = {
  /** The bot token's workspace and bot user. */
  authTest(signal?: AbortSignal): Promise<SlackAuth>;
  /** A fresh Socket Mode URL (app-level token). */
  connectionsOpen(signal?: AbortSignal): Promise<string>;
  postMessage(args: PostArgs, signal?: AbortSignal): Promise<SlackPosted>;
  /** Rewrite a message the bot sent (a decision once it's answered); `blocks: []` drops its buttons. */
  update(args: { channel: string; ts: string; text: string; blocks?: SlackBlock[] }, signal?: AbortSignal): Promise<SlackPosted>;
};

export function slackApi({ token, base = SLACK_API, fetch = globalThis.fetch, timeoutMs = 15_000 }: {
  token: string; base?: string; fetch?: typeof globalThis.fetch; timeoutMs?: number;
}): SlackApi {
  const call = async <T>(method: string, body: Record<string, unknown>, signal: AbortSignal | undefined, head?: (h: Headers) => void): Promise<T> => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const stop = () => controller.abort();
    if (signal?.aborted) controller.abort(); else signal?.addEventListener("abort", stop, { once: true });
    let response: Response;
    try {
      response = await fetch(`${base}/${method}`, {
        method: "POST", headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: controller.signal,
      });
    } catch (error) {
      if (signal?.aborted) throw new SlackError(0, "Stopped.");
      throw new SlackError(0, timedOut ? `No answer from Slack in ${Math.round(timeoutMs / 1000)} s.` : `Couldn't reach Slack (${redactAll(String((error as Error)?.message ?? error), [token])}).`);
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); }
    const reply = slackReply<T>(await response.json().catch(() => null));
    if (!response.ok || "refused" in reply) {
      const retry = Number(response.headers.get("retry-after"));
      const said = "refused" in reply ? reply.refused : null;
      const code = redactAll(String(said ?? response.statusText ?? "no_error_code"), [token]).replace(/[^\w.-]/g, "").slice(0, 80) || "no_error_code";
      throw new SlackError(response.status || 500, code, Number.isFinite(retry) && retry > 0 ? retry : null);
    }
    head?.(response.headers);
    return reply.body;
  };
  return {
    authTest: async signal => {
      let scopes: string[] | null = null;
      const auth = await call<SlackAuth>("auth.test", {}, signal, h => { scopes = h.get("x-oauth-scopes")?.split(",").map(s => s.trim()).filter(Boolean) ?? null; });
      return { ...auth, scopes };
    },
    connectionsOpen: async signal => {
      const r = await call<{ url?: string }>("apps.connections.open", {}, signal);
      if (!r.url || !/^wss?:\/\//.test(r.url)) throw new SlackError(200, "no_socket_url");
      return r.url;
    },
    postMessage: async (args, signal) => { const r = await call<{ channel: string; ts: string }>("chat.postMessage", { unfurl_links: false, unfurl_media: false, ...args }, signal); return { channel: r.channel, ts: r.ts }; },
    update: async (args, signal) => { const r = await call<{ channel: string; ts: string }>("chat.update", args, signal); return { channel: r.channel, ts: r.ts }; },
  };
}
