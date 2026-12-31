import { reviewAsks, reviewShows, type ReviewView } from "./archive-review";
import { z } from "zod";
import { GITHUB_SOURCE, PASEO_SOURCE, parseEvents, parseMail, type BriefSource, type RecipeId } from "./brief-sources";
import { toolResult } from "./tool-result";
import { lazySchema } from "./lazy-schema";
import { english } from "./i18n";

/**
 * Setup by conversation (docs/morning-brief.md#setup-by-conversation): the developer clicks Set up (Settings →
 * Connections, the panel's Connect more, New's Linear line, the one Needs-you invite) and the Overseer walks them
 * through their tools with two agent tools, each drawn as a card in its chat, never as raw tool output: `sources_scan`
 * (what the agent CLIs list, free: no turn; its card is the live connect card, shared/connect-tools.ts) and `source_test` (one read of one server, shown as a count). Neither adds a
 * server or signs one in (setup-only-finds-connections). Turning sources on is `set_compass`. Pure: the rules, the words
 * and the cards; server/source-setup.ts runs them.
 */

/** The tools whose calls draw as setup cards: the two setup tools and set_compass's Turn on (switches only). */
export const SETUP_TOOLS = ["sources_scan", "source_test", "set_compass"] as const;
export type SetupTool = typeof SETUP_TOOLS[number];

// ---------- step 2: what I found ----------

export type FoundRow = { server: string; label: string; kind?: string | null; via: string; state: string; tone: "ok" | "warn" | "off"; on?: boolean; tested: string | null };
export type ScanView = {
  sources: readonly BriefSource[];
  /** Servers that are claude.ai connectors (their sign-in is on claude.ai). */
  connectors: ReadonlySet<string>;
  /** Each server's last setup test (source-setup.json). */
  tested: Readonly<Record<string, { at: string; line: string; ok: boolean } | undefined>>;
};
export type ScanCard = { found: FoundRow[]; github: string | null };

/** "claude.ai Acme Chat" → "Acme Chat": the connector prefix says how it's reached, which `via` already does. */
export const serverLabel = (server: string) => server.replace(/^claude\.ai /, "");

const VIA = { claude: "Claude Code", codex: "Codex", mcpproxy: "mcpproxy", pi: () => english("settings.sourceHosts.viaPi") } as const;

/** What I found: every server the host lists, how it's reached and its health in plain words. GitHub's line apart. */
export function scanCard(view: ScanView): ScanCard {
  const found: FoundRow[] = [];
  for (const s of view.sources) {
    if (!s.server || s.id === GITHUB_SOURCE || s.id === PASEO_SOURCE) continue;
    const named = VIA[(s.via ?? "claude") as keyof typeof VIA] ?? "Claude Code";
    const via = view.connectors.has(s.server) ? "claude.ai connector" : typeof named === "function" ? named() : named;
    // A server only an older Pi lists can't be read (its row says to update it).
    const old = s.via === "pi" && s.live === "off";
    const [state, tone]: [string, FoundRow["tone"]] = old ? ["Update Pi to read it", "off"]
      : s.health === "sign-in" ? ["Needs sign-in", "warn"]
      : s.health === "failed" ? ["Couldn't connect", "warn"]
      : ["Connected", "ok"];
    const t = view.tested[s.server];
    found.push({ server: s.server, label: serverLabel(s.server), kind: s.recipe ? s.label : null, via, state, tone, on: s.on, tested: t?.line ?? null });
  }
  const gh = view.sources.find(s => s.id === GITHUB_SOURCE);
  return { found, github: gh?.on ? "Already on: merges and reviews asked of you" : gh ? "Off: turn it on to see reviews asked of you" : null };
}

// ---------- step 3: one read, shown as a count ----------

const NOUN: Record<RecipeId, string> = { linear: "issues", chat: "messages", calendar: "meetings", mail: "emails", doc: "pages" };

/** The biggest list in a JSON reply (top level or one field down): how many things the read returned. */
function biggestList(text: string): number | null {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return null; }
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return null; } }
  if (Array.isArray(v)) return v.length;
  if (!v || typeof v !== "object") return null;
  let best: number | null = null;
  for (const x of Object.values(v as Record<string, unknown>)) {
    const n = Array.isArray(x) ? x.length : x && typeof x === "object" ? Object.values(x as Record<string, unknown>).filter(Array.isArray).reduce((m: number, a) => Math.max(m, (a as unknown[]).length), -1) : -1;
    if (n >= 0 && (best === null || n > best)) best = n;
  }
  return best;
}

/** A test read's count: never its content. */
export function countRead(recipe: RecipeId | null, text: string): { count: number | null; noun: string } {
  const noun = recipe ? NOUN[recipe] : "items";
  if (recipe === "calendar") { const n = parseEvents(text).length; return { count: n || biggestList(text), noun }; }
  if (recipe === "mail") { const n = parseMail(text).length; return { count: n || biggestList(text), noun }; }
  return { count: biggestList(text), noun };
}

/**
 * How a setup row lays out its value (invariant 441's card half): a short state ("Connected", "Read 23 messages") sits
 * on the right; a longer one (an error) goes under the name, full width, so the name never gives up its width to it.
 * A value is clamped to `VALUE_LINES` lines with More once it runs past `VALUE_MORE_FROM` characters.
 */
export const STATE_INLINE_MAX = 28;
export const VALUE_LINES = 3;
export const VALUE_MORE_FROM = 140;
export const stateInline = (state: string) => state.length <= STATE_INLINE_MAX;

export type TestOutcome = { ok: true; count: number | null; noun: string } | { ok: false; signIn?: boolean; error?: string; detail?: string | null };
/** "Read 23 issues", "Read it", "Sign in first", "Couldn't read it: …". */
export function testLine(o: TestOutcome): string {
  if (o.ok) return o.count === null ? "Read it" : `Read ${o.count} ${o.count === 1 ? o.noun.replace(/s$/, "") : o.noun}`;
  if (o.signIn) return "Sign in first";
  return `Couldn't read it: ${o.error ?? "it failed"}`;
}

// ---------- the invite ----------

/**
 * The one Needs-you invite ("Connect Slack, Linear or your calendar to your day"): only on a host with Follow-up data,
 * where no source is on or ever was, that the developer never removed it from, whose sources don't start on by
 * themselves (mcpproxy), and while setup can run (the Assistant and Sources on).
 */
export function inviteShown(i: { hasData: boolean; anyOn: boolean; everOn: boolean; removedAt: string | null; defaultsOn: boolean; setupOn: boolean }): boolean {
  return i.hasData && !i.anyOn && !i.everOn && !i.removedAt && !i.defaultsOn && i.setupOn;
}
export const INVITE_KEY = "sources-invite";
/** The other suggestion in its place: Sources is off since an update, on an install that has sources. */
export const SOURCES_OFF_KEY = "sources-off";
/** A suggestion about sources (source "follow-up"): the invite, or Sources off since an update. */
export const isInvite = (a: { source: string; key: string }): boolean => a.source === "follow-up" && (a.key === INVITE_KEY || a.key === SOURCES_OFF_KEY);
/**
 * The Home-level rows that count: everything but the invite. The invite is a suggestion: its row sits last in Needs
 * you, but no number counts it (Needs you's, the sidebar badge, the strip, the brief), so every count agrees.
 */
export const countedAlerts = <A extends { source: string; key: string; review?: ReviewView }>(alerts: readonly A[]): A[] => alerts.filter(a => !isInvite(a) && (!a.review || reviewAsks(a.review)));
/** The rows drawn at the head of Needs you. */
export const drawnAlerts = <A extends { source: string; key: string; review?: ReviewView }>(alerts: readonly A[]): A[] => alerts.filter(a => !isInvite(a) && !a.review);
/** The rows drawn at its end, after every question and task: the archive review (`review-comes-last`), then the invite, a suggestion. */
export const lastAlerts = <A extends { source: string; key: string; review?: ReviewView }>(alerts: readonly A[]): A[] => [...alerts.filter(a => a.review && reviewShows(a.review)), ...alerts.filter(isInvite)];
export const INVITE_TITLE = "Connect Slack, Linear or your calendar to your day";
export const INVITE_DETAIL = "Asks to you, raised issues and your meetings, in the Assistant each morning";
/**
 * Versions 2.8.0 to 2.11.x turned Sources off at the update on an install that began before 2.8.0
 * (a-new-default-is-for-new-installs). They wrote "off" without keeping what was there, so an "off" chosen by hand
 * before the update looks the same: the row asks and nothing turns it on by itself.
 */
export const SOURCES_OFF_TITLE = "Sources is off";
export const SOURCES_OFF_DETAIL = "An update may have turned it off. Your connected tools aren't read until it's on.";

// ---------- the cards in the chat ----------

const scanOut = lazySchema(() => z.object({ found: z.array(z.object({ server: z.string() })) }));
const testOut = lazySchema(() => z.object({ server: z.string(), label: z.string(), ok: z.boolean(), line: z.string(), count: z.number().nullable().optional(), noun: z.string().optional(), detail: z.string().nullable().optional() }));
export type SetupCard =
  /** sources_scan: the one card that connects tools (client/connect-tools.tsx), live, so it keeps nothing of the scan. */
  | { kind: "connect" }
  | { kind: "test"; server: string; label: string; ok: boolean; line: string; detail: string | null }
  /** Turn on: set_compass's dry run with only `inputs.on`, drawn as switches and Build today's message. */
  | { kind: "ready"; planId: string; rows: { id: string; label: string; on: boolean }[] };
const readyDry = lazySchema(() => z.object({ dryRun: z.literal(true), planId: z.string(), change: z.strictObject({ inputs: z.strictObject({ on: z.record(z.string(), z.boolean()) }) }) }));

/**
 * A setup tool call as its card: only a completed call whose result is the card's shape (running, failed or an
 * unexpected result stays a step). Every reader of the result goes through `toolResult` (invariant 61).
 */
export function setupCard(tool: string, call: { status?: string; input?: unknown; output?: unknown }): SetupCard | null {
  if (call.status !== "completed" || call.output === undefined) return null;
  const r = toolResult(call.output);
  const v = r.object ?? r.value;
  if (tool === "sources_scan") return scanOut.safeParse(v).success ? { kind: "connect" } : null;
  if (tool === "source_test") { const p = testOut.safeParse(v); return p.success ? { kind: "test", server: p.data.server, label: p.data.label, ok: p.data.ok, line: p.data.line, detail: p.data.detail ?? null } : null; }
  if (tool === "set_compass") {
    const p = readyDry.safeParse(v);
    if (!p.success) return null;
    const rows = Object.entries(p.data.change.inputs.on).map(([id, on]) => ({ id, label: id.startsWith("mcp:") ? serverLabel(id.slice(4)) : id === "gh" ? "GitHub" : id, on }));
    return rows.length ? { kind: "ready", planId: p.data.planId, rows } : null;
  }
  return null;
}

/** "mcp__paseo__follow_source_test" (or the bridge's spellings) → "source_test" when it is a setup tool. */
export function setupToolName(name: string): SetupTool | null {
  const m = /(?:^|__|\.|\/|:)follow_([a-z_]+)$/.exec(name) ?? /^mcp__follow-up__([a-z_]+)$/.exec(name);
  return m && (SETUP_TOOLS as readonly string[]).includes(m[1]) ? m[1] as SetupTool : null;
}
