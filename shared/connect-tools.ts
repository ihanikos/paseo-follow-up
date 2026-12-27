import { z } from "zod";
import type { BriefSource, RecipeId } from "./brief-sources";
import { lazySchema } from "./lazy-schema";
import { sourceFace, type BrandKey } from "./source-display";

/**
 * The one card that connects the developer's tools (docs/morning-brief.md#setup-by-conversation), the same in the
 * Assistant's chat and in Settings → Connections. For someone with Claude, Connect opens claude.ai's connectors page and
 * the row turns green by itself once a test read answers; the card never asks for "I signed in".
 * Follow-up adds and signs in nothing itself (setup-only-finds-connections). Pure: which row is in which state;
 * server/connect-tools.ts looks and tests.
 */

/** Where claude.ai's connectors are connected and signed in: any browser, on any machine. */
export const CONNECTORS_URL = "https://claude.ai/settings/connectors";
/** How long a row waits for what was connected on claude.ai before it offers Connect again. */
export const CONNECT_WAIT_MS = 10 * 60_000;

export const CONNECT_SERVICES = ["linear", "slack", "calendar", "other"] as const;
export type ConnectService = typeof CONNECT_SERVICES[number];
/** The three the card always names; "other" is whatever else the developer connects. */
export const NAMED_SERVICES = ["linear", "slack", "calendar"] as const satisfies readonly ConnectService[];
type Named = typeof NAMED_SERVICES[number];

const RECIPE: Record<Named, RecipeId> = { linear: "linear", slack: "chat", calendar: "calendar" };
/**
 * A server nobody looked at yet only has a name, so its name says which row offers to try it. It decides nothing: the
 * test read goes by the server's tools (nothing-built-in-about-a-workplace), and one that turns out to be something
 * else never turns the row green.
 */
const HINT: Record<Named, RegExp> = { linear: /\blinear\b/i, slack: /\b(slack|teams)\b/i, calendar: /calendar/i };

export const CONNECT_STATES = ["off", "found", "waiting", "testing", "on", "failed"] as const;
export type ConnectState = typeof CONNECT_STATES[number];
/** How a missing tool is connected here: on claude.ai, in the MCP server Follow-up reads through, or nowhere yet. */
export const CONNECT_WAYS = ["claude", "proxy", "none"] as const;
export type ConnectWay = typeof CONNECT_WAYS[number];

/** MCP Proxy on this machine: one click from installed, installing, or there. */
export const mcpProxyViewSchema = lazySchema(() => z.object({ state: z.enum(["install", "installing", "ready"]), /** Why the last install failed. */ detail: z.string().nullable(),
  /** The workspace a Paseo browser tab opens in for a sign-in (the Assistant's), when there is one. */ tabIn: z.string().nullable().default(null) }));
export type McpProxyView = z.infer<typeof mcpProxyViewSchema>;

export const connectRowSchema = lazySchema(() => z.object({
  id: z.string(), service: z.enum(CONNECT_SERVICES), state: z.enum(CONNECT_STATES),
  /** What the row's server is called, when it isn't the product the row is named after (someone's Teams, or Notion). */
  name: z.string().nullable(),
  /** The server the row is about, when there is one. */
  server: z.string().nullable(),
  /** A test read's count, or why it failed. */
  line: z.string().nullable(),
  /** Where this row's Connect leads: claude.ai, MCP Proxy's sign-in, or nowhere (no Connect). */
  by: z.enum(["claude", "mcp-proxy"]).nullable().default(null),
  /** The sign-in page of a row that waits for one through MCP Proxy: it opens again, in either browser. */
  url: z.string().nullable().default(null),
}));
export type ConnectRow = z.infer<typeof connectRowSchema>;
export const connectViewSchema = lazySchema(() => z.object({
  /** null until the first look at what's there came back. */
  way: z.enum(CONNECT_WAYS).nullable(),
  /** A look is running: ask again soon. */
  looking: z.boolean(),
  rows: z.array(connectRowSchema),
  /** Connecting through the MCP Proxy plugin instead: null when it can't work here, so it isn't offered. */
  mcpProxy: mcpProxyViewSchema.nullable().default(null),
  /** The card shows the MCP Proxy side: its install, or the rows that connect through it. */
  through: z.boolean().default(false),
}));
export type ConnectView = z.infer<typeof connectViewSchema>;

/** A row the developer pressed Connect on: since when, and how its look is going. */
export type ConnectWait = { since: number; testing: string | null; error: { server: string | null; line: string } | null; url?: string | null };
export type Tested = Readonly<Record<string, { line: string; ok: boolean } | undefined>>;

const serves = (service: Named, s: BriefSource) => s.kind === "skipped" ? !!s.server && HINT[service].test(s.server) : s.recipe === RECIPE[service];
/** Only a server Follow-up can read can turn a row green. Every agent CLI's are, but for a Pi too old to read its own. */
const readable = (s: BriefSource) => !!s.server && !(s.via === "pi" && s.live === "off");
const connected = (s: BriefSource) => (s.live ?? s.health) === "ok" || (s.live === undefined && s.health === "off");
/** A server a test may be tried on: connected, readable, and not known to hold only tools that change things. */
export const canTry = (s: BriefSource) => readable(s) && connected(s) && (s.kind !== "skipped" || s.canToggle);

const PRODUCT: Record<Named, BrandKey> = { linear: "linear", slack: "slack", calendar: "googleCalendar" };
/** A server's own name, without where it is connected. */
const bare = (server: string) => server.replace(/^(claude\.ai|MCP Proxy) /, "");
/** What a tool that got connected is called where only its server is known ("claude.ai Linear", "MCP Proxy linear" → "Linear"). */
export const toolName = (server: string) => sourceFace({ label: bare(server), server, recipe: null }).name;
/** A server's name as the Assistant's header has it, else its own. */
const nameOf = (s: BriefSource) => { const { name } = sourceFace(s); return name === s.server || !s.recipe ? bare(name) : name; };
/** The three keep their own name for their own product; another one in that place is called what it is. */
const nameIn = (service: Named, s: BriefSource) => sourceFace(s).brand === PRODUCT[service] ? null : bare(s.server!);

/** The best server for one of the three: one that's on and answers, then one that's connected, then any. */
export function serverFor(service: Named, sources: readonly BriefSource[]): BriefSource | null {
  const rank = (s: BriefSource) => (s.on && connected(s) ? 0 : canTry(s) ? 1 : s.on ? 2 : 3) * 2 + (s.kind === "skipped" ? 1 : 0);
  return sources.filter(s => readable(s) && serves(service, s)).sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** Whether what a test found is what the row asked for ("other" takes anything that answers). */
export const answers = (service: ConnectService, s: BriefSource | undefined): boolean => !!s && (service === "other" || s.recipe === RECIPE[service]);

/**
 * The servers to try for a waiting row: for one of the three, those that look like it; and every server that wasn't
 * connected when Connect was pressed (someone's calendar can have any name).
 */
export function toTry(service: ConnectService, sources: readonly BriefSource[], before: ReadonlySet<string>, tried: ReadonlySet<string>): string[] {
  return sources.filter(s => canTry(s) && !tried.has(s.server!) && ((service !== "other" && serves(service, s)) || !before.has(s.server!))).map(s => s.server!);
}

export function connectRows(input: { sources: readonly BriefSource[]; tested: Tested; waits: Readonly<Partial<Record<ConnectService, ConnectWait>>>; way: ConnectWay | null; proxied?: ReadonlySet<ConnectService> }): ConnectRow[] {
  const { sources, tested, waits, way } = input;
  const by = (service: ConnectService) => input.proxied?.has(service) ? "mcp-proxy" as const : way === "claude" ? "claude" as const : null;
  const line = (server: string | null) => { const t = server ? tested[server] : undefined; return t?.ok ? t.line : null; };
  const waiting = (service: ConnectService): Pick<ConnectRow, "state" | "server" | "line"> & { url?: string | null } | null => {
    const w = waits[service];
    return !w ? null : w.testing ? { state: "testing", server: w.testing, line: null } : w.error ? { state: "failed", server: w.error.server, line: w.error.line } : { state: "waiting", server: null, line: null, url: w.url ?? null };
  };
  const shown = new Set<string>();
  const rows = NAMED_SERVICES.map((service): ConnectRow => {
    const s = serverFor(service, sources);
    const base = { id: service, service, name: null, by: by(service), url: null };
    if (s) shown.add(s.server!);
    // On and answering wins over a wait: it is connected, however that happened.
    if (s?.on && s.kind !== "skipped" && connected(s) && s.health === "ok") return { ...base, name: nameIn(service, s), state: "on", server: s.server, line: line(s.server) };
    const w = waiting(service);
    if (w) return { ...base, ...w };
    if (s?.on && s.health === "failed") return { ...base, name: nameIn(service, s), state: "failed", server: s.server, line: s.detail };
    if (s && canTry(s)) return { ...base, name: nameIn(service, s), state: "found", server: s.server, line: null };
    return { ...base, state: "off", server: null, line: null };
  });
  // Everything else that is on and answers: a source under its own name. A server that is no source is never listed.
  for (const s of sources) if (s.on && s.server && !shown.has(s.server) && readable(s) && s.kind !== "skipped" && s.health === "ok")
    rows.push({ id: s.server, service: "other", state: "on", name: nameOf(s), server: s.server, line: line(s.server), by: null, url: null });
  const other = waiting("other");
  if (way === "claude") rows.push({ id: "other", service: "other", name: null, by: "claude", url: null, ...(other ?? { state: "off", server: null, line: null }) });
  return rows;
}
