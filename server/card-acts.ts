import { z } from "zod";
import { needKey, needsYou } from "../shared/attention";
import { clipText } from "../shared/clip-text";
import { ALL_READERS, applyCompassChange, type CompassChange, type CompassSettings, type CompassSource } from "../shared/compass";
import { andList } from "../shared/dispatch";
import { resolveUntil, type InboxRow } from "../shared/inbox";
import { dateText } from "../shared/kept-intl";
import { lazySchema } from "../shared/lazy-schema";
import type { State, Workspace } from "../shared/model";
import type { BatchKind } from "../shared/pr-inbox";
import type { Question } from "../shared/questions";
import { isDismissed, isOther } from "../shared/questions";
import { answerLanded } from "../shared/optimistic-answers";
import { repoKey } from "../shared/reviewers";
import type { SetPrWorkflowInput } from "../shared/workflows";
import type { AgentTool } from "./agent-actions";
import { speaksOfActing } from "./their-word";
import { NO_WAY_BACK } from "../shared/relay";
import { textsOf, workflowSaid } from "./workflow-gains";
import { changesTo, type Workflows } from "./workflow-words";

/**
 * a-press-runs-any-plan (docs/ai-roles.md#one-press-does-it): what a press on the Assistant's card can do besides
 * starting work: send a message to an agent, help with pull requests, tidy the list, change a setting. The worker plans
 * it, says it in its own words, and `exact` is what is compared again right before it runs.
 */
export type CardTool = AgentTool | "send_to_agent" | "pr_step" | "pr_answers";

/** One thing an act does. A set that goes partly keeps only the ones that didn't. */
const itemSchema = lazySchema(() => z.object({ key: z.string(), /** As a sentence names it. */ name: z.string(), /** What would be done, never a fact that moves by itself. */ exact: z.string() }));
export type ActItem = z.infer<typeof itemSchema>;
export const cardActSchema = lazySchema(() => z.object({
  id: z.string().min(1),
  /** The dry run it comes from: on one card only. */
  plan: z.string(),
  letter: z.string(),
  tool: z.string(),
  args: z.record(z.string(), z.unknown()),
  label: z.string(),
  detail: z.string(),
  /** A message that goes out: to whom, and its whole text. */
  sends: z.object({ to: z.string(), text: z.string() }).optional(),
  items: z.array(itemSchema).min(1),
  /** held: on the card. due: pressed. begun: on disk before it runs, so a restart knows it may have. spent: over. */
  state: z.enum(["held", "due", "begun", "spent"]),
  /** What became of it, for the message to the Assistant. */
  outcome: z.string().optional(),
  /** All of it went. */
  went: z.boolean().optional(),
}));
export type CardAct = z.infer<typeof cardActSchema>;
export type FrozenAct = Omit<CardAct, "letter" | "state" | "outcome" | "went">;

/** One that can't be read is left out, so it never runs. */
export const actsOf = (q: Pick<Question, "acts">): CardAct[] => (q.acts ?? []).flatMap(a => { const r = cardActSchema.safeParse(a); return r.success ? [r.data] : []; });

/** a-pr-step-needs-permission: a card the worker made for an agent's step (server/pr-steps-gate.ts). No agent answers, closes, replaces or makes one. */
export const isStepCard = (q: Pick<Question, "acts">): boolean => !!q.acts?.some(a => ["pr_step", "pr_answers"].includes(String((a as { tool?: unknown } | null)?.tool)));
/** What a step on a pull request does, from what its card compares: the verb and whom or what it names, never the commit. Null: that card is about something else. */
export function stepIs(exact: string): string | null {
  try { const v: unknown = JSON.parse(exact); return Array.isArray(v) && typeof v[0] === "string" && Array.isArray(v[1]) ? JSON.stringify([v[0], v[1]]) : null; } catch { return null; }
}
/** Whether what they answer to that card is about this step: also on a card for it on several pull requests. */
export const answersStep = (a: Pick<FrozenAct, "items">, step: { key: string; is: string }) => a.items.some(i => i.key.toLowerCase() === step.key.toLowerCase() && stepIs(i.exact) === step.is);
/** When the developer decided about a card, and whether that was a yes. Null: they haven't. One that closed by itself (the pull request is over, another took its place) decided nothing. */
export function decided(q: Question): { at: number; yes: boolean } | null {
  if (q.answer) return { at: Date.parse(q.answer.at), yes: q.answer.choice === "A" || (q.answer.choice === "C" && q.options.some(o => o.always)) };
  return isDismissed(q) ? { at: Date.parse(q.closed!.at), yes: false } : null;
}
/** The same things done in the same way, whatever the card that offers them. */
export const sameStep = (a: Pick<FrozenAct, "items" | "tool" | "args">, b: Pick<FrozenAct, "items" | "tool" | "args">) => {
  // Every change of how pull requests ship has the same name, so there it is what the call asks for, or what its card says it changes.
  const of = (x: Pick<FrozenAct, "items" | "tool" | "args">) => { const change = workflowChangeOf(x); return JSON.stringify(change ? sorted({ ...change, ...(change.repo ? { repo: repoKey(change.repo) } : {}) }) : x.items.map(i => [i.key.toLowerCase(), i.name]).sort()); };
  const rows = (x: Pick<FrozenAct, "items" | "tool" | "args">) => { const change = workflowChangeOf(x), to = change && x.items[0] ? changesTo(change, x.items[0].exact) : null; return to && JSON.stringify(sorted(to)); };
  return of(a) === of(b) || (rows(a) !== null && rows(a) === rows(b));
};
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, x]) => [k, sorted(x)]) : v;
/** The change of how pull requests ship that an act makes, the Assistant's own or an agent's on a step's card. */
export function workflowChangeOf(a: Pick<FrozenAct, "tool" | "args">): SetPrWorkflowInput | null {
  const args = a.tool === "set_pr_workflow" ? a.args : a.tool === "pr_step" && a.args.tool === "set_pr_workflow" ? a.args.args : null;
  if (!args || typeof args !== "object") return null;
  const { planId: _p, confirm: _c, dry_run: _d, ...change } = args as Record<string, unknown>;
  return change as SetPrWorkflowInput;
}
export const STAYS = "Stays until you change it in Settings.";
export const SETTING_UNREAD = "How pull requests ship couldn't be read just now.";
/** Said when the same press failed twice for the same reason. */
export const SET_IT_THERE = "That is the second time, so it isn't offered again: change it in Settings, under Pull requests, How they ship.";
export const ONLY_THEIR_PRESS = (id: string) => `${id} is Follow-up's own card for a step on a pull request: only the developer's press counts on it, and it closes by itself when the pull request does. Leave it.`;
/** Said when such a card is made: a second ask beside it would be two for one press. */
export const CARD_IS_THE_ASK = "That card is the ask: don't ask for the press again, in needs_you or in the chat.";

/** What the words are made from besides the dry run's reply. */
export type CardWorld = { state: State; rows: readonly InboxRow[]; now: number; timeZone: string | null; /** null: they can't be read now. */ workflows: Workflows | null };
/** `items` leaves out what is that way already. A string: why it can't be on a card. */
export type Said = { label: string; detail?: string; sends?: { to: string; text: string }; items: ActItem[] };
type Reply = Record<string, any>;
type Args = Record<string, any>;
/** What a run's own answer says of an item: null when it was done, else why not. `undefined`: nobody can tell. */
type Ended = (key: string) => string | null | undefined;
export type OnCard = {
  /** What was done can be read again, so after a restart it is looked at before anything is asked. */
  readBack: boolean;
  /**
   * What a look afterwards shows of an item: null when it is done, a sentence when it can't be done any more, undefined
   * when it could still be done. Without it: `NOTHING` or an item that `say` leaves out is done, any other refusal isn't.
   */
  shows?(reply: Reply, args: Args, world: CardWorld, /** When it was pressed. */ since: number): (key: string) => string | null | undefined;
  /** What goes along with the call that no agent gives: the worker's own check that it is still what the card showed. */
  carries?(args: Args, world: CardWorld): Args;
  /** It makes its own next card, with what wasn't done and why, so there are never two at once. */ ownNext?: true;
  /** Said instead of "It would do something else now" when what it is about changed. */
  changed?: string;
  say(reply: Reply, args: Args, world: CardWorld): Said | string;
  /** The same call for some of its items. */
  only?(args: Args, keys: readonly string[]): Args;
  /** Arguments that only pin the moment they were written, read anew. */
  now?(args: Args, world: CardWorld): Args;
  ended?(result: Reply): Ended;
  /** What an item of a setting changes, for `clash`: its key without this. Null: something of its own, which no other act can touch. */
  touches?(key: string): string | null;
  /** Said of what went instead of "done: ... Don't do it again.", when the press only allowed it. */
  allowed?(result: Reply): string | null;
  /** What else its result says that the Assistant has to know. */
  tells?(result: Reply): string | null;
};

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const name = (text: string, max = 80) => `"${clipText(text.replace(/\s+/g, " ").trim(), max)}"`;
/** One is named, several are counted: their names stand under the label. */
const oneOr = (names: readonly string[], many: string) => names.length === 1 ? names[0]! : `${names.length} ${many}`;
const workspaceOf = (world: CardWorld, id: unknown): Workspace | undefined => world.state.workspaces.find(w => w.id === id);
const json = (v: unknown) => JSON.stringify(v ?? null);

// ---------- pull requests ----------

const FAILED = "It failed.", UNKNOWN = undefined;
/** The rows of a run on pull requests: {pr|key, state, result}. */
const prEnds = (result: Reply): Ended => key => {
  const refused = (result.refused ?? []).find((r: Reply) => String(r.key).toLowerCase() === key.toLowerCase());
  if (refused) return String(refused.why ?? FAILED);
  const r = (result.results ?? []).find((r: Reply) => String(r.pr ?? r.key).toLowerCase() === key.toLowerCase());
  return !r ? UNKNOWN : r.state === "failed" ? String(r.result || FAILED) : r.state === "uncertain" || r.state === "running" ? UNKNOWN : null;
};
const prOf = (world: CardWorld, key: string) => world.state.workspaces.flatMap(w => w.prs).find(p => p.key.toLowerCase() === key.toLowerCase());
/** "dana and lee on acme/app#12 and acme/app#13." */
function askReviewers(rows: readonly { key: string; reviewers: readonly string[] }[]): Said {
  const groups = new Map<string, string[]>();
  for (const r of rows) groups.set(andList(r.reviewers), [...groups.get(andList(r.reviewers)) ?? [], r.key]);
  const people = new Set(rows.flatMap(r => r.reviewers));
  const where = oneOr(rows.map(r => r.key), "PRs");
  return { label: groups.size === 1 && people.size <= 2 ? `Ask ${[...groups.keys()][0]} to review ${where}` : `Ask ${n(people.size, "reviewer")} on ${where}`,
    detail: rows.length > 1 || people.size > 2 ? [...groups].map(([who, keys]) => `${who}: ${keys.join(", ")}.`).join(" ") : "",
    items: rows.map(r => ({ key: r.key, name: `asking ${andList(r.reviewers)} to review ${r.key}`, exact: json([...r.reviewers].map(l => l.toLowerCase()).sort()) })) };
}
const rerun = (rows: readonly { key: string; head: string | null; failed?: readonly string[] }[]): Said => ({
  label: `Rerun the failed checks on ${oneOr(rows.map(r => r.key), "PRs")}`,
  detail: rows.map(r => r.failed?.length ? `${r.key}: ${r.failed.join(", ")}.` : rows.length > 1 ? `${r.key}.` : "").filter(Boolean).join(" "),
  items: rows.map(r => ({ key: r.key, name: `rerunning the failed checks on ${r.key}`, exact: json([r.head, [...r.failed ?? []].sort()]) })),
});
const onPrs = { only: (args: Args, keys: readonly string[]) => ({ ...args, ...(args.keys ? { keys } : { prs: keys }) }), ended: prEnds };
/** All of it is that way already, seen in what was read. Any other refusal says its own reason. */
export const NOTHING = "There is nothing left to do in this plan. Run its dry run again.";
/** The page's actions a card can hold: they ask people or agents for work, and merge, post or close nothing. */
export const BATCH_ON_A_CARD: Partial<Record<BatchKind, (runs: readonly { key: string; head: string; reviewers?: string[] }[]) => Said>> = {
  add_reviewers: runs => askReviewers(runs.map(r => ({ key: r.key, reviewers: r.reviewers ?? [] }))),
  rerun_checks: runs => rerun(runs),
  send_fix: runs => ({ label: `Send the agent what to fix on ${oneOr(runs.map(r => r.key), "PRs")}`, detail: runs.length > 1 ? `${runs.map(r => r.key).join(", ")}.` : "", items: runs.map(r => ({ key: r.key, name: `sending what to fix on ${r.key}`, exact: json(r.head) })) }),
};

// ---------- the list ----------

/** "for 1 hour", "until it has something new", "until Tue 29 Dec, 09:00". */
function untilWords(given: string, until: string, world: CardWorld): string {
  const hours = /^(\d+)\s*h$/.exec(given.trim());
  if (until === "next-event") return "until something new happens";
  if (hours) return `for ${n(Number(hours[1]), "hour")}`;
  return `until ${dateText(Date.parse(until), "en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", ...(world.timeZone ? { timeZone: world.timeZone } : {}) })}`;
}
/** A time from now ("1h") is about the press; a named one is that very moment. */
const untilExact = (given: string, until: string) => /^\d+\s*h$/.test(given.trim()) ? given.trim() : until;
type Row = { agentId: string; title: string | null; workspace: string | null; headline: string | null; blockers: string[] };
const rowName = (r: Row) => name(r.workspace ?? r.title ?? r.agentId);
const inboxAct = (label: (names: string, args: Args, world: CardWorld) => string, doing: string, exact: (row: InboxRow, args: Args, world: CardWorld) => unknown, already: (row: InboxRow, args: Args, world: CardWorld) => boolean = () => false): OnCard => ({
  readBack: true,
  say(reply, args, world) {
    const rows = (reply.rows as Row[]).flatMap(r => { const row = world.rows.find(x => x.agentId === r.agentId); return r.blockers.length || !row || already(row, args, world) ? [] : [{ r, row }]; });
    if (!rows.length) return NOTHING;
    return { label: label(oneOr(rows.map(({ r }) => rowName(r)), "items"), args, world), detail: rows.map(({ r }) => [rows.length > 1 ? rowName(r) : "", r.headline].filter(Boolean).join(": ")).filter(Boolean).map(t => `${t}.`).join(" "),
      items: rows.map(({ r, row }) => ({ key: r.agentId, name: `${doing} ${rowName(r)}`, exact: json(exact(row, args, world)) })) };
  },
  shows: (reply, args, world) => key => { const row = world.rows.find(x => x.agentId === key); return !row ? "It isn't in the list any more." : already(row, args, world) ? null : (reply.rows as Row[]).find(r => r.agentId === key)?.blockers[0]; },
  only: (args, keys) => ({ ...args, agentIds: keys }),
  ended: result => key => { const r = (result.results ?? []).find((r: Reply) => r.agentId === key); return !r ? UNKNOWN : r.ok ? null : "It changed right then."; },
});
const read = inboxAct(names => `Mark ${names} as read`, "marking as read:", row => row.seq, row => !row.needs);
const single = (key: string, label: string, exact: unknown, detail = ""): Said => ({ label, ...(detail ? { detail } : {}), items: [{ key, name: label[0]!.toLowerCase() + label.slice(1), exact: json(exact) }] });
const taskOf = (world: CardWorld, args: Args) => { const w = workspaceOf(world, args.workspaceId), o = w?.obligations.find(o => o.id === args.obligationId); return w && o ? { w, o } : null; };
const questionOf = (world: CardWorld, args: Args) => workspaceOf(world, args.workspaceId)?.questions.find(q => q.id === args.questionId);
/** An ask's own words, as the list shows them. */
const needOf = (world: CardWorld, args: Args) => { const w = workspaceOf(world, args.workspaceId), i = w && needsYou(w, world.now).find(i => i.key === args.key); return w && i ? { w, i } : null; };

// ---------- settings ----------

/**
 * Which fields of a settings tool a card can change. Every field a tool takes is on one of the two lists
 * (tests/card-acts-list.test.ts), and one on neither is refused. `never`: only a person sets it, in Settings (a secret's
 * file, or whom a chat line answers), or it is not a setting.
 */
export const SETTING_FIELDS: Partial<Record<AgentTool, { card: readonly string[]; never: readonly string[] }>> = {
  set_display: {
    card: ["enable_header_button", "enable_follow_up_sidebar_row", "enable_composer_pill", "enable_inbox", "enable_inbox_pr_closed", "enable_brief_nudge", "enable_overseer", "enable_ranker", "enable_trust_bypass", "home_sort", "sidebar_sort", "home_active", "sidebar_active", "home_view", "home_detail_fraction", "catch_up_rail_fraction", "prs_pane_fraction", "review_pane_fraction", "view_index_fraction", "search_shortcut", "new_shortcut", "enable_new_sidebar_row", "enable_catch_up_sidebar_row", "enable_dispatch", "enable_compass", "enable_prs", "enable_prs_sidebar_row", "enable_issues", "issue_triage", "enable_slack", "sidebar_rows", "prs_files_view", "view_choices", "open_workspace_on", "header_button_opens", "enable_dock_beside_chat", "enable_cards", "enable_chat_questions", "enable_summaries", "enable_chat_cards", "enable_workspace_view_beta", "language"],
    never: ["notices_seen", "showSidebar", "sidebar_view_request"],
  },
  set_brief_settings: { card: ["states", "sweepAt", "timeZone", "workdays", "since", "chatHours", "calendarDays"], never: [] },
  set_compass: { card: ["source", "remove", "instructions", "glossary", "expiry", "routing", "cadence", "plan", "queue"], never: ["inputs"] },
  save_reviewers: { card: ["repo", "reviewers"], never: [] },
  set_pr_workflow: { card: ["repo", "workflow", "define", "edit", "delete", "rule", "setting", "mergeMethod", "reviewFix", "reviewComments", "review", "steps", "default", "deploy", "mergeQueue"], never: [] },
  set_feature: { card: ["id", "on"], never: [] },
};
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** A field as words: "home_sort" is "home sort", "enable_overseer" "overseer", "mergeMethod" "merge method". */
const fieldWords = (path: readonly string[]) => path.map(k => k.replace(/^enable_/, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()).join(" ");
const valueWords = (v: unknown): string => v === null || v === undefined ? "not set" : v === true ? "on" : v === false ? "off" : typeof v === "string" ? v.includes("\n") || v.length > 60 ? `\n${v.trim().split("\n").map(l => `> ${l}`.trimEnd()).join("\n")}\n` : v.trim() || "empty"
  : typeof v === "number" ? String(v) : Array.isArray(v) ? v.length ? v.map(valueWords).join(", ") : "none" : Object.entries(v as object).map(([k, x]) => `${fieldWords([k])} ${valueWords(x)}`).join(", ") || "none";
type Leaf = { path: string[]; to: unknown; from?: unknown; known: boolean; /** Its name, where the path is no words. */ what?: string };
/** Every value that would change, one by one. A list is one value. */
function leaves(to: unknown, from: unknown, known: boolean, path: string[] = []): Leaf[] {
  if (!isRecord(to)) return known && json(to) === json(from ?? null) ? [] : [{ path, to, from, known }];
  return Object.entries(to).flatMap(([k, v]) => leaves(v, isRecord(from) ? from[k] : undefined, isRecord(from) && k in from, [...path, k]));
}
const settingWords = (l: Leaf) => { const what = l.what ?? fieldWords(l.path), now = l.known ? ` (now ${valueWords(l.from).trim()})` : ""; return `${what[0]!.toUpperCase()}${what.slice(1)}: ${valueWords(l.to)}${now}`; };
function settings(changed: readonly Leaf[], where = ""): Said {
  const lines = changed.map(settingWords);
  return { label: changed.length === 1 && lines[0]!.length <= 90 && !lines[0]!.includes("\n") ? `Change a setting${where}: ${lines[0]}` : `Change ${n(changed.length, "setting")}${where}`,
    detail: changed.length === 1 && lines[0]!.length <= 90 && !lines[0]!.includes("\n") ? "" : lines.join(". ").replace(/\n\. /g, "\n"),
    items: changed.map(l => ({ key: l.path.join("."), name: `setting ${l.what ?? fieldWords(l.path)}`, exact: json(l.to) })) };
}
/** The field that can't be changed from a card, or null. */
export function refusedField(tool: AgentTool, given: Record<string, unknown>): string | null {
  const fields = SETTING_FIELDS[tool], bad = Object.keys(given).find(k => given[k] !== undefined && !fields?.card.includes(k));
  return bad ? `${tool}'s ${bad} can't be changed from a card: the developer sets it in Follow-up's Settings.` : null;
}
const NOW_UNREAD = "What is set now couldn't be read just now.";
/** Whether Compass has a source just like a new one, as it would be saved: one without an id can't be found any other way. */
function hasSource(source: CompassChange["source"], settings: Reply): boolean {
  if (!source || source.id) return false;
  const made = applyCompassChange({ glossary: [], expiry: {}, routing: {}, ...settings, sources: [] } as unknown as CompassSettings, { source }, { now: 0, newId: () => "s-new0", by: "developer", readers: ALL_READERS });
  const what = (s: CompassSource) => json([s.label, s.who, s.places, s.roles, s.instructions, s.enable_needs_you, s.enabled]);
  return made.ok && ((settings.sources ?? []) as CompassSource[]).some(s => what(s) === what(made.settings.sources[0]!));
}
/** What a look afterwards shows, from the tool's own words: `NOTHING`, or an item left out of them, is done. */
export const shownBy = (said: Said | string) => (key: string): string | null | undefined => typeof said === "string" ? said === NOTHING ? null : said : said.items.some(i => i.key === key) ? undefined : null;
const change = (tool: AgentTool, say: (change: Record<string, any>, before: Record<string, any>, world: CardWorld) => Said | string): OnCard => ({
  readBack: true,
  say: (reply, _args, world) => refusedField(tool, reply.change ?? {}) ?? (reply.before ? say(reply.change ?? {}, reply.before, world) : NOW_UNREAD),
});

/** Compass' change, whose new source is looked for by what it holds: saved, but with its answer lost, it is done. */
const compassCard = (card: OnCard): OnCard => ({ ...card, touches: key => { const [what, id] = key.split("."); return what !== "source" && what !== "remove" ? key : id === "new" ? null : `source.${id}`; }, shows: (reply, args, world) => {
  const { source, ...rest } = (reply.change ?? {}) as CompassChange;
  return shownBy(card.say(hasSource(source, reply.before?.settings ?? {}) ? { ...reply, change: rest } : reply, args, world));
} });

// ---------- the lists ----------

const message = (key: string, to: string, text: string, label = `Send this to ${clipText(to, 90)}`): Said => ({ label, sends: { to, text }, items: [{ key, name: `sending the message to ${to}`, exact: json([key, text]) }] });
/** Not a tool of an agent: the step of a shell command that no tool can do, whose press allows the command once. */
export const SHELL_STEP = "shell_step";
/** Said to the agent after "Allow once" (server/pr-shell-guard.ts): it may, and nothing is done yet. */
export const RUN_AGAIN = "Nothing ran yet: run your command again now. This allows it once.";
/** Every tool a card's option can run, with the worker's words for it. A new tool goes here or in `OFF_CARD`. */
export const ON_A_CARD: Partial<Record<CardTool, OnCard>> = {
  // An agent's step on a pull request, only ever put there by the worker: its dry run already says it (server/pr-steps-gate.ts).
  pr_step: { readBack: false, ended: prEnds, allowed: result => result.again ? RUN_AGAIN : null, touches: () => null, changed: "The pull request changed since this card, so nothing was done.", say: reply => reply.why ? String(reply.why) : reply.said as Said },
  // Prepared answers on review comments (server/pr-answers.ts): what no longer fits is looked at while it runs, one by one.
  pr_answers: { readBack: true, ownNext: true, ended: prEnds, touches: () => null, changed: "An answer changed since this card, so nothing was sent.", shows: reply => key => reply.ended?.[key], say: reply => reply.why ? String(reply.why) : reply.said as Said },
  // Hand work to an agent, forward an answer.
  send_to_agent: { readBack: false, tells: result => result.answersBack === false ? NO_WAY_BACK : null, say: reply => message(String(reply.agentId), `${reply.to}${reply.host ? ` on ${reply.host}` : ""}`, String(reply.text)) },
  // The question's own words stand beside the answer, so the press says yes to what it asks and not to its title. One that
  // may ask to merge, post, close or archive is answered on its own card.
  answer_question: { readBack: true, changed: "The question changed since the card showed it. Look again.",
    carries(args, world) { const q = questionOf(world, args); return q ? { asked: q.question, askedText: q.text ?? "" } : {}; },
    say(_reply, args, world) {
    const w = workspaceOf(world, args.workspaceId), q = questionOf(world, args);
    if (!w || !q) return "This card can only answer an open question of a followed workspace.";
    if (q.answer) return q.answer.by === "agent" && (!world.state.assistant || q.answer.agentId === world.state.assistant.mainAgentId) && answerLanded(q, { choice: String(args.choice), words: args.words }) === "landed" ? NOTHING : "It was answered meanwhile.";
    if (q.closed) return "It is closed.";
    if (args.images?.length) return "A card can't show the pictures that would go along. Send it without a card.";
    const option = q.options.find(o => o.letter === String(args.choice).trim().toUpperCase()), said = [option ? `${option.letter}. ${option.label}` : isOther(String(args.choice)) ? null : String(args.choice).trim(), args.words?.trim()].filter(Boolean).join("\n");
    const own = `Tell them in words: the question is "${clipText(q.title, 80)}", in the workspace ${name(w.title, 60)}, and they answer it on its own card there.`;
    if ([q.title, q.question, q.text, q.background, said, args.choice, ...q.options.flatMap(o => [o.label, o.consequence])].some(t => t && speaksOfActing(String(t)))) return `That question asks to merge, post, close or archive, or may. ${own}`;
    const detail = `It asks: "${q.question.trim()}"${q.text ? ` With the text: "${q.text.trim()}"` : ""}`;
    if (detail.length > CONSEQUENCE_MAX) return `That question is longer than a card can show. ${own}`;
    const m = message(`${w.id}:${q.id}`, `${w.title}, as the answer to "${clipText(q.title, 80)}"`, said || String(args.choice), `Answer ${w.title}'s question "${clipText(q.title, 80)}"`);
    return { ...m, detail, items: m.items.map(i => ({ ...i, exact: json([args.choice, args.words ?? null, q.title, q.question, q.text ?? null, q.options.map(o => [o.letter, o.label, o.consequence ?? null]), q.background ?? null, q.taskRevision ?? null]) })) };
  } },
  // PR help.
  add_reviewers: { readBack: true, ...onPrs,
    shows: (reply, _args, world) => key => {
      const row = reply.rows.find((r: Reply) => r.pr.toLowerCase() === key.toLowerCase()), who = prOf(world, key)?.snapshot?.reviewers, has = new Set([...who?.requested ?? [], ...who?.reviewed ?? []].map(l => l.toLowerCase()));
      return row?.reviewers.length && row.reviewers.every((l: string) => has.has(l.toLowerCase())) ? null : row?.blockers[0];
    }, say: reply => { const rows = reply.rows.filter((r: Reply) => !r.blockers.length); return rows.length ? askReviewers(rows.map((r: Reply) => ({ key: r.pr, reviewers: r.reviewers }))) : NOTHING; } },
  rerun_checks: { readBack: false, ...onPrs, say: reply => { const rows = reply.rows.filter((r: Reply) => !r.blockers.length); return rows.length ? rerun(rows.map((r: Reply) => ({ key: r.pr, head: r.head, failed: r.failed }))) : NOTHING; } },
  send_repairs: { readBack: false, say(reply) {
    const tasks = reply.tasks as { key: string; title: string; head: string | null }[];
    return { label: `Send ${n(tasks.length, "thing")} to fix to ${name(reply.workspace)}`, detail: `${tasks.map(t => t.title).join("; ")}.`, items: [{ key: String(reply.batchId), name: `sending the repairs to ${name(reply.workspace)}`, exact: json(tasks.map(t => [t.key, t.head]).sort()) }] };
  }, ended: result => () => ["sent", "completed", "sending", "pending"].includes(result.batch?.state) ? null : result.batch?.result || FAILED },
  pr_batch: { readBack: false, ...onPrs, say(reply, args) {
    const say = BATCH_ON_A_CARD[args.action as BatchKind];
    if (!say) return `pr_batch ${args.action} isn't something a card's option can do.`;
    const runs = (reply.before?.runs ?? []) as { key: string; head: string; reviewers?: string[] }[];
    return runs.length ? say(runs) : NOTHING;
  } },
  // Tidy the list.
  read, sign_off: read,
  snooze: inboxAct((names, args, world) => `Put ${names} off ${untilWords(args.until, resolveUntil(args.until, new Date(world.now), world.timeZone) ?? args.until, world)}`, "putting off",
    (row, args, world) => [row.seq, untilExact(args.until, resolveUntil(args.until, new Date(world.now), world.timeZone) ?? args.until)], row => !!row.snooze),
  snooze_workspace: { readBack: true, shows: (_reply, args, world, since) => key => {
    const w = workspaceOf(world, key);
    if (!w) return "That workspace isn't followed any more.";
    // One put off before the press says nothing about this one.
    return (args.bring_back ? !w.snooze : !!w.snooze && Date.parse(w.snooze.at) >= since) ? null : undefined;
  }, say(reply, args, world) {
    const w = workspaceOf(world, reply.workspaceId);
    if (!w) return "That workspace isn't followed any more.";
    if (args.bring_back) return w.snooze ? single(w.id, `Bring ${name(w.title)} back now`, "back") : NOTHING;
    if (w.snooze && w.snooze.until === reply.snooze?.until) return NOTHING;
    const needs = needsYou(w, world.now);
    return single(w.id, `Put ${name(w.title)} off ${untilWords(args.until, reply.snooze.until, world)}`, [untilExact(args.until, reply.snooze.until), needs.map(needKey).sort()], `${needs.map(i => clipText(i.title, 90)).join("; ")}.`);
  } },
  set_finish_flags: inboxAct((names, args) => `Turn finish flags ${args.value === false ? "off" : "on"} for ${names}`, "changing the finish flags of", (_row, args) => args.value ?? true, (row, args) => row.enable_finish_flags === (args.value ?? true)),
  dismiss_question: { readBack: true, say(_reply, args, world) {
    const w = workspaceOf(world, args.workspaceId), q = w?.questions.find(q => q.id === args.questionId);
    return !w || !q || args.undo ? "This card can only dismiss an open question of a followed workspace." : isDismissed(q) ? NOTHING : q.answer ? "It was answered meanwhile." : q.closed ? "It is closed." : single(`${w.id}:${q.id}`, `Dismiss ${name(w.title, 60)}'s question ${name(q.title)}`, q.question, "Its agent isn't told.");
  } },
  dismiss_item: { readBack: true, say(_reply, args, world) {
    const at = needOf(world, args);
    if (!at && !args.undo && args.key && workspaceOf(world, args.workspaceId)) return workspaceOf(world, args.workspaceId)!.dismissed?.some(d => d.key === args.key) ? NOTHING : "It isn't in Needs you any more.";
    return at && !args.undo ? single(`${at.w.id}:${args.key}`, `Dismiss ${name(at.i.title)} of ${name(at.w.title, 60)}`, needKey(at.i), "Its agent isn't told.") : "This card can only dismiss a workspace's own item in Needs you.";
  } },
  keep_or_drop_task: { readBack: true, shows: (_reply, args, world, since) => () => {
    const o = taskOf(world, args)?.o;
    return !o ? "That task isn't there any more." : o.status === "done" ? "It is done." : o.status === "waived" ? args.answer === "drop" ? null : "It is closed." : args.answer === "keep" && o.kept && Date.parse(o.kept.at) >= since ? null : undefined;
  }, now: args => { const { expectedRevision: _at, ...rest } = args; return rest; }, say(_reply, args, world) {
    const at = taskOf(world, args);
    if (!at || args.ask || args.answer === "undo") return "This card can only keep or drop a workspace's task.";
    if (["done", "waived"].includes(at.o.status)) return "It is closed already.";
    return single(`${at.w.id}:${at.o.id}`, `${args.answer === "keep" ? "Keep" : "Drop"} the task ${name(at.o.title)} of ${name(at.w.title, 60)}`, [args.answer, at.o.title, at.o.ask ?? null, args.note ?? null], args.note ? `With the note: ${args.note}` : "");
  } },
  waive_task: { readBack: true, now: (args, world) => ({ ...args, expectedRevision: taskOf(world, args)?.o.revision ?? args.expectedRevision }), say(_reply, args, world) {
    const at = taskOf(world, args);
    return !at ? "That task isn't there any more." : at.o.status === "waived" ? NOTHING : at.o.status === "done" ? "It is done." : single(`${at.w.id}:${at.o.id}`, `Close the task ${name(at.o.title)} of ${name(at.w.title, 60)} as not needed`, [at.o.title, at.o.ask ?? null, args.reason], `Because: ${args.reason}`);
  } },
  mark_important: { readBack: true, say: reply => reply.important.from === reply.important.to ? NOTHING : single(String(reply.workspaceId), `Mark ${name(reply.title)} as ${reply.important.to ? "important" : "not important"}`, reply.important.to) },
  pin_workspace: { readBack: true, say: reply => reply.pinned.from === reply.pinned.to ? NOTHING : single(String(reply.workspaceId), `${reply.pinned.to ? "Pin" : "Unpin"} ${name(reply.workspace)}`, reply.pinned.to) },
  // Settings.
  // home_view and view_choices are written whole.
  set_display: { readBack: true, touches: key => key.split(".")[0]!, say(reply, args) {
    const bad = refusedField("set_display", args.values ?? {});
    if (bad) return bad;
    const changed = (reply.changes as { key: string; from: unknown; to: unknown }[]).flatMap(c => leaves(c.to, c.from, true, [c.key]));
    return changed.length ? settings(changed) : NOTHING;
  } },
  set_brief_settings: change("set_brief_settings", (to, before) => { const c = leaves(to, before.queue, true); return c.length ? settings(c, " of the brief") : NOTHING; }),
  set_compass: compassCard(change("set_compass", (to, before) => { 
    const { source, remove, ...rest } = to, now = before.settings ?? {}, sources = (now.sources ?? []) as Reply[], c = leaves(rest, { ...now, plan: before.plan, queue: before.brief?.queue }, false);
    const at = source?.id ? sources.find(s => s.id === source.id) : null, gone = remove ? sources.find(s => s.id === remove) : null;
    if (source?.id && !at) return "That source isn't in Compass any more.";
    if (hasSource(source, now)) return `A source just like "${source.label ?? "this one"}" is in Compass already.`;
    if (source) { const { id: _id, label, ...fields } = source, of = at ? `source "${at.label}"` : `new source "${label ?? "Untitled"}"`;
      c.push(...leaves(at ? { ...(label === undefined ? {} : { label }), ...fields } : fields, at ?? undefined, !!at, ["source", String(source.id ?? "new")]).map(l => ({ ...l, what: `${of} ${fieldWords(l.path.slice(2))}` }))); }
    if (gone) c.push({ path: ["remove", String(remove)], to: "removed", from: gone.enabled, known: true, what: `source "${gone.label}"` });
    return c.length ? settings(c, " of Compass") : NOTHING;
  })),
  save_reviewers: change("save_reviewers", (to, before) => {
    const logins = (list: unknown) => ((list ?? []) as { login: string }[]).map(r => r.login), where = to.repo ? ` for ${to.repo}` : "";
    const own = to.repo ? before.config?.repos?.[String(to.repo).toLowerCase()] : before.config?.defaults ?? [], was = own ?? before.config?.defaults ?? [];
    if (own && json(logins(own)) === json(logins(to.reviewers))) return NOTHING;
    return single(`reviewers:${to.repo ?? "default"}`, `Set the ${to.repo ? "" : "default "}reviewers${where} to ${logins(to.reviewers).length ? andList(logins(to.reviewers)) : "nobody"}`, logins(to.reviewers), `Now ${own ? "" : "the default list: "}${andList(logins(was)) || "nobody"}.`);
  }),
  // What the card said goes along (`CardActs.same`), so the save itself refuses when a workflow was edited in between.
  set_pr_workflow: { readBack: true, say(reply, _args, world) {
    const { shown: _shown, ...to } = reply.change ?? {}, bad = refusedField("set_pr_workflow", to);
    if (bad) return bad;
    if (!world.workflows) return SETTING_UNREAD;
    const said = workflowSaid(to as SetPrWorkflowInput, world.workflows);
    return typeof said === "string" ? said : !said ? NOTHING : { label: said.label, detail: said.detail, items: [{ key: "workflow", name: "changing how pull requests ship", exact: json(said.exact) }] };
  } },
  set_feature: change("set_feature", (to, before) => {
    const f = ((before.features ?? []) as Reply[]).find(f => f.id === to.id);
    return f && f.on === to.on ? NOTHING : single(`feature:${to.id}`, `Turn ${f?.label ?? to.id} ${to.on ? "on" : "off"}`, to.on, [`Now ${f?.on === undefined ? "not known" : f.on ? "on" : "off"}.`, to.on ? f?.does : f?.off].filter(Boolean).join(" "));
  }),
};

/** Why each other tool that changes something isn't on a card. */
export const OFF_CARD: Partial<Record<CardTool, string>> = {
  ...Object.fromEntries((["merge", "enable_merge_when_ready", "pr_reply", "pr_review", "decide_issue", "archive_finished", "archive_review_act", "dispatch_undo", "report_issue", "report_send"] as const).map(t => [t, "It merges, posts, closes or archives."])),
  ...Object.fromEntries((["start_workspace", "dispatch", "pr_send_to_agent"] as const).map(t => [t, "It starts work: start_workspace's own dry run goes on a card."])),
  ...Object.fromEntries((["telegram_act", "telegram_send", "slack_act", "slack_send", "request_secrets", "alert_action", "install_recommended", "install_update", "turn_on_paseo_tools", "set_up_send_to_paseo"] as const).map(t => [t, "It has its own place where the developer presses."])),
  ...Object.fromEntries((["overseer_start", "overseer_restart", "overseer_ask", "make_main_agent", "retry_move", "run_recovery", "use_host_settings"] as const).map(t => [t, "It moves or restarts an agent."])),
  ...Object.fromEntries((["reply_item", "brief_action", "ask_context", "question_action", "card_action", "compass_note", "queue_action"] as const).map(t => [t, "Send it to the agent with send_to_agent instead."])),
  ...Object.fromEntries((["set_auto_send", "clear_hold", "retry_batch", "add_repair", "track", "disable_merge_when_ready", "set_priorities", "set_brief_plan", "set_brief_sources", "read_compass", "set_follow_settings", "set_report_destination", "set_project_tracking", "pr_resolve", "pr_viewed", "set_pr_sections", "set_pr_stats", "set_agent_setting", "set_wait_for_jobs", "set_outside_runs", "set_onboarding", "rerank_priorities", "inbox_act", "refresh", "set_workspace_spec", "set_task_trigger", "reopen_task", "set_linked_items", "check_updates", "set_updates", "use_sidebar_view", "set_question_mode", "ai_rename", "regenerate_day", "sweep_queue", "set_dispatch_actions", "set_dispatch_settings", "retry_job"] as const).map(t => [t, "Its card isn't built: ask in plain words, and do it when they say yes."])),
};

// ---------- on the card ----------

/** What an option's consequence can hold (shared/questions.ts), a message's text, and a label. */
const CONSEQUENCE_MAX = 600, LABEL_MAX = 200;
export const MESSAGE_MAX = 4000;
/** A chat line shows this much of a message under its option. */
export const CHAT_MESSAGE_MAX = 700;
/**
 * Why these can't be on one option: two of them change the same setting. Each was planned on what is set before either
 * ran, so the second would undo the first or be refused after it, and what is left in between nobody asked for.
 */
export function clash(acts: readonly { tool?: string; items?: readonly ActItem[] }[]): string | null {
  const seen = new Set<string>();
  for (const { tool, items } of acts) {
    if (!tool || !(tool in SETTING_FIELDS)) continue;
    const touches = ON_A_CARD[tool as CardTool]?.touches ?? (key => key), mine = new Map((items ?? []).flatMap(i => { const what = touches(i.key); return what === null ? [] : [[`${tool} ${what}`, i.name] as const]; }));
    for (const [what, name] of mine) if (seen.has(what)) return `Two things on that option change the same (${name}). Put both into one call, so all of it is saved or nothing. What one call can't hold goes on a card of its own.`;
    for (const what of mine.keys()) seen.add(what);
  }
  return null;
}
/** The option of a card that does these: the worker's words, or why a card can't hold them. */
export function actOption(acts: readonly (Pick<CardAct, "label" | "detail" | "sends"> & { tool?: string; items?: readonly ActItem[] })[]): { label: string; consequence?: string } | string {
  const both = clash(acts);
  if (both) return both;
  if (acts.filter(a => a.sends).length && acts.length > 1) return "A message goes on an option of its own, so the developer reads the whole of it before they press.";
  const label = acts.map((a, i) => i ? a.label[0]!.toLowerCase() + a.label.slice(1) : a.label).join(", and "), consequence = textsOf(acts.map(a => a.detail));
  if ((acts[0]?.sends?.text.length ?? 0) > MESSAGE_MAX) return `The message is too long for a card (${MESSAGE_MAX} characters). Shorten it.`;
  if (label.length > LABEL_MAX || consequence.length > CONSEQUENCE_MAX) return "That is more than its card can say. Put less on it.";
  return { label, ...(consequence ? { consequence } : {}) };
}
const on = (q: Pick<Question, "acts">, letter: string, state: CardAct["state"] = "held") => actsOf(q).filter(a => a.letter === letter && a.state === state);
/** Pressed and not over yet. */
export const isActing = (q: Pick<Question, "acts">) => actsOf(q).some(a => a.state === "due" || a.state === "begun");
/** What stays on an option, named by ids, as `startsOf` does for its starts. */
export const actIds = (q: Pick<Question, "acts">, letter: string): string[] => on(q, letter).map(a => `do:${a.id.slice(0, 8)}`);
/** The message an option sends, for the surfaces that show it whole. */
export const sendsOf = (q: Pick<Question, "acts">, letter: string) => on(q, letter).find(a => a.sends)?.sends ?? null;
/** A message with what it answers over it. */
const said = (a: CardAct) => [a.detail, a.sends?.text].filter(Boolean).join("\n");
/** What a chat line says under such an option. A message it can't hold isn't sent from there (`wholeInChat`). */
export function actUnder(q: Pick<Question, "acts">, letter: string): string | null {
  const acts = on(q, letter), sends = sendsOf(q, letter);
  if (!acts.length) return null;
  if (!sends) return textsOf(acts.map(a => a.detail)) || null;
  const all = said(acts[0]!);
  return all.length <= CHAT_MESSAGE_MAX ? all : `${clipText(all, CHAT_MESSAGE_MAX)}\nThe message is longer than fits here, so this button doesn't send it. Open its card in Paseo.`;
}
/** Whether a chat line's message shows everything a press on that option does. */
export const wholeInChat = (q: Pick<Question, "acts">, letter: string) => { const a = on(q, letter).find(a => a.sends); return !a || said(a).length <= CHAT_MESSAGE_MAX; };
/** The press came from a place that doesn't show the whole message, so nothing was recorded and nothing went. */
export class NotWhole extends Error { constructor(id: string) { super(`Nothing was sent: the message on ${id} is longer than fits there. Open its card in Paseo to read it and press.`); } }

/** The developer's press with nothing added makes the picked option's acts due; any other answer ends them. */
export function pressActs(q: Question, developer: boolean, bare: boolean, /** They saw the whole message the option sends. */ whole: boolean): void {
  if (!q.acts) return;
  q.acts = actsOf(q).map((a): CardAct => a.state !== "held" ? a : a.letter !== q.answer?.choice ? { ...a, state: "spent", outcome: `something else was picked on ${q.id}.` }
    : !developer ? { ...a, state: "spent", outcome: "nothing was done: only the developer's own press does it." }
    : bare ? { ...a, state: "due" } : a.tool === "pr_answers" ? { ...a, state: "spent", outcome: "nothing was sent, because the developer added something. Read it first. Then prepare the answers again with pr_reply, their words taken in: they come on a new card." } : a.sends && !whole ? { ...a, state: "spent", outcome: "nothing was sent: the developer added something, and where they pressed they didn't see the whole message. Read what they added. If the message still stands, put it on a card again." }
    : { ...a, state: "spent", outcome: `nothing was done, because the developer added something. Read it first. If it still stands, do it yourself now with ${a.tool}, their words taken in, and don't ask again. If it says no or asks for something else, don't.` });
  if (isActing(q)) q.answer!.delivery.state = "queued";
}
/** An agent recorded what they said: nothing on the card can run any more. */
export function dropActs(q: Question): void { delete q.acts; }
export const actedLine = (q: Pick<Question, "acts" | "answer">): string => [...new Set(actsOf(q).flatMap(a => a.letter === q.answer?.choice && a.outcome ? [a.outcome] : []))].join(" ");
/** What tells two cards' acts apart. */
export const actSign = (acts: readonly Pick<CardAct, "letter" | "tool" | "args" | "label" | "detail" | "sends" | "items">[]) => json(acts.map(a => [a.letter, a.tool, a.args, a.label, a.detail, a.sends ?? null, a.items]));
/** One plan, one card: two open cards with it could do it twice. */
export function onePlanOneAct(w: Pick<Workspace, "questions">): void {
  const seen = new Map<string, string>();
  for (const q of w.questions) if (!q.closed) for (const a of actsOf(q)) if (a.state !== "spent") {
    const at = seen.get(a.plan);
    if (at) throw new Error(`Plan ${a.plan} is already on ${at}. One plan goes on one card: run the dry run again for another.`);
    seen.set(a.plan, q.id);
  }
}
