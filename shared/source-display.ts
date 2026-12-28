// How a source looks wherever Follow-up names one (invariant 472, the-brief-shows-its-sources-and-evidence): one face
// (a known product's mark, or a generic icon by the source's shape) and one state vocabulary, for both questions the
// developer asks: what today's brief was built from, and what the Assistant can read now. Pure.
import { GITHUB_SOURCE, PASEO_SOURCE, type BriefSource, type RecipeId } from "./brief-sources";
import { english, type Tr } from "./i18n";
import { dateText } from "./kept-intl";

/** The marks client/brand-icons.ts carries (Simple Icons, CC0). */
export type BrandKey = "linear" | "slack" | "github" | "notion" | "googleDocs" | "claude" | "gmail" | "googleCalendar";

/** A known product, found by its server's name or label, never by a list of instances. */
const KNOWN: readonly [RegExp, string, BrandKey][] = [
  [/slack/i, "Slack", "slack"], [/linear/i, "Linear", "linear"], [/github/i, "GitHub", "github"], [/notion/i, "Notion", "notion"],
  [/gmail|google[\s_-]?mail/i, "Gmail", "gmail"], [/google[\s_-]?calendar|gcal/i, "Google Calendar", "googleCalendar"],
  [/google[\s_-]?docs|google[\s_-]?drive/i, "Google Docs", "googleDocs"],
];
/** A source's shape when no product is known: the recipe it matched. */
const SHAPE: Record<RecipeId, string> = { linear: "ListTodo", chat: "MessageSquare", calendar: "Calendar", mail: "Mail", doc: "FileText" };

/**
 * A server no recipe or product matches: an icon by a word in its name when one fits, else its first letter, so two
 * such servers never wear the same mark (2026-12-17, four identical database icons in the Assistant's row).
 */
const GUESS: readonly [RegExp, string][] = [
  [/calendar|\bcal\b|meeting|zoom/i, "Calendar"], [/mail|inbox/i, "Mail"], [/chat|teams|discord|messag/i, "MessageSquare"],
  [/doc|wiki|drive|confluence|page|note/i, "FileText"], [/issue|jira|ticket|task|asana|monday|todo|project/i, "ListTodo"],
  [/git|repo|code/i, "GitBranch"], [/crm|hubspot|salesforce|intercom|customer|contact/i, "Users"],
  [/sentry|bug|error|incident|pager/i, "Bug"], [/metric|analytic|grafana|datadog|monitor|log/i, "Activity"],
  [/sql|postgres|mongo|database|\bdb\b|warehouse|bigquery|snowflake|data/i, "Database"],
];

export type SourceFace = { name: string; brand: BrandKey | null; icon: string; letter?: string };
export type FaceOf = { id?: string; label: string; server?: string | null; recipe: RecipeId | null };

/** A source's name and icon: a known product by its server or label, else its recipe's label and shape, else its server. */
export function sourceFace(row: FaceOf): SourceFace {
  if (row.id === GITHUB_SOURCE) return { name: "GitHub", brand: "github", icon: "GitBranch" };
  if (row.id === PASEO_SOURCE) return { name: "Paseo", brand: null, icon: "LayoutGrid" };
  const known = KNOWN.find(([re]) => re.test(row.server ?? "") || re.test(row.label));
  if (row.recipe) return known ? { name: known[1], brand: known[2], icon: SHAPE[row.recipe] } : { name: row.label, brand: null, icon: SHAPE[row.recipe] };
  if (known) return { name: known[1], brand: known[2], icon: row.server ? "Database" : "Plug" };
  if (!row.server) return { name: row.label, brand: null, icon: "Plug" };
  const guess = GUESS.find(([re]) => re.test(row.server!) || re.test(row.label));
  const letter = ([...(row.label || row.server).replace(/[^\p{L}\p{N}]/gu, "")][0] ?? "").toUpperCase(); // by code point: a letter outside the BMP is two UTF-16 units
  return guess ? { name: row.label, brand: null, icon: guess[1] } : { name: row.label, brand: null, icon: "Database", ...(letter ? { letter } : {}) };
}

const upperFirst = (s: string) => s ? s[0]!.toUpperCase() + s.slice(1) : s;
const lowerFirst = (s: string) => s && /^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s;

/**
 * What a source's icon says on hover and long-press, and its accessibility label (an-icon-says-what-it-is): its name
 * (with its server's, when they differ, so two servers of one kind are told apart), what the Assistant reads there,
 * and its state when it isn't fine. Every word but the source's own line is a `compass.sourceTip.*` key. 2026-12-17,
 * the developer on the Assistant's row of source icons: "MAke sure that whne I hover on these it says what they are".
 */
export function sourceTip(row: Pick<BriefSource, "id" | "kind" | "label" | "server" | "adds" | "recipe">, state: SourceState = "ok", t: Tr = english): string {
  const face = sourceFace(row);
  const name = row.server && row.server.toLowerCase() !== face.name.toLowerCase() ? t("compass.sourceTip.named", { name: face.name, server: row.server }) : face.name;
  const reads = row.kind === "recipe" || row.id === GITHUB_SOURCE || row.id === PASEO_SOURCE ? t("compass.sourceTip.reads", { what: lowerFirst(row.adds) }) : row.adds;
  const now = state === "failed" ? t("compass.sourceTip.failed") : state === "sign-in" ? t("compass.sourceTip.signIn") : state === "off" ? t("compass.sourceTip.off") : null;
  // The name leads as a title, in the source's own casing; a bare server name gets a capital (2026-12-17 review).
  const title = name === row.server ? upperFirst(name) : name;
  const rest = [lowerFirst(reads.replace(/[.\s]+$/, "")), now].filter(Boolean).join(". ") + ".";
  return t("compass.sourceTip.titled", { name: title, rest });
}

/** One state vocabulary: fine (no mark), needs a sign-in (amber), failed (red), off (muted). */
export type SourceState = "ok" | "sign-in" | "failed" | "off";

/**
 * What the Assistant can read now: the server's own health (`live`), whether or not the brief reads it. A row saved
 * before `live` existed falls back to its health, with "off in the brief" read as live.
 */
export function liveState(row: Pick<BriefSource, "health" | "detail" | "id"> & { live?: SourceState }): SourceState {
  if (row.id === PASEO_SOURCE) return "ok";
  if (row.live) return row.live;
  if (row.health !== "off") return row.health;
  return /turned off in|Reads need/i.test(row.detail ?? "") ? "off" : "ok";
}

/** What today's brief did with one source when it was built. */
export type BriefRead = {
  /** The source's id (`mcp:<server>`, `gh`), so a header chip can find its live row. */
  id: string; label: string; server: string | null; recipe: RecipeId | null;
  /** read: it answered; failed or sign-in: it didn't; skipped: on, but not read for this brief. */
  state: "read" | "failed" | "sign-in" | "skipped";
  /** When it was read or tried. */
  at: string | null;
  /** Why it failed, or what it needs. */
  detail: string | null;
};
export const readState = (r: Pick<BriefRead, "state">): SourceState => r.state === "read" ? "ok" : r.state === "skipped" ? "off" : r.state;

/**
 * The brief's reads, from Settings → Connections' own rows at build time (each row keeps its last read): every source that
 * is on, in the state its read ended in. Paseo is never one (it is always there). `failed` holds this build's own
 * failures by id, which win over a row's older read.
 */
export function briefReads(rows: readonly BriefSource[], failed: Readonly<Record<string, string>> = {}): BriefRead[] {
  return rows.filter(r => r.on && r.id !== PASEO_SOURCE).map(r => {
    const base = { id: r.id, label: r.label, server: r.server, recipe: r.recipe, at: r.readAt };
    if (failed[r.id]) return { ...base, state: "failed" as const, detail: failed[r.id] };
    if (r.health === "failed" || r.health === "sign-in") return { ...base, state: r.health, detail: r.detail };
    return { ...base, state: r.readAt ? "read" as const : "skipped" as const, detail: null };
  });
}

/** What a brief item is based on, opened in one click: the issue, PR, thread or message, with when and where from. */
export type Evidence = { source: { label: string; recipe: RecipeId | null }; label: string; url: string | null; at: string | null };

/** "2h ago", "yesterday 17:40", "Mon 09:12": when evidence happened, short. */
export function agoWords(at: string | null, now: number, timeZone: string): string | null {
  if (!at) return null;
  const ms = now - Date.parse(at);
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < 60_000) return "just now";
  if (ms < 3600_000) return `${Math.round(ms / 60_000)}m ago`;
  if (ms < 12 * 3600_000) return `${Math.round(ms / 3600_000)}h ago`;
  const d = new Date(at);
  const clock = dateText(d, "en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
  if (ms < 36 * 3600_000) return `yesterday ${clock}`;
  return `${dateText(d, "en-US", { weekday: "short", timeZone })} ${clock}`;
}

/** The status line under the header row: "All 6 live" until something isn't, then what isn't. */
export function liveLine(rows: readonly { name: string; state: SourceState }[]): { tone: "muted" | "warn" | "danger"; text: string } {
  const bad = rows.filter(r => r.state === "failed" || r.state === "sign-in");
  if (!rows.length) return { tone: "muted", text: "Nothing connected" };
  if (!bad.length) return { tone: "muted", text: rows.length === 1 ? "Live" : `All ${rows.length} live` };
  return { tone: bad.some(r => r.state === "failed") ? "danger" : "warn", text: bad.map(r => `${r.name} ${r.state === "sign-in" ? "needs a sign-in" : "isn't answering"}`).join(" · ") };
}

/** The header row's label: the Assistant's while it is on, plain "Sources" while nothing reads them. */
export const stripLabel = (assistantOn: boolean) => assistantOn ? "The Assistant reads" : "Sources";

/** The brief's footer offers Connect only when the header row (which has its own Connect) isn't on screen. */
export const connectInFooter = (o: { rowShown: boolean; connected: number }) => !o.rowShown && o.connected === 0;

/**
 * The header row stays on one line (Q277 = A): every chip with its name while they all fit, else marks only, else as
 * many marks as fit and a "+N" chip. Widths are the chips' drawn sizes (client/source-strip.tsx) with a text estimate,
 * so a name that would push the row onto a second line turns the whole row to marks. Phones pass `label: null`: the
 * label moves to the status line, and the row is marks only; a desktop row too narrow for the label and one mark does
 * the same (`label: false`).
 */
/**
 * The status line under the row says what to act on ("GitHub needs a sign-in"); the label in front of it gives way
 * first. Pure: whether "label · text" goes on the line, from that line's width measured off screen and the room the
 * line got. Unmeasured (the first frame, or a platform that can't measure) draws the status alone, which never cuts it;
 * the label stays the row's accessible name either way.
 */
export const statusWithLabel = (room: number | null, whole: number | undefined): boolean =>
  room !== null && whole !== undefined && whole <= room + 0.5;

export const STRIP = {
  desktop: { char: 6.8, labelChar: 7.4, named: 39, mark: 28, connect: 84, more: 34, gap: 6 },
  compact: { char: 7.2, labelChar: 7.8, named: 46, mark: 40, connect: 96, more: 40, gap: 6 },
} as const;
export function stripFit(o: { names: readonly string[]; width: number; compact: boolean; label: string | null }): { names: boolean; shown: number; label: boolean } {
  const m = o.compact ? STRIP.compact : STRIP.desktop;
  const n = o.names.length;
  // Marks only: Connect is its + alone, a mark wide.
  const marks = (k: number) => k * (m.mark + m.gap) + m.mark + (k < n ? m.gap + m.more : 0);
  // The label gives way first (a-split-pane-fits-its-column): when one mark, the count and Connect don't fit beside it
  // (Home's pane at the side panel's 860, ~200 px), it moves to the status line as on phones, so no chip is clipped.
  const besideLabel = o.width - (o.label ? o.label.length * m.labelChar + 8 + m.gap : 0);
  const label = !!o.label && marks(Math.min(1, n)) <= besideLabel;
  const room = label ? besideLabel : o.width;
  const named = o.names.reduce((s, x) => s + m.named + x.length * m.char + m.gap, 0) + m.connect;
  if (!o.compact && named <= room) return { names: true, shown: n, label };
  if (!n) return { names: !o.compact, shown: 0, label };
  let shown = n;
  while (shown > 1 && marks(shown) > room) shown--;
  return { names: false, shown, label };
}
