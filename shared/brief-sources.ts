import { clipText } from "./clip-text";
import { z } from "zod";
import { githubOffText, type GithubOff } from "./github-setup";
import { ASK, askItemSchema, type AskCall, type AskItem } from "./ask";
import { isWriteShaped, SOURCE_HOSTS, type SourceHost } from "./source-hosts";
import { mcpEndpointSchema, type McpEndpoint } from "./http-mcp";
import { lazySchema } from "./lazy-schema";

/**
 * The Morning brief's sources (docs/morning-brief.md#sources): every source is found by the tools its server exposes,
 * never by a server's name (nothing-built-in-about-a-workplace). The servers come from mcpproxy when it is installed,
 * else from the developer's own agent CLI (sources-need-no-proxy, shared/source-hosts.ts). A **recipe** is data: the
 * tools a server must have (matched by name shape and input schema), what it adds to the brief and what it costs. Only
 * read tools are ever matched or called, and never one whose name has a write shape (sources-are-read-only). Pure:
 * discovery and the reads are server/source-tools.ts, server/source-hosts.ts and server/brief-sources.ts.
 */

// ---------- what the host says ----------

/**
 * One server, from `mcpproxy upstream list -o json` or the agent CLI's list (only the fields the brief reads). `host`:
 * where it was found (absent: mcpproxy); `connector`: a claude.ai connector.
 */
/** `listed` (the agent reader): false while no turn has looked at the server's tools yet; turning it on lists it. */
export type Upstream = { host?: SourceHost; connector?: boolean; listed?: boolean; name: string; enabled: boolean; connected: boolean; authenticated: boolean; oauth: boolean; quarantined: boolean; action: string | null; summary: string | null; tools: number;
  /** The agent reader's last listing of this server failed. The tools listed before are kept, and reads go on. */
  listError?: string | null;
  /** Its CLI's server list failed, so nothing says whether it is reachable now: why. */
  unchecked?: string; /** Another server of its CLI has a name that reads the same there: neither is read, and this says so. */ sameName?: string;
  /** Its listing waits for room in the hour's budget until then (ISO). */
  heldUntil?: string; /** No reset is known: `heldUntil` is only when it asks again. */ heldRetry?: boolean };
/** A read-only tool, from `mcpproxy tools list --risk read -o json` or the agent reader's listing: its inputs, and (for Ask's planner and its argument check) each input's type and description. */
export type ReadTool = { server: string; name: string; description: string; props: string[]; required: string[]; params?: Record<string, ToolParam> };
/** One input of a read tool: its JSON type, an array's item type, the values it allows (shared/tool-args.ts shapes and checks a call by these). */
export type ToolParam = { type: string | null; description: string; items?: string | null; enum?: (string | number | boolean)[] };

const str = (v: unknown) => typeof v === "string" ? v : null;
const list = (text: string): unknown[] => {
  try { const j = JSON.parse(text.slice(Math.max(0, text.search(/[[{]/)))) as unknown; return Array.isArray(j) ? j : Object.values(j as object).find(Array.isArray) as unknown[] ?? []; }
  catch { return []; }
};

export function parseUpstreams(text: string): Upstream[] {
  const out: Upstream[] = [];
  for (const u of list(text)) {
    const o = u as Record<string, unknown> | null;
    const name = str(o?.name)?.trim();
    if (!o || !name) continue;
    const health = (o.health ?? {}) as Record<string, unknown>;
    out.push({
      name, enabled: o.enabled !== false, connected: o.connected === true, authenticated: o.authenticated === true, oauth: !!o.oauth, quarantined: o.quarantined === true,
      action: str(health.action), summary: str(health.summary)?.slice(0, 160) ?? null, tools: typeof o.tool_count === "number" ? o.tool_count : 0,
    });
  }
  return out;
}

/**
 * Read tools only: a tool whose annotations say it isn't read-only is dropped even if the list had it. `own`: the names
 * are the server's own (its CLI listed them), so nothing is cut from one.
 */
export function parseReadTools(text: string, own = false): ReadTool[] {
  const out: ReadTool[] = [];
  for (const t of list(text)) {
    const o = t as Record<string, unknown> | null;
    const server = str(o?.server_name)?.trim(); const raw = str(o?.name)?.trim();
    if (!o || !server || !raw) continue;
    if ((o.annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint === false) continue;
    // Some lists prefix the server ("server:tool" or "server__tool"); the brief keeps the bare name.
    const name = own ? raw : raw.startsWith(`${server}:`) ? raw.slice(server.length + 1) : raw.startsWith(`${server}__`) ? raw.slice(server.length + 2) : raw;
    const schema = (o.schema ?? o.inputSchema ?? {}) as { properties?: Record<string, unknown>; required?: unknown };
    const params = Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => {
      const p = (v ?? {}) as { type?: unknown; description?: unknown; items?: { type?: unknown }; enum?: unknown };
      const items = typeof p.items?.type === "string" ? p.items.type : null;
      const allowed = Array.isArray(p.enum) ? p.enum.filter((e): e is string | number | boolean => ["string", "number", "boolean"].includes(typeof e)).slice(0, 50) : [];
      const param: ToolParam = { type: typeof p.type === "string" ? p.type : null, description: (str(p.description) ?? "").slice(0, 200), ...(items ? { items } : {}), ...(allowed.length ? { enum: allowed } : {}) };
      return [k, param];
    }));
    out.push({ server, name, description: (str(o.description) ?? "").slice(0, 1200), props: Object.keys(schema.properties ?? {}), required: Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === "string") : [], params });
  }
  return out;
}

// ---------- recipes ----------

type Matcher = {
  /** The tool's bare name, as `toolWords` spells it: lower case, words joined by "_". */
  name: RegExp;
  /** Never these names (a message search isn't a user search). */
  not?: RegExp;
  /** Every one of these inputs. */
  props?: string[];
  /** At least one of these inputs. */
  anyProps?: string[];
  /** Every input of at least one of these sets (one recipe role, several schemas for it). */
  propSets?: string[][];
  /**
   * The inputs its reader sends: a tool that says it needs any other one could never be read (another tracker's
   * list_issues that wants a repository). `key`: the one it can't do without, checked when the tool lists its inputs.
   * One entry per form of the tool the reader knows (Linear's older and newer server, server/linear-agent.ts).
   */
  sends?: { key: string; also?: string[] }[];
  /** The tool's description. */
  description?: RegExp;
  /** Among several that fit, the one whose name says it reaches further (private channels and DMs too). */
  prefer?: RegExp;
};
export const RECIPE_IDS = ["linear", "chat", "calendar", "mail", "doc"] as const;
export type RecipeId = typeof RECIPE_IDS[number];
export type Recipe = {
  id: RecipeId;
  label: string;
  /** What it adds to the brief, in the developer's words. */
  adds: string;
  /** What a morning costs. */
  cost: string;
  /** Mail is off until turned on (it reads the most personal source). */
  defaultOn: boolean;
  /** Why it starts off, for a recipe that does. */
  offWhy?: string;
  roles: Record<string, Matcher>;
  /** The roles a server must have to match. */
  required: string[];
};

/**
 * The recipes, most specific first: a server takes the first recipe it matches, so a chat server is never also mail.
 * Nothing here names a company, a server instance, a person or an id.
 */
export const RECIPES: readonly Recipe[] = [
  {
    id: "linear", label: "Linear", adds: "Your issue queue, swept each workday morning", cost: "about 7 lookups a morning", defaultOn: true,
    roles: {
      list_issues: { name: /^list_?issues$/, sends: [{ key: "assignee", also: ["state", "orderBy", "limit", "fields"] }, { key: "view", also: ["filter", "select", "orderBy", "limit", "skip"] }] },
      get_issue: { name: /^(get_?issue|retrieve_?entities)$/, sends: [{ key: "id", also: ["fields"] }, { key: "entities", also: ["selectByType"] }] },
      get_user: { name: /^get_?(current_?)?user$/ },
      list_teams: { name: /^list_?teams$/ },
    },
    required: ["list_issues", "get_issue"],
  },
  {
    id: "chat", label: "Chat", adds: "DMs and mentions in the chat window", cost: "2 lookups", defaultOn: true,
    roles: {
      // Two search shapes (chatSearchArgs builds either): a `filters` string beside keywords, or Slack's own server's
      // `query` with its modifiers inside and `channel_types` for where to look.
      messages: { name: /search/, not: /user|people|channel|file|emoji/, propSets: [["filters"], ["query", "channel_types"]], anyProps: ["keywords", "query", "natural_language_query"], prefer: /private|dm|all/ },
      channels: { name: /search_?channels|channels_?search/ },
      people: { name: /search_?users|users_?search|search_?people/ },
      thread: { name: /read_?thread/ },
      // A conversation's history by time (Compass reads by cursor, never by a relevance search): a conversation id and
      // an oldest time.
      history: { name: /(read|get|fetch)_?(channel|conversation|messages?)|history/, not: /thread|search|user|file/, anyProps: ["channel_id", "channel", "conversation_id", "conversation"] },
    },
    required: ["messages", "channels"],
  },
  {
    id: "calendar", label: "Calendar", adds: "Your meetings", cost: "1 lookup", defaultOn: true,
    roles: { events: { name: /(list|search)[-_]?events|events[-_]?(list|search)/, anyProps: ["timeMin", "time_min", "start", "startTime", "start_time", "from", "after"] } },
    required: ["events"],
  },
  {
    id: "mail", label: "Mail", adds: "Unread mail addressed to you that asks something", cost: "1 lookup", defaultOn: false, offWhy: "Off by default: it reads your inbox.",
    roles: { messages: { name: /(search|list)[-_]?(e?mails?|messages|threads)/, anyProps: ["query", "q", "search"], description: /e-?mail|inbox/i } },
    required: ["messages"],
  },
  {
    // Docs (Compass's doc places): a page read by its id or link, and a search to pick one. Only the pages a Compass
    // source names are ever read; the brief itself reads nothing here.
    id: "doc", label: "Docs", adds: "The pages you add as places", cost: "1 lookup per page a read, a model call only when it changed", defaultOn: true,
    roles: {
      read: { name: /^(?:[a-z0-9]+[-_])?(fetch|get|read|retrieve)(?:[-_](page|doc|document))?$/i, anyProps: ["id", "page_id", "pageId", "document_id", "documentId", "doc_id", "url"], description: /page|doc/i },
      search: { name: /search/i, not: /user|people|channel|message|mail|event|issue/i, anyProps: ["query", "q"], description: /page|doc/i },
    },
    required: ["read", "search"],
  },
];
export const recipe = (id: RecipeId): Recipe => RECIPES.find(r => r.id === id)!;

/** A tool's name as the recipes read it: its words in lower case, joined by "_" (ListIssues, list-issues and list_issues are one). */
export const toolWords = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase();

const named = (t: ReadTool, m: Matcher) => { const n = toolWords(t.name); return m.name.test(n) && !m.not?.test(n); };
const fits = (t: ReadTool, m: Matcher) => named(t, m) && (m.props ?? []).every(p => t.props.includes(p))
  && (!m.anyProps || m.anyProps.some(p => t.props.includes(p))) && (!m.propSets || m.propSets.some(set => set.every(p => t.props.includes(p))))
  && (!m.sends || m.sends.some(s => (!t.props.length || t.props.includes(s.key)) && t.required.every(r => r === s.key || !!s.also?.includes(r))))
  && (!m.description || m.description.test(t.description));

/** The recipe a server's read tools match, and the tool for each role it has. Null: no recipe fits. */
export function matchRecipe(tools: readonly ReadTool[]): { recipe: RecipeId; roles: Record<string, string> } | null {
  // A name with a write shape is never matched, even when a recipe's pattern would take it (sources-are-read-only).
  const sorted = tools.filter(t => !isWriteShaped(t.name)).sort((a, b) => a.name.localeCompare(b.name));
  for (const r of RECIPES) {
    const roles: Record<string, string> = {};
    for (const [role, m] of Object.entries(r.roles)) {
      const all = sorted.filter(x => fits(x, m));
      const t = (m.prefer && all.find(x => m.prefer!.test(toolWords(x.name)))) || all[0];
      if (t) roles[role] = t.name;
    }
    if (r.required.every(role => roles[role])) return { recipe: r.id, roles };
  }
  return null;
}

/** Every server's match, in the order its host lists servers. */
export type Matched = { server: string; recipe: RecipeId | null; roles: Record<string, string>; readTools: number };
export function matchServers(tools: readonly ReadTool[]): Matched[] {
  const by = new Map<string, ReadTool[]>();
  for (const t of tools) by.set(t.server, [...by.get(t.server) ?? [], t]);
  return [...by].map(([server, ts]) => { const m = matchRecipe(ts); return { server, recipe: m?.recipe ?? null, roles: m?.roles ?? {}, readTools: ts.length }; });
}

/** What a server's own name says it is. It only words a message or offers a server to try, never decides what is read. */
export const LOOKS_LIKE: Partial<Record<RecipeId, RegExp>> = { linear: /\blinear\b/i, chat: /\b(slack|teams)\b/i, calendar: /calendar/i };
/** Servers that list tools and are (`known`), or by name look like, this recipe's, but whose tools don't match it. */
export const unrecognized = (matched: readonly Matched[], id: RecipeId, known: readonly string[] = []): string[] =>
  matched.filter(m => m.recipe !== id && (known.includes(m.server) || LOOKS_LIKE[id]?.test(m.server))).map(m => m.server);
export const unrecognizedLine = (id: RecipeId): string => `${recipe(id).label} is connected, but Follow-up doesn't recognize its tools. A Follow-up update may fix it.`;

/** `server:tool` for a recipe's role: the first server that matches (and is allowed), else null. */
export function toolFor(matched: readonly Matched[], id: RecipeId, role: string, allowed: (server: string) => boolean = () => true): string | null {
  const m = matched.find(x => x.recipe === id && x.roles[role] && allowed(x.server));
  return m ? `${m.server}:${m.roles[role]}` : null;
}

/** The developer's own chat id, as a chat tool describes it ("Current logged in user's user_id is U..."). */
export function selfIdFrom(tools: readonly ReadTool[]): string | null {
  for (const t of tools) { const m = /user_id is ([A-Z][A-Z0-9]{6,})/.exec(t.description); if (m) return m[1]; }
  return null;
}

/**
 * What a chat message search looks for: DMs only, one conversation (`in`: `<@U...>` or `<#C...>`), a mention of the
 * developer (`mention`: their chat user id), and a day range (`after`/`before`: YYYY-MM-DD, the chat's own day bounds).
 */
export type ChatQuery = { dm?: boolean; in?: string; mention?: string | null; after?: string; before?: string };

/**
 * One chat search in the shape the matched tool's schema takes (its input names, `props`): a `filters` string beside
 * `keywords`, or a single `query` with the modifiers inside and `channel_types` for DMs (Slack's own server, whose
 * search has no `filters`). Every caller builds its search here, so a new shape is one more branch, never a second
 * builder in a reader. The result is shaped to the schema again by the read (shapeArgs).
 */
export function chatSearchArgs(props: readonly string[], s: ChatQuery): Record<string, unknown> {
  const mods = [s.in ? `in:${s.in}` : "", s.after ? `after:${s.after}` : "", s.before ? `before:${s.before}` : ""].filter(Boolean);
  if (!props.includes("filters") && props.includes("query")) {
    return { query: [s.mention ? `<@${s.mention}>` : "", ...mods].filter(Boolean).join(" "), ...(s.dm ? { channel_types: "im,mpim" } : {}) };
  }
  return { ...(s.mention ? { keywords: [`<@${s.mention}>`] } : {}), query: "", natural_language_query: "", filters: [s.dm ? "is:dm" : "", ...mods].filter(Boolean).join(" ") };
}

/** One chat message as a JSON reply carries it, in any of the shapes the chat tools answer with. */
export type ChatJsonMessage = { ts: string; user: string | null; name: string | null; channel: string | null; text: string; permalink: string | null; replies: number };

/**
 * The messages of a chat tool's JSON reply, or null when the reply isn't JSON with a message list: `messages` or
 * `results.messages`, each message with `ts` / `message_ts`, `user` / `author_user_id`, a name (`author_name`,
 * `real_name`, `user_name`, `username`, `name`), `channel_name`, `text` / `content` and `permalink`. One reader for
 * every JSON shape, so the ranker's and Compass's parsers can't disagree on one.
 */
export function chatJsonMessages(reply: string): ChatJsonMessage[] | null {
  let j: unknown;
  try { j = JSON.parse(reply); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  const results = o.results && typeof o.results === "object" ? o.results as Record<string, unknown> : null;
  const list = Array.isArray(o.messages) ? o.messages : Array.isArray(results?.messages) ? results!.messages as unknown[] : null;
  if (!list) return null;
  const str = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : null;
  const out: ChatJsonMessage[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    const ts = str(m.ts) ?? str(m.message_ts);
    const text = str(m.text) ?? str(m.content);
    if (!ts || !/^\d{9,11}(\.\d+)?$/.test(ts) || !text) continue;
    const link = str(m.permalink);
    out.push({ ts, user: str(m.user) ?? str(m.author_user_id), name: str(m.author_name) ?? str(m.real_name) ?? str(m.user_name) ?? str(m.username) ?? str(m.name),
      channel: str(m.channel_name), text, permalink: link && /^https:\/\//.test(link) ? link : null, replies: typeof m.reply_count === "number" ? m.reply_count : 0 });
  }
  return out;
}

/** Only the inputs a tool takes (names only; a read's arguments are shaped to the whole schema by shapeArgs, shared/tool-args.ts). */
export function fitArgs(props: readonly string[], args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([k, v]) => props.includes(k) && v !== undefined));
}

/** A time range in whatever inputs the tool takes: timeMin/timeMax, start/end, from/to, after/before. */
export function rangeArgs(props: readonly string[], start: string, end: string, timeZone: string | null): Record<string, unknown> {
  const pick = (names: string[]) => names.find(n => props.includes(n));
  const lo = pick(["timeMin", "time_min", "start", "startTime", "start_time", "from", "after"]);
  const hi = pick(["timeMax", "time_max", "end", "endTime", "end_time", "to", "before"]);
  const zone = pick(["timeZone", "time_zone", "timezone", "tz"]);
  return { ...(lo ? { [lo]: start } : {}), ...(hi ? { [hi]: end } : {}), ...(zone && timeZone ? { [zone]: timeZone } : {}) };
}

// ---------- parsing what a calendar or mail tool returns ----------

/** `guests`: how many others it invites (null: the reply doesn't say), for a Compass calendar place's "meetings with guests". */
export type BriefEvent = { title: string; start: string | null; url: string | null; guests?: number | null;
  /** When it ends, when the reply says (the daily brief's day line; never part of the ranker's input). */
  end?: string | null };
export type BriefMail = { from: string | null; subject: string; at: string | null; url: string | null };

/** Every object in a JSON reply (the reply is often JSON inside a text block, or JSON inside a string field). */
function objects(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 6 || out.length > 400) return;
    if (typeof v === "string" && /^\s*[[{]/.test(v)) { try { walk(JSON.parse(v), depth + 1); } catch { /* text */ } return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (v && typeof v === "object") { out.push(v as Record<string, unknown>); for (const x of Object.values(v)) walk(x, depth + 1); }
  };
  try { walk(JSON.parse(text), 0); } catch { /* not JSON */ }
  return out;
}
const firstStr = (o: Record<string, unknown>, keys: string[]) => { for (const k of keys) { const v = o[k]; if (typeof v === "string" && v.trim()) return v.trim(); } return null; };
const when = (v: unknown): string | null => typeof v === "string" ? v : v && typeof v === "object" ? firstStr(v as Record<string, unknown>, ["dateTime", "date_time", "date"]) : null;
const httpUrl = (s: string | null) => s && /^https?:\/\//.test(s) ? s.slice(0, 500) : null;

/** Today's meetings from a calendar reply: JSON events with a title and a start, else markdown/text lines. At most 20. */
export function parseEvents(text: string): BriefEvent[] {
  const seen = new Set<string>(); const out: BriefEvent[] = [];
  for (const o of objects(text)) {
    const title = firstStr(o, ["title", "summary", "subject", "name"]);
    const start = when(o.start ?? o.startTime ?? o.start_time ?? o.startDate);
    if (!title || !start) continue;
    const k = `${title}|${start}`; if (seen.has(k)) continue; seen.add(k);
    const people = [o.attendees, o.guests, o.participants].find(Array.isArray) as unknown[] | undefined;
    const others = people ? people.filter(p => !(p && typeof p === "object" && ((p as { self?: unknown }).self === true || (p as { organizer?: unknown }).organizer === true && people.length === 1))).length : null;
    const end = when(o.end ?? o.endTime ?? o.end_time ?? o.endDate);
    out.push({ title: clipText(title, 160), start: start.slice(0, 40), url: httpUrl(firstStr(o, ["htmlLink", "url", "link", "meetingUrl", "hangoutLink"])), ...(others !== null ? { guests: others } : {}), ...(end ? { end: end.slice(0, 40) } : {}) });
  }
  if (!out.length) {
    // Text form: "- 10:00-10:30 Standup" or "10:00 Standup".
    for (const m of text.matchAll(/^\s*(?:[-*]\s*)?(?:\*\*)?(\d{1,2}:\d{2})(?:\s*[-\u2013]\s*(\d{1,2}:\d{2}))?(?:\*\*)?\s*[:\u00b7-]?\s*(.{2,160})$/gm)) out.push({ title: m[3].trim(), start: m[1], url: null, ...(m[2] ? { end: m[2] } : {}) });
  }
  return out.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? "")).slice(0, 20);
}

/** Unread mail from a mail reply: JSON messages with a subject. At most 20. */
export function parseMail(text: string): BriefMail[] {
  const seen = new Set<string>(); const out: BriefMail[] = [];
  for (const o of objects(text)) {
    const subject = firstStr(o, ["subject", "title"]);
    if (!subject) continue;
    const from = firstStr(o, ["from", "sender", "fromName", "from_name"]) ?? (o.from && typeof o.from === "object" ? firstStr(o.from as Record<string, unknown>, ["name", "email", "address"]) : null);
    const at = firstStr(o, ["date", "receivedAt", "received_at", "internalDate", "sentAt"]);
    const k = `${from}|${subject}`; if (seen.has(k)) continue; seen.add(k);
    out.push({ from: from?.slice(0, 80) ?? null, subject: subject.slice(0, 200), at: at?.slice(0, 40) ?? null, url: httpUrl(firstStr(o, ["url", "link", "webLink"])) });
  }
  return out.slice(0, 20);
}

// ---------- the sources the brief shows ----------

export const SOURCE_HEALTH = ["ok", "sign-in", "failed", "off"] as const;
export type SourceHealthState = typeof SOURCE_HEALTH[number];
/** recipe: a known kind of source; builtin: GitHub, Paseo; ask: no recipe fits, so a fast model plans its reads (Ask, off until previewed and turned on); skipped: no read tools at all. */
export const SOURCE_KINDS = ["recipe", "builtin", "ask", "skipped"] as const;
/** The built-in sources: GitHub (every `gh` account) and Paseo itself (Follow-up's own state, always on). */
export const GITHUB_SOURCE = "gh";
export const PASEO_SOURCE = "paseo";
export const sourceId = (server: string) => `mcp:${server}`;

export const briefSourceSchema = lazySchema(() => z.object({
  id: z.string(),
  kind: z.enum(SOURCE_KINDS),
  recipe: z.enum(RECIPE_IDS).nullable(),
  label: z.string(),
  /** The server it reads. */
  server: z.string().nullable(),
  /** Where the server was found: mcpproxy, Claude Code or Codex (absent for GitHub and Paseo). */
  via: z.enum(SOURCE_HOSTS).nullable().optional(),
  adds: z.string(),
  cost: z.string().nullable(),
  on: z.boolean(),
  /** Whether the developer (or an agent) can turn it on or off. Paseo can't; a source with no recipe can't yet. */
  canToggle: z.boolean(),
  health: z.enum(SOURCE_HEALTH),
  /**
   * The server's own health, whatever the brief does with it: whether the Assistant can read it now (the header row,
   * invariant 472). A source off in the brief whose server is fine is live. Absent on rows saved before 2.8.1.
   */
  live: z.enum(SOURCE_HEALTH).optional(),
  /** One short line: why it isn't ok, or what it read. */
  detail: z.string().nullable(),
  /** Its background read or listing waits for room until then (ISO); `detail` says for what. Held is not failed. */
  heldUntil: z.string().nullable().optional(),
  heldRetry: z.boolean().optional(),
  /** A command that fixes it (a sign-in), shown to copy. */
  command: z.string().nullable(),
  /** When the brief last read it (ok or not). */
  readAt: z.string().nullable(),
  readTools: z.number().int(),
  /** An Ask source's last ask (a preview or a morning's): what it found, how many reads it ran, or why it failed. */
  asked: z.object({ at: z.string(), preview: z.boolean(), items: z.array(askItemSchema), tools: z.array(z.string()), error: z.string().nullable(), canTurnOn: z.boolean() }).nullable().optional(),
}));
export type BriefSource = z.infer<typeof briefSourceSchema>;
/** What the store keeps of an Ask: the morning-brief file's `sources.asked[id]`. */
export type AskedEntry = { at: string; preview: boolean; items: AskItem[]; calls: AskCall[]; error: string | null; /** This morning's ask waits for room until then (ISO), and why; the rest is the ask before it. */ held?: { until: string; why: string; retry?: boolean; /** When it last asked for room. */ askedAt?: string } | null };
export const ASK_COST = "up to 3 lookups and usually one quick model call a morning";

/** What the last read of a source said, kept by the reader (the ranker, the sweep, a Retry). */
export type SourceRead = { at: string; ok: boolean; error: string | null };

/** A server's own health: turned off, quarantined, waiting for a sign-in, not connected, or fine. Its words name its host. */
export function upstreamHealth(u: Upstream | undefined): { health: SourceHealthState; detail: string | null; command?: string } {
  if (!u) return { health: "failed", detail: "Your MCP servers no longer list it." };
  if (u.sameName) return { health: "off", detail: u.sameName };
  if (u.host === "codex") return u.action === "login" ? { health: "sign-in", detail: "Needs a sign-in in Codex.", command: `codex mcp login ${u.name}` } : { health: "ok", detail: null };
  if (u.host === "pi") {
    if (u.action === "login") return { health: "sign-in", detail: "Needs a sign-in in Pi.", command: `pi mcp login ${u.name}` };
    // Only an older Pi's servers come unchecked: it can't read them, and its note says to update it.
    if (u.action === "pending") return { health: "off", detail: u.summary };
    return u.connected ? { health: "ok", detail: null } : { health: "failed", detail: "Pi couldn't connect to it." };
  }
  // The MCP endpoint lists only what it can reach: a listed server is connected.
  if (u.host === "http") return u.connected ? { health: "ok", detail: null } : { health: "failed", detail: u.summary ?? "Not connected." };
  if (u.host === "claude") {
    if (u.unchecked) return { health: "failed", detail: u.unchecked };
    if (u.action === "login") return { health: "sign-in", detail: u.connector ? "Needs a sign-in: connect it in claude.ai's Connectors settings." : "Needs a sign-in: run /mcp in Claude Code and pick it." };
    if (u.action === "pending") return { health: "failed", detail: "Claude Code hasn't checked it: approve it, or trust its folder, in Claude Code." };
    if (!u.connected) return { health: "failed", detail: "Claude Code couldn't connect to it." };
    return { health: "ok", detail: null };
  }
  if (!u.enabled) return { health: "off", detail: "Turned off in mcpproxy." };
  if (u.quarantined) return { health: "failed", detail: "Quarantined in mcpproxy: approve it there first." };
  if (/login|auth/i.test(u.action ?? "") || (u.oauth && !u.authenticated && !u.connected)) return { health: "sign-in", detail: "Needs a sign-in in mcpproxy, or connect it on claude.ai.", command: "mcpproxy auth login" };
  if (!u.connected) return { health: "failed", detail: u.summary ? `Not connected: ${u.summary}` : "Not connected." };
  return { health: "ok", detail: null };
}

/**
 * The Sources card's rows: every server its host lists (a recipe's source, one with no recipe yet, or one with no read
 * tools) plus GitHub and Paseo. `on` holds the developer's choices; a recipe's default applies otherwise, except on the
 * agent reader (`defaultsOff`), where nothing is read until the developer turns it on (nothing-runs-unset). A source
 * that is on and whose upstream is fine shows its last read: failed with the read's one line, else ok.
 */
export function briefSources(input: {
  upstreams: readonly Upstream[]; matched: readonly Matched[]; on: Readonly<Record<string, boolean>>;
  /**
   * When the host listed `upstreams` (ISO). A read that worked after it clears the list's failure for that server: the
   * server answered since, so an older "not connected" or "no longer list it" isn't true any more (null: no listing).
   */
  listedAt?: string | null;
  reads: Readonly<Record<string, SourceRead | undefined>>; github: { accounts: number | null; off?: GithubOff | null };
  asked?: Readonly<Record<string, AskedEntry | undefined>>;
  /** The worker's clock: whether a preview is fresh enough to turn Ask on. */
  now?: number;
  /** The agent reader serves the reads: a recipe starts off until turned on (nothing-runs-unset). */
  defaultsOff?: boolean;
}): BriefSource[] {
  const rows: BriefSource[] = [];
  const matchedBy = new Map(input.matched.map(m => [m.server, m]));
  const names = [...new Set([...input.upstreams.map(u => u.name), ...input.matched.map(m => m.server)])];
  for (const server of names) {
    const id = sourceId(server);
    const u = input.upstreams.find(x => x.name === server);
    const m = matchedBy.get(server);
    const r = m?.recipe ? recipe(m.recipe) : null;
    const read = input.reads[id];
    // A read that worked since the host's list answers for the server now: the list's older failure is cleared.
    const listed = upstreamHealth(u);
    const answeredSince = (at: string | null | undefined) => !!at && !!input.listedAt && at > input.listedAt;
    const readOk = r ? !!read?.ok && answeredSince(read.at) : (a => !!a && !a.preview && !a.error && answeredSince(a.at))(input.asked?.[id]);
    const up = (listed.health === "failed" || listed.health === "sign-in") && readOk ? { health: "ok" as const, detail: null } : listed;
    // A failed listing is the row's to say, not the server's health: the tools listed before still read, so the morning goes on.
    const unlisted = !readOk ? u?.listError ?? null : null;
    const via = u?.host ?? (m ? "mcpproxy" : null);
    if (r) {
      const on = input.on[id] ?? (input.defaultsOff ? false : r.defaultOn);
      const health = !on ? "off" : up.health !== "ok" ? up.health : unlisted || (read && !read.ok) ? "failed" : "ok";
      const detail = !on ? (input.on[id] === false ? "Off in the brief." : input.defaultsOff ? "Off until you turn it on." : r.offWhy ?? "Off until you turn it on.") : up.health !== "ok" ? up.detail : read && !read.ok ? read.error : unlisted;
      rows.push({ id, kind: "recipe", recipe: r.id, label: r.label, server, via, adds: r.adds, cost: r.cost, on, canToggle: true, health, live: up.health, detail, command: on && up.health === "sign-in" ? up.command ?? null : null, readAt: read?.at ?? null, readTools: m!.readTools });
    } else if (m?.readTools) {
      // Ask: off until the developer previews it and turns it on (ask-is-validated).
      const asked = input.asked?.[id] ?? null;
      // A server turned on before it was listed lands here with no preview: off until previewed (ask-is-validated).
      const on = (input.on[id] ?? false) && (!input.defaultsOff || !!asked);
      const health = !on ? "off" : up.health !== "ok" ? up.health : unlisted || (asked?.error && !asked.preview) ? "failed" : "ok";
      const held = on && health === "ok" ? asked?.held ?? null : null;
      const detail = !on ? null : up.health !== "ok" ? up.detail : asked?.error && !asked.preview ? asked.error : unlisted ?? held?.why ?? null;
      rows.push({
        id, kind: "ask", recipe: null, label: server, server, via,
        adds: on ? "Asked each workday morning · a fast model picks the reads" : asked ? "Off · previewed, not on yet" : "Not read yet. Preview to see what it would add.",
        cost: on ? ASK_COST : null, on, canToggle: true, health, live: up.health, detail, ...(held ? { heldUntil: held.until, heldRetry: !!held.retry } : {}), command: on && up.health === "sign-in" ? up.command ?? null : null, readAt: asked && !asked.preview ? asked.at : null, readTools: m.readTools,
        asked: asked ? { at: asked.at, preview: asked.preview, items: asked.items, tools: [...new Set(asked.calls.map(c => c.tool))], error: asked.error, canTurnOn: !asked.error && (input.now ?? Date.now()) - Date.parse(asked.at) <= ASK.previewMs } : null,
      });
    } else {
      // On the agent reader a server with no match may not be listed yet: its host's note says which. A found server
      // that isn't listed can be turned on (that lists it); its health is the CLI's own.
      const agent = u?.host === "claude" || u?.host === "codex" || u?.host === "pi";
      const found = agent && u.listed === false;
      const on = found && (input.on[id] ?? false);
      rows.push({
        id, kind: "skipped", recipe: null, label: server, server, via, adds: agent && u?.summary ? u.summary : "Only has tools that change things, so the brief stays away.",
        cost: null, on, canToggle: found, health: up.health === "ok" ? (on ? "ok" : "off") : up.health, live: up.health, ...(on && up.health === "ok" && u.heldUntil ? { heldUntil: u.heldUntil, heldRetry: !!u.heldRetry } : {}), detail: up.health === "ok" && on && u.heldUntil ? u.summary : up.health === "ok" || (agent && up.detail === u?.summary) ? null : up.detail, command: on && up.health === "sign-in" ? up.command ?? null : null, readAt: null, readTools: 0,
      });
    }
  }
  const gh = input.reads[GITHUB_SOURCE];
  const ghOn = input.on[GITHUB_SOURCE] ?? true;
  rows.push({
    id: GITHUB_SOURCE, kind: "builtin", recipe: null, label: "GitHub", server: null,
    adds: (input.github.accounts ?? 0) > 1 ? `Review requests on your ${input.github.accounts} gh accounts` : "Review requests for you", cost: (input.github.accounts ?? 0) > 1 ? "1 lookup per account" : "1 lookup",
    on: ghOn, canToggle: true,
    // accounts null: gh didn't answer in time; the last read decides.
    health: !ghOn ? "off" : input.github.off || input.github.accounts === 0 ? "sign-in" : gh && !gh.ok ? "failed" : "ok",
    live: input.github.off || input.github.accounts === 0 ? "sign-in" : gh && !gh.ok ? "failed" : "ok",
    detail: !ghOn ? "Off in the brief." : input.github.off ? githubOffText(input.github.off, "Review requests") : input.github.accounts === 0 ? "Needs a sign-in to the GitHub CLI." : gh && !gh.ok ? gh.error : null,
    command: ghOn && input.github.accounts === 0 ? "gh auth login" : null,
    readAt: gh?.at ?? null, readTools: 0,
  });
  rows.push({ id: PASEO_SOURCE, kind: "builtin", recipe: null, label: "Paseo", server: null, adds: "Your workspaces, their asks and PRs", cost: "no outside calls", on: true, canToggle: false, health: "ok", live: "ok", detail: null, command: null, readAt: null, readTools: 0 });
  return rows;
}

/**
 * A built-in input as Settings -> Connections lists it among the sources (one-place-for-priority-inputs): its name in the
 * developer's words and the role it plays. The queue and review requests set priorities; the chat window, the
 * calendar, mail, Paseo and Ask servers are Background, read into AI priority with no notes.
 */
export function inputLabel(row: Pick<BriefSource, "id" | "recipe" | "kind" | "label">): string {
  if (row.recipe === "linear") return "Your Linear queue";
  if (row.recipe === "chat") return "Your DMs and mentions";
  if (row.recipe === "calendar") return "Your calendar";
  if (row.recipe === "mail") return "Your mail";
  if (row.recipe === "doc") return "Your docs";
  if (row.id === GITHUB_SOURCE) return "Review requests";
  if (row.id === PASEO_SOURCE) return "Your workspaces";
  return row.label;
}
export const inputRole = (row: Pick<BriefSource, "id" | "recipe">): "Sets your priorities" | "Background" | "Doc places" =>
  row.recipe === "linear" || row.id === GITHUB_SOURCE ? "Sets your priorities" : row.recipe === "doc" ? "Doc places" : "Background";

/** The brief's one Sources sentence: muted "5 sources read" until something fails, then what failed. */
export function sourcesLine(rows: readonly BriefSource[]): { tone: "muted" | "warn"; text: string } {
  const used = rows.filter(r => r.on && r.kind !== "skipped");
  const bad = used.filter(r => r.health === "failed" || r.health === "sign-in");
  if (!bad.length) return { tone: "muted", text: `${used.length} source${used.length === 1 ? "" : "s"} read` };
  return { tone: "warn", text: bad.map(r => `${r.label} ${r.health === "sign-in" ? "needs a sign-in" : "failed"}`).join(" · ") };
}

// ---------- changes ----------

export const sourcesChangeSchema = lazySchema(() => z.strictObject({
  /** Turn sources on or off by id (`mcp:<server>`, `gh`). */
  on: z.record(z.string().min(1).max(120), z.boolean()).optional(),
  /** Read one source again now (its Retry): one read, the result kept as its health. */
  retry: z.string().min(1).max(120).optional(),
  /** Check sources again: ask the host (mcpproxy, or your agent CLI) what it has now. */
  check: z.boolean().optional(),
  /** Preview an Ask source (`mcp:<server>`): one ask now, its items shown, nothing turned on. Turning Ask on needs one. */
  preview: z.string().min(1).max(120).optional(),
  /** The MCP endpoint sources are read from first ({url, keyFile, header}: a key file path, never the key), or null to stop using one. */
  endpoint: mcpEndpointSchema.nullable().optional(),
}));
export type SourcesChange = z.infer<typeof sourcesChangeSchema>;

/**
 * A change, checked against the sources there are: unknown ids, Paseo and servers with no read tools are refused, and
 * an Ask source turns on only after a preview (or a morning's ask) under ASK.previewMs old that didn't fail.
 */
export function applySourcesChange(on: Readonly<Record<string, boolean>>, rows: readonly BriefSource[], change: SourcesChange, now = Date.now()): { ok: true; on: Record<string, boolean> } | { ok: false; error: string } {
  const next = { ...on };
  for (const [id, value] of Object.entries(change.on ?? {})) {
    const row = rows.find(r => r.id === id);
    if (!row) return { ok: false, error: `No source ${id}. brief_sources lists them.` };
    if (!row.canToggle) return { ok: false, error: row.kind === "builtin" ? `${row.label} is always read.` : `${row.label} has no read-only tools, so the brief can't read it.` };
    if (row.kind === "ask" && value && !row.on) {
      const a = row.asked;
      if (!a || now - Date.parse(a.at) > ASK.previewMs) return { ok: false, error: `Preview ${row.label} first (preview: "${id}"), so you see what Ask would read before it's on.` };
      if (a.error) return { ok: false, error: `${row.label}'s preview failed (${a.error}). Preview it again first.` };
    }
    next[id] = value;
  }
  if (change.retry && !rows.some(r => r.id === change.retry)) return { ok: false, error: `No source ${change.retry}. brief_sources lists them.` };
  if (change.preview) {
    const row = rows.find(r => r.id === change.preview);
    if (!row) return { ok: false, error: `No source ${change.preview}. brief_sources lists them.` };
    if (row.kind !== "ask") return { ok: false, error: `${row.label} has a recipe; only Ask sources have a preview.` };
  }
  return { ok: true, on: next };
}

/** `checking`: the host is being asked now; `retrying`: sources being read again now (the card polls until both clear). */
/** `previewing`: Ask sources being previewed now. */
/** `host`: what served the last discovery: mcpproxy, the agent reader (`agent`), or nothing yet. */
export type SourcesView = { sources: BriefSource[]; host?: "http" | "mcpproxy" | "agent" | null;
  /** Which host served, each host's read count (no data), and the MCP endpoint setting (a key file path, never the key) with its last error. */
  hosts?: { served: "http" | "mcpproxy" | "agent" | null; reads: Record<"http" | "mcpproxy" | "agent", number>; endpoint: McpEndpoint | null; /** The key was pasted into Settings, so its file is Follow-up's own. */ ownKey?: boolean; endpointError: string | null }; checkedAt: string | null; error: string | null; line: ReturnType<typeof sourcesLine>; checking: boolean; retrying: string[]; previewing: string[] };
