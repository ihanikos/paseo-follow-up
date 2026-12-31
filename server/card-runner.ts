import { randomUUID } from "node:crypto";
import { clipText } from "../shared/clip-text";
import { andList } from "../shared/dispatch";
import { ASSISTANT_KEY, holderOf, type State, type Workspace } from "../shared/model";
import { isOpen, closeAsk, nextQuestionId, QUESTION_ASK_TITLE_MAX, questionTitle, type Question } from "../shared/questions";
import { actOption, actsOf, clash, isActing, isStepCard, ON_A_CARD, sameStep, OFF_CARD, SET_IT_THERE, SETTING_UNREAD, shownBy, STAYS, workflowChangeOf, type ActItem, type CardAct, type CardTool, type CardWorld, type FrozenAct, type Said } from "./card-acts";

import { withPlans, type FrozenPlan } from "./held-plans";
import type { SetPrWorkflowInput } from "../shared/workflows";
import { ChangedSinceCard, ownPart, SETTING_CHANGED, stillExact } from "./workflow-words";
import { askedAgain, commandLine, nothingCame } from "./step-cards-together";

/**
 * a-press-runs-any-plan (docs/ai-roles.md#one-press-does-it): what a press on the Assistant's card does besides starting
 * work. The answer and "this is due" are one write (server/questions.ts). Then, here: everything on the option is planned
 * again and compared with what the card said; "begun" is on disk before each one runs; and the answer goes out once it is
 * known what became of all of it. What didn't happen gets a new card with only that.
 */
type Args = Record<string, unknown>;
/**
 * `began` is called right before each thing that can't be taken back: what throws before the first one refused, and what
 * throws later may have done it. It throws once the press was given up on, so nothing happens after its end was told.
 */
type Dry = { reply: Record<string, any>; run(began: () => void): Promise<unknown> };
/** `done`: the items that are done. `left`: the ones that aren't, and why. `lost`: nobody can tell, because of `cause`. */
type End = { done: string[]; left: { key: string; why: string }[]; lost: string[]; cause?: string; /** What else the Assistant has to know. */ also?: string; /** Said of what went instead of that it is done. */ allowed?: string };
export type CardActsDeps = {
  /** Whose cards: the Assistant's, or a workspace's with its agents' steps on pull requests (a-pr-step-needs-permission). */ at?: string;
  store: { snapshot(): Promise<State>; mutateWorkspace<T>(id: string, work: (w: Workspace) => T): Promise<T>; /** Writes what is pending to disk now. */ flush(): Promise<void> };
  /** The same dry run as the Assistant's tool, whole, and how to run exactly it. */
  dry(tool: CardTool, args: Args, carries: Args): Promise<Dry>;
  world(): Promise<CardWorld>;
  reachable(): Promise<boolean>;
  /** Puts the recorded answer on the message queue (Engine.sendAnswer). */
  send(questionId: string): Promise<void>;
  /** The worker asked something itself. */
  asked(questions: readonly Question[]): void;
  /** After every look at a pressed card, also one that a restart or a retry goes on with. */ over?(): unknown;
  now?(): number;
  log?(line: string): void;
  retryMs?: number;
  /** How long a whole press may take; its new card has a quarter of that more. */ runMs?: number;
};

const AWAY = "Paseo can't be reached, so nothing was done yet. It goes when Paseo is back.";
const LATER = "It waited for the others on that option.", CUT_OFF = "Follow-up restarted before it was done.", RESTARTED = "Follow-up restarted in the middle of it.", NO_ANSWER = "It didn't answer in time.", NO_TIME = "There was no time left for it.";
class TookTooLong extends Error { constructor() { super(NO_ANSWER); } }
const line = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
const sentence = (t: string) => /[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`;
const named = (items: readonly ActItem[], keys: readonly string[]) => andList(items.filter(i => keys.includes(i.key)).map(i => i.name));

export class CardActs {
  private stopped = false;
  private turn: Promise<unknown> = Promise.resolve();
  private running = new Map<string, Promise<void>>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** What became of an act whose end couldn't be written yet: it is never run or asked again for that. */
  private ends = new Map<string, End>();
  /** Acts this worker began: one that is begun and isn't here was cut off by a restart. */
  private mine = new Set<string>();
  constructor(private d: CardActsDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }
  private get at() { return this.d.at ?? ASSISTANT_KEY; }
  private async questions() { return holderOf(await this.d.store.snapshot(), this.at)?.questions ?? []; }
  private async question(id: string) { return (await this.questions()).find(q => q.id === id); }

  /** What a dry run does, in the worker's words, for a card's option. Throws why it can't be on one. */
  async freeze(plan: string, tool: string, args: Args): Promise<FrozenAct> {
    const on = ON_A_CARD[tool as CardTool];
    if (!on) throw new Error(`${tool} can't go on a card. ${OFF_CARD[tool as CardTool] ?? "Ask in plain words."}`);
    const held = strip(args), said = await this.say(tool as CardTool, held);
    if ("why" in said) throw new Error(`${sentence(said.why)} Nothing was asked.`);
    const { items, ...rest } = said.said;
    // What can't be done now, or is that way already, isn't what the card says, so it isn't in what a press runs either.
    return { id: randomUUID(), plan, tool, args: on.only ? on.only(held, items.map(i => i.key)) : held, ...rest, detail: rest.detail ?? "", items };
  }
  private async say(tool: CardTool, args: Args, /** What its card showed, for a save that is held to it. */ held: Args = {}): Promise<{ said: Said; run: Dry["run"] } | { why: string }> {
    const on = ON_A_CARD[tool]!, world = await this.d.world(), given = on.now?.(args, world) ?? args;
    const { reply, run } = await this.d.dry(tool, given, { ...on.carries?.(given, world), ...held }), said = on.say(reply, given, world);
    if (typeof said === "string") return { why: said };
    const option = actOption([{ ...said, detail: said.detail ?? "" }]);
    return typeof option === "string" ? { why: option } : { said, run };
  }

  /** When the press that goes now has to be over: one that never answers doesn't hold the presses after it. */
  private by = 0;
  private within<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new TookTooLong()), Math.max(0, this.by - Date.now())); timer.unref?.(); })]).finally(() => clearTimeout(timer));
  }

  /** After a start: what was pressed before it goes on. */
  async open(): Promise<void> { for (const q of await this.questions()) if (isActing(q)) void this.run(q.id); }
  stop() { this.stopped = true; for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }
  /** Nothing pressed is running, waits to be tried again or has an end that isn't written yet. */
  get idle() { return !this.running.size && !this.timers.size && !this.ends.size; }
  /** Tests: every run in flight. */
  async settle(): Promise<void> { while (this.running.size) await Promise.all(this.running.values()); }

  /** Does what a press made due, and then sends the answer. One question at a time, so two presses see what the other did. */
  run(id: string): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const going = this.running.get(id);
    if (going) return going;
    const run = this.turn.then(() => this.stopped ? undefined : this.step(id)).catch(async error => {
      this.d.log?.(`a pressed card (${id}): ${line(error)}`);
      this.later(id);
    }).finally(() => this.running.delete(id));
    this.turn = run;
    this.running.set(id, run);
    // Beside the presses after it, so that what hangs there holds none of them.
    void run.then(() => this.stopped ? undefined : this.d.over?.()).catch(error => this.d.log?.(`after a pressed card (${id}): ${line(error)}`));
    return run;
  }
  private later(id: string) {
    if (this.stopped) return;
    clearTimeout(this.timers.get(id));
    const t = setTimeout(() => { this.timers.delete(id); void this.run(id); }, this.d.retryMs ?? 30_000);
    t.unref?.();
    this.timers.set(id, t);
  }
  private patch(id: string, act: string, change: Partial<CardAct>): Promise<void> {
    return this.d.store.mutateWorkspace(this.at, w => { const q = w.questions.find(q => q.id === id); if (q?.acts) q.acts = actsOf(q).map(a => a.id === act ? { ...a, ...change } : a); });
  }

  private async step(id: string): Promise<void> {
    const q = await this.question(id), acts = q ? actsOf(q).filter(a => a.state === "due" || a.state === "begun") : [];
    if (!q?.answer || !acts.length) return;
    this.by = Date.now() + (this.d.runMs ?? 120_000);
    // Paseo away says nothing about the plan: it stays due, and is tried again.
    if (!await this.within(this.d.reachable())) { await this.wait(id, AWAY); return this.later(id); }
    const since = Date.parse(q.answer.at);
    // A restart cut these off: what can be read again is read, and the rest nobody knows.
    for (const a of acts) if (a.state === "begun" && !this.mine.has(a.id) && !this.ends.has(a.id)) this.ends.set(a.id, await this.lookUp(a, CUT_OFF, RESTARTED, since));
    const due = acts.filter(a => a.state === "due" && !this.ends.has(a.id)), ready: { a: CardAct; run: Dry["run"] }[] = [], why = new Map<string, string>();
    // A card from before they were refused there.
    const both = clash(due);
    if (both) for (const a of due) why.set(a.id, both);
    else for (const a of due) { const now = await this.same(a); if (typeof now === "string") why.set(a.id, now); else ready.push({ a, run: now }); }
    // One press, one act: when one of them would do something else now, none of them runs.
    if (why.size) for (const a of due) this.ends.set(a.id, { done: [], left: a.items.map(i => ({ key: i.key, why: why.get(a.id) ?? LATER })), lost: [] });
    else for (const { a, run } of ready) {
      if (Date.now() >= this.by) { this.ends.set(a.id, { done: [], left: a.items.map(i => ({ key: i.key, why: NO_TIME })), lost: [] }); continue; }
      this.mine.add(a.id);
      // On disk before anything goes out: a worker killed right after it would do it once more otherwise.
      try { await this.within(this.patch(id, a.id, { state: "begun" }).then(() => this.d.store.flush())); } catch (error) {
        this.ends.set(a.id, { done: [], left: a.items.map(i => ({ key: i.key, why: error instanceof TookTooLong ? NO_TIME : sentence(`It couldn't be saved that it begins: ${line(error)}`) })), lost: [] });
        continue;
      }
      this.ends.set(a.id, await this.end(a, run, since));
    }
    await this.finish(id, acts);
  }
  /** How to run it when it would still do exactly what its card says; else why not. */
  private async same(a: CardAct): Promise<Dry["run"] | string> {
    let now: Awaited<ReturnType<CardActs["say"]>>;
    const change = workflowChangeOf(a), held = change ? { shown: a.items[0]!.exact } : {};
    try {
      if (change) { const own = await this.ownPart(a, change, held); if (own) return own; }
      now = await this.within(this.say(a.tool as CardTool, a.args, held));
    } catch (error) { return sentence(line(error)); }
    if ("why" in now) return sentence(now.why);
    const items = now.said.items, other = a.items.length !== items.length || a.items.some(i => { const now = items.find(x => x.key === i.key)?.exact; return now === undefined || !(change ? stillExact(i.exact, now) : now === i.exact); });
    return other || (now.said.sends?.text ?? null) !== (a.sends?.text ?? null) ? (change ? SETTING_CHANGED : ON_A_CARD[a.tool as CardTool]!.changed) ?? `It would do something else now: ${now.said.label}.` : now.run;
  }
  /** A card about one repository's settings (a-press-changes-its-own-part): only what it names has to be as it was. Null: all of it has to. */
  private async ownPart(a: CardAct, change: SetPrWorkflowInput, held: Args): Promise<Dry["run"] | string | null> {
    const { workflows } = await this.within(this.d.world());
    if (!workflows) return SETTING_UNREAD;
    const own = ownPart(change, a.items[0]!.exact, workflows);
    if (!own) return null;
    if ("why" in own) return sentence(own.why);
    if (own.done) return async began => { began(); return { results: a.items.map(i => ({ key: i.key, state: "done" })) }; };
    // The save compares once more, in the same write: another workspace's press can come in between.
    const { reply, run } = await this.within(this.d.dry(a.tool as CardTool, a.args, held));
    return reply.why ? sentence(String(reply.why)) : run;
  }
  private async end(a: CardAct, run: Dry["run"], since: number): Promise<End> {
    const all = a.items.map(i => i.key);
    const by = this.by;
    let result: unknown, began = false, over = false;
    try { result = await this.within(run(() => { if (over || this.stopped || Date.now() >= by) throw new TookTooLong(); began = true; })); } catch (error) {
      // From here on it can't begin anything any more, so what is said of it now stays true.
      over = true;
      if (!began || error instanceof ChangedSinceCard) return { done: [], left: all.map(key => ({ key, why: sentence(line(error)) })), lost: [] };
      // It may still be at it, so a look now proves nothing.
      // A worker that stopped meanwhile leaves it to the next one.
      if (error instanceof TookTooLong && this.stopped) throw error;
      if (error instanceof TookTooLong) return { done: [], left: [], lost: all, cause: NO_ANSWER };
      return this.lookUp(a, sentence(line(error)), `It broke off: ${sentence(line(error))}`, since);
    }
    const none = result as { ran?: unknown; why?: unknown } | null | undefined;
    if (none?.ran === false) return { done: [], left: all.map(key => ({ key, why: sentence(String(none.why ?? "Nothing was done")) })), lost: [] };
    const on = ON_A_CARD[a.tool as CardTool]!, gave = (result ?? {}) as Record<string, any>, also = on.tells?.(gave), allowed = on.allowed?.(gave), of = on.ended?.(gave) ?? (() => null), end: End = { done: [], left: [], lost: [], cause: "Its answer didn't say.", ...(also ? { also } : {}), ...(allowed ? { allowed } : {}) };
    for (const key of all) { const why = of(key); if (why === null) end.done.push(key); else if (why === undefined) end.lost.push(key); else end.left.push({ key, why: sentence(why) }); }
    return end;
  }
  /** One that began and gave no answer: what can be read says whether it is done. `why`: what is said of one that isn't. */
  private async lookUp(a: CardAct, why: string, cause: string, since: number): Promise<End> {
    const all = a.items.map(i => i.key), on = ON_A_CARD[a.tool as CardTool]!, lost: End = { done: [], left: [], lost: all, cause };
    if (!on.readBack) return lost;
    try {
      const world = await this.within(this.d.world()), args = on.now?.(a.args, world) ?? a.args, { reply } = await this.within(this.d.dry(a.tool as CardTool, args, {}));
      const shows = on.shows?.(reply, args, world, since) ?? shownBy(on.say(reply, args, world));
      const end: End = { done: [], left: [], lost: [] };
      for (const key of all) { const now = shows(key); if (now === null) end.done.push(key); else end.left.push({ key, why: now === undefined ? why : sentence(now) }); }
      return end;
    } catch { return lost; }
  }

  private async wait(id: string, reason: string) {
    if ((await this.question(id))?.answer?.delivery.reason === reason) return;
    await this.d.store.mutateWorkspace(this.at, w => { const a = w.questions.find(q => q.id === id)?.answer; if (a) { a.delivery.state = "queued"; a.delivery.reason = reason; } });
  }
  /** What became of each, and a card for what didn't happen, in one write; then the answer goes. */
  private async finish(id: string, acts: readonly CardAct[]): Promise<void> {
    const over = acts.map(a => ({ a, end: this.ends.get(a.id)! }));
    // The new card's dry runs have the rest of the time: one that never answers gives a card that asks for a new plan.
    this.by += (this.d.runMs ?? 120_000) / 4;
    const again = (await Promise.all(over.map(async ({ a, end }) => {
      const keys = [...end.left.map(l => l.key), ...end.lost], on = ON_A_CARD[a.tool as CardTool]!;
      return keys.length && !on.ownNext ? [{ fresh: await this.within(this.freeze(randomUUID(), a.tool, on.only ? on.only(a.args, keys) : a.args)).catch(() => null) }] : [];
    }))).flat();
    const made = await this.d.store.mutateWorkspace(this.at, w => {
      const q = w.questions.find(q => q.id === id);
      if (!q?.answer || !isActing(q)) return null;
      const at = new Date(this.now()).toISOString(), lost = over.some(o => o.end.lost.length), next = again.length ? retryCard(w, q, over, again.flatMap(x => x.fresh ? [x.fresh] : []), again.every(x => x.fresh), lost, at, over.some(o => o.a.tool === "pr_step")) : null;
      // Asked again while this ran: that card knows nothing of this press, so it goes, and one card says all of it.
      const step = over.filter(o => o.a.tool === "pr_step"), whole = over.every(o => o.end.done.length === o.a.items.length);
      if (step.length) askedAgain(w, q, x => x.askedBy === q.askedBy && actsOf(x).some(b => step.some(({ a, end }) => sameStep(a, b) || sameStep({ ...a, items: a.items.filter(i => !end.done.includes(i.key)) }, b)) || (next ? actsOf(next) : []).some(a => sameStep(a, b))), { at, reason: `${next?.id ?? q.id} took its place.` });
      if (next) w.questions.push(next);
      const fell = isStepCard(q) && !whole ? nothingCame(w, q, next) : null;
      const card = next ? ` The developer has a new card about it, ${next.id}.` : "";
      q.acts = actsOf(q).map(a => {
        const end = over.find(o => o.a.id === a.id)?.end;
        if (!end) return a;
        const went = end.done.length === a.items.length, line = went && a.tool === "pr_step" ? commandLine(w, q, !end.allowed) : null;
        const said = [end.done.length && (end.allowed ? line ?? end.allowed : `done: ${named(a.items, end.done)}. Don't do it again.${line ? ` ${line}` : ""}`), end.also, ...whys(a, end).map(w => `${w}${card}`), went ? null : fell].filter(Boolean).join(" ");
        return { ...a, state: "spent" as const, outcome: said, ...(went ? { went } : {}) };
      });
      q.answer.delivery = { ...q.answer.delivery, state: "queued", reason: null };
      return { next };
    });
    for (const { a } of over) { this.ends.delete(a.id); this.mine.delete(a.id); }
    // The answer is on its way by itself from here: a queue that hangs doesn't hold the next press or the new card.
    if (made?.next) this.d.asked([made.next]);
    if (made) await this.within(this.d.send(id)).catch(error => { if (!(error instanceof TookTooLong)) throw error; });
  }

  /** The Assistant sent this very message in chat, so an open card that offers it doesn't send it again. */
  async sent(agentId: string, text: string): Promise<void> {
    const same = (a: CardAct) => a.state === "held" && a.tool === "send_to_agent" && a.args.agentId === agentId && String(a.args.text).trim() === text.trim();
    if (!(await this.d.store.snapshot()).assistant?.questions.some(q => isOpen(q) && actsOf(q).some(same))) return;
    const at = new Date(this.now()).toISOString();
    await this.d.store.mutateWorkspace(ASSISTANT_KEY, w => { for (const q of w.questions) if (isOpen(q) && actsOf(q).some(same)) { q.acts = actsOf(q).map(a => same(a) ? { ...a, state: "spent" as const, outcome: "it was sent in chat." } : a); closeAsk(q, { at, reason: "Sent in chat.", by: w.mainAgentId }); } });
  }
}

/** One worker per workspace for its agents' cards, so each workspace's presses go one after another. */
export class CardWorkers {
  private workers = new Map<string, CardActs>();
  constructor(private make: (workspaceId: string) => CardActs) {}
  of(workspaceId: string): CardActs {
    let mine = this.workers.get(workspaceId);
    if (!mine) this.workers.set(workspaceId, mine = this.make(workspaceId));
    return mine;
  }
  /** Drops those of workspaces that are archived or gone. One that still runs something stays until it is over. */
  forget(live: ReadonlySet<string>) { for (const [id, worker] of this.workers) if (!live.has(id) && worker.idle) { worker.stop(); this.workers.delete(id); } }
  stop() { for (const worker of this.workers.values()) worker.stop(); }
}

/** The arguments of the dry run itself: a confirm's belong to that call. */
const strip = ({ planId: _p, confirm: _c, dry_run: _d, ...args }: Args): Args => args;
/** Why each part of it didn't happen, one sentence a reason. */
function whys(a: CardAct, end: End): string[] {
  const reasons = [...new Set(end.left.map(l => l.why))];
  return [...reasons.map(why => `Not done: ${named(a.items, end.left.filter(l => l.why === why).map(l => l.key))}. ${why}`), ...(end.lost.length ? [`Nobody knows whether this was done: ${named(a.items, end.lost)}. ${end.cause ?? RESTARTED} Look before anything else.`] : [])];
}
const base = (w: Workspace, of: Question, at: string) => ({ id: nextQuestionId(w.questions), big: null, background: null, links: [], prKey: null, taskId: null, taskRevision: null, askedBy: of.askedBy, askedAt: at, mode: of.mode, answer: null, closed: null, via: "needs_you" as const, follows: of.id });
/** The card for what didn't happen, or for what nobody can tell of: the same again, only if they want it. */
function retryCard(w: Workspace, of: Question, over: readonly { a: CardAct; end: End }[], fresh: readonly FrozenAct[], whole: boolean, lost: boolean, at: string, /** An agent's step: nobody plans it again, so without an "again" there is only the news. */ step = false): Question {
  const option = whole ? actOption(fresh) : "", again = typeof option === "string" ? null : option;
  const done = over.flatMap(o => o.end.done.length ? [`Done: ${named(o.a.items, o.end.done)}.`] : []), what = over.filter(o => o.end.left.length || o.end.lost.length).flatMap(o => o.a.items.filter(i => !o.end.done.includes(i.key)));
  const title = lost ? `Nobody knows whether this was done: ${what[0]!.name}` : `${what.length === 1 ? what[0]!.name[0]!.toUpperCase() + what[0]!.name.slice(1) : `${what.length} things`} didn't happen`;
  const LOOK = "Look there first.", cause = over.find(o => o.end.lost.length)?.end.cause ?? RESTARTED;
  // One thing alone: the title names it, so the text only says why.
  const why = what.length === 1 && !done.length ? [lost ? `${cause} ${LOOK}` : over.flatMap(o => o.end.left)[0]!.why] : over.flatMap(o => whys(o.a, o.end)).map(t => t.replace("Look before anything else.", LOOK));
  // A setting whose new card failed for the same reason again, whatever the values are by now: it isn't offered a third time.
  const about = (t: string) => /^.*? changed since/.exec(t)?.[0] ?? t, setting = over.some(o => workflowChangeOf(o.a)), twice = setting && !lost && !!of.background && why.every(t => of.background!.includes(about(t)));
  const plan = { label: "Plan it again", consequence: "The Assistant makes a new plan and shows it to you." };
  const head = questionTitle(clipText(title, QUESTION_ASK_TITLE_MAX)), said = clipText([...done, ...why, ...(twice ? [SET_IT_THERE] : [])].join("\n"), 1900);
  // Beside its buttons a card says what they are about, and why under it (stepCard, server/pr-steps-gate.ts).
  if ((step && !again) || twice) return { ...base(w, of, at), title: head, question: head, background: said, options: [{ letter: "A", label: "OK" }], recommend: null };
  return {
    ...base(w, of, at), title: head, question: head, background: said,
    options: [{ letter: "A", ...(again ? { ...again, ...(setting ? { consequence: clipText([STAYS, again.consequence].filter(Boolean).join(" "), 600) } : {}), ...(lost ? { label: clipText(`Again: ${again.label}`, 200) } : {}) } : plan) }, { letter: "B", label: "Leave it" }], recommend: lost ? "B" : "A", ...(again ? { acts: fresh.map((a): CardAct => ({ ...a, letter: "A", state: "held" })) } : {}),
  };
}

/** The Assistant's decisions with what their options do (`withPlans`): a start's plan, or any other dry run of its own. */
export async function cardDecisions<D extends Parameters<typeof withPlans>[0][number]>(decisions: readonly D[], context: string | undefined, from: { start(id: string): FrozenPlan; other(id: string): { tool: string; args: Args } | null; acts: Pick<CardActs, "freeze"> }): Promise<D[]> {
  const acts = new Map<string, FrozenAct>();
  for (const id of new Set(decisions.flatMap(d => d.options?.flatMap(o => o.approves ?? []) ?? []))) {
    const plan = from.other(id);
    if (plan) acts.set(id, await from.acts.freeze(id, plan.tool, plan.args));
  }
  return withPlans(decisions, context, id => { const act = acts.get(id); return act ? { act } : from.start(id); });
}
