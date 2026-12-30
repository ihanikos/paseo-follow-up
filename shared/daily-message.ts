// The daily message (docs/morning-brief.md#the-daily-message): the Overseer's page for today, one model for every
// surface that shows it (the Overseer row's line and dot, its chat card, the message itself) and for `daily_message`
// (invariant 323, the-day-is-one-message). Pure: the worker builds it from what it already holds plus one fast-model
// pick of the asks in what the morning round read; nothing here reads anything.
//
// Its title is the date and what's in it ("Tue, Dec 8 - 2 asks from Slack, ACME-311 raised to Urgent"), built in code,
// never a concept name: no "Morning brief", no "daily message" on screen.
import { clipText } from "./clip-text";
import { z } from "zod";
import { changeNoun, prKeyOf, prUrl, refOf } from "./forge";
import { dayLine, type BriefMeetingInput, type DayLine } from "./daily-brief";
import { keyOfRef, startForOlderApp, startOf, zoned } from "./linear-queue";
import type { SinceLine } from "./brief-since";
import type { Workstream } from "./home";
import type { NobodyNeed } from "./nobody";
import type { BriefRead, Evidence } from "./source-display";
import { lazySchema } from "./lazy-schema";
import { english, type Tr } from "./i18n";
import { dateText } from "./kept-intl";
import { wordsIn } from "./words";

/** Where a line goes when tapped: a Home row, an issue (Dispatch, Start…), or a link. */
export type MessageOpen = { kind: "row"; key: string } | { kind: "issue"; key: string; url: string | null; /** For an older app (startForOlderApp). */ start?: string } | { kind: "url"; url: string };
export type MessageLine = { id: string; icon: string; warn: boolean; title: string; meta: string | null; open: MessageOpen | null; evidence?: Evidence[] };
export type MainTask = { id: string; title: string; why: string; open: MessageOpen; evidence?: Evidence[] };
/**
 * Something someone asked of the developer, or an issue nobody's on: what Open a workspace starts from. `source` is
 * what Dispatch takes (an issue key or a link, or the ask's words when there is neither).
 */
export type ActionItem = { id: string; kind: "chat" | "issue"; title: string;
  /**
   * The meta line: where it came from and why it is an action item, from the rule that picked it (`actionWhy`):
   * "Slack - Dana asked you in DM", "Linear - raised to Urgent - assigned to you, no workspace on it".
   */
  who: string; quote: string | null; url: string | null; source: string;
  /** The workspace already on it: the item shows it instead of Open a workspace. */
  workspace: { key: string; title: string } | null;
  /** When the ask was sent (a chat ask's message time). */
  at?: string | null;
  /** What it is based on, each opened in one click (invariant 472). Absent on messages saved before 2.8.1. */
  evidence?: Evidence[] };
export type DailyMessage = {
  /** The developer's day it is for (YYYY-MM-DD in their zone). */
  day: string;
  /** "Tue, Dec 8". */
  date: string;
  /** What's in it, the title's second half: "2 asks from Slack, ACME-311 raised to Urgent". */
  headline: string;
  /** `${date} - ${headline}`: the Overseer row's line and the chat card's title. */
  title: string;
  since: MessageLine[];
  tasks: MainTask[];
  /** Null: nothing was read (no source on), so the section isn't drawn; [] read and found none. */
  actions: ActionItem[] | null;
  day_line: DayLine | null;
  /** Which sources the round read ("Linear", "Slack", "GitHub"), for the footer. */
  sources: string[];
  /** When the round read them (null: no reads, GitHub and the workspaces only). */
  readAt: string | null;
  createdAt: string;
  trigger: "morning" | "developer" | "agent";
  /** A read that failed, in one line ("Slack: needs a sign-in"); the message is built from what came back. */
  errors: string[];
  /** Each source that is on, in the state its read ended in, and when (invariant 472). Absent before 2.8.1. */
  reads?: BriefRead[];
};

/** Main tasks shown; the rest are Home's Needs you. */
export const TASKS_MAX = 3;
/** Action items shown. */
export const ACTIONS_MAX = 5;
/** Since lines shown. */
export const SINCE_MAX = 6;
/** Regenerate at most this often (the button or `regenerate_day`). */
export const REGENERATE_MIN_MS = 5 * 60_000;
/** An ask's quote is cut to this many characters (it must still appear verbatim in what was read). */
export const QUOTE_MAX = 200;
export const TITLE_MAX = 90;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const words = (n: number, one: string, many = `${one}s`) => n === 1 ? `${/^[aeiou]/i.test(one) ? "an" : "a"} ${one}` : `${n} ${many}`;

/** "Tue, Dec 8" in the developer's zone. */
export function dateWords(now: number, timeZone: string): string {
  return dateText(new Date(now), "en-US", { weekday: "short", month: "short", day: "numeric", timeZone });
}

/** A merged PR, a review asked of the developer, a workspace finished: what the round found outside Linear. */
export type MergedPr = { title: string; number: number; repo: string; url: string | null; at: string };
export type ReviewAsk = { title: string; number: number; repo: string; url: string | null; author: string | null };
export type MessageInput = {
  now: number; timeZone: string; trigger: DailyMessage["trigger"];
  /** The queue's Since lines (shared/brief-since.ts), since the developer last read it. */
  linear: readonly SinceLine[];
  merged: readonly MergedPr[];
  reviews: readonly ReviewAsk[];
  /** "3 workspaces finished, 2 cleared on their own" material: Home's cleared line and the rows it names. */
  cleared: { line: string | null; titles: string[] };
  /** Home's Needs-you rows in Home's order (AI priority when it's on): Catch up covers them, so no main task repeats one. */
  needs: readonly Workstream[];
  /** Home's rows outside Needs you that are running or waiting, in Home's order: the workspaces a main task can be. */
  others: readonly Workstream[];
  /** Issues nobody's on (raised, new at Urgent or High). */
  nobody: readonly NobodyNeed[];
  meetings: readonly BriefMeetingInput[] | null;
  /** The picked asks (validated: validAsks); null when nothing was read. */
  asks: ActionItem[] | null;
  /** Which chat the asks came from ("Slack"), for the headline. */
  chatLabel: string | null;
  sources: string[];
  readAt: string | null;
  errors?: string[];
  /** Each source that is on and what its read did (`briefReads`); absent: the worker didn't say. */
  reads?: BriefRead[];
};

/** Where evidence comes from: Linear, GitHub, the chat the asks came from. */
const LINEAR = { label: "Linear", recipe: "linear" } as const;
const GITHUB = { label: "GitHub", recipe: null } as const;
const prEvidence = (p: { repo: string; number: number; url: string | null }, at: string | null = null): Evidence => ({ source: GITHUB, label: `${p.repo}${refOf(p.repo, p.number)}`, url: p.url ?? prUrl(p.repo, p.number), at });
/** Evidence is something to open: an item with no link carries none, never a dead chip. */
const linked = (e: Evidence[]): Evidence[] => e.filter(x => !!x.url);

const issueLine = (l: SinceLine): MessageLine => ({ id: `linear:${l.id}`, icon: l.icon, warn: l.warn, title: [l.head, l.sub].filter(Boolean).join(" · "), meta: l.meta, open: l.source ? { kind: "issue", key: l.source, url: l.url, ...startForOlderApp({ key: l.source, url: l.url }) } : l.workspace ? { kind: "row", key: `ws:${l.workspace.workspaceId}` } : l.url ? { kind: "url", url: l.url } : null,
  evidence: linked([{ source: LINEAR, label: l.source ?? keyOfRef(l.id), url: l.url, at: null }]) });

/** Since yesterday: Linear's changes, merges, workspaces that finished (reviews asked are main tasks). */
export function sinceLines(input: Pick<MessageInput, "linear" | "merged" | "reviews" | "cleared">): MessageLine[] {
  const out: MessageLine[] = input.linear.map(issueLine);
  if (input.merged.length) {
    const named = input.merged.slice(0, 2).map(p => `${refOf(p.repo, p.number)} ${p.title}`).join(" and ");
    const more = input.merged.length > 2 ? ` and ${input.merged.length - 2} more` : "";
    out.push({ id: "merged", icon: "GitMerge", warn: false, title: `${named}${more} merged`, meta: [...new Set(input.merged.map(p => p.repo))].join(", "), open: input.merged.length === 1 && input.merged[0].url ? { kind: "url", url: input.merged[0].url } : null,
      evidence: input.merged.slice(0, 3).map(p => prEvidence(p, p.at)) });
  }
  if (input.cleared.line) out.push({ id: "cleared", icon: "CircleCheck", warn: false, title: input.cleared.line, meta: input.cleared.titles.slice(0, 3).join(", ") || null, open: null, evidence: [] });
  return out.slice(0, SINCE_MAX);
}

/**
 * Your main tasks: what to pick up that Needs you doesn't already list (Catch up covers those). Issues nobody's on
 * that aren't action items, reviews asked of the developer, then workspaces outside Needs you (running or waiting,
 * in Home's order); never a workspace with a Needs-you row, never one twice. Empty: the section isn't drawn.
 */
export function mainTasks(needs: readonly Workstream[], others: readonly Workstream[], nobody: readonly NobodyNeed[], reviews: readonly ReviewAsk[]): MainTask[] {
  const out: MainTask[] = [];
  for (const n of nobody) out.push({ id: `issue:${n.ref ?? n.key}`, title: `${n.key} ${n.title}`, why: n.raisedTo === 1 ? "Urgent · nobody's on it" : n.raisedTo === 2 ? "High · nobody's on it" : "Nobody's on it", open: { kind: "issue", key: n.key, url: n.url, ...startForOlderApp(n) }, evidence: linked([{ source: LINEAR, label: n.key, url: n.url, at: n.at ?? null }]) });
  for (const r of reviews) out.push({ id: `review:${prKeyOf(r.repo, r.number)}`, title: `Review ${refOf(r.repo, r.number)} ${r.title}`, why: [r.author ? `${r.author} asked you` : "Asked of you", r.repo].join(" · "), open: { kind: "url", url: r.url ?? prUrl(r.repo, r.number) }, evidence: [prEvidence(r)] });
  const seen = new Set(needs.map(w => w.workspaceId ?? w.key));
  for (const w of others) {
    if (w.group !== "running" && w.group !== "waiting") continue;
    const id = w.workspaceId ?? w.key;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id: w.key, title: w.title, why: [w.word, w.line].filter(Boolean).join(" · "), open: { kind: "row", key: w.key }, evidence: [] });
  }
  return out.slice(0, TASKS_MAX);
}

/**
 * How many lines a panel line's meta shows (invariant 388, `a-panel-line-reads-as-its-row`): a main task's or What's
 * moving's meta is its Home row's line, so it is clamped as Home's row clamps it (one line on a desktop, two on a
 * phone). The whole line still reaches a screen reader.
 */
export const META_LINES = (compact: boolean): number => (compact ? 2 : 1);

/**
 * One source's failure for the day's warning line (invariant 389, `a-source-error-says-its-source-once`): the source
 * named once (an error that already starts with it loses the repeat), its first line only, and an HTTP status in plain
 * words. 2026-12-10, live QA of 2.8.0-beta.0: the line read "GitHub: GitHub HTTP 504".
 */
export function sourceErrorLine(label: string, error: unknown): string {
  const raw = String((error as Error)?.message ?? error).split("\n")[0].replace(/\s+/g, " ").trim();
  const m = /\bHTTP (\d{3})\b/.exec(raw);
  if (m) {
    const code = Number(m[1]);
    const words = code === 429 ? "is limiting reads" : code === 401 || code === 403 ? "refused the read; sign in again" : code >= 500 ? "didn't answer" : "couldn't be read";
    return `${label} ${words} (HTTP ${code})`;
  }
  const lead = label.toLowerCase();
  const rest = raw.toLowerCase().startsWith(lead) ? raw.slice(label.length).replace(/^[\s:\u00b7-]+/, "") : raw;
  return `${label}: ${rest.slice(0, 160) || "the read failed"}`;
}

/** What Open a workspace sends Dispatch: the item's source, and for a chat ask its short title as the workspace's name. */
export function dispatchFor(a: Pick<ActionItem, "kind" | "source" | "title">): { source: string; title?: string } {
  return a.kind === "chat" ? { source: a.source, title: clipText(a.title, 200) } : { source: a.source };
}

const PRIORITY: Record<number, string> = { 1: "Urgent", 2: "High" };
/**
 * Why an issue nobody's on is an action item, from the rule that put it there (`nobodyNeeds`): the queue's raise (an
 * issue assigned to the developer, raised to Urgent or High, with no workspace on it) or a Compass ask that routing
 * made urgent (who said what, and its date). A raise of an issue a workspace already has is no item, only its Since line.
 */
export function issueWhy(n: Pick<NobodyNeed, "raisedTo" | "reasons">): string {
  const first = n.reasons[0];
  if (first?.from === "compass") return `${first.line} · no workspace on it`;
  const to = n.raisedTo ? PRIORITY[n.raisedTo] : null;
  return to ? `Linear · raised to ${to} · assigned to you, no workspace on it` : "No workspace on it";
}

/** Why a chat ask is an action item: someone asked the developer, and where ("Slack - Dana asked you in DM"). */
export function askWhy(who: string | null, where: string, label: string | null = null): string {
  const asked = `${who ? `${who} asked you` : "Asked of you"}${where ? ` in ${where}` : ""}`;
  return label ? `${label} · ${asked}` : asked;
}

/**
 * Whether an ask's quote says more than its title: a quote whose every word is already in the title ("take the retry
 * bug" under "Take the retry bug before Thursday") is hidden, so the item says it once.
 */
export function quoteSaysMore(title: string, quote: string | null): boolean {
  if (!quote) return false;
  const words = (s: string) => wordsIn(s.replace(/[’']/g, ""));
  const said = new Set(words(title));
  return words(quote).some(w => !said.has(w));
}

/** Issues nobody's on, as action items (no model: the rule that picked each says why). */
export function issueActions(nobody: readonly NobodyNeed[]): ActionItem[] {
  return nobody.map(n => ({ id: `issue:${n.ref ?? n.key}`, kind: "issue" as const, title: `${n.key} ${n.title}`, who: issueWhy(n), quote: null, url: n.url, source: startOf(n), workspace: null,
    evidence: linked([{ source: LINEAR, label: n.key, url: n.url, at: n.at ?? null }]) }));
}

/** What's in it, in a few words: the two loudest things, never a concept name. */
export function messageHeadline(input: Pick<MessageInput, "linear" | "merged" | "reviews" | "cleared" | "nobody" | "chatLabel"> & { chatAsks: number }): string {
  const parts: string[] = [];
  if (input.chatAsks) parts.push(`${words(input.chatAsks, "ask")}${input.chatLabel ? ` from ${input.chatLabel}` : ""}`);
  const raised = input.nobody.find(n => n.raisedTo && PRIORITY[n.raisedTo]);
  if (raised) parts.push(`${raised.key} raised to ${PRIORITY[raised.raisedTo!]}`);
  else { const warn = input.linear.find(l => l.warn); if (warn) parts.push(warn.head); }
  if (input.reviews.length) parts.push(input.reviews.length === 1 ? "a review asked of you" : `${input.reviews.length} reviews asked of you`);
  if (input.merged.length) { const noun = changeNoun(input.merged.map(p => p.repo)); parts.push(`${plural(input.merged.length, noun.short, noun.shorts)} merged`); }
  if (!parts.length && input.linear.length) parts.push(`${plural(input.linear.length, "change")} in your Linear queue`);
  if (!parts.length && input.cleared.line) parts.push(input.cleared.line);
  if (!parts.length) return "Nothing new since yesterday";
  const head = parts.slice(0, 2).join(", ");
  return head.charAt(0).toUpperCase() + head.slice(1);
}

/** A chat ask's evidence: the message it came from ("Dana in DM"), its link and when it was sent. */
function askEvidence(a: ActionItem, chat: string | null): Evidence[] {
  const m = /^(?:.* \u00b7 )?(.+?) asked you(?: in (.+))?$/.exec(a.who);
  const label = m ? [m[1], m[2]].filter(Boolean).join(" in ") : clipText(a.title, 40);
  return linked([{ source: { label: chat ?? "Chat", recipe: "chat" }, label, url: a.url, at: a.at ?? null }]);
}

/**
 * Today's headline (or title) with what still waits on the developer (#884, invariant 904): "Nothing new since
 * yesterday - 3 need you". `needs` is the pill's number (`homeCounts(...).needs`, read live: the app's
 * `useHomeCounts`, the worker's `needsNow`), in the badge's own words; 0 adds nothing. Joined where the words are drawn
 * or returned, never into the stored message, which a count would leave stale.
 */
export function withNeeds(line: string, needs: number, t: Tr = english): string {
  return needs > 0 ? `${line} · ${t("app.live.sidebarNeed", { count: needs })}` : line;
}

/** A stored message as read now: its headline and title carry `withNeeds`'s clause (what `daily_message` returns). */
export function liveDay<M extends { headline: string; title: string }>(m: M, needs: number, t: Tr = english): M {
  return needs > 0 ? { ...m, headline: withNeeds(m.headline, needs, t), title: withNeeds(m.title, needs, t) } : m;
}

/** The day's message from what the round found. Pure: the same inputs give the same message. */
export function buildDailyMessage(input: MessageInput): DailyMessage {
  const z = zoned(input.now, input.timeZone);
  const date = dateWords(input.now, input.timeZone);
  // A chat ask's meta line names the chat it came from ("Slack - Dana asked you in DM").
  const chat = (input.asks?.filter(a => a.kind === "chat") ?? []).map(a => ({ ...(input.chatLabel && !a.who.startsWith(`${input.chatLabel} · `) ? { ...a, who: `${input.chatLabel} · ${a.who}` } : a), evidence: askEvidence(a, input.chatLabel) }));
  const actions = input.asks === null ? null : [...chat, ...issueActions(input.nobody)].slice(0, ACTIONS_MAX);
  const headline = messageHeadline({ ...input, chatAsks: chat.length });
  // An issue that is an action item isn't a main task too, and a main task's workspace isn't an action item's.
  const acted = new Set((actions ?? []).map(a => a.id));
  const tasks = mainTasks(input.needs, input.others, input.nobody.filter(n => !acted.has(`issue:${n.ref ?? n.key}`)), input.reviews);
  return {
    day: z.day, date, headline, title: `${date} · ${headline}`,
    since: sinceLines(input), tasks, actions,
    day_line: input.meetings ? dayLine(input.meetings, input.now, input.timeZone) : null,
    sources: input.sources, readAt: input.readAt, createdAt: new Date(input.now).toISOString(), trigger: input.trigger, errors: input.errors ?? [],
    ...(input.reads ? { reads: input.reads } : {}),
  };
}

// ---- the asks: one fast-model pick, checked against what was read ----

/** A chat message the round read: a candidate ask. */
export type AskCandidate = { id: string; where: string; who: string | null; text: string; at: string | null; url: string | null };
export const ASK_CANDIDATES_MAX = 40;
/** The model's reply holds at most this many asks (more than the message shows, ACTIONS_MAX); never grows with a workspace. */
export const ASK_REPLY_MAX = 20;
export const askReplySchema = lazySchema(() => z.object({ asks: z.array(z.object({ id: z.string().max(20), title: z.string().max(200), quote: z.string().max(600) })).max(ASK_REPLY_MAX) }));
export type AskReply = z.infer<typeof askReplySchema>;
export const ASK_SYSTEM = "You pick, from messages the developer received, the ones that ask the developer to do something. Reply with the JSON object only: no prose, no code fence. Quote only words that are in the message, exactly.";

export function askPrompt(candidates: readonly AskCandidate[]): string {
  const lines = candidates.slice(0, ASK_CANDIDATES_MAX).map(c => `${c.id} · ${c.where} · ${c.who ?? "-"} · ${c.text.replace(/\s+/g, " ").slice(0, 600)}`);
  return [
    "Below are messages from the developer's chat since yesterday (id · where · who · text).",
    "Pick the ones that ask the developer to do, review, decide or answer something. Leave out FYIs, thanks, and asks to someone else.",
    `For each: its id, a title of at most ${TITLE_MAX} characters saying what is asked in plain words, and a quote of at most ${QUOTE_MAX} characters copied exactly from its text.`,
    'Reply {"asks":[{"id":"<id>","title":"<what is asked>","quote":"<exact words from the text>"}]}. None: {"asks":[]}.',
    "",
    ...lines,
  ].join("\n");
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
/**
 * The model's picks, kept only when they hold up: the id is a candidate, the quote appears verbatim in that message
 * (whitespace aside), the title is non-empty. The link is the candidate's own, never the model's. One item per
 * message, in the candidates' order.
 */
export function validAsks(candidates: readonly AskCandidate[], reply: AskReply): ActionItem[] {
  const byId = new Map(candidates.map(c => [c.id, c]));
  const out: ActionItem[] = []; const used = new Set<string>();
  for (const a of reply.asks) {
    const c = byId.get(a.id);
    const quote = squash(a.quote).slice(0, QUOTE_MAX);
    const title = clipText(squash(a.title), TITLE_MAX);
    if (!c || used.has(c.id) || !title || !quote || !squash(c.text).includes(quote)) continue;
    used.add(c.id);
    out.push({ id: `chat:${c.id}`, kind: "chat", title, who: askWhy(c.who, c.where), quote, url: c.url, source: c.url ?? quote, workspace: null, at: c.at });
  }
  const order = new Map(candidates.map((c, i) => [`chat:${c.id}`, i]));
  return out.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

/** A chat server's label in the title and footer: the claude.ai prefix dropped, a known product named, else "chat". */
export function chatLabel(server: string): string {
  const name = server.replace(/^claude\.ai\s+/i, "");
  for (const [re, label] of [[/slack/i, "Slack"], [/teams/i, "Teams"], [/discord/i, "Discord"], [/mattermost/i, "Mattermost"]] as const) if (re.test(name)) return label;
  return "chat";
}

// ---- the Overseer row and the chat card ----

/** The Overseer row's signal: today's title, and a dot until the developer opens it (host-scoped `seenAt`). */
export function daySignal(message: Pick<DailyMessage, "day" | "title" | "createdAt"> | null, seenAt: string | null, now: number, timeZone: string): { line: string; dot: boolean; day: string } | null {
  if (!message || message.day !== zoned(now, timeZone).day) return null;
  // `day`: which day's card is today's, so only that chat card carries what waits now (#884).
  return { line: message.title, dot: !seenAt || Date.parse(seenAt) < Date.parse(message.createdAt), day: message.day };
}

/** The chat card's second line: what's inside, counted. */
export function cardLine(m: Pick<DailyMessage, "since" | "tasks" | "actions" | "readAt">, timeZone: string): string {
  const read = m.readAt ? `updated ${dateText(new Date(m.readAt), "en-GB", { hour: "2-digit", minute: "2-digit", timeZone })}` : "from GitHub and your workspaces";
  return [m.since.length ? `${m.since.length} since yesterday` : null, m.tasks.length ? plural(m.tasks.length, "main task") : null, m.actions?.length ? plural(m.actions.length, "action item") : null, read].filter(Boolean).join(" · ");
}

/** The chat card Follow-up appends to the Overseer's chat once a day (timeline kind `daily-message`). */
export const DAY_CARD_KIND = "daily-message";
export const DAY_CARD_VERSION = 1;
export const dayCardSchema = lazySchema(() => z.object({ day: z.string(), title: z.string(), line: z.string() }));
export type DayCard = z.infer<typeof dayCardSchema>;
export const dayCard = (m: DailyMessage, timeZone: string): DayCard => ({ day: m.day, title: m.title, line: cardLine(m, timeZone) });

/** May Regenerate run now? A run in flight or one inside REGENERATE_MIN_MS answers with when the last one ran. */
export function regenerateGate(last: string | null, running: boolean, now: number): { ok: true } | { ok: false; reason: "running" | "recent"; at: string | null } {
  if (running) return { ok: false, reason: "running", at: last };
  if (last && now - Date.parse(last) < REGENERATE_MIN_MS && now >= Date.parse(last)) return { ok: false, reason: "recent", at: last };
  return { ok: true };
}
