import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DEVELOPER, type Actor } from "../shared/actor";
import { clipText } from "../shared/clip-text";
import { DISPATCH_PENDING, type DispatchRecord } from "../shared/dispatch";
import type { HandoffOrigin } from "../shared/handoff";
import type { PressRecord } from "../shared/overseer";
import { lazySchema } from "../shared/lazy-schema";
import { ASSISTANT_KEY, type State, type Workspace } from "../shared/model";
import { QUESTION_ASK_TITLE_MAX, closeAsk, isOpen, nextQuestionId, questionTitle, reopenAsk, type Question } from "../shared/questions";
import type { DispatchInput } from "./dispatch";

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
   * starts it by its id with the note taken in. spent: it ran, didn't start, or was never the developer's press.
   */
  state: z.enum(["held", "due", "approved", "spent"]),
  /** Approved with a note and then confirmed: the note is in `instructions`, and the tool's reply told that it starts. */
  noted: z.literal(true).optional(),
  /** What became of it, for the message to the Assistant. */
  outcome: z.string().optional(),
}));
export type HeldPlan = z.infer<typeof heldPlanSchema>;
/** A plan as the dry run froze it, before it is on a card. */
export type FrozenPlan = Omit<HeldPlan, "letter" | "state" | "outcome" | "noted">;

/** A question's plans; one that can't be read is left out, so it never runs. */
export const plansOf = (q: Pick<Question, "plans">): HeldPlan[] => (q.plans ?? []).flatMap(p => { const r = heldPlanSchema.safeParse(p); return r.success ? [r.data] : []; });
const keep = (q: Question, plans: HeldPlan[]) => { if (plans.length) q.plans = plans; else delete q.plans; };
export const isDue = (q: Pick<Question, "plans">) => plansOf(q).some(p => p.state === "due");
/** A question without its plans, as it leaves the worker: an option that starts work only says so (`starts`). */
export const withoutPlans = <Q extends Partial<Pick<Question, "plans" | "options">>>(q: Q): Q => {
  if (q.plans === undefined) return q;
  const { plans: _held, ...rest } = q, starts = new Set(plansOf(q).filter(p => p.state === "held").map(p => p.letter));
  return { ...rest, ...(q.options ? { options: q.options.map(o => starts.has(o.letter) ? { ...o, starts: true as const } : o) } : {}) } as Q;
};

// ---------- the card's words ----------

const what = (p: Pick<HeldPlan, "view">) => p.view.keys.length ? p.view.keys.join(", ") : `"${clipText(p.view.title, 80)}"`;
const several = (n: number) => n === 1 ? "1 workspace" : `${n} workspaces`;
const quote = (text: string) => text.trim().split(/\r\n?|[\n\u2028\u2029]/).map(l => `> ${l}`.trimEnd()).join("\n");
function startLabel(plans: readonly Pick<HeldPlan, "view">[]): string {
  const projects = new Set(plans.map(p => p.view.project));
  const list = plans.map(p => `${what(p)}${projects.size > 1 ? ` in ${p.view.project}` : ""}`).join(plans.some(p => p.view.keys.length > 1) ? "; " : ", ");
  return `Start ${several(plans.length)}${projects.size === 1 && plans[0]!.view.project ? ` in ${plans[0]!.view.project}` : ""}: ${list}`;
}
function startConsequence(plans: readonly Pick<HeldPlan, "view" | "agent" | "taken" | "input">[]): string {
  return plans.flatMap(p => {
    const own = (k: HeldPlan["view"]["own"][number]) => p.view.own.includes(k);
    // The usual name, a new branch from the usual base and the usual agent go without saying. Anything else is named.
    const how = [own("name") && `named "${p.view.title}"`, !p.view.base ? p.input.workspace === "local" ? "in the project's own folder" : "on the PR's branch" : own("base") && `on a new branch from ${p.view.base}`, own("agent") && `with ${p.agent}`].filter(Boolean).join(", ");
    return [...(how ? [`${plans.length > 1 ? `${what(p)}: ${how}` : how[0]!.toUpperCase() + how.slice(1)}.`] : []), ...p.taken.map(t => `${t.key} already has the workspace "${t.title}".`)];
  }).join(" ");
}
/** Someone's words after a colon: one line goes on it, more lines are quoted one by one, so none reads as the worker's. */
const words = (text: string) => { const q = quote(text); return q.includes("\n") ? `\n${q}` : ` ${text.trim()}`; };
/** What goes to a new agent besides its issues, whole and said whose words they are (a plan's `view.brief`). */
export const cardBrief = (o: { keys: readonly string[]; brief: string; task: string; note?: string | null }) => withNote(
  o.keys.length ? o.brief && `It is also told, in the Assistant's words:${words(o.task)}` : `It is told, in the Assistant's words:${words(o.task)}`, o.note);
/** The developer's own words under it. */
const withNote = (brief: string, note?: string | null) => [brief, note && `${brief ? "And" : "It is also told,"} in the developer's words:${words(note)}`].filter(Boolean).join("\n");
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

/**
 * What a press on an option starts beside its label, for a chat line, or null for an option that starts nothing or says
 * it all. A long brief is cut there, and says that the card has the rest.
 */
export function startUnder(q: { plans?: unknown[] }, letter: string): string | null {
  const of = plansOf(q).filter(p => p.state === "held" && p.letter === letter);
  if (!of.length) return null;
  const more = of.length > 1 ? startBackground(of, letter) : of[0]!.view.brief, cut = clipText(more, 700);
  return [startConsequence(of), cut, cut === more ? "" : "The rest is on its card in Paseo."].filter(Boolean).join("\n") || null;
}
/** The whole line of each option that starts work, for a message whose own words can be the Assistant's. */
export const startLines = (q: { plans?: unknown[]; options: readonly { letter: string }[]; recommend?: string | null }): string[] => q.options.flatMap(o => {
  const of = plansOf(q).filter(p => p.state === "held" && p.letter === o.letter);
  return of.length ? [[`${o.letter}. ${startLabel(of)}${q.recommend === o.letter ? " (Recommended)" : ""}`, startUnder(q, o.letter)].filter(Boolean).join("\n")] : [];
});
/** What a chat's button says for an option that starts work: short, because the line with the issues is in the message. */
export const startButton = (q: { plans?: unknown[] }, letter: string) => { const n = plansOf(q).filter(p => p.state === "held" && p.letter === letter).length; return n ? `Start ${several(n)}` : null; };

type Option = { label: string; consequence?: string; approves?: string[]; plans?: FrozenPlan[] };
type Decision = { question: string; options?: Option[]; recommend?: number; background?: string };
/**
 * The Assistant's needs_you decisions with the plans their options approve: such an option's label and consequence
 * become the worker's, and what else goes to the new agent stands whole there or in the card's background.
 */
export function withPlans<D extends Decision>(decisions: readonly D[], context: string | undefined, plan: (id: string) => FrozenPlan): D[] {
  const used = new Set<string>();
  return decisions.map(d => {
    if (!d.options?.some(o => o.approves?.length)) return d;
    const told: string[] = [];
    const options = d.options.map(({ approves, ...o }, i): Option => {
      if (!approves?.length) return o;
      const plans = approves.map(id => {
        if (used.has(id)) throw new Error(`Plan ${id} is on this card twice. One plan goes on one option: run the dry run again for another.`);
        used.add(id);
        return plan(id);
      });
      const keys = plans.flatMap(p => p.view.keys);
      const twice = keys.find((k, i) => keys.indexOf(k) !== i);
      if (twice) throw new Error(`One option would start ${twice} twice. Put it in one plan.`);
      const { label, consequence, more } = startOption(plans, String.fromCharCode(65 + i));
      if (more) told.push(more);
      if (label.length > 200 || (consequence?.length ?? 0) > 600) throw new Error("One option starts more than its card can say. Put fewer plans on it.");
      return { label, ...(consequence ? { consequence } : {}), plans };
    });
    const background = [context?.trim(), ...told].filter(Boolean).join("\n\n");
    if (background.length > 4000) throw new Error("The card can't show everything the new agents would get. Shorten task, or put fewer plans on the card.");
    return { ...d, options, ...(background ? { background } : {}) };
  });
}
/** What tells two cards' plans apart: everything but their ids. */
const sign = (plans: readonly HeldPlan[]) => JSON.stringify(plans.map(plan => { const { id: _id, state: _state, outcome: _outcome, ...p } = heldPlanSchema.parse(plan); return p; }));
export const otherPlans = (q: Pick<Question, "plans">, given: readonly HeldPlan[]) => sign(plansOf(q)) !== sign(given);
/** One plan, one card: refused when an id stands on two cards that are open or answered. */
export function onePlanOneCard(w: Pick<Workspace, "questions">): void {
  const on = new Map<string, string>();
  for (const q of w.questions) if (!q.closed) for (const p of plansOf(q)) {
    if (on.has(p.id)) throw new Error(`Plan ${p.id} is already on ${on.get(p.id)}. One plan goes on one card: run the dry run again for another.`);
    on.set(p.id, q.id);
  }
}

// ---------- the press ----------

/**
 * An answer was recorded (server/questions.ts developerAnswer, the one place). Only the plans of the picked option stay.
 * The developer's press with nothing added makes them due; with a note or a picture it approves them by id and runs
 * nothing; another agent's answer runs nothing, ever.
 */
export function pressPlans(q: Question, actor: Actor, bare: boolean): void {
  const plans = plansOf(q).filter(p => p.state === "held" && p.letter === q.answer?.choice);
  keep(q, plans.map(p => actor.kind !== "developer" ? { ...p, state: "spent" as const, outcome: "nothing started: only the developer's own press starts a plan." } : { ...p, state: bare ? "due" as const : "approved" as const }));
  if (isDue(q)) q.answer!.delivery.state = "queued";
}

/** The line the Assistant reads after the answer, or null for an answer that had no plan. */
export function pressedLine(q: Pick<Question, "plans">): string | null {
  const plans = plansOf(q);
  const approved = plans.filter(p => p.state === "approved");
  const ended = [...new Set(plans.flatMap(p => p.outcome ? [p.outcome] : []))].join(" ");
  if (approved.length) return `${ended ? `${ended} ${approved.length > 1 ? "The others" : "The other"}: ` : ""}nothing started yet, because the developer added something. Read it first. If it still stands, it approves exactly ${approved.map(p => `plan ${p.id} (${what(p)})`).join(" and ")}: call start_workspace with confirm=true and that planId, and their note goes along. Don't ask again. If it says no, or asks for something else, don't start it.`;
  return ended || null;
}

// ---------- the run ----------

type Preview = { blockers: string[]; agent?: string; taken?: { key: string; workspaceId: string; title: string }[] };
type Started = { dispatchId: string; record: DispatchRecord };
export type HeldPlansDeps = {
  store: { snapshot(): Promise<Pick<State, "assistant">>; mutateWorkspace<T>(id: string, work: (w: Workspace) => T): Promise<T> };
  dispatch: { preview(input: DispatchInput, actor: Actor): Promise<Preview>; dispatch(input: DispatchInput, actor: Actor): Promise<Started>; record(id: string): Promise<DispatchRecord | null>; reachable(): Promise<boolean> };
  /** Puts the recorded answer on the message queue (Engine.sendAnswer). */
  send(questionId: string): Promise<void>;
  /** The worker asked something itself: a start that didn't happen. */
  asked(questions: readonly Question[]): void;
  handoffs?: { started(input: { dispatchId: string; title: string; origin: HandoffOrigin }): Promise<void> };
  now?(): number;
  log?(line: string): void;
  retryMs?: number;
};

const PASEO_AWAY = "Paseo can't be reached, so nothing started yet. It starts when Paseo is back.";
const NOT_READY = "Follow-up can't read its starts yet, so nothing started yet. It tries again by itself.";
/** What a start is about, to tell whether a card offers the same work. */
export type StartOf = { id: string; keys: readonly string[]; projectId: string | null; branch: string | null; title: string;
  /** What the gate is asked for (Dispatch's `gate`): every key of either kind, or null. */ ask: string | readonly string[] | null; /** The Assistant's handoff. */ handoff?: boolean };
/** Whether a plan is the work of that start: the same plan, one of its issues, or with no issue its project and name. */
const sameWork = (p: HeldPlan, s: StartOf) => p.id === s.id || (p.view.keys.length || s.keys.length ? p.view.keys.some(k => s.keys.includes(k))
  : p.input.projectId === s.projectId && ((!!s.branch && p.view.branch === s.branch) || p.view.title === s.title));
const IN_CHAT = "Started in chat.";
/** A press a start stands on: its question, the issue ("" for work without one), and whether it counts for one start only. */
export type UsedPress = { questionId: string; key: string; once: boolean };
/** The refusal of a second start on one press. */
export const usedUp = (questionId: string) => `The developer's answer to ${questionId} counts for one start, and that start was made. Nothing more started. If they want another one, put it on a card again.`;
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
  constructor(private d: HeldPlansDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }
  private async question(id: string): Promise<Question | undefined> { return (await this.d.store.snapshot()).assistant?.questions.find(q => q.id === id); }

  /**
   * After the dispatcher settled what a restart cut off (`ready`): what was due runs, and what finished is told. When
   * it can't, every due card says so and it is tried again: a press never waits without a word.
   */
  async open(ready: () => Promise<void> = async () => undefined): Promise<void> {
    try {
      await ready();
      this.opened = true;
      const due = ((await this.d.store.snapshot()).assistant?.questions ?? []).filter(isDue);
      await Promise.all(due.map(q => this.run(q.id)));
    } catch (error) {
      this.d.log?.(`pressed plans can't start: ${line(error)}`);
      this.opened = false;
      this.after("open", () => this.open(ready));
      for (const q of (await this.d.store.snapshot().catch(() => null))?.assistant?.questions ?? []) if (isDue(q)) await this.say(q.id, NOT_READY).catch(() => undefined);
    }
  }
  stop() { this.stopped = true; for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }
  /** A dispatch moved: a due question may be finished. */
  changed(): void { for (const id of this.waiting) void this.run(id); }
  /** Tests: every run in flight. */
  async settle(): Promise<void> { while (this.running.size) await Promise.all(this.running.values()); }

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
      for (const p of missing) { const changed = await this.differs(p); if (changed) why.set(p.id, changed); }
      // One press, one act: a changed plan holds the ones beside it, unless a restart cut the press off half way.
      if (why.size && missing.length === due.length) for (const p of missing) if (!why.has(p.id)) why.set(p.id, "It waited for the others on that option.");
      for (const p of missing) if (!why.has(p.id)) {
        if (p.origin !== undefined) await this.d.handoffs?.started({ dispatchId: p.id, title: p.view.title, origin: p.origin as HandoffOrigin }).catch(() => undefined);
        try { await this.d.dispatch.dispatch(inputOf(p), DEVELOPER); }
        catch (error) { if (!await this.d.dispatch.record(p.id)) why.set(p.id, line(error)); }
      }
    }
    const ended: { p: HeldPlan; started: boolean; why: string | null }[] = [];
    for (const p of due) {
      const r = why.has(p.id) ? null : await this.d.dispatch.record(p.id);
      if (r && DISPATCH_PENDING.includes(r.state)) { if (r.state === "queued" && r.error) await this.say(id, PASEO_AWAY); return; }
      // Started is what its record says, never that there is one: a start a restart cut off is failed there.
      ended.push({ p, started: r?.state === "created" || r?.state === "undone", why: r?.state === "created" ? null : r?.state === "undone" ? "The developer undid it." : r?.state === "cancelled" ? "The developer cancelled it."
        : r ? [r.error ? sentence(r.error) : "", r.leftBehind].filter(Boolean).join(" ") || "It failed." : sentence(why.get(p.id) ?? "Its record is gone") });
    }
    await this.finish(id, ended, async p => (await this.d.dispatch.record(p.id))?.state === "cancelled");
  }

  /** Why a plan would now do something else than its card says, or null. New commits on its base are no difference. */
  private async differs(p: HeldPlan): Promise<string | null> {
    let now: Preview;
    try { now = await this.d.dispatch.preview(inputOf(p), DEVELOPER); } catch (error) { return line(error); }
    if (now.blockers.length) return now.blockers.join(" ");
    if ((now.agent ?? "") !== p.agent) return `It would start with ${now.agent || "another agent"} now, not ${p.agent || "the agent on the card"}.`;
    const held = newlyTaken(p, now);
    return held.length ? held.map(t => `${t.key} has the workspace "${t.title}" now.`).join(" ") : null;
  }

  private async say(id: string, reason: string) {
    if ((await this.question(id))?.answer?.delivery.reason === reason) return;
    await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => { const a = w.questions.find(q => q.id === id)?.answer; if (a) a.delivery.reason = reason; });
  }

  /** The press is over: what became of each plan, and a card for what didn't start, in one write; then the answer goes. */
  private async finish(id: string, ended: { p: HeldPlan; started: boolean; why: string | null }[], cancelled: (p: HeldPlan) => Promise<boolean>): Promise<void> {
    const failed: typeof ended = [];
    for (const e of ended) if (!e.started && !await cancelled(e.p)) failed.push(e);
    const again = failed.length ? await this.fresh(failed.map(e => e.p)) : null;
    const made = await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => {
      const q = w.questions.find(q => q.id === id);
      if (!q?.answer || !isDue(q)) return null;
      const at = new Date(this.now()).toISOString();
      const next = failed.length ? retryCard(w, q, failed, again, at) : null;
      if (next) w.questions.push(next);
      keep(q, plansOf(q).map(p => {
        const e = ended.find(e => e.p.id === p.id);
        if (!e) return p;
        const said = e.started ? `started ${what(p)}${p.view.project ? ` in ${p.view.project}` : ""}. ${e.why ?? "Don't start it again."}` : `${what(p)} didn't start: ${e.why}${next ? ` The developer has a new card about it, ${next.id}.` : ""}`;
        return { ...p, state: "spent" as const, outcome: said };
      }));
      // One with a note was answered and told already: only what the Assistant can't know yet is a message of its own.
      const noted = ended.some(e => e.p.noted), told = noted && ended.every(e => e.started && !e.why);
      q.answer.delivery = { ...q.answer.delivery, ...(told ? {} : { state: "queued" as const }), ...(noted && !told ? { messageId: randomUUID() } : {}), reason: null };
      return { next, told };
    });
    this.waiting.delete(id);
    if (made && !made.told) await this.d.send(id);
    if (made?.next) this.d.asked([made.next]);
  }
  /** The same starts as new plans, as they would run now; null when one of them can't. */
  private async fresh(plans: HeldPlan[]): Promise<HeldPlan[] | null> {
    const out: HeldPlan[] = [];
    for (const p of plans) {
      const now = await this.d.dispatch.preview(inputOf(p), DEVELOPER).catch(() => null);
      if (!now || now.blockers.length) return null;
      const { outcome: _was, noted: _noted, ...rest } = p;
      out.push({ ...rest, id: randomUUID(), letter: "A", state: "held", agent: now.agent ?? "", taken: now.taken ?? [] });
    }
    return startLabel(out).length <= 200 && startConsequence(out).length <= 600 ? out : null;
  }

  /**
   * start_workspace's confirm for a plan that is on a card, or null when it is on none. Approved with a note: it becomes
   * due with the note in its first message, and runs and ends as a bare press does. On an open card: the gate decides as
   * for any start (`as` is the Assistant). Pressed or used: refused. `waits`: approved, and not started yet.
   */
  async confirm(planId: string, as: Actor): Promise<Started | { waits: string } | null> {
    const q = ((await this.d.store.snapshot()).assistant?.questions ?? []).find(q => !q.closed && plansOf(q).some(p => p.id === planId));
    const p = q && plansOf(q).find(p => p.id === planId);
    if (!q || !p) return null;
    if (p.state === "held") {
      const differs = await this.differs(p);
      if (differs) throw new Error(`Nothing started, because this plan would do something else now. ${differs} Run the dry run again and put the new plan on a card.`);
      const out = await this.d.dispatch.dispatch(inputOf(p), as);
      if (p.origin !== undefined) await this.d.handoffs?.started({ dispatchId: p.id, title: p.view.title, origin: p.origin as HandoffOrigin }).catch(() => undefined);
      return out;
    }
    await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => {
      const now = w.questions.find(x => x.id === q.id), at = now && plansOf(now).find(x => x.id === planId);
      if (!now || at?.state === "due") throw new Error(`The developer pressed ${q.id}, so this plan is starting already. Its answer tells you how it went.`);
      if (at?.state !== "approved") throw new Error(`This plan was used: ${at?.outcome ?? "it ran."}`);
      const note = now.answer?.words?.trim();
      const said = note ? { instructions: `${at.instructions}\n\nThe developer added:\n${quote(note)}`, view: { ...at.view, brief: withNote(at.view.brief, note) } } : {};
      keep(now, plansOf(now).map(x => x.id === planId ? { ...x, ...said, state: "due" as const, noted: true as const } : x));
    });
    await this.run(q.id);
    const after = await this.question(q.id), ended = after && plansOf(after).find(x => x.id === planId), record = await this.d.dispatch.record(planId);
    if (ended?.state === "spent" && record?.state !== "created") throw new Error(`Nothing runs: ${ended.outcome}`);
    return record ? { dispatchId: planId, record } : { waits: after?.answer?.delivery.reason ?? PASEO_AWAY };
  }
  /** a-press-is-remembered: what the record says of each question, for reading the developer's answers in the chat. */
  async presses(): Promise<PressRecord> {
    const questions = (await this.d.store.snapshot()).assistant?.questions ?? [], failed = await this.failed(questions);
    return id => {
      const q = questions.find(q => q.id === id);
      return q ? { about: [q.title, q.question, ...q.options.map(o => o.label)].join("\n"), used: q.answer?.by === "developer" && !q.plans ? (q.used ?? []).filter(u => !failed.has(u.by)).map(u => u.key) : null } : null;
    };
  }
  /** The starts that failed: their press counts again. One that was cancelled or undone, or has no record, stays used. */
  private async failed(questions: readonly Question[]): Promise<Set<string>> {
    const ids = [...new Set(questions.flatMap(q => q.used?.map(u => u.by) ?? []))];
    return new Set((await Promise.all(ids.map(async id => (await this.d.dispatch.record(id))?.state === "failed" ? [id] : []))).flat());
  }
  /** The question a note approved this plan on, with its issues; null for any other plan. */
  async approvedOn(planId: string): Promise<{ questionId: string; keys: string[] } | null> {
    for (const q of (await this.d.store.snapshot()).assistant?.questions ?? []) { const p = plansOf(q).find(p => p.id === planId && p.state === "approved"); if (p) return { questionId: q.id, keys: p.view.keys }; }
    return null;
  }
  /** The open card that offers exactly this start, so the same dry run gives back its plan, never a second one. */
  async onCard(plan: FrozenPlan): Promise<{ questionId: string; id: string } | null> {
    for (const q of (await this.d.store.snapshot()).assistant?.questions ?? []) if (isOpen(q)) for (const p of plansOf(q)) if (sign([p]) === sign([{ ...plan, letter: p.letter, state: "held" }])) return { questionId: q.id, id: p.id };
    return null;
  }

  /**
   * a-press-runs-its-plan: every start the Assistant makes passes here before it is recorded (Dispatch's `claim`), in
   * one write. A press for the same work that is on its way refuses it; an open card that offers nothing else is closed.
   * `presses` (a-press-is-remembered): the answers this start stands on are used up here, so of two starts on one press
   * the second is refused. Returns how to give the cards and the presses back when the start is refused after all.
   */
  async claim(start: StartOf, presses: readonly UsedPress[] = []): Promise<(() => Promise<void>) | null> {
    const questions = (await this.d.store.snapshot()).assistant?.questions ?? [];
    if (!presses.length && !questions.some(q => q.plans)) return null;
    const failed = await this.failed(questions.filter(q => presses.some(p => p.questionId === q.id)));
    const at = new Date(this.now()).toISOString();
    const closed = await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => {
      const pressed = w.questions.find(q => !q.closed && plansOf(q).some(p => p.state === "due" && p.id !== start.id && sameWork(p, start)));
      if (pressed) throw new Error(`The developer pressed ${pressed.id}, so this work is starting already. Its answer tells you how it went.`);
      for (const p of presses) {
        const q = w.questions.find(q => q.id === p.questionId), used = (q?.used ?? []).filter(u => !failed.has(u.by));
        if (!q || used.some(u => u.by !== start.id && (p.once || u.key === p.key))) throw new Error(usedUp(p.questionId));
        q.used = [...used.filter(u => u.by !== start.id || u.key !== p.key), { key: p.key, by: start.id }];
      }
      return w.questions.flatMap(q => {
        const plans = plansOf(q);
        if (!isOpen(q) || !plans.length || !(plans.some(p => p.id === start.id) || plans.every(p => sameWork(p, start)))) return [];
        closeAsk(q, { at, reason: IN_CHAT, by: w.mainAgentId });
        return [q.id];
      });
    });
    return closed.length || presses.length ? () => this.d.store.mutateWorkspace(ASSISTANT_KEY, w => { for (const q of w.questions) {
      if (closed.includes(q.id) && q.closed?.reason === IN_CHAT && q.closed.at === at) reopenAsk(q);
      if (q.used?.some(u => u.by === start.id)) { q.used = q.used.filter(u => u.by !== start.id); if (!q.used.length) delete q.used; }
    } }) : null;
  }
}

const inputOf = (p: FrozenPlan): DispatchInput => ({ ...p.input as DispatchInput, id: p.id, instructions: p.instructions });
const newlyTaken = (p: HeldPlan, now: Preview) => (now.taken ?? []).filter(t => !p.taken.some(x => x.key === t.key && x.workspaceId === t.workspaceId));

/** The card for a press that didn't start everything: why, and the same start as a new plan, or a way to ask for one. */
function retryCard(w: Workspace, of: Question, failed: readonly { p: HeldPlan; why: string | null }[], plans: HeldPlan[] | null, at: string): Question {
  // It got a workspace meanwhile: leaving it is the likelier answer.
  const taken = plans?.some((p, i) => newlyTaken(failed[i]!.p, { blockers: [], taken: p.taken }).length);
  const { more: background, ...start } = plans ? startOption(plans, "A") : { label: "Plan it again", consequence: "The Assistant makes a new plan and shows it to you.", more: "" };
  return {
    id: nextQuestionId(w.questions), title: questionTitle(clipText(`${failed.map(e => what(e.p)).join(", ")} didn't start`, QUESTION_ASK_TITLE_MAX)),
    question: clipText(`${failed.map(e => `${what(e.p)} didn't start. ${e.why}`).join("\n")}\nWhat now?`, 2000),
    options: [{ letter: "A", ...start }, { letter: "B", label: "Leave it" }], recommend: taken ? "B" : "A", big: null, background: background && background.length <= 4000 ? background : null, links: [], prKey: null, taskId: null, taskRevision: null,
    askedBy: of.askedBy, askedAt: at, mode: of.mode, answer: null, closed: null, via: "needs_you", ...(plans ? { plans } : {}),
  };
}
