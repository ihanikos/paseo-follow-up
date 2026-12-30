import type { AskedStarts, RequestUse } from "./open-requests";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DEVELOPER, type Actor } from "../shared/actor";
import { clipText } from "../shared/clip-text";
import { andList, DISPATCH_PENDING, type DispatchRecord } from "../shared/dispatch";
import type { HandoffOrigin } from "../shared/handoff";
import type { PressCard } from "../shared/overseer";
import { lazySchema } from "../shared/lazy-schema";
import type { OutboxEnd, OutboxItem } from "../shared/assistant-host";
import { errorText, refusalOf } from "../shared/errors";
import { ASSISTANT_KEY, type State, type Workspace } from "../shared/model";
import { CHAT_FAILED, QUESTION_ASK_TITLE_MAX, withoutReason, closeAsk, closedBecause, isDismissed, isOpen, nextQuestionId, questionTitle, reopenAsk, type Question } from "../shared/questions";
import { actedLine, actIds, actOption, actSign, actUnder, dropActs, isActing, NotWhole, onePlanOneAct, pressActs, sendsOf, type CardAct, type FrozenAct } from "./card-acts";
import { CHECK_MS, CheckTookTooLong, checked, type DispatchInput } from "./dispatch";

/**
 * a-press-runs-its-plan (docs/ai-roles.md#one-press-starts-it): a start the Assistant planned, kept on the option of its
 * card that runs it. The developer's own press on that option is the approval: the answer and "this plan is due" are one
 * write of the store, and the worker then starts it, so a second press, another device or a restart finds it due or
 * used, never open. The plan's id is the dispatch's id, and a dispatch id starts once (server/dispatch.ts).
 *
 * The card says what the worker holds, in the worker's words, never the Assistant's label. A plan is never edited: one
 * that would do something else now doesn't run, and the developer gets a new card with a new plan.
 */

const viewSchema = lazySchema(() => z.object({ title: z.string(), project: z.string().nullable(), base: z.string().nullable(), branch: z.string().nullable(), keys: z.array(z.string()),
  /** What was picked and isn't what a start picks by itself: only that is named on the card. */ own: z.array(z.enum(["name", "base", "agent"])).default([]), brief: z.string() }));
export const heldPlanSchema = lazySchema(() => z.object({
  /** The dispatch's id too. */
  id: z.string().min(1),
  letter: z.string(),
  /** The dispatch's input with everything the card names already picked (project, base, branch, agent, an issue's title). */
  input: z.record(z.string(), z.unknown()),
  /** The new agent's first message, sent as it is. */
  instructions: z.string().min(1),
  /** The agent as the card names it. */
  agent: z.string(),
  /** The workspaces that already had one of its issues when the card was made. */
  taken: z.array(z.object({ key: z.string(), workspaceId: z.string(), title: z.string() })),
  view: viewSchema,
  /** A handoff (start_workspace pr=false): where it was asked, so its Done comes back there. Absent: not one. */
  origin: z.unknown().optional(),
  /**
   * held: on the card. due: pressed, the worker starts it. approved: pressed with a note or a picture, so the Assistant
   * starts it by its id with the note taken in. spent: it ran, didn't start, wasn't the developer's press or pick, or its
   * work was started another way.
   */
  state: z.enum(["held", "due", "approved", "spent"]),
  /** Approved with a note and then confirmed: the note is in `instructions`, and the tool's reply told that it starts. */
  noted: z.literal(true).optional(),
  /** What became of it, for the message to the Assistant. */
  outcome: z.string().optional(),
  /** Used up by this start in chat, which can still fail: the plan then comes back (`giveBackIn`). */
  by: z.string().optional(),
  /** How much of its card's background is the Assistant's own; the worker's part comes after it (`relabel`). */
  above: z.number().int().min(0).optional(),
}));
export type HeldPlan = z.infer<typeof heldPlanSchema>;
/** A plan as the dry run froze it, before it is on a card. */
export type FrozenPlan = Omit<HeldPlan, "letter" | "state" | "outcome" | "noted" | "by">;

/** A question's plans; one that can't be read is left out, so it never runs. */
export const plansOf = (q: Pick<Question, "plans">): HeldPlan[] => (q.plans ?? []).flatMap(p => { const r = heldPlanSchema.safeParse(p); return r.success ? [r.data] : []; });
const keep = (q: Question, plans: HeldPlan[]) => { if (plans.length) q.plans = plans; else delete q.plans; };
export const isStarting = (q: Pick<Question, "plans">) => plansOf(q).some(p => p.state === "due");
/** Pressed, and what it does isn't over yet: its answer waits. */
export const isDue = (q: Pick<Question, "plans" | "acts">) => isStarting(q) || isActing(q);
/** The starts and acts still on an option, named by their ids (short): a message or a card keeps it, and a press gives it back (`unseen`). */
export const startsOf = (q: Pick<Question, "plans" | "acts">, letter: string): string => [...plansOf(q).filter(p => p.state === "held" && p.letter === letter).map(p => p.id.slice(0, 8)), ...actIds(q, letter)].join(",");
/** What a surface showed of the option it was pressed on. `label`: a chat message from before it kept `starts`. `whole`: it showed the whole message that the option sends. */
export type Shown = { starts?: string; label?: string; whole?: boolean };
/**
 * a-press-runs-its-plan: whether an option now holds a start that wasn't on the surface it was pressed on. Fewer than
 * shown is fine. One that came back has a new id, so it was never shown, whatever its work.
 */
function unseen(q: Question, letter: string, shown: Shown): boolean {
  const now = startsOf(q, letter);
  if (!now) return false;
  if (shown.starts === undefined) return shown.label === undefined || shown.label !== q.options.find(o => o.letter === letter)?.label;
  const saw = shown.starts.split(",");
  return now.split(",").some(id => !saw.includes(id));
}
/** The card changed under the press, so nothing was recorded and nothing starts: the surface shows it anew. */
export class CardChanged extends Error {
  constructor(readonly question: Question) { super(`${question.id} changed since you saw it, so nothing was done. Look at what it does now, and press again if you still want it.`); }
}
/** Refuses a press on an option that now starts something it didn't show (`developerAnswer`, before anything is written). */
export function onlyWhatItShowed(q: Question, letter: string, shown: Shown | undefined, /** Nothing was added, so the press does it. */ bare: boolean): void {
  if (shown && unseen(q, letter, shown)) throw new CardChanged(structuredClone(q));
  // An app or a line that doesn't say it showed the message whole never sends it. Words with it go to the Assistant.
  if (bare && sendsOf(q, letter) && !shown?.whole) throw new NotWhole(q.id);
}

/** A question without its plans, as it leaves the worker: an option that starts work only names which (`starts`). */
export const withoutPlans = <Q extends Partial<Pick<Question, "plans" | "acts" | "options">>>(q: Q): Q => {
  if (q.plans === undefined && q.acts === undefined) return q;
  const { plans: _held, acts: _acts, together: _together, ...rest } = q as Q & Pick<Question, "together">;
  return { ...rest, ...(q.options ? { options: q.options.map(o => { const starts = startsOf(q, o.letter), sends = sendsOf(q, o.letter); return starts ? { ...o, starts, ...(sends ? { sends } : {}) } : o; }) } : {}) } as Q;
};

/**
 * a-card-is-sent-as-it-can-be-pressed: whatever leaves the worker (an RPC's answer to the app or to an agent, a feed's push), with
 * every question in it as `withoutPlans` makes it. The same object when it holds none, so an ordinary answer is never copied.
 */
export function leaving<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < value.length; i++) { const v = leaving(value[i]); if (v !== value[i]) (out ??= value.slice())[i] = v; }
    return (out ?? value) as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const from = value as Record<string, unknown>;
  if (Array.isArray(from.options) && ("acts" in from || "plans" in from)) return withoutPlans(from as Partial<Question>) as T;
  let out: Record<string, unknown> | null = null;
  for (const key of Object.keys(from)) { const v = leaving(from[key]); if (v !== from[key]) (out ??= { ...from })[key] = v; }
  return (out ?? value) as T;
}

// ---------- the card's words ----------

/** What a question's background can hold (shared/questions.ts). */
const BACKGROUND_MAX = 4000;
/** What a question can hold there, and the least and the most of a reason that is worth its line. */
const QUESTION_MAX = 2000, REASON_MIN = 80, REASON_MAX = 300;
/** What an option's consequence can hold (shared/questions.ts). */
const CONSEQUENCE_MAX = 600;

const nameOf = (p: Pick<HeldPlan, "view">, max = 80) => p.view.keys.length ? p.view.keys.join(", ") : `"${clipText(p.view.title, max)}"`;
const what = (p: Pick<HeldPlan, "view">) => nameOf(p);
const several = (n: number) => n === 1 ? "1 workspace" : `${n} workspaces`;
const quote = (text: string) => text.trim().split(/\r\n?|[\n\u2028\u2029]/).map(l => `> ${l}`.trimEnd()).join("\n");
/** `max`: how much of a name it says; a chat line says each whole. */
function startLabel(plans: readonly Pick<HeldPlan, "view">[], max?: number): string {
  const projects = new Set(plans.map(p => p.view.project));
  const list = plans.map(p => `${nameOf(p, max)}${projects.size > 1 ? ` in ${p.view.project}` : ""}`).join(plans.some(p => p.view.keys.length > 1) ? "; " : ", ");
  return `Start ${several(plans.length)}${projects.size === 1 && plans[0]!.view.project ? ` in ${plans[0]!.view.project}` : ""}: ${list}`;
}
/** The workspaces its issues already have, each said once. `alone`: no other start on the option, so "both" is clear. */
function takenLines(p: Pick<HeldPlan, "view" | "taken">, alone: boolean): string[] {
  return [...new Set(p.taken.map(t => t.workspaceId))].map(id => {
    const keys = p.taken.filter(t => t.workspaceId === id).map(t => t.key), all = alone && keys.length > 1 && keys.length === p.view.keys.length;
    return `${all ? keys.length === 2 ? "Both" : `All ${keys.length}` : andList(keys)} already ${keys.length > 1 ? "have" : "has"} the workspace "${p.taken.find(t => t.workspaceId === id)!.title}".`;
  });
}
function startConsequence(plans: readonly Pick<HeldPlan, "view" | "agent" | "taken" | "input">[], max?: number): string {
  return plans.flatMap(p => {
    const own = (k: HeldPlan["view"]["own"][number]) => p.view.own.includes(k);
    // The usual name, a new branch from the usual base and the usual agent go without saying. Anything else is named.
    const how = [own("name") && `named "${p.view.title}"`, !p.view.base ? p.input.workspace === "local" ? "in the project's own folder" : "on the PR's branch" : own("base") && `on a new branch from ${p.view.base}`, own("agent") && `with ${p.agent}`].filter(Boolean).join(", ");
    return [...(how ? [`${plans.length > 1 ? `${nameOf(p, max)}: ${how}` : how[0]!.toUpperCase() + how.slice(1)}.`] : []), ...takenLines(p, plans.length === 1)];
  }).join(" ");
}
/** Someone's words after a colon: one line goes on it, more lines are quoted one by one, so none reads as the worker's. */
const words = (text: string) => { const q = quote(text); return q.includes("\n") ? `\n${q}` : ` ${text.trim()}`; };
/** What goes to a new agent besides its issues, whole and said whose words they are (a plan's `view.brief`). */
export const cardBrief = (o: { keys: readonly string[]; brief: string; task: string; note?: string | null }) => withNote(
  o.keys.length ? o.brief && `It is also told, in the Assistant's words:${words(o.task)}` : `It is told, in the Assistant's words:${words(o.task)}`, o.note);
/** The developer's own words under it. */
const withNote = (brief: string, note?: string | null) => [brief, note && `${brief ? "And" : "It is also told,"} in the developer's words:${words(note)}`].filter(Boolean).join("\n");
/** A brief as plain text: a chat line shows `quote`'s marks as characters. An empty line ends each quote instead. */
const unquoted = (brief: string) => brief.split("\n").map((l, i, all) => /^>( |$)/.test(l) ? l.slice(2) : l && i && /^>( |$)/.test(all[i - 1]!) ? `\n${l}` : l).join("\n");
/** Away from its option, each text says whose it is: the option, and with several starts on it their issues. */
const startBackground = (plans: readonly Pick<HeldPlan, "view">[], letter: string) => plans.flatMap(p => p.view.brief ? [`With ${[letter, ...(plans.length > 1 ? [what(p)] : [])].join(", ")}: ${p.view.brief}`] : []).join("\n\n");
/**
 * The option that starts these plans. What the new agent is told goes on it while that is one short line, so it is read
 * before the press without opening anything; else it stands in the card's background (`more`).
 */
function startOption(plans: readonly Pick<HeldPlan, "view" | "agent" | "taken" | "input">[], letter: string): { label: string; consequence?: string; more: string } {
  const how = startConsequence(plans), brief = plans[0]!.view.brief, whole = [how, brief].filter(Boolean).join(" ");
  const fits = plans.length === 1 && !brief.includes("\n") && whole.length <= 320, consequence = fits ? whole : how;
  return { label: startLabel(plans), ...(consequence ? { consequence } : {}), more: fits ? "" : startBackground(plans, letter) };
}

/** The most a chat line says of one option's start. Over it, the press there does nothing and says to open the card. */
const CHAT_START_MAX = 830;
/**
 * decisions-a-person-can-read: one option of a card on a chat line. `label` is its line and `under` what a person must
 * know besides: only what isn't the usual (`startConsequence`), and that the new agent is told more. `brief` is all of
 * that, for the button that shows it, as plain text. `whole`: every name stands there; else a press there does nothing.
 */
export function onALine(q: { plans?: unknown[]; acts?: unknown[] }, o: { letter: string; label: string }): { label: string; under: string | null; brief: string | null; whole: boolean } {
  const of = plansOf(q).filter(p => p.state === "held" && p.letter === o.letter);
  if (!of.length) return { label: o.label, under: actUnder(q, o.letter), brief: null, whole: true };
  const told = of.filter(p => p.view.brief), brief = told.length ? unquoted(of.length > 1 ? startBackground(of, o.letter) : of[0]!.view.brief) : null;
  const by = [told.some(p => p.view.brief.includes("in the Assistant's words")) && "instructions from the Assistant", told.some(p => p.view.brief.includes("in the developer's words")) && "what you wrote"].filter(Boolean).join(" and ");
  const more = brief ? told.length === 1 && of.length > 1 ? `${nameOf(told[0]!, Infinity)} also gets ${by}.` : `${of.length > 1 ? "They also get" : "It also gets"} ${by}.` : "";
  const label = startLabel(of, Infinity), under = [startConsequence(of, Infinity), more].filter(Boolean).join(" ");
  return label.length + under.length <= CHAT_START_MAX ? { label, under: under || null, brief, whole: true }
    : { label: `Start ${several(of.length)}`, under: "Not all of it fits here, so this button doesn't start it. Open its card in Paseo.", brief, whole: false };
}
/** What a chat's button says for an option that starts work: short, because the line with the issues is in the message. */
export const startButton = (q: { plans?: unknown[] }, letter: string) => { const n = plansOf(q).filter(p => p.state === "held" && p.letter === letter).length; return n ? `Start ${several(n)}` : null; };

type Option = { label: string; consequence?: string; approves?: string[]; plans?: FrozenPlan[]; acts?: FrozenAct[] };
type Decision = { question: string; options?: Option[]; recommend?: number; background?: string };
/**
 * The Assistant's needs_you decisions with the plans their options approve: such an option's label and consequence
 * become the worker's, and what else goes to the new agent stands whole there or in the card's background.
 */
export function withPlans<D extends Decision>(decisions: readonly D[], context: string | undefined, plan: (id: string) => FrozenPlan | { act: FrozenAct }): D[] {
  const used = new Set<string>();
  return decisions.map(d => {
    if (!d.options?.some(o => o.approves?.length)) return d;
    const told: string[] = [], above = context?.trim().length ?? 0;
    const options = d.options.map(({ approves, ...o }, i): Option => {
      if (!approves?.length) return o;
      const held = approves.map(id => {
        if (used.has(id)) throw new Error(`Plan ${id} is on this card twice. One plan goes on one option: run the dry run again for another.`);
        used.add(id);
        return plan(id);
      });
      const acts = held.flatMap(p => "act" in p ? [p.act] : []), plans = held.flatMap(p => "act" in p ? [] : [p]);
      if (acts.length) {
        if (plans.length) throw new Error("One option either starts workspaces or does something else, not both. Put them on two options.");
        const said = actOption(acts);
        if (typeof said === "string") throw new Error(said);
        return { ...said, acts };
      }
      const keys = plans.flatMap(p => p.view.keys);
      const twice = keys.find((k, i) => keys.indexOf(k) !== i);
      if (twice) throw new Error(`One option would start ${twice} twice. Put it in one plan.`);
      const { label, consequence, more } = startOption(plans, String.fromCharCode(65 + i));
      if (more) told.push(more);
      if (label.length > 200 || (consequence?.length ?? 0) > CONSEQUENCE_MAX) throw new Error("One option starts more than its card can say. Put fewer plans on it.");
      return { label, ...(consequence ? { consequence } : {}), plans: plans.map(p => ({ ...p, above })) };
    });
    const background = [context?.trim(), ...told].filter(Boolean).join("\n\n");
    if (background.length > BACKGROUND_MAX) throw new Error("The card can't show everything the new agents would get. Shorten task, or put fewer plans on the card.");
    return { ...d, options, ...(background ? { background } : {}) };
  });
}
/** What tells two cards' plans apart: everything but their ids and the words around them. */
const sign = (plans: readonly HeldPlan[]) => JSON.stringify(plans.map(plan => { const { id: _id, state: _state, outcome: _outcome, by: _by, above: _above, ...p } = heldPlanSchema.parse(plan); return p; }));
export const otherPlans = (q: Pick<Question, "plans" | "acts">, given: readonly HeldPlan[], acts: readonly CardAct[] = []) => sign(plansOf(q)) !== sign(given) || actSign((q.acts ?? []) as CardAct[]) !== actSign(acts);
/**
 * One plan, one card: refused when an id stands on two cards that are open or answered. One approved with a note is
 * taken over by the card that asks again: used up there, and a new plan here. Not while its note is on its way to the
 * Assistant (`arrived`): it may say go.
 */
export function onePlanOneCard(w: Pick<Workspace, "questions">, arrived: Arrived = new Map()): void {
  onePlanOneAct(w);
  const on = new Map<string, string>();
  for (const q of w.questions) if (!q.closed) for (const p of plansOf(q)) {
    const old = p.state === "held" && w.questions.find(x => x !== q && plansOf(x).some(y => y.id === p.id && y.state === "approved"));
    if (old) {
      if (reading(old, arrived) === "waits") throw new Error(`Nothing asked: the developer answered ${old.id} about this already, with a note that hasn't reached you yet. Read it first; it comes as a message.`);
      keep(old, plansOf(old).map(y => y.id === p.id ? { ...y, state: "spent" as const, outcome: `${what(y)} was asked again on ${q.id}.` } : y));
      keep(q, plansOf(q).map(y => y.id === p.id ? { ...y, id: randomUUID() } : y));
      continue;
    }
    if (on.has(p.id)) throw new Error(`Plan ${p.id} is already on ${on.get(p.id)}. One plan goes on one card: run the dry run again for another.`);
    on.set(p.id, q.id);
  }
}

// ---------- the claim: one piece of work, one start ----------

/** What a start is about, to tell whether two are the same work. */
export type StartOf = { id: string; keys: readonly string[]; projectId: string | null; branch: string | null; title: string };
/** A start the Assistant asks for: with what the gate is asked for (Dispatch's `gate`), every key of either kind or null. */
export type AskedStart = StartOf & { ask: string | readonly string[] | null; /** The Assistant's handoff. */ handoff?: boolean; /** Its task and title, to tell which request it is for. */ work?: string };
/** The id of a start that gets no record here (another host's, or one Paseo makes directly): after a restart nobody knows whether it began. */
export const unrecorded = (planId: string) => `unrecorded:${planId}`;
/** A press a start stands on (a-press-is-remembered): its question, the issue ("" for work without one), and whether it counts for one start only. */
export type UsedPress = { questionId: string; key: string; once: boolean };
/** The refusal of a second start on one press. */
export const usedUp = (questionId: string) => `The developer's answer to ${questionId} counts for one start, and that start was made. Nothing more started. If they want another one, put it on a card again.`;
const startOf = (p: HeldPlan): StartOf => ({ id: p.id, keys: p.view.keys, projectId: (p.input.projectId as string | undefined) ?? null, branch: p.view.branch, title: p.view.title });
const recordOf = (r: DispatchRecord): StartOf => ({ id: r.id, keys: [...r.source.kind === "linear" && r.source.key ? [r.source.key] : [], ...r.also ?? []], projectId: r.projectId, branch: r.branch, title: r.title });
/** With no issue on either, the same project and the same branch or name. A start on another host may not know its project. */
const sameName = (a: StartOf, b: StartOf) => !a.keys.length && !b.keys.length && (a.projectId === b.projectId || !a.projectId || !b.projectId) && ((!!a.branch && a.branch === b.branch) || a.title === b.title);
/** One shared issue is enough to refuse a start. */
const overlaps = (a: StartOf, b: StartOf) => a.id === b.id || a.keys.some(k => b.keys.includes(k)) || sameName(a, b);
/** `a` starts everything `b` offers: only then is `b` used up. */
const covers = (a: StartOf, b: StartOf) => a.id === b.id || (!!b.keys.length && b.keys.every(k => a.keys.includes(k))) || sameName(a, b);
/** The question whose press is starting that work now. */
const dueElsewhere = (w: Workspace, s: StartOf, same: typeof covers) => w.questions.find(q => plansOf(q).some(p => p.state === "due" && p.id !== s.id && same(startOf(p), s)));

/**
 * Every start that a card or the Assistant makes passes here, in the write that makes it certain: a press, a noted plan
 * that is confirmed, and a start in chat. Each plan it covers is used up, whatever became of its card. A card with
 * nothing left to start closes; one that offers more stays, and says what started. `by`: a start in chat, which can
 * still fail and then gives everything back. A press that fails brings a card of its own.
 */
function claimIn(w: Workspace, s: StartOf, how: string, at: string, by?: string): void {
  for (const q of w.questions) {
    const taken = (p: HeldPlan) => (p.state === "held" || p.state === "approved") && covers(s, startOf(p));
    if (!plansOf(q).some(taken)) continue;
    keep(q, plansOf(q).map(p => taken(p) ? { ...p, state: "spent" as const, outcome: `${what(p)} was started ${how}.`, ...(by ? { by } : {}) } : p));
    if (plansOf(q).some(p => p.state === "held") || !closeAsk(q, { at, reason: `Started ${how}.`, by: w.mainAgentId })) relabel(q);
  }
}
/** Its press claimed that work on other cards too (`claimIn`) and it didn't start: they say so, and stay used up. */
function unclaimIn(w: Workspace, from: string, p: HeldPlan, why: string): void {
  const was = `started from ${from}.`;
  for (const q of w.questions) {
    if (q.id === from || !plansOf(q).some(x => x.outcome?.endsWith(` was ${was}`) && covers(startOf(p), startOf(x)))) continue;
    keep(q, plansOf(q).map(x => x.outcome?.endsWith(` was ${was}`) && covers(startOf(p), startOf(x)) ? { ...x, outcome: `${what(x)} was to start from ${from}, and didn't: ${why}` } : x));
    if (q.closed?.reason === `S${was.slice(1)}` && !plansOf(q).some(x => x.outcome?.endsWith(` was ${was}`))) closedBecause(q, `It was to start from ${from}, and didn't: ${why}`);
  }
}
/** The answers a start in chat stands on, used up in the claim's write: of two starts on one press the second is refused. */
function usePresses(w: Workspace, start: StartOf, presses: readonly UsedPress[]): void {
  for (const p of presses) {
    const q = w.questions.find(q => q.id === p.questionId), used = (q?.used ?? []).filter(u => u.by !== start.id || u.key !== p.key);
    if (!q || used.some(u => u.by !== start.id && (p.once || u.key === p.key))) throw new Error(usedUp(p.questionId));
    q.used = [...used, { key: p.key, by: start.id, open: true }];
  }
}
/**
 * That start in chat came to nothing: what it used up is there again under ids nobody used, on its own card, with the
 * reason. On an answered card only the developer's own pick of that very option approves it; any other answer leaves
 * the plan used up.
 */
function giveBackIn(w: Workspace, by: string, why: string | null): { q: Question; plans: HeldPlan[]; opened: boolean; /** The issues whose press counts again. */ keys: string[] }[] {
  return w.questions.flatMap(q => {
    const back = (p: HeldPlan) => p.by === by, press = !!q.used?.some(u => u.by === by);
    let keys: string[] = [];
    if (press) { keys = q.used!.filter(u => u.by === by).map(u => u.key); q.used = q.used!.filter(u => u.by !== by); }
    if (!plansOf(q).some(back)) return press ? [{ q, plans: [], opened: false, keys }] : [];
    const which = plansOf(q).map(back), opened = q.closed?.reason === STARTED_IN_CHAT || q.closed?.reason === CANCELLED;
    keep(q, plansOf(q).map(p => {
      if (!back(p)) return p;
      const { by: _by, outcome: _was, ...rest } = p;
      if (q.answer && (q.answer.by !== "developer" || q.answer.choice !== p.letter)) return { ...rest, outcome: `${what(p)} didn't start in chat${why ? `: ${why}` : "."} The answer to ${q.id} doesn't start it either.` };
      return { ...rest, id: p.id === by ? randomUUID() : p.id, state: q.answer ? "approved" as const : "held" as const };
    }));
    if (opened) reopenAsk(q);
    if (why && !q.answer) sayWhy(q, why); else relabel(q);
    return [{ q, plans: plansOf(q).filter((_p, i) => which[i]), opened, keys }];
  });
}
/**
 * The reason on a card that came back, on a line of its own over the question, which stays whole: a long question
 * shortens the reason, and one that leaves it no room has it over the text above the options instead.
 */
function sayWhy(q: Question, why: string): void {
  const reason = `${CHAT_FAILED}${why.replace(/\s+/g, " ").trim()}`, own = ownWords(q), room = QUESTION_MAX - 1 - (q.question = withoutReason(q.question)).length;
  const over = room >= Math.min(reason.length, REASON_MIN);
  if (over) q.question = `${clipText(reason, room)}\n${q.question}`;
  ownAbove(q, own, over ? null : reason);
  relabel(q);
}
/** Puts the Assistant's own words above the options, under that reason; the worker's part comes after them (`relabel`). */
function ownAbove(q: Question, own: string, reason: string | null): void {
  if (!plansOf(q).some(p => p.above !== undefined)) return;
  const starts = told(q), left = BACKGROUND_MAX - (starts ? starts.length + 2 : 0);
  const line = reason && clipText(reason, Math.min(REASON_MAX, left)), rest = left - (line ? line.length + 2 : 0);
  const above = [line, rest > 0 && clipText(own, rest)].filter(Boolean).join("\n\n");
  q.background = above || null;
  keep(q, plansOf(q).map(p => ({ ...p, above: above.length })));
}
const STARTED_IN_CHAT = "Started in chat.", CANCELLED = "The developer cancelled the start.";
const cancelled = (p: HeldPlan) => `The developer cancelled the start of ${what(p)}.`;
/** That start in chat is over: what it used up is gone for good, and says so when the developer cancelled it. */
function settleIn(w: Workspace, by: string, off: boolean): void {
  for (const q of w.questions) {
    for (const u of q.used ?? []) if (u.by === by) delete u.open;
    if (!plansOf(q).some(p => p.by === by)) continue;
    keep(q, plansOf(q).map(p => { if (p.by !== by) return p; const { by: _by, ...rest } = p; return off ? { ...rest, outcome: cancelled(p) } : rest; }));
    if (off && !q.closed) relabel(q);
    if (q.closed?.reason === STARTED_IN_CHAT && plansOf(q).every(p => p.outcome === cancelled(p))) closedBecause(q, CANCELLED);
  }
}
/** The starts in chat a question still waits to hear of. */
const openStarts = (q: Question) => [...plansOf(q).flatMap(p => p.by ? [p.by] : []), ...(q.used ?? []).flatMap(u => u.open ? [u.by] : [])];
/** What stands above the options for the starts still on them (`withPlans`): what each new agent is told that isn't on its option. */
const told = (q: Question) => q.options.flatMap(o => { const left = plansOf(q).filter(p => p.letter === o.letter && p.state === "held"); return left.length ? [startOption(left, o.letter).more] : []; }).filter(Boolean).join("\n\n");
/** What stands above the options without the worker's part: the Assistant's own words. */
export function ownWords(q: Pick<Question, "plans" | "background">): string { return withoutReason(aboveOf(q)); }
/** The same with the reason over them, on a card that came back. */
function aboveOf(q: Pick<Question, "plans" | "background">): string {
  const above = plansOf(q).find(p => p.above !== undefined)?.above;
  return (q.background ?? "").slice(0, above).trimEnd();
}
/** The Assistant asked again and gave no words of its own (`above` 0): the ones on the card it replaces stay. */
export function keepOwnWords(q: Question, from: Pick<Question, "plans" | "background">): void {
  if (!plansOf(q).length || plansOf(q).some(p => p.above)) return;
  ownAbove(q, ownWords(from), null);
  relabel(q);
}
/**
 * An open card says what it still starts: its options, and the text above them, made anew from the Assistant's words
 * and the plans still on it. That is never longer than the card it was made for. A closed card keeps the text it had.
 */
export function relabel(q: Question): void {
  if (!q.answer && !q.closed && plansOf(q).some(p => p.above !== undefined)) {
    const own = aboveOf(q), all = [own, told(q)].filter(Boolean).join("\n\n");
    q.background = (all.length <= BACKGROUND_MAX ? all : own) || null;
  }
  if (!q.answer) for (const o of q.options) {
    const plans = plansOf(q).filter(p => p.letter === o.letter), left = plans.filter(p => p.state === "held"), gone = plans.filter(p => p.state === "spent");
    if (!plans.length) continue;
    const now = left.length ? startOption(left, o.letter) : { label: `${gone.every(p => p.outcome === cancelled(p)) ? "Cancelled" : "Already started"}: ${gone.map(what).join(", ")}` };
    // What still starts is said whole; what is over takes the room that leaves.
    const starts = ("consequence" in now && now.consequence) || "", over = gone.flatMap(p => p.outcome ?? []).join(" "), room = CONSEQUENCE_MAX - (starts ? starts.length + 1 : 0);
    const said = [room > 40 && clipText(over, room), starts].filter(Boolean).join(" ");
    o.label = now.label;
    if (said) o.consequence = said; else delete o.consequence;
  }
}

// ---------- the press ----------

/**
 * An answer was recorded (server/questions.ts developerAnswer, the one place). The developer's press with nothing added
 * makes the picked option's plans due, and claims their work in the same write; with a note or a picture it approves
 * them by id and runs nothing; another agent's answer runs nothing, ever. The other options' plans are used up.
 */
export function pressPlans(w: Workspace, q: Question, actor: Actor, bare: boolean, whole: boolean): void {
  passOver(q);
  const next = (p: HeldPlan): HeldPlan => {
    if (p.state !== "held") return p;
    if (actor.kind !== "developer") return { ...p, state: "spent", outcome: "nothing started: only the developer's own press starts a plan." };
    if (!bare) return { ...p, state: "approved" };
    const going = dueElsewhere(w, startOf(p), covers);
    return going ? { ...p, state: "spent", outcome: `${what(p)} is starting already, from ${going.id}.` } : { ...p, state: "due" };
  };
  keep(q, plansOf(q).map(next));
  for (const p of plansOf(q)) if (p.state === "due") claimIn(w, startOf(p), `from ${q.id}`, q.answer!.at);
  if (isStarting(q)) q.answer!.delivery.state = "queued";
  pressActs(q, actor.kind === "developer", bare, whole);
}
/** Something else was picked: a plan of another option can't start any more, by its id either. */
function passOver(q: Question): void {
  keep(q, plansOf(q).map(p => p.state === "held" && p.letter !== q.answer?.choice ? { ...p, state: "spent" as const, outcome: `something else was picked on ${q.id}.` } : p));
}
/** An agent recorded what the developer said they picked (record_answer): the picked option's plans go. */
export function recordedPlans(q: Question): void { dropActs(q); passOver(q); keep(q, plansOf(q).filter(p => p.letter !== q.answer?.choice)); }

/** The line the Assistant reads after the answer, or null for an answer that had no plan. */
export function pressedLine(q: Pick<Question, "plans" | "acts" | "answer" | "together">): string | null {
  const plans = plansOf(q).filter(p => p.letter === q.answer?.choice);
  const approved = plans.filter(p => p.state === "approved");
  const ended = [...new Set(plans.flatMap(p => p.outcome ? [p.outcome] : []))].join(" ");
  if (approved.length) return `${ended ? `${ended} ${approved.length > 1 ? "The others" : "The other"}: ` : ""}nothing started yet, because the developer added something. Read it first. If it still stands, it approves exactly ${approved.map(p => `plan ${p.id} (${what(p)})`).join(" and ")}: call start_workspace with confirm=true and that planId, and their note goes along. Don't ask again. If it says no, or asks for something else, don't start it.`;
  return ended || actedLine(q) || q.together?.said || null;
}

// ---------- the run ----------

type Preview = { blockers: string[]; agent?: string; taken?: { key: string; workspaceId: string; title: string }[] };
type Started = { dispatchId: string; record: DispatchRecord };
type Delivery = NonNullable<Question["answer"]>["delivery"];
export type HeldPlansDeps = {
  store: { snapshot(): Promise<Pick<State, "assistant">>; mutateWorkspace<T>(id: string, work: (w: Workspace) => T): Promise<T> };
  dispatch: { preview(input: DispatchInput, actor: Actor): Promise<Preview>; dispatch(input: DispatchInput, actor: Actor, checkMs?: number): Promise<Started>; record(id: string): Promise<DispatchRecord | null>; records(): Promise<DispatchRecord[]>; reachable(): Promise<boolean> };
  /** Puts the recorded answer on the message queue (Engine.sendAnswer). */
  send(questionId: string): Promise<void>;
  /** The worker asked something itself: a start that didn't happen. `again`: cards that came back. */
  asked(questions: readonly Question[], again?: boolean): void;
  /** A message to the Assistant: a start in chat it was told of came to nothing. */
  tell(text: string): void;
  /** What became of a message Paseo held until the Assistant's turn ended (`arrival`). */
  arrived(delivery: Delivery): Promise<Reading>;
  /** Whether the answer to that question would still approve this start (`key` null: work without an issue), so a notice never promises more (a-press-is-remembered). */
  counts(questionId: string, key: string | null): Promise<boolean>;
  /** Why an approval with a note doesn't stand any more, read anew, or null while it does. */
  ended(questionId: string, keys: readonly string[]): Promise<{ why: string; /** Nobody can tell. */ lost: boolean } | null>;
  handoffs?: { started(input: { dispatchId: string; title: string; origin: HandoffOrigin }): Promise<void> };
  /** The starts that still wait for another host (server/fleet.ts outbox). */
  elsewhere?(): Promise<readonly OutboxItem[]>;
  /** Which of the developer's requests in chat a start used up (a-request-counts-until-it-is-done). Absent (tests): only their newest message counts. */
  requests?: AskedStarts;
  now?(): number;
  log?(line: string): void;
  retryMs?: number;
  checkMs?: number;
};

const PASEO_AWAY = "Paseo can't be reached, so nothing started yet. It starts when Paseo is back.";
const NOT_READY = "Follow-up can't read its starts yet, so nothing started yet. It tries again by itself.";
const line = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 300);
const sentence = (text: string) => /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;

export class HeldPlans {
  private opened = false;
  private stopped = false;
  private running = new Map<string, Promise<void>>();
  /** Questions a press made due: the dispatcher's changes are only looked at while there are some. */
  private waiting = new Set<string>();
  private again = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Starts in chat that can still fail: what each one is about, or null when it is from before a restart. */
  private inChat = new Map<string, StartOf & { /** It waits for that host. */ host?: string } | null>();
  private ending = new Set<Promise<void>>();
  /** Plans whose confirm hasn't replied that they wait: its reply says that they started. */
  private confirming = new Set<string>();
  private turn: Promise<unknown> = Promise.resolve();
  constructor(private d: HeldPlansDeps) {}
  /** Read by the gate, off the same moment as the chat. */
  get asked(): AskedStarts | undefined { return this.d.requests; }
  private now() { return this.d.now?.() ?? Date.now(); }
  private get checkMs() { return this.d.checkMs ?? CHECK_MS; }
  private async question(id: string): Promise<Question | undefined> { return (await this.d.store.snapshot()).assistant?.questions.find(q => q.id === id); }

  /**
   * After the dispatcher settled what a restart cut off (`ready`): what was due runs, and what finished is told. When
   * it can't, every due card says so and it is tried again: a press never waits without a word.
   */
  async open(ready: () => Promise<void> = async () => undefined): Promise<void> {
    try {
      await ready();
      await this.d.requests?.begin();
      this.opened = true;
      for (const i of await this.d.elsewhere?.() ?? []) if (i.start) this.inChat.set(i.start.id, { ...i.start, branch: null, host: i.hostLabel });
      const questions = (await this.d.store.snapshot()).assistant?.questions ?? [];
      for (const by of [...questions.flatMap(openStarts), ...await this.d.requests?.open() ?? []]) if (!this.inChat.has(by)) this.inChat.set(by, null);
      await Promise.all([...questions.filter(isStarting).map(q => this.run(q.id)), ...[...this.inChat.keys()].map(id => this.settleChat(id))]);
    } catch (error) {
      this.d.log?.(`pressed plans can't start: ${line(error)}`);
      this.opened = false;
      this.after("open", () => this.open(ready));
      for (const q of (await this.d.store.snapshot().catch(() => null))?.assistant?.questions ?? []) if (isStarting(q)) await this.say(q.id, NOT_READY).catch(() => undefined);
    }
  }
  stop() { this.stopped = true; for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }
  /** A dispatch moved: a due question may be finished, or a start in chat ended. */
  changed(): void {
    for (const id of this.waiting) void this.run(id);
    for (const id of this.inChat.keys()) {
      const end = this.settleChat(id).finally(() => this.ending.delete(end));
      this.ending.add(end);
    }
  }
  /** `ended`, or once more on the timer: what a start in chat used up never waits for a restart. */
  private async settleChat(id: string): Promise<void> {
    await this.ended(id).catch(error => { this.d.log?.(`a start in chat (${id}): ${line(error)}`); this.after(id, () => this.settleChat(id)); });
  }
  private async used(by: string): Promise<boolean> { return !!(await this.d.store.snapshot()).assistant?.questions.some(q => openStarts(q).includes(by)); }
  /** Once a start in chat ended: what it used up is gone for good, or it comes back with the reason. */
  private async ended(id: string): Promise<void> {
    const r = await this.d.dispatch.record(id);
    if (r ? DISPATCH_PENDING.includes(r.state) : this.inChat.get(id)) return;
    if (!r && id.startsWith(unrecorded(""))) return this.unknown(id);
    if (!r || r.state === "failed") return this.giveBack(id, r ? failure(r) : "Follow-up restarted before it began.");
    await this.over(id, r.state === "cancelled");
  }
  /** A start in chat happened, so what it used up is gone for good. Written later when it can't be now. */
  async begun(id: string): Promise<void> {
    await this.over(id, false).catch(error => { this.d.log?.(`a start in chat (${id}): ${line(error)}`); this.after(id, () => this.begun(id)); });
  }
  /** Queued for another host: on its way until `landed`, also after a restart (`open`). */
  waits(id: string, host: string): void { const s = this.inChat.get(id); if (s) s.host = host; }
  /**
   * That host's Dispatch took it, refused it, or it waited too long there. Only a refusal that says so, or the long wait,
   * means that nothing started, and gives back what it used up. After anything else nobody knows, and it stays used.
   */
  async landed(item: OutboxItem, end: OutboxEnd): Promise<void> {
    const s = item.start;
    if (!s) return;
    if (end.ok) return this.begun(s.id);
    const why = end.error === null ? item.tried ? null : `it waited a day for ${item.hostLabel} and never got there.` : refusalOf(end.error) && `${item.hostLabel} refused it: ${sentence(refusalOf(end.error)!)}`;
    const named = s.keys.join(", ") || `"${clipText(s.title, 80)}"`;
    try {
      if (why) return await this.giveBack(s.id, why, named);
      await this.over(s.id, false);
      this.d.tell(`Follow-up notice: nobody knows whether ${named} started on ${item.hostLabel}: ${end.error === null ? "it was handed over there and no answer came back." : sentence(line(errorText(end.error)))} Look for it on ${item.hostLabel} before anything else. If it isn't there, ask the developer again on a card.`);
    } catch (error) { this.d.log?.(`a start on ${item.hostLabel} (${s.id}): ${line(error)}`); this.after(s.id, () => this.landed(item, end)); }
  }
  private async over(id: string, off: boolean): Promise<void> {
    if (await this.used(id)) await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => settleIn(w, id, off));
    await this.d.requests?.settled(id);
    this.inChat.delete(id);
  }
  /** A restart cut off a start that has no record: it may be running, so what it used up stays used, and that is said. */
  private async unknown(id: string): Promise<void> {
    const on = ((await this.d.store.snapshot()).assistant?.questions ?? []).filter(q => openStarts(q).includes(id)).map(q => q.id), words = !on.length && !!(await this.d.requests?.open())?.includes(id);
    await this.over(id, false);
    if (words) this.d.tell("Follow-up notice: a start the developer asked for in chat was cut off when Follow-up restarted, and it can't tell whether it started. Look for it before anything else. If it isn't there, ask the developer again on a card.");
    if (on.length) this.d.tell(`Follow-up notice: a start of what ${on.join(" and ")} asked about was cut off when Follow-up restarted, and it can't tell whether it started. Look for it before anything else. If it isn't there, ask the developer again on a card.`);
  }
  /** `why` null: it was refused before it began, and the tool's reply says so. */
  private async giveBack(id: string, why: string | null, /** What to say it was when nothing comes back: it stood on their own words. */ named?: string): Promise<void> {
    await this.d.requests?.giveBack(id);
    const back = await this.used(id) ? await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => giveBackIn(w, id, why)) : [];
    this.inChat.delete(id);
    // Its old message on a line closed with it, so it goes out again, whether or not the start had begun.
    const opened = back.filter(b => b.opened).map(b => b.q);
    if (opened.length) this.d.asked(opened, true);
    if (why && named && !back.length) this.d.tell(`Follow-up notice: ${named} didn't start: ${why} If the developer still wants it, run start_workspace's dry run again.`);
    if (!why || !back.length) return;
    const counts = new Map(await Promise.all(back.filter(b => !b.plans.length).map(async ({ q, keys }) =>
      [q.id, (await Promise.all(keys.map(k => this.d.counts(q.id, k || null).catch(() => false)))).every(Boolean)] as const)));
    const about = [...new Set(back.flatMap(({ q, plans }) => plans.length ? plans.map(what) : [`what the developer picked on ${q.id}`]))].join(", ");
    this.d.tell(`Follow-up notice: ${about} didn't start: ${why} ${back.map(({ q, plans, opened }) => {
      if (!plans.length) return counts.get(q.id) ? `Their answer to ${q.id} still counts for it.` : `Their answer to ${q.id} doesn't count any more: if they still want it, put it on a card.`;
      const approved = plans.filter(p => p.state === "approved").map(p => p.id);
      return approved.length ? `The developer's approval on ${q.id} still stands: to try again, call start_workspace with confirm=true and planId=${approved.join(" or ")}.`
        : q.answer ? `${q.id} doesn't offer it any more: its answer was something else.`
        : q.closed ? `${q.id} is closed: ${sentence(q.closed.reason)} It can't start from it.`
        : `${q.id} is ${opened ? "open again" : "still open and offers it again"}, with the reason, so don't ask again.`;
    }).join(" ")}`);
  }
  /** A start that was refused after its claim. When this can't be written either, it is tried again on the timer. */
  private async unclaim(id: string): Promise<void> {
    await this.giveBack(id, null).catch(error => { this.d.log?.(`a refused start (${id}): ${line(error)}`); this.after(id, () => this.unclaim(id)); });
  }
  /** Why this work can't start now: another start of it is on its way, or null. */
  private busy(s: StartOf, records: readonly DispatchRecord[]): string | null {
    const going = [...[...this.inChat.values()].filter(x => !!x), ...records.filter(r => DISPATCH_PENDING.includes(r.state)).map(recordOf)].find(x => x.id !== s.id && overlaps(x, s));
    return going ? `${s.keys.filter(k => going.keys.includes(k)).join(", ") || `"${clipText(s.title, 80)}"`} ${"host" in going && going.host ? `waits for ${going.host} already: it starts there the next time the app is open with both hosts online.` : "is starting already."}` : null;
  }
  /** Tests: every run in flight. */
  async settle(): Promise<void> { while (this.running.size || this.ending.size) await Promise.all([...this.running.values(), ...this.ending]); }

  /** Starts a question's due plans and, once each has started or failed, sends the answer. One run a question at a time. */
  run(id: string): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!this.opened) return this.say(id, NOT_READY).catch(() => undefined);
    this.waiting.add(id);
    const going = this.running.get(id);
    if (going) { this.again.add(id); return going; }
    const run = (async () => {
      do { this.again.delete(id); await this.step(id); } while (this.again.has(id) && !this.stopped);
    })().catch(async error => {
      this.d.log?.(`a pressed plan (${id}): ${line(error)}`);
      this.later(id);
      await this.say(id, `Nothing is known to have started yet: ${sentence(line(error))} It tries again by itself.`).catch(() => undefined);
    }).finally(() => this.running.delete(id));
    this.running.set(id, run);
    return run;
  }
  private later(id: string) { this.after(id, () => this.run(id)); }
  private after(id: string, work: () => Promise<void>) {
    if (this.stopped) return;
    clearTimeout(this.timers.get(id));
    const t = setTimeout(() => { this.timers.delete(id); void work(); }, this.d.retryMs ?? 30_000);
    t.unref?.();
    this.timers.set(id, t);
  }

  private async step(id: string): Promise<void> {
    const q = await this.question(id);
    const due = q ? plansOf(q).filter(p => p.state === "due") : [];
    if (!due.length) { this.waiting.delete(id); return; }
    const missing: HeldPlan[] = [];
    for (const p of due) if (!await this.d.dispatch.record(p.id)) missing.push(p);
    const why = new Map<string, string>();
    if (missing.length) {
      // Paseo away says nothing about the plan: it stays due, the card says so, and it is tried again.
      if (!await this.d.dispatch.reachable()) { await this.say(id, PASEO_AWAY); this.later(id); return; }
      // One question at a time from the check to the record, so two presses that share an issue see each other.
      const start = async () => {
        for (const p of missing) { const changed = await this.differs(p); if (changed) why.set(p.id, changed); }
        // One press, one act: a changed plan holds the ones beside it, unless a restart cut the press off half way.
        if (why.size && missing.length === due.length) for (const p of missing) if (!why.has(p.id)) why.set(p.id, "It waited for the others on that option.");
        for (const p of missing) if (!why.has(p.id)) {
          if (p.origin !== undefined) await this.d.handoffs?.started({ dispatchId: p.id, title: p.view.title, origin: p.origin as HandoffOrigin }).catch(() => undefined);
          try { await this.d.dispatch.dispatch(inputOf(p), DEVELOPER, this.checkMs); }
          // Too slow a check says nothing about the plan: it stays due under its id, and its record is read before the next try.
          catch (error) { if (error instanceof CheckTookTooLong) throw error; if (!await this.d.dispatch.record(p.id)) why.set(p.id, line(error)); }
        }
      };
      await (this.turn = this.turn.catch(() => undefined).then(start));
    }
    const ended: { p: HeldPlan; started: boolean; why: string | null }[] = [];
    for (const p of due) {
      const r = why.has(p.id) ? null : await this.d.dispatch.record(p.id);
      if (r && DISPATCH_PENDING.includes(r.state)) { if (r.state === "queued" && r.error) await this.say(id, PASEO_AWAY); return; }
      // Started is what its record says, never that there is one: a start a restart cut off is failed there.
      ended.push({ p, started: r?.state === "created" || r?.state === "undone", why: r?.state === "created" ? null : r?.state === "undone" ? "The developer undid it." : r?.state === "cancelled" ? "The developer cancelled it."
        : r ? failure(r) : sentence(why.get(p.id) ?? "Its record is gone") });
    }
    await this.finish(id, ended, async p => this.gone.delete(p.id) || (await this.d.dispatch.record(p.id))?.state === "cancelled");
  }

  /** Plans that the developer took back as they started: no new card asks for them. */
  private gone = new Set<string>();
  /** Dispatch's claim for a plan of a card: one approved with a note goes only while they haven't taken it back, up to the moment it is recorded. */
  async stands(planId: string): Promise<null> {
    const at = holding((await this.d.store.snapshot()).assistant?.questions ?? [], planId);
    const ended = at?.p.noted && at.p.state === "due" ? await this.d.ended(at.q.id, at.p.view.keys) : null;
    // Only a no keeps the retry card away.
    if (ended) { if (!ended.lost) this.gone.add(planId); throw new Error(ended.why); }
    return null;
  }
  /** Why a plan would now do something else than its card says, or null. New commits on its base are no difference. */
  private async differs(p: HeldPlan): Promise<string | null> {
    let now: Preview;
    const busy = this.busy(startOf(p), await this.d.dispatch.records());
    if (busy) return busy;
    try { now = await checked(this.d.dispatch.preview(inputOf(p), DEVELOPER), this.checkMs); } catch (error) { if (error instanceof CheckTookTooLong) throw error; return line(error); }
    if (now.blockers.length) return now.blockers.join(" ");
    if ((now.agent ?? "") !== p.agent) return `It would start with ${now.agent || "another agent"} now, not ${p.agent || "the agent on the card"}.`;
    const held = newlyTaken(p, now);
    return held.length ? held.map(t => `${t.key} has the workspace "${t.title}" now.`).join(" ") : null;
  }

  private async say(id: string, reason: string) {
    if ((await this.question(id))?.answer?.delivery.reason === reason) return;
    await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => { const a = w.questions.find(q => q.id === id)?.answer; if (a) { a.delivery.state = "queued"; a.delivery.reason = reason; } });
  }

  /** The press is over: what became of each plan, and a card for what didn't start, in one write; then the answer goes. */
  private async finish(id: string, ended: { p: HeldPlan; started: boolean; why: string | null }[], cancelled: (p: HeldPlan) => Promise<boolean>): Promise<void> {
    const failed: typeof ended = [];
    for (const e of ended) if (!e.started && !await cancelled(e.p)) failed.push(e);
    const again = failed.length ? await this.fresh(failed.map(e => e.p)) : null;
    const made = await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => {
      const q = w.questions.find(q => q.id === id);
      if (!q?.answer || !isStarting(q)) return null;
      const at = new Date(this.now()).toISOString();
      const next = failed.length ? retryCard(w, q, failed, again, at) : null;
      if (next) w.questions.push(next);
      for (const e of ended) if (!e.started) unclaimIn(w, id, e.p, `${e.why}${next ? ` The developer has a new card about it, ${next.id}.` : ""}`);
      keep(q, plansOf(q).map(p => {
        const e = ended.find(e => e.p.id === p.id);
        if (!e) return p;
        const said = e.started ? `started ${what(p)}${p.view.project ? ` in ${p.view.project}` : ""}. ${e.why ?? "Don't start it again."}` : `${what(p)} didn't start: ${e.why}${next ? ` The developer has a new card about it, ${next.id}.` : ""}`;
        return { ...p, state: "spent" as const, outcome: said };
      }));
      // One with a note was answered already, and its confirm's reply says that it started: anything else is a message.
      const noted = ended.some(e => e.p.noted), told = noted && ended.every(e => e.started && !e.why && this.confirming.has(e.p.id));
      q.answer.delivery = { ...q.answer.delivery, state: told ? "sent" : "queued", ...(noted && !told ? { messageId: randomUUID() } : {}), reason: null };
      return { next, told };
    });
    this.waiting.delete(id);
    for (const e of ended) this.confirming.delete(e.p.id);
    if (made && !made.told) await this.d.send(id);
    if (made?.next) this.d.asked([made.next]);
  }
  /** The same starts as new plans, as they would run now; null when one of them can't, or a card can't say them whole. */
  private async fresh(plans: HeldPlan[]): Promise<HeldPlan[] | null> {
    const out: HeldPlan[] = [];
    for (const p of plans) {
      const now = await this.d.dispatch.preview(inputOf(p), DEVELOPER).catch(() => null);
      if (!now || now.blockers.length) return null;
      const { outcome: _was, noted: _noted, ...rest } = p;
      out.push({ ...rest, id: randomUUID(), letter: "A", state: "held", agent: now.agent ?? "", taken: now.taken ?? [] });
    }
    const { label, consequence, more } = startOption(out, "A");
    // Never a start whose card can't say all of it.
    return label.length <= 200 && (consequence?.length ?? 0) <= CONSEQUENCE_MAX && more.length <= BACKGROUND_MAX ? out : null;
  }

  /**
   * start_workspace's confirm for a plan that is on a card, or null when it is on none. Approved with a note: it becomes
   * due with the note in its first message, and runs and ends as a bare press does. On an open card: the gate decides as
   * for any start (`as` is the Assistant). Pressed, used, or its card closed: refused. `waits`: approved, not started yet.
   */
  async confirm(planId: string, as: Actor): Promise<Started | { waits: string } | null> {
    const at = holding((await this.d.store.snapshot()).assistant?.questions ?? [], planId);
    if (!at) return null;
    const { q, p } = at;
    if (p.state === "held") {
      const differs = q.closed ? null : await this.differs(p);
      if (differs) throw new Error(`Nothing started, because this plan would do something else now. ${differs} Run the dry run again and put the new plan on a card.`);
      usable(at);
      const out = await this.d.dispatch.dispatch(inputOf(p), as);
      if (p.origin !== undefined) await this.d.handoffs?.started({ dispatchId: p.id, title: p.view.title, origin: p.origin as HandoffOrigin }).catch(() => undefined);
      return out;
    }
    const arrived = await this.arrivals();
    await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => {
      const { q: now, p: at } = usable(holding(w.questions, planId)!);
      if (at.state !== "approved") throw new Error(`${now.id} changed meanwhile. Run the dry run again.`);
      // Read first: the note can say no.
      const has = noteRead(now, arrived);
      if (has === "never") throw new Error(`Nothing started: the developer added something to their answer on ${now.id}, and it never reached you, so nobody read it. Run the dry run again and ask them again on a card.`);
      if (has === "waits") throw new Error(`Nothing started: the developer added something to their answer on ${now.id}, and it hasn't reached you yet. Read it first; it comes as a message.`);
      const start = startOf(at), going = dueElsewhere(w, start, overlaps);
      if (going) throw new Error(pressed(going));
      const note = now.answer?.words?.trim();
      const said = note ? { instructions: `${at.instructions}\n\nThe developer added:\n${quote(note)}`, view: { ...at.view, brief: withNote(at.view.brief, note) } } : {};
      keep(now, plansOf(now).map(x => x.id === planId ? { ...x, ...said, state: "due" as const, noted: true as const } : x));
      claimIn(w, start, `from ${now.id}`, new Date(this.now()).toISOString());
    });
    this.confirming.add(planId);
    await this.run(q.id);
    const record = await this.d.dispatch.record(planId);
    // From here on nobody replies that it started, so its end is a message.
    if (!record) this.confirming.delete(planId);
    const after = await this.question(q.id), ended = after && plansOf(after).find(x => x.id === planId);
    if (ended?.state === "spent" && record?.state !== "created") throw new Error(`Nothing runs: ${ended.outcome}`);
    return record ? { dispatchId: planId, record } : { waits: after?.answer?.delivery.reason ?? PASEO_AWAY };
  }

  /** a-press-is-remembered: the Assistant's cards, for reading the developer's answers in the chat. */
  async presses(): Promise<PressCard[]> {
    const time = (at: string | undefined) => Date.parse(at ?? "") || 0;
    return ((await this.d.store.snapshot()).assistant?.questions ?? []).map(q => {
      const a = q.answer?.by === "developer" ? q.answer : null;
      return { id: q.id, title: q.title, asks: `${q.title}\n${q.question}`, options: q.options, plans: plansOf(q).map(p => ({ letter: p.letter, keys: p.view.keys })),
        answer: a && { choice: a.choice, words: a.words ?? null, at: time(a.at) }, dismissedAt: isDismissed(q) ? time(q.closed!.at) : null, used: a && !q.plans && q.used ? q.used.map(u => u.key) : null };
    });
  }
  /** The question a note approved this plan on, with its issues; null for any other plan, and while the note is on its way (`confirm` says so). */
  async approvedOn(planId: string): Promise<{ questionId: string; keys: string[] } | null> {
    const at = holding((await this.d.store.snapshot()).assistant?.questions ?? [], planId);
    return at?.p.state === "approved" && noteRead(at.q, await this.arrivals()) === "read" ? { questionId: at.q.id, keys: at.p.view.keys } : null;
  }

  /**
   * For a dry run: the card that holds exactly this start, open or approved with a note, so its plan is given back and
   * never a second one. `near` is what the reply adds about other cards: the note on an approval for this work, which a
   * plan of its own leaves out, and, since work with no issue can be worded anew, the cards without one in its project.
   */
  async onCard(plan: FrozenPlan): Promise<{ same: { questionId: string; id: string; approved: boolean } | null; near: string }> {
    const near: string[] = [], notes: string[] = [];
    let same: { questionId: string; id: string; approved: boolean } | null = null;
    for (const q of (await this.d.store.snapshot()).assistant?.questions ?? []) if (!q.closed) for (const p of plansOf(q)) if (p.state === "held" || p.state === "approved") {
      if (!same && sign([p]) === sign([{ ...plan, letter: p.letter, state: "held" }])) same = { questionId: q.id, id: p.id, approved: p.state === "approved" };
      else if (!plan.view.keys.length && !p.view.keys.length && p.input.projectId === plan.input.projectId) near.push(`${q.id} (${what(p)}, plan ${p.id})`);
      if (p.state === "approved" && overlaps(startOf(p), startOf({ ...plan, letter: p.letter, state: "held" }))) notes.push(q.id);
    }
    const noted = notes.length ? ` The developer added a note on ${[...new Set(notes)].join(" and ")} about this work, and this plan leaves it out: if it still applies, put it in task and run the dry run again.` : "";
    return { same, near: noted + (!same && near.length ? ` ${near.join(" and ")} ${near.length > 1 ? "are" : "is"} on a card for this project already. If it's the same work, use that plan and drop this one.` : "") };
  }

  /** What became of the answers Paseo held for the end of the Assistant's turn. */
  async arrivals(): Promise<Arrived> {
    const held = ((await this.d.store.snapshot()).assistant?.questions ?? []).flatMap(q => q.plans && q.answer && heldByPaseo(q.answer.delivery) ? [q.answer.delivery] : []);
    return new Map(await Promise.all(held.map(async d => [d.messageId ?? "", await this.d.arrived(d).catch((): Reading => "waits")] as const)));
  }

  /**
   * a-press-runs-its-plan: every start the Assistant makes passes here before it is recorded (Dispatch's `claim`). It is
   * refused while the same work is on its way, when its own card has gone, or when a press it stands on (`presses`) was
   * used. Returns how to give everything back when the start is refused after all.
   */
  async claim(start: StartOf, presses: readonly UsedPress[] = [], /** Their words it stands on. */ requests: readonly RequestUse[] = []): Promise<(() => Promise<void>) | null> {
    const now = (await this.d.store.snapshot()).assistant, records = await this.d.dispatch.records(), busy = this.busy(start, records);
    if (busy) throw new Error(`Nothing started: ${busy}`);
    // Before this one is in the press's way: a press that tries again meanwhile would find it here and give up, and neither would start.
    const first = now && dueElsewhere(now, start, overlaps);
    if (first) throw new Error(pressed(first));
    // The same plan again at the same moment: the first one's entry is its own to remove.
    if (this.inChat.has(start.id)) throw new Error("Nothing started: this plan is starting already.");
    // In the same step as the check, so two at the same moment see each other.
    this.inChat.set(start.id, start);
    let took = false;
    try {
      const arrived = await this.arrivals();
      if (requests.length) { await this.d.requests?.use(start.id, requests); took = true; }
      if (presses.length || (await this.d.store.snapshot()).assistant?.questions.some(q => q.plans)) await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => {
        const unread = w.questions.find(q => reading(q, arrived) === "waits" && plansOf(q).some(p => p.id !== start.id && overlaps(startOf(p), start))), own = holding(w.questions, start.id);
        // A noted plan that is starting: its answer was read long ago.
        const going = dueElsewhere(w, start, overlaps);
        if (going) throw new Error(pressed(going));
        if (unread) throw new Error(`Nothing started: the developer answered ${unread.id}, about the same work, and that hasn't reached you yet: ${pressedLine(unread) ?? "read it first."} It comes as a message.`);
        if (own) usable(own);
        usePresses(w, start, presses);
        claimIn(w, start, "in chat", new Date(this.now()).toISOString(), start.id);
      });
    } catch (error) {
      if (took) await this.unclaim(start.id);
      this.inChat.delete(start.id);
      throw error;
    }
    return () => this.unclaim(start.id);
  }
}

/** Whether the Assistant has an answer: read, on its way (`waits`), or never to come (failed, lost, or not sent by Follow-up). */
export type Reading = "read" | "waits" | "never";
/** By message id: what became of the answers Paseo held. */
export type Arrived = ReadonlyMap<string, Reading>;
function reading(q: Question, arrived: Arrived): Reading {
  const d = q.answer?.delivery;
  if (!d) return "never";
  if (d.state === "sent") return heldByPaseo(d) ? arrived.get(d.messageId ?? "") ?? "waits" : "read";
  return ["queued", "sending", "retrying"].includes(d.state) ? "waits" : "never";
}
/**
 * What became of a message Paseo held for the end of a turn. The chat says it (`inChat`; null: it can't be read). A turn
 * that began since counts only when the chat can't be read. It never comes once a turn that began after it has ended too
 * (`endedTurn`: when the last ended turn began), or when it went to a chat that isn't the Assistant's any more.
 */
export function arrival(m: { to: string | null; assistant: string | null; sentAt: number; inChat: boolean | null; turnStart: number | null; endedTurn: number | null; /** null: not known. */ inTurn: boolean | null }): Reading {
  if (!m.to || m.to !== m.assistant) return "never";
  if (m.inChat !== null) return m.inChat ? "read" : (m.endedTurn ?? 0) > m.sentAt ? "never" : "waits";
  return (m.turnStart ?? 0) > m.sentAt || m.inTurn === false ? "read" : "waits";
}
/** Sent, and Paseo gives it to the Assistant when its turn ends. The receipt is never updated after that. */
const heldByPaseo = (d: Delivery) => d.state === "sent" && d.receipt?.deliveryStatus === "queued";
/** The same for a card's note: one of its plans confirmed before means that it was read. */
const noteRead = (q: Question, arrived: Arrived): Reading => plansOf(q).some(p => p.noted) ? "read" : reading(q, arrived);
type Holding = { q: Question; p: HeldPlan };
/** The question a plan is on; the one that isn't closed when it was asked again. */
function holding(questions: readonly Question[], planId: string): Holding | null {
  const on = questions.flatMap(q => plansOf(q).filter(p => p.id === planId).map(p => ({ q, p })));
  return on.find(x => !x.q.closed) ?? on[0] ?? null;
}
const pressed = (q: Question) => `The developer pressed ${q.id}, so this work is starting already. Its answer tells you how it went.`;
/** Throws what became of a plan that can't be started any more, or of its card. */
function usable(at: Holding): Holding {
  if (at.p.state === "due") throw new Error(pressed(at.q));
  if (at.p.state === "spent") throw new Error(`This plan was used: ${at.p.outcome ?? "it ran."}`);
  if (at.q.closed) throw new Error(`Nothing started: ${at.q.id}, the card this plan was on, is closed: ${sentence(at.q.closed.reason)} Run the dry run again if the developer still wants it.`);
  return at;
}
const failure = (r: DispatchRecord) => [r.error ? sentence(r.error) : "", r.leftBehind].filter(Boolean).join(" ") || "It failed.";
const inputOf = (p: FrozenPlan): DispatchInput => ({ ...p.input as DispatchInput, id: p.id, instructions: p.instructions });
const newlyTaken = (p: HeldPlan, now: Preview) => (now.taken ?? []).filter(t => !p.taken.some(x => x.key === t.key && x.workspaceId === t.workspaceId));

/** The card for a press that didn't start everything: why, and the same start as a new plan, or a way to ask for one. */
function retryCard(w: Workspace, of: Question, failed: readonly { p: HeldPlan; why: string | null }[], plans: HeldPlan[] | null, at: string): Question {
  // It got a workspace meanwhile: leaving it is the likelier answer.
  const taken = plans?.some((p, i) => newlyTaken(failed[i]!.p, { blockers: [], taken: p.taken }).length);
  const { more: background, ...start } = plans ? startOption(plans, "A") : { label: "Plan it again", consequence: "The Assistant makes a new plan and shows it to you.", more: "" };
  return {
    id: nextQuestionId(w.questions), title: questionTitle(clipText(`${failed.map(e => what(e.p)).join(", ")} didn't start`, QUESTION_ASK_TITLE_MAX)),
    question: `${clipText(failed.map(e => `${what(e.p)} didn't start. ${e.why}`).join("\n"), QUESTION_MAX - 10)}\nWhat now?`,
    options: [{ letter: "A", ...start }, { letter: "B", label: "Leave it" }], recommend: taken ? "B" : "A", big: null, background: background || null, links: [], prKey: null, taskId: null, taskRevision: null,
    askedBy: of.askedBy, askedAt: at, mode: of.mode, answer: null, closed: null, via: "needs_you", follows: of.id, ...(plans ? { plans: plans.map(p => ({ ...p, above: 0 })) } : {}),
  };
}
