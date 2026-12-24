import { z } from "zod";
import { modelName } from "./agent-settings";
import { prKeyOf, prOfUrl, prUrl } from "./forge";
import { lazySchema } from "./lazy-schema";

/**
 * Summary: one short sentence under the workspace's title saying what the workspace is for, a reminder for a developer
 * switching between many (Tom, 2026-11-10). Not a status report. Until 1.4.0 it was a longer
 * overview with a Linked list; those records stay on disk but are never shown (`form` marks the new ones).
 * Links are still extracted from the workspace's own text and kept in the record for the Linked items feature; no UI
 * shows them for now.
 */

export const LINK_KINDS = ["linear", "pr", "slack", "artifact", "doc", "link"] as const;

export const aboutLinkSchema = lazySchema(() => z.object({
  kind: z.enum(LINK_KINDS),
  /** Stable identity for dedupe: ACME-1312, owner/repo#12, slack:C1/1700000000.000100, or the URL. */
  key: z.string().max(300),
  url: z.string().max(2000).nullable(),
  /** Linear title, PR title, Slack channel or a page title. Null when the source wasn't read: the row shows the bare link. */
  title: z.string().max(300).nullable(),
  state: z.string().max(60).nullable(),
  priority: z.string().max(40).nullable(),
  due: z.string().max(40).nullable(),
  who: z.string().max(120).nullable(),
  excerpt: z.string().max(300).nullable(),
}));
export type AboutLink = z.infer<typeof aboutLinkSchema>;

export const aboutRecordSchema = lazySchema(() => z.object({
  workspaceId: z.string(),
  inputsHash: z.string(),
  generatedAt: z.string(),
  gist: z.string().max(160),
  overview: z.string().max(900),
  links: z.array(aboutLinkSchema).max(40),
  /** What the overview was built from, for the footer: "from the chat, 2 PRs, ACME-1312". */
  basis: z.object({ chat: z.boolean(), source: z.enum(["live", "transcript", "none"]).default("live"), prs: z.number().int().nonnegative(), issues: z.array(z.string().max(40)).max(20) }),
  /** Sources that couldn't be read ("Linear", "Slack", "GitHub"); their rows show the bare link. */
  failed: z.array(z.string().max(40)).max(6),
  costUsd: z.number().nonnegative().nullable(),
  /** "sentence": the one-line Summary (`gist`). Missing on the older long overviews, which are treated as none. */
  form: z.literal("sentence").optional(),
  /** Which agent wrote it (Settings -> Agents): "Summarized by Haiku". Older records have none. */
  by: z.object({ provider: z.string().max(60), model: z.string().max(120) }).nullable().optional(),
}));
export type AboutRecord = z.infer<typeof aboutRecordSchema>;

/** `off`: Summaries are turned off (Display `enable_summaries`): nothing is written, read back or drawn. */
export const ABOUT_STATUS = ["idle", "pending", "ready", "failed", "off"] as const;
export const aboutViewSchema = lazySchema(() => z.object({
  status: z.enum(ABOUT_STATUS),
  /** The cached overview, also while a newer one is being written. */
  record: aboutRecordSchema.nullable(),
  /** The workspace's first user message, shown muted while the overview is being written. */
  firstMessage: z.string().max(400).nullable(),
  /** Links found so far, before any overview exists. */
  links: z.array(aboutLinkSchema).max(40),
  error: z.string().max(300).nullable(),
}));
export type AboutView = z.infer<typeof aboutViewSchema>;

/** The Summary's hard cap. About 20 words; anything longer is rejected, never cut. */
export const SUMMARY_MAX_CHARS = 140;
/**
 * What the model returns: one sentence on one line. Anything else (too long, two lines, extra fields) is rejected and
 * the job counts as failed, so the previous sentence stays. No retry at higher effort.
 */
export const summaryOutputSchema = lazySchema(() => z.strictObject({
  sentence: z.string().trim().min(10).max(SUMMARY_MAX_CHARS).refine(v => !/[\r\n]/.test(v), "One line only"),
}));
export type SummaryOutput = z.infer<typeof summaryOutputSchema>;

/** A record the Summary may show: written as one sentence. Older long overviews count as none. */
export const currentSummary = <T extends Pick<AboutRecord, "form">>(r: T | null | undefined): T | null => r?.form === "sentence" ? r : null;

// ---------- link extraction ----------

/**
 * Things shaped like Linear keys that never are: standards and units, and AI model names ("GPT-6.2", "Opus-5.5").
 */
const NOT_ISSUES = new Set(["UTF", "ISO", "SHA", "GPT", "RFC", "HTTP", "TLS", "SSL", "MD", "AES", "RSA", "ES", "PEP", "CVE", "CWE", "COVID", "ECMA", "IPV", "X", "MP", "H", "W", "UTC", "GMT", "LTS", "V", "API", "PR", "ID",
  "OPUS", "SONNET", "HAIKU", "CLAUDE", "FABLE", "GEMINI", "GEMMA", "LLAMA", "MISTRAL", "MIXTRAL", "CODEX", "QWEN", "GROK", "DEEPSEEK", "PHI", "KIMI", "GLM"]);
/** A key-shaped token, any case, not glued to a longer word or hyphenated run, and not a version ("GPT-6.2"). */
const KEY_SHAPE = /(?<![\w-])([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,6})(?![\w-]|\.\d)/g;
const UUID_RE = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
/** A prefix of hex digits with a digit in it ("E5DB", "DE5B") is a piece of an id, never a team. */
const hexPiece = (prefix: string) => /^[0-9A-F]+$/i.test(prefix) && /\d/.test(prefix);
/** Whether a team prefix can name a Linear issue at all (not a standard, a model or an id piece). */
export const issuePrefix = (prefix: string) => !NOT_ISSUES.has(prefix.toUpperCase()) && !hexPiece(prefix);

/**
 * THE Linear key matcher for free text (invariant 365): every place that reads keys out of prose, a title, a card or
 * the developer's message goes through here, never its own regex. A key counts when it is written in capitals (Linear
 * writes them so) and isn't a standard, a model name, a piece of a UUID or id, or a version. `teams`: the Linear team
 * prefixes Follow-up knows; when there are any, only keys of those teams count, in any case ("acme-12"). `anyCase`:
 * lower-case keys count too, for callers that check the result against keys they already hold (routing). Keys come
 * back upper-cased, deduped, in first-seen order, each with where it starts.
 */
export function linearKeyMatches(text: string | null | undefined, o: { teams?: readonly string[] | null; anyCase?: boolean } = {}): { key: string; at: number; length: number }[] {
  if (!text) return [];
  const teams = o.teams?.length ? new Set(o.teams.map(t => t.toUpperCase())) : null;
  const scan = text.replace(UUID_RE, id => " ".repeat(id.length));
  const out: { key: string; at: number; length: number }[] = [];
  for (const m of scan.matchAll(KEY_SHAPE)) {
    const prefix = m[1]!.toUpperCase();
    if (Number(m[2]) === 0 || !issuePrefix(prefix)) continue;
    if (teams ? !teams.has(prefix) : !o.anyCase && m[1] !== prefix) continue;
    out.push({ key: `${prefix}-${Number(m[2])}`, at: m.index ?? 0, length: m[0].length });
  }
  return out;
}
/** The Linear keys in some texts (`linearKeyMatches`), upper-cased and deduped. */
export const linearKeysIn = (texts: readonly (string | null | undefined)[], o: { teams?: readonly string[] | null; anyCase?: boolean } = {}): string[] =>
  [...new Set(texts.flatMap(t => linearKeyMatches(t, o).map(m => m.key)))];
const URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/g;

const trimUrl = (url: string) => url.replace(/[.,;:!?*]+$/, "");

/** Classifies one URL. Unknown hosts are kept only when they look like a shared doc. */
export function classifyUrl(raw: string): AboutLink | null {
  const url = trimUrl(raw);
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const base = { url, title: null, state: null, priority: null, due: null, who: null, excerpt: null };
  const linear = host === "linear.app" ? /^\/[^/]+\/issue\/([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/i.exec(u.pathname) : null;
  if (linear) return { ...base, kind: "linear", key: linear[1]!.toUpperCase() };
  const pr = prOfUrl(url);
  if (pr) return { ...base, kind: "pr", key: prKeyOf(pr.repo, pr.number), url: prUrl(pr.repo, pr.number) };
  if (/(^|\.)slack\.com$/.test(host)) {
    const m = /^\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})/.exec(u.pathname);
    if (!m) return null;
    // A reply link carries its thread's parent in thread_ts; the thread is the unit.
    const thread = u.searchParams.get("thread_ts");
    const ts = thread && /^\d{10}\.\d{6}$/.test(thread) ? thread : `${m[2]}.${m[3]}`;
    return { ...base, kind: "slack", key: `slack:${m[1]}/${ts}` };
  }
  if (host === "claude.ai" && /^\/(code\/)?(artifact|public\/artifacts)\//.test(u.pathname)) return { ...base, kind: "artifact", key: url.split(/[?#]/)[0] };
  if (host === "claude.ai" && /^\/(?:docs?|public\/docs?)\//.test(u.pathname)) return { ...base, kind: "doc", key: url.split(/[?#]/)[0] };
  if (/^(docs|drive)\.google\.com$/.test(host) || /(^|\.)notion\.(so|site)$/.test(host) || host === "www.notion.so") return { ...base, kind: "doc", key: url.replace(/#[\s\S]*$/, "") };
  return null;
}

/** Linear keys, PR/Slack/Linear/claude.ai/doc links from the workspace's own text. Deduped, in first-seen order. */
export function extractLinks(texts: readonly (string | null | undefined)[], limit = 30): AboutLink[] {
  const found = new Map<string, AboutLink>();
  const add = (link: AboutLink | null) => {
    if (!link || found.size >= limit) return;
    const prior = found.get(link.key);
    // A Linear key seen bare first gains its URL when a link to it shows up later.
    if (prior) { if (!prior.url && link.url) prior.url = link.url; return; }
    found.set(link.key, link);
  };
  for (const text of texts) {
    if (!text) continue;
    const hits: { at: number; link: AboutLink | null }[] = [];
    for (const m of text.matchAll(URL_RE)) hits.push({ at: m.index ?? 0, link: classifyUrl(m[0]) });
    // Keys inside URLs (branch names, Linear slugs) count once through the URL; blank them before the bare scan.
    const bare = text.replace(URL_RE, url => " ".repeat(url.length));
    for (const m of linearKeyMatches(bare)) {
      hits.push({ at: m.at, link: { kind: "linear", key: m.key, url: null, title: null, state: null, priority: null, due: null, who: null, excerpt: null } });
    }
    for (const h of hits.sort((a, b) => a.at - b.at)) add(h.link);
  }
  return [...found.values()];
}

/** Branch names carry keys in lower case ("tom/acme-1312-vendor-fix"). */
export function keysFromBranch(branch: string | null | undefined): string[] {
  if (!branch) return [];
  return [...branch.matchAll(/(?:^|[/_-])([a-z][a-z0-9]{1,9})-(\d{1,6})(?=$|[/_-])/gi)].filter(m => Number(m[2]) > 0 && issuePrefix(m[1]))
    .map(m => `${m[1].toUpperCase()}-${Number(m[2])}`);
}

// ---------- cache ----------

export const ABOUT_TTL_MS = 3_600_000;
/** A failed attempt is retried no sooner than this, unless the developer presses Refresh. */
export const ABOUT_RETRY_MS = 10 * 60_000;

/**
 * Whether to write a new overview. Refresh always does. Otherwise only when there is none, or the inputs changed
 * and the cached one is older than an hour (so a busy agent doesn't buy a new overview per turn).
 */
export function needsOverview(cached: Pick<AboutRecord, "inputsHash" | "generatedAt"> | null, hash: string, now: number, opts: { refresh?: boolean; failedAt?: number | null } = {}): boolean {
  if (opts.refresh) return true;
  if (opts.failedAt && now - opts.failedAt < ABOUT_RETRY_MS) return false;
  if (!cached) return true;
  if (cached.inputsHash === hash) return false;
  const at = Date.parse(cached.generatedAt);
  return !Number.isFinite(at) || now - at >= ABOUT_TTL_MS;
}

/** Stable text for hashing: key order and whitespace don't change the hash. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().filter(k => (value as Record<string, unknown>)[k] !== undefined).map(k => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(typeof value === "string" ? value.replace(/\s+/g, " ").trim() : value ?? null);
}

/** The daily background budget: a counter that resets with the local date. */
export function dailyBudget(state: { date: string; count: number } | null, now: number, cap: number): { allowed: boolean; next: { date: string; count: number } } {
  const d = new Date(now);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const count = state?.date === date ? state.count : 0;
  return count >= cap ? { allowed: false, next: { date, count } } : { allowed: true, next: { date, count: count + 1 } };
}

/** Background generation stops when any Claude account window is above this. */
export const USAGE_CEILING_PCT = 85;
export function usageAllows(accounts: readonly { family: string; windows: readonly { pct: number }[] }[]): boolean {
  return !accounts.some(a => a.family === "claude" && a.windows.some(w => w.pct > USAGE_CEILING_PCT));
}

// ---------- what the Summary line says ----------

function ageWords(iso: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(iso));
  if (!Number.isFinite(ms) || ms < 60_000) return "just now";
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

/** "Summarized by Haiku · 2h ago from the chat, 2 PRs, ACME-1312". Sources that failed follow: "Linear unavailable". */
export function footerText(r: Pick<AboutRecord, "generatedAt" | "basis" | "failed" | "by">, now: number): string {
  const chat = r.basis.source === "transcript" ? "the saved transcript" : r.basis.source === "none" ? "the goal" : "the chat";
  const parts = [r.basis.chat || r.basis.source === "none" ? chat : "", r.basis.prs ? `${r.basis.prs} PR${r.basis.prs === 1 ? "" : "s"}` : "", ...r.basis.issues.slice(0, 3), r.basis.issues.length > 3 ? `${r.basis.issues.length - 3} more issues` : ""].filter(Boolean);
  const from = parts.length ? ` from ${parts.join(", ")}` : "";
  return r.by?.model ? `Summarized by ${modelName(r.by.model)} · ${ageWords(r.generatedAt, now)}${from}` : `Summarized ${ageWords(r.generatedAt, now)}${from}`;
}
/** Phones' one meta line: "Summarized by Haiku · 2m ago from the chat, 2 PRs" -> "Haiku · 2m ago". */
export const shortFooter = (footer: string | null): string => (footer ?? "").split(" from ")[0].replace(/^Summarized (by )?/, "");
/**
 * What the line under the title and the panel's Summary row show. Never invents: only a sentence-form record is shown
 * (older long overviews count as none), and nothing stands in for a sentence that doesn't exist.
 */
export function summaryDisplay(view: AboutView | null | undefined, now: number): { sentence: string | null; pending: boolean; failed: boolean; error: string | null; footer: string | null } {
  const r = currentSummary(view?.record);
  return {
    sentence: r?.gist ?? null, pending: view?.status === "pending", failed: !r && view?.status === "failed",
    error: view?.error ?? null, footer: r ? footerText(r, now) : null,
  };
}

/**
 * While the Summary view is pending (its inputs or its sentence still on the way), how long the client waits before
 * asking again after the `pending`-th pending reply in a row: 500 ms, then 1 s, 2 s, and 3 s from then on.
 */
export function pendingPollMs(pending: number): number {
  return Math.min(3_000, 500 * 2 ** Math.max(0, pending - 1));
}

/** Under the title: the sentence, else the goal when it says more than the title, else "Writing a summary..." while one is being written. */
export function summaryLine(d: Pick<ReturnType<typeof summaryDisplay>, "sentence" | "pending">, w: { title: string; goal: string }): { text: string; kind: "summary" | "goal" | "writing" } | null {
  if (d.sentence) return { text: d.sentence, kind: "summary" };
  const goal = w.goal?.trim();
  if (goal && goal.toLowerCase() !== w.title.trim().toLowerCase()) return { text: goal, kind: "goal" };
  return d.pending ? { text: "Writing a summary…", kind: "writing" } : null;
}

