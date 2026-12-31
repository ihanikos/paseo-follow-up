import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { GithubOffError } from "../shared/github-setup";
import { githubSetup, loginEnded, type GithubSetup } from "./github-setup";
import { githubContext, githubUsage, type GithubUsage } from "./github-usage";
import { bucketKey } from "../shared/github-usage";

const exec = promisify(execFile);
type Node = Record<string, any>;

/**
 * How Follow-up reads GitHub while polling: GraphQL and REST GETs for one repository. Writes (merge, retarget,
 * reviewers) still go through the gh CLI; they're rare and user-driven.
 *
 * 2026-11-11 (cpu-load REPORT.md §5): polling through `gh` spawned ~40 processes a minute (the ~/.local/bin/gh
 * wrapper is bash + a token lookup + gh). `httpApi` resolves each owner's token once and talks HTTPS in-process, so
 * a poll spawns nothing. tests/github-poll-cost.test.ts counts requests per tick.
 */
export interface GithubApi {
  /** The parsed GraphQL body, `errors` included: a partial response is data, not a failure. */
  graphql(repo: string, query: string, variables: Record<string, string>): Promise<Node>;
  /** A parsed REST GET (`repos/...`). Throws on HTTP errors. */
  rest(repo: string, path: string): Promise<unknown>;
  /** Repositories as the queries that read them together: those read as the same gh account share one. Absent: one query. */
  groups?(repos: string[]): string[][];
  /** One query over one group's repositories, each aliased `r<its place>`: one that came back null is read by itself next time. */
  batch?(repos: string[], query: string): Promise<Node>;
}

/** The same reads through a `gh` runner (tests, and hosts that inject one). */
export function cliApi(run: (args: string[], repo: string) => Promise<string>): GithubApi {
  return {
    async graphql(repo, query, variables) {
      const args = ["api", "graphql", ...Object.entries(variables).flatMap(([k, v]) => ["-f", `${k}=${v}`]), "-f", `query=${query}`];
      try { return JSON.parse(await run(args, repo)); } catch (error) {
        // gh exits non-zero on a partial response but still prints the body.
        const stdout = (error as { stdout?: string }).stdout;
        if (stdout) { try { const body = JSON.parse(stdout); if (body && typeof body === "object" && "data" in body) return body; } catch { /* not a body */ } }
        throw error;
      }
    },
    async rest(repo, path) { return JSON.parse(await run(["api", path], repo)); },
  };
}

/** `noToken`: gh gave none, which says nothing about what the account can see. `ended`: gh said the login ended, so there is none to give any more. */
export class GithubAuthError extends Error { constructor(message: string, readonly noToken = false, readonly ended = false) { super(message); } }

/** A write that never went out: whose it would be couldn't be told (`OwnerToken.settle`). */
export class UnsettledError extends Error {}

/** `owner account` lines, `*` as the fallback: the same file and rules as the ~/.local/bin/gh wrapper. */
export function accountFor(map: string, owner: string): string | null {
  let fallback: string | null = null;
  for (const line of map.split("\n")) {
    const [o, account] = line.trim().split(/\s+/);
    if (!o || o.startsWith("#") || !account) continue;
    if (o === owner) return account;
    if (o === "*" && !fallback) fallback = account;
  }
  return fallback;
}

/** No session bus on a headless host: without this, gh's keyring lookup leaks a dbus-daemon + gnome-keyring pair. */
export const DEAD_BUS = "unix:path=/nonexistent/gh-no-session-bus";
/**
 * Whether this process can reach the computer's keyring, where gh keeps a login. On Linux that takes a session bus
 * address (a Paseo started as a service often has none, and gh then finds no login it kept there); macOS and Windows need none.
 */
export function hasKeyring(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): boolean {
  const bus = env.DBUS_SESSION_BUS_ADDRESS;
  return platform !== "linux" || !!bus && bus !== DEAD_BUS && bus !== "disabled:";
}

/** What a PR nobody could read says when gh gave no token. */
export const noTokenSays = (keyring = hasKeyring()): string => `The GitHub CLI didn't hand over its login for this repository; ${keyring ? "unlock the computer's keyring, or sign in again with gh auth login" : "Paseo runs without access to the computer's keyring: Follow-up's settings (Connections) say what to do"}`;

type TokenSource = (owner: string) => Promise<string>;
type GhRun = (bin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>;
/** How long an answer of gh about logins is waited for. */
const GH_WAIT_MS = 15_000;
/**
 * Ends the wait by itself: gh from 2.105 doesn't let itself be stopped while it renews a login. It then finishes and keeps
 * the new one, and the next question gets it.
 */
const atMost = <T>(answer: Promise<T>, ms: number): Promise<T> => new Promise((resolve, reject) => {
  const late = setTimeout(() => reject(Object.assign(new Error("gh didn't answer in time"), { killed: true })), ms);
  answer.then(resolve, reject).finally(() => clearTimeout(late));
});
export const ghRun = (bin: string, args: string[], env: NodeJS.ProcessEnv, ms = GH_WAIT_MS): Promise<string> => atMost(exec(bin, args, { env, timeout: ms }).then(said => said.stdout), ms + 250);

/** gh's environment for everything about logins: no token of its own, and a dead bus when there is none. */
export function ghEnv(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { GH_TOKEN: _a, GITHUB_TOKEN: _b, ...rest } = environment;
  return { ...rest, DBUS_SESSION_BUS_ADDRESS: environment.DBUS_SESSION_BUS_ADDRESS || DEAD_BUS };
}
/** The real gh (never the wrapper, which would inject a token of its own). */
function realGh(environment: NodeJS.ProcessEnv) {
  return { env: ghEnv(environment), bin: environment.FOLLOW_UP_GH_BIN || (existsSync("/usr/bin/gh") ? "/usr/bin/gh" : "gh") };
}

/** Accounts only Follow-up uses, each in a gh folder of its own (server/github-accounts.ts, invariant 1404). */
export type AddedAccounts = { list(): string[]; folder(login: string): string | null };

/** A gh account's token (`gh auth token --user`), or the active account's for null. The computer's own login first; one of `added` it doesn't have, from its folder. */
export function ghAccountToken(environment: NodeJS.ProcessEnv = process.env, run: GhRun = ghRun, added?: () => AddedAccounts | null) {
  return async (account: string | null): Promise<string> => {
    if (!account && (environment.GH_TOKEN || environment.GITHUB_TOKEN)) return (environment.GH_TOKEN || environment.GITHUB_TOKEN)!;
    const { env, bin } = realGh(environment);
    let ended = false;
    const ask = async (from: NodeJS.ProcessEnv) => (await run(bin, ["auth", "token", ...(account ? ["--user", account] : [])], from).catch(error => { ended ||= loginEnded(error); return ""; })).trim();
    const folder = account ? added?.()?.folder(account) : null;
    const token = await ask(env) || folder && await ask({ ...env, GH_CONFIG_DIR: folder });
    if (!token) throw new GithubAuthError(account ? `No GitHub token for the gh account ${account}; sign in with gh auth login` : "No GitHub token for this repository's owner; sign in with gh auth login", true, ended);
    return token;
  };
}

/** Every github.com account gh is logged in to (`gh auth status` prints "account <login>"). */
export function ghAccounts(status: string): string[] { return [...new Set([...status.matchAll(/account (\S+)/g)].map(m => m[1]))]; }

/**
 * A token per repository owner, resolved like the wrapper: an explicit GH_TOKEN/GITHUB_TOKEN wins; else the account
 * the account map names for the owner (`gh auth token --user`), else gh's active account.
 */
export function ghTokens(environment: NodeJS.ProcessEnv = process.env, run: GhRun = ghRun, added?: () => AddedAccounts | null): TokenSource & { unmapped(owner: string): Promise<boolean> } {
  const token = ghAccountToken(environment, run, added);
  const mapPath = environment.GH_ACCOUNT_MAP || join(environment.HOME || homedir(), ".config/gh/account-map");
  const mapped = async (owner: string) => accountFor(await readFile(mapPath, "utf8").catch(() => ""), owner);
  const source = async (owner: string) => {
    const explicit = environment.GH_TOKEN || environment.GITHUB_TOKEN;
    if (explicit) return explicit;
    return token(await mapped(owner));
  };
  // An owner no explicit token or map line decides: httpApi reads it as the signed-in accounts in a fixed order (invariant 394).
  return Object.assign(source, { unmapped: async (owner: string) => !(environment.GH_TOKEN || environment.GITHUB_TOKEN) && await mapped(owner) === null });
}

/**
 * Whose data a read returns never depends on which gh account is active (invariant 394,
 * whose-prs-never-depend-on-the-active-gh-account): an owner no map line names is read as the signed-in accounts in a
 * fixed order (the computer's accounts first and Follow-up's `added` ones last, always; among each the login equal to the
 * owner, then by name), and the first that can see a repository is kept for it. The order also says whose a write is: the
 * first account that can see the repository (`settle`), so never an added one's while one of the computer's can.
 */
export function ownerOrder(owner: string, accounts: readonly string[], added: readonly string[] = []): string[] {
  const own = (a: string) => Number(a.toLowerCase() === owner.toLowerCase()), late = (a: string) => Number(added.includes(a));
  return [...accounts].sort((a, b) => late(a) - late(b) || own(b) - own(a) || a.localeCompare(b));
}
const DENIED_TYPES = new Set(["NOT_FOUND", "FORBIDDEN"]);
/** An answer that says this account can't see the owner's data (another signed-in account may). */
function deniedAnswer(value: unknown, raw: boolean): boolean {
  if (raw) { const status = (value as { status?: number } | null)?.status; return status === 403 || status === 404; }
  return !!(value as { errors?: { type?: string }[] } | null)?.errors?.some(e => DENIED_TYPES.has(e?.type ?? ""));
}
function deniedError(error: unknown): boolean {
  const e = error as { status?: number; rateLimited?: boolean } | null;
  return error instanceof GithubAuthError || (!!e && !e.rateLimited && (e.status === 403 || e.status === 404));
}

/**
 * Reads made as a gh account rather than for a repository: the Pull requests page's search (which the ranker's review
 * requests share, invariant 373) runs once per logged-in account. The account list is read once an hour; tokens are cached like owners' ones.
 */
export interface AccountReads {
  accounts(): Promise<string[]>;
  restAs(account: string | null, path: string): Promise<unknown>;
  /** gh signed in again (server/github-signin.ts): the accounts, tokens and owners' accounts known before are read anew. */
  forget?(): void;
  /** One GraphQL request as a gh account (the Pull requests page's search, server/pr-inbox.ts). */
  graphqlAs?(account: string | null, query: string, variables: Record<string, unknown>): Promise<Node>;
}

/**
 * One REST call as the account `repo`'s owner maps to, resolving with any HTTP status: issue reports
 * (server/report-issue/) create issues, comments and screenshot files through it, in-process like every read.
 */
/**
 * Whose a write on a repository is (invariant 394): the first account in order that can see it, asked of GitHub first when
 * the reads only guessed, and kept for the reads after it. Throws when that can't be told: a write never goes out on a guess.
 */
export interface OwnerToken {
  /** That account's token, asked of gh for each write (server/github.ts, server/box-picture.ts). None: UnsettledError, and never another account's. */
  tokenFor(repo: string): Promise<string>;
  /** Decides it now, before a read whose answer is about the reader (its own pending review, what it may do) and leads to a write. Null: the one login there is. */
  settle(repo: string): Promise<string | null>;
}

export interface RestSend {
  send(repo: string, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<{ status: number; data: any }>;
}

const LIMIT = 4 * 1024 * 1024;
/** In-process HTTPS with one token per owner, refreshed once on a 401. `FOLLOW_UP_GITHUB_API` points tests at a fake. */
/** Requests in flight per token: GitHub's secondary limits punish bursts, and one account backs many owners. */
export const PER_TOKEN_CONCURRENCY = 4;
/** How often a repository whose kept account was denied is probed again in order, and how long a write's look at the accounts before its own is good for (invariant 394). */
export const PIN_REPROBE_MS = 10 * 60_000;
/** Repositories (and owners) whose account is kept; the one kept longest ago goes first and is then found again. */
export const KEPT_MAX = 500;
/** GitHub's GraphQL answer when the account's budget is spent: HTTP 200 with this error type (2026-11-12 live). */
const LIMIT_TYPES = new Set(["RATE_LIMIT", "RATE_LIMITED"]);
/**
 * The rate-limit bucket a request spends (GitHub's `x-ratelimit-resource`): GraphQL, search, or REST core. A response's
 * own header wins when it names another (invariant 438).
 */
export function bucketOf(url: string): string {
  const path = (() => { try { return new URL(url).pathname; } catch { return url; } })();
  if (/\/graphql\/?$/.test(path)) return "graphql";
  if (/\/search\/code\b/.test(path)) return "code_search";
  if (/\/search\//.test(path)) return "search";
  return "core";
}
const limitError = (resetAt: number, status: number) => Object.assign(new Error("GitHub API rate limit exceeded"), { status, rateLimited: true, resetAt });
/** Conditional REST reads (invariant 439): kept answers per (token, URL), at most this many and this large. */
export const ETAG_ENTRIES = 200;
export const ETAG_TEXT_MAX = 512 * 1024;
export function httpApi(o: { usage?: GithubUsage; setup?: Pick<GithubSetup, "current" | "invalidate"> & Partial<Pick<GithubSetup, "noteEnded">> | null; tokens?: TokenSource; accountToken?: (account: string | null) => Promise<string>; status?: () => Promise<string>; added?: () => AddedAccounts | null; env?: NodeJS.ProcessEnv; request?: typeof fetch; base?: string; timeoutMs?: number; now?: () => number; log?: (line: string) => void } = {}): GithubApi & AccountReads & RestSend & OwnerToken {
  const tokens = o.tokens ?? ghTokens(process.env, ghRun, o.added);
  const accountToken = o.accountToken ?? ghAccountToken(process.env, ghRun, o.added);
  const request = o.request ?? fetch;
  const now = o.now ?? Date.now;
  const base = (o.base ?? process.env.FOLLOW_UP_GITHUB_API ?? "https://api.github.com").replace(/\/$/, "");
  const cache = new Map<string, Promise<string>>();
  // Owners are keyed by name, accounts by "@login" (null: gh's active account).
  // GitHub is optional (works-without-github): while the host has no gh or no sign-in, every call answers
  // GithubOffError at once, with nothing spawned, retried or logged. A lookup that fails while GitHub reads as on asks
  // the setup to check again, so a sign-out is noticed once, not on every read.
  const setup = o.setup === undefined ? null : o.setup;
  const lookup = (key: string) => (key.startsWith("@") ? accountToken(key.slice(1) || null) : tokens(key)).catch((error: unknown) => { if (error instanceof GithubAuthError && error.ended) setup?.noteEnded?.(); throw error; });
  const token = async (key: string): Promise<string> => {
    if (setup) { const state = await setup.current(); if (!state.on) throw new GithubOffError(state.off); }
    let value = cache.get(key);
    if (!value) {
      value = lookup(key); cache.set(key, value);
      void value.catch(error => { cache.delete(key); if (error instanceof GithubAuthError) setup?.invalidate(); });
    }
    return value;
  };
  const status = o.status ?? (async () => { const { env, bin } = realGh(process.env); return atMost(new Promise<string>(resolve => execFile(bin, ["auth", "status", "--hostname", "github.com"], { env, timeout: GH_WAIT_MS }, (_e, stdout, stderr) => resolve(`${stdout ?? ""}${stderr ?? ""}`))), GH_WAIT_MS + 250).catch(() => ""); });
  let accounts: { until: number; value: Promise<string[]> } | null = null;
  // The last list gh gave: a status that timed out or printed nothing is not "no accounts" (invariant 394).
  let known: string[] | null = null;
  const env = o.env ?? process.env;
  const readAccounts = async (): Promise<string[]> => {
    if (setup) { const state = await setup.current(); if (!state.on) throw new GithubOffError(state.off); }
    if (!accounts || accounts.until <= now()) {
      const value = status().then(ghAccounts).then(list => {
        if (list.length) return known = list;
        accounts = null;
        if (env.GH_TOKEN || env.GITHUB_TOKEN) return list;
        if (known) return known;
        throw new Error("gh auth status listed no GitHub account");
      });
      accounts = { until: now() + 3_600_000, value }; void value.catch(() => { accounts = null; });
    }
    // Follow-up's own come after the computer's. With a token set for Paseo, that token is the only login there is.
    const list = await accounts.value, more = env.GH_TOKEN || env.GITHUB_TOKEN ? [] : o.added?.()?.list() ?? [];
    return more.length ? [...list, ...more.filter(a => !list.includes(a))] : list;
  };
  // Owner reads by the signed-in accounts (ownerOrder): in production, and in a test that fakes gh's status; a test that
  // hands in its own tokens alone reads only them.
  const probe = !o.tokens || !!o.status;
  /** By repository. `ok`: this account has seen it, else none has. `probedAt`: when the others were last asked after a denial; `settledAt`: when a write last asked the ones before it. */
  const kept = new Map<string, { account: string; ok: boolean; probedAt: number; settledAt: number }>();
  /** The account last found for each owner: the first guess for a repository of theirs not read yet. */
  const last = new Map<string, string>();
  const bounded = <V>(map: Map<string, V>, key: string, value: V) => { map.delete(key); map.set(key, value); if (map.size > KEPT_MAX) map.delete(map.keys().next().value!); };
  const keep = (repo: string, account: string, ok: boolean, probedAt = kept.get(repo.toLowerCase())?.probedAt ?? -Infinity, settledAt = -Infinity) => {
    bounded(kept, repo.toLowerCase(), { account, ok, probedAt, settledAt });
    if (ok) bounded(last, ownerOf(repo).toLowerCase(), account);
  };
  const ownerOf = (repo: string) => repo.split("/")[0];
  /** The accounts that may read an owner, in order; null when one login decides (a token, a map line, a single account). A list gh didn't give reads as one login, and `write` fails on it. */
  const candidates = async (owner: string, write = false): Promise<string[] | null> => {
    const unmapped = (tokens as Partial<{ unmapped(owner: string): Promise<boolean> }>).unmapped;
    if (!probe || !unmapped || !await unmapped(owner).catch(() => false)) return null;
    const list = await readAccounts().catch(error => { if (write) throw error; return [] as string[]; });
    // One the computer has as well is the computer's.
    return list.length < 2 ? null : ownerOrder(owner, list, o.added?.()?.list().filter(a => !known?.includes(a)));
  };
  const log = o.log ?? (line => console.warn(line));
  // Per token, since one account's token serves many owners: when GitHub says its budget is spent, no request goes out
  // until the reset (a-github-limit-never-blanks-a-known-pr), and at most PER_TOKEN_CONCURRENCY are in flight.
  // The rest is per (token, bucket) (invariant 438): GitHub keeps REST core, GraphQL and search apart, so a spent core
  // never stops GraphQL reads on the same token, nor the reverse. A secondary limit (retry-after) rests every bucket.
  // 2026-12-13 live: the deploy check spent core, and the pane's GraphQL reads said "rate limit exceeded" with GraphQL almost unspent.
  const resting = new Map<string, number>();
  const restingUntil = (secret: string, bucket: string) => Math.max(resting.get(`${secret}|${bucket}`) ?? 0, resting.get(`${secret}|*`) ?? 0);
  const slots = new Map<string, { busy: number; queue: (() => void)[] }>();
  const acquire = async (t: string) => {
    const slot = slots.get(t) ?? { busy: 0, queue: [] }; slots.set(t, slot);
    if (slot.busy >= PER_TOKEN_CONCURRENCY) await new Promise<void>(resolve => slot.queue.push(resolve)); else slot.busy++;
    return () => { const next = slot.queue.shift(); if (next) next(); else slot.busy--; };
  };
  const rest = (secret: string, bucket: string, at: number) => {
    for (const [k, v] of resting) if (v <= now()) resting.delete(k);
    resting.set(`${secret}|${bucket}`, at);
  };
  // Invariant 439: every request is counted (path, bucket, account), each bucket's headers are kept, a REST GET is
  // conditional (an unchanged answer is a free 304), and a request waits when its bucket's tier holds its priority.
  // Resolved per request: the worker attaches its counter after the client may already exist.
  const usage = { get: () => o.usage ?? githubUsage() };
  const etags = new Map<string, { etag: string; text: string }>();
  const labels = new Map<string, string>();
  const accountOf = (secret: string, key: string) => {
    const login = key.startsWith("@") ? key.slice(1) : "";
    if (login) { labels.set(secret, login); return login; }
    return labels.get(secret) ?? (key.startsWith("@") ? "active account" : key);
  };
  const call = async (key: string, label: string, url: string, init: { method: string; body?: string }, retried = false, raw = false): Promise<unknown> => {
    const secret = await token(key);
    const bucket = bucketOf(url);
    const { path, priority } = githubContext();
    const account = accountOf(secret, key);
    const kind = bucketKey(bucket);
    const until = restingUntil(secret, bucket);
    if (until > now()) { usage.get().record({ path, bucket: kind, account, outcome: "held" }); throw limitError(until, 0); }
    const holding = usage.get().held(account, kind, priority);
    if (holding) { usage.get().record({ path, bucket: kind, account, outcome: "held" }); throw Object.assign(limitError(holding.resetAt, 0), { held: true }); }
    const slot = await acquire(secret); let released = false;
    const release = () => { if (!released) { released = true; slot(); } };
    const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), o.timeoutMs ?? 25_000);
    let status = 0; let counted = false;
    const count = (outcome: "ok" | "not-modified" | "failed", units?: number) => { if (!counted) { counted = true; usage.get().record({ path, bucket: kind, account, outcome, ...(units === undefined ? {} : { units }) }); } };
    const conditional = init.method === "GET" && !raw ? `${secret}|${url}` : null;
    const known = conditional ? etags.get(conditional) : undefined;
    try {
      const response = await request(url, { ...init, signal: abort.signal, headers: { authorization: `bearer ${secret}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "paseo-follow-up", "x-github-api-version": "2022-11-28", ...(known ? { "if-none-match": known.etag } : {}) } });
      status = response.status;
      const header = (name: string) => response.headers?.get(name) ?? null;
      const limitHeader = Number(header("x-ratelimit-limit")), leftHeader = header("x-ratelimit-remaining"), resetHeader = Number(header("x-ratelimit-reset"));
      if (limitHeader > 0 && leftHeader !== null) usage.get().noteBudget(account, header("x-ratelimit-resource") ?? bucket, limitHeader, Number(leftHeader), resetHeader * 1000 || now() + 3_600_000);
      if (response.status === 401 && !retried) { counted = true; cache.delete(key); release(); clearTimeout(timer); return call(key, label, url, init, true, raw); }
      if (response.status === 304 && known) { count("not-modified"); etags.delete(conditional!); etags.set(conditional!, known); return JSON.parse(known.text); }
      const text = await response.text();
      if (text.length > LIMIT) throw new Error("GitHub response exceeds the read limit");
      if (raw) { count(response.ok ? "ok" : "failed"); let data: unknown = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; } return { status: response.status, data }; }
      if (response.status === 401) { setup?.invalidate(); throw new GithubAuthError("GitHub refused the token (HTTP 401)"); }
      const reset = () => Number(response.headers?.get("x-ratelimit-reset")) * 1000 || now() + Number(response.headers?.get("retry-after") || 60) * 1000;
      if ((response.status === 403 || response.status === 429) && (response.headers?.get("x-ratelimit-remaining") === "0" || response.headers?.get("retry-after"))) {
        const at = reset(); const spent = response.headers?.get("x-ratelimit-remaining") === "0";
        rest(secret, spent ? bucket : "*", at); if (spent) rest(secret, response.headers?.get("x-ratelimit-resource") ?? bucket, at);
        usage.get().noteHold(account, spent ? bucketKey(response.headers?.get("x-ratelimit-resource") ?? bucket) : kind, at, spent ? "spent" : "secondary");
        throw limitError(at, response.status);
      }
      if (!response.ok) throw Object.assign(new Error(`GitHub HTTP ${response.status}`), { status: response.status });
      const body = JSON.parse(text) as { errors?: { type?: string }[]; data?: { rateLimit?: { cost?: unknown } } } | null;
      if (body?.errors?.some(e => LIMIT_TYPES.has(e?.type ?? ""))) { const at = reset(); rest(secret, bucket, at); usage.get().noteHold(account, kind, at, "spent"); throw limitError(at, response.status); }
      const cost = body?.data?.rateLimit?.cost;
      count("ok", typeof cost === "number" ? cost : undefined);
      const tag = header("etag");
      if (conditional && tag && text.length <= ETAG_TEXT_MAX) { etags.delete(conditional); etags.set(conditional, { etag: tag, text }); if (etags.size > ETAG_ENTRIES) etags.delete(etags.keys().next().value!); }
      return body;
    } catch (error) {
      // A request that reached GitHub counts as one failed call; one that never got an answer (a timeout, no network) charged nothing.
      count("failed", status ? undefined : 0);
      const e = error as { message?: string; rateLimited?: boolean; resetAt?: number; logged?: boolean };
      // A 401 retry's failure was logged by the retry.
      if (e && typeof e === "object" && !e.logged && status !== 404) { e.logged = true; log(`[follow-up] GitHub read failed: ${label} HTTP ${status || "none"}: ${e?.message ?? String(error)}${e?.rateLimited && e.resetAt ? ` (rate limit; resting until ${new Date(e.resetAt).toISOString().slice(11, 16)} UTC)` : ""}`); }
      throw error;
    } finally { clearTimeout(timer); release(); }
  };
  /** One read for a repository: with several candidate accounts, the first that can see it, kept for the repository. */
  const read = async (repo: string, url: string, init: { method: string; body?: string }, raw = false): Promise<unknown> => {
    const owner = ownerOf(repo);
    const attempt = async (account: string) => {
      try { const value = await call(`@${account}`, repo, url, init, false, raw); return { ok: !deniedAnswer(value, raw), value }; } catch (error) { if (!deniedError(error)) throw error; return { ok: false, value: error as unknown }; }
    };
    const answer = (a: { ok: boolean; value: unknown }) => { if (!a.ok && a.value instanceof Error) throw a.value; return a.value; };
    // The first of them that can see the repository, kept for it; none: the first answer, nothing kept.
    const first = async (accounts: string[]) => {
      let denied: { ok: boolean; value: unknown } | null = null;
      for (const account of accounts) { const a = await attempt(account); if (a.ok) { keep(repo, account, true); return a; } denied ??= a; }
      return denied;
    };
    const known = kept.get(repo.toLowerCase());
    if (known) {
      const a = await attempt(known.account);
      if (a.ok) { if (!known.ok) keep(repo, known.account, true); return a.value; }
      // It heals (invariant 394): an account that lost access, or one kept while every account was denied, is followed by
      // the others in order, at most once per PIN_REPROBE_MS, so a repository nobody can see costs one read.
      if (now() - known.probedAt >= PIN_REPROBE_MS) {
        known.probedAt = now();
        const healed = await first((await candidates(owner) ?? []).filter(x => x !== known.account));
        if (healed?.ok) return healed.value;
      }
      return answer(a);
    }
    const order = await candidates(owner);
    if (!order) return call(owner, repo, url, init, false, raw);
    const guess = last.get(owner.toLowerCase());
    const found = (await first(guess && order.includes(guess) ? [guess, ...order.filter(x => x !== guess)] : order))!;
    if (!found.ok) keep(repo, order[0], false, now());
    return answer(found);
  };
  /** OwnerToken.settle, as a key of `token`. No request when one login decides, or the reads already found the first in order. */
  const writer = async (repo: string): Promise<string> => {
    const unsettled = (error: unknown) => new UnsettledError(`Couldn't check which GitHub account can see ${repo}: ${error instanceof Error ? error.message : String(error)}. Nothing was sent; try again.`);
    const owner = ownerOf(repo), order = await candidates(owner, true).catch(error => { throw error instanceof GithubOffError ? error : unsettled(error); });
    if (!order) return owner;
    const known = kept.get(repo.toLowerCase()), at = known?.ok ? order.indexOf(known.account) : -1;
    if (at === 0 || at > 0 && now() - known!.settledAt < PIN_REPROBE_MS) return `@${known!.account}`;
    for (const account of at > 0 ? order.slice(0, at) : order) {
      try { await call(`@${account}`, repo, `${base}/repos/${repo}`, { method: "GET" }); } catch (error) {
        // Only GitHub's own no says an account can't see it; a limit, no network or a gh without an answer doesn't.
        if (!deniedError(error) || error instanceof GithubAuthError && error.noToken) {
          // Settled before: that answer stands while this account can't say (its spent limit would stop every write here), and the next write asks again.
          if (at > 0 && known!.settledAt > -Infinity) return `@${known!.account}`;
          throw unsettled(error);
        }
        continue;
      }
      keep(repo, account, true, undefined, now()); return `@${account}`;
    }
    if (at < 0) throw new UnsettledError(`None of the GitHub accounts signed in here can see ${repo}. Nothing was sent.`);
    known!.settledAt = now(); return `@${known!.account}`;
  };
  /** Whose a write is, by name also when the computer has one login: another one signed in meanwhile is not that one. */
  const as = async (repo: string): Promise<string> => {
    const key = await writer(repo), { unmapped } = tokens as Partial<{ unmapped(owner: string): Promise<boolean> }>;
    if (key.startsWith("@") || !probe || !unmapped || !await unmapped(key).catch(() => false)) return key;
    const [only] = await readAccounts();
    return only ? `@${only}` : key;
  };
  // A kept token may have stopped working: gh renews a login that expires, and ends the old one then. Writes at the same time share one question.
  const asking = new Map<string, Promise<string>>();
  const fresh = (key: string): Promise<string> => {
    let answer = asking.get(key);
    if (!answer) {
      asking.set(key, answer = lookup(key));
      // Reads go on with what they have while gh doesn't answer.
      void answer.then(() => { cache.set(key, answer!); }, () => undefined).then(() => { asking.delete(key); });
    }
    return answer;
  };
  const tokenFor = async (repo: string): Promise<string> => {
    if (setup) { const state = await setup.current(); if (!state.on) throw new GithubOffError(state.off); }
    const key = await as(repo);
    return fresh(key).catch(error => {
      if (!(error instanceof GithubAuthError)) throw error;
      setup?.invalidate(); accounts = null; // the next try asks who is signed in now
      throw new UnsettledError(`The GitHub CLI gave no login for ${key.startsWith("@") ? key.slice(1) : repo}. Nothing was sent. Try again; if it stays so, sign in to GitHub again.`);
    });
  };
  /** A write goes out once, as the account that is settled: never tried again as another. */
  const ask = async (repo: string, url: string, init: { method: string; body?: string }, write: boolean, raw = false) => write ? call(await as(repo), repo, url, init, false, raw) : read(repo, url, init, raw);
  const query = (text: string, variables: Record<string, unknown>) => ({ method: "POST", body: JSON.stringify({ query: text, variables }) });
  return {
    graphql: async (repo, text, variables) => ask(repo, `${base}/graphql`, query(text, variables), /^\s*mutation\b/.test(text)) as Promise<Node>,
    rest: (repo, path) => read(repo, `${base}/${path.replace(/^\//, "")}`, { method: "GET" }),
    groups: repos => {
      const by = new Map<string, string[]>();
      for (const repo of repos) {
        const k = kept.get(repo.toLowerCase()), guess = last.get(ownerOf(repo).toLowerCase()) ?? "";
        // One no account was found for is asked about by itself when the others are due (`read` finds who sees it).
        const key = !k ? `@${guess}` : k.ok ? `@${k.account}` : now() - k.probedAt >= PIN_REPROBE_MS ? repo : `@${guess || k.account}`;
        by.set(key, [...by.get(key) ?? [], repo]);
      }
      return [...by.values()];
    },
    batch: async (repos, text) => {
      const owner = ownerOf(repos[0]), url = `${base}/graphql`, order = repos.length > 1 ? await candidates(owner) : null;
      if (!order) return read(repos[0], url, query(text, {})) as Promise<Node>;
      const guess = last.get(owner.toLowerCase()), entry = kept.get(repos[0].toLowerCase());
      const account = entry?.ok ? entry.account : guess && order.includes(guess) ? guess : order[0];
      const missed = (repo: string) => { const k = kept.get(repo.toLowerCase()); if (!k || k.ok) keep(repo, account, false, -Infinity); };
      let reply: Node;
      try { reply = await call(`@${account}`, repos[0], url, query(text, {})) as Node; } catch (error) { if (deniedError(error)) repos.forEach(missed); throw error; }
      repos.forEach((repo, i) => { const r = reply?.data?.[`r${i}`]; if (r === null) missed(repo); else if (r && !kept.get(repo.toLowerCase())?.ok) keep(repo, account, true); });
      return reply;
    },
    accounts: readAccounts,
    forget: () => { cache.clear(); kept.clear(); last.clear(); accounts = null; known = null; },
    tokenFor,
    settle: async repo => { const key = await writer(repo); return key.startsWith("@") ? key.slice(1) : null; },
    restAs: (account, path) => call(`@${account ?? ""}`, `@${account ?? "active account"}`, `${base}/${path.replace(/^\//, "")}`, { method: "GET" }),
    graphqlAs: async (account, text, variables) => call(`@${account ?? ""}`, `@${account ?? "active account"}`, `${base}/graphql`, query(text, variables)) as Promise<Node>,
    send: (repo, method, path, body) => ask(repo, `${base}/${path.replace(/^\//, "")}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, method !== "GET", true) as Promise<{ status: number; data: any }>,
  };
}

let shared: (GithubApi & AccountReads & RestSend & OwnerToken) | null = null;
/** The worker's one client: every read path shares its per-owner and per-account token cache. */
export function githubApi(): GithubApi & AccountReads & RestSend & OwnerToken { return shared ??= httpApi({ setup: githubSetup(), added: () => added }); }
let added: AddedAccounts | null = null;
/** The worker says which accounts are Follow-up's own once it knows its data folder. */
export function setAddedAccounts(accounts: AddedAccounts | null): void { added = accounts; }
