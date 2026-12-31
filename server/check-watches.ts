import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { WriteBehind } from "./write-behind";
import type { MessageQueue, Resolution } from "./message-queue";
import type { State, Workspace } from "../shared/model";
import { routedVerdictText, toldState } from "../shared/coordination";
import { repairAgentOf } from "../shared/owner-repairs";
import { queueTask } from "../shared/send-decision";
import { queueRepairer } from "./tasks";
import { writeFileAtomic } from "./atomic-write";
import { rollupReceipt, type RollupReceipt } from "../shared/turn-checks.mjs";
import { WATCHES_PER_AGENT, HEARD_KEEP, checkWatchFileSchema, coveredByRepair, forgetHeard, heardBy, heardKey, repairTellsMore, stillHeard, watchVerdict, type CheckWatch, type HeardResult, type ToldResult, type Verdict } from "../shared/check-watch";
import type { OutsideReads } from "./tell-outside";
import { deployState } from "../shared/follow-up";
import { parseBranchRef } from "../shared/forge";
import { TELLS_PER_AGENT, endSign, eventsOf, judgeBranch, judgePr, oldBranchPr, problemsOf, tellOver, tellSchema, tellText, type AnswerKind, type Tell, type TellAnswer, type TellEnd, type TellEvent } from "../shared/tell-me";
import { routedVerdictLine } from "../shared/agent-text.mjs";
import { z } from "zod";

export const WATCH_FILE = "check-watches.json";
/** Verdicts about one head: a held one is dropped when the PR's head moved before it went out. */
const HEAD_VERDICTS = new Set<Verdict["kind"]>(["passed", "failed", "cancelled", "unreported", "conflict", "stack-waits", "queue-waits", "queue-stuck"]);
export const checksItemId = (w: Pick<CheckWatch, "agentId" | "id">) => `checks:${w.agentId}:${w.id}`;

const tellItemId = (t: Pick<Tell, "agentId" | "id" | "tries">) => `checks:${t.agentId}:${t.id}:${t.tries}`;

/** The results a later wait doesn't say again (invariant 876.4). */
const isGreen = (kind: string | undefined): kind is "passed" | "queue-waits" | "stack-waits" => kind === "passed" || kind === "queue-waits" || kind === "stack-waits";

const heardOfVerdict = (v: Verdict, text: string): HeardResult | null => !v.head ? null : isGreen(v.kind) ? { kind: v.kind, head: v.head, text } : v.kind === "failed" ? { kind: "failed", head: v.head, text, checks: v.failed, finished: !v.running } : null;
/** The failure the agent heard named every check a waiting one names, and said the rest finished if that one does. Unknown is no: a repeat is better than a lost message. */
const saysAsMuch = (heard: HeardResult, ref: Record<string, string | undefined>): boolean =>
  !!ref.failed && (JSON.parse(ref.failed) as string[]).every(name => heard.checks?.includes(name)) && (ref.rest === "running" || !!heard.finished);

/** What the channel needs to know about the agent when the message goes: nothing here loads it. */
export type WatchAgent = { status: string; archived: boolean; workspaceId: string | null } | null;

/**
 * Wait for checks (docs/wait-for-checks.md; shared/check-watch.ts holds the rules). The watches live in memory and
 * save behind the reply (an-ack-never-waits-on-the-disk). `evaluate` runs after each engine pass on the state that pass
 * wrote, so a watch costs no GitHub read of its own (waiting-for-checks-adds-no-github-read): its PR only counts as
 * due at the running-checks cadence (`watched`). A verdict becomes one `checks` message on the queue
 * (a-message-is-saved-before-sent-and-arrives-once), sent even when Paseo unloaded the requesting agent
 * (a-requested-verdict-reopens-an-unloaded-agent), and never beside a repair that carries the same failure
 * (a-waited-for-failure-is-sent-once).
 */
export class CheckWatches {
  private value: CheckWatch[] | null = null;
  /** The green result, or the failure, each agent last heard per PR (a-result-is-told-once-and-a-merge-always). Set once `load` has run. */
  private heard: ToldResult[] = [];
  /** tell_me_when's waits (shared/tell-me.ts), several PRs each. Set once `load` has run. */
  private tells: Tell[] = [];
  readonly persist: WriteBehind<{ version: 1; watches: CheckWatch[]; told: ToldResult[]; tells?: Tell[] }>;
  private queue: MessageQueue | null = null;
  /** Fired verdicts (for tests and the docs' counts). */
  readonly fired: { watch: CheckWatch; verdict: Verdict; sent: boolean; why: string }[] = [];
  constructor(readonly directory: string, private deps: {
    snapshot: () => Promise<State>;
    /** When the PR's content last changed (or Follow-up first saw it), from the reads already made; null: unknown. */
    quietSince?: (prKey: string) => number | null;
    /** Since when no read of the PR worked, from the same reads; null: the last one did. */
    unreadSince?: (prKey: string) => number | null;
    /** When the PR's newest read that worked was asked, from the same reads; null: none yet. */
    readAt?: (prKey: string) => number | null;
    agent: (agentId: string) => Promise<WatchAgent>;
    /** A wait is over, whether or not a message says so: what an in-progress answer waited for (Engine.waitEnded). */
    ended?: (watch: Pick<CheckWatch, "agentId" | "workspaceId" | "prKey">) => Promise<void>;
    /** PRs and branches a wait names and no workspace follows: read for the wait alone (a-wait-follows-nothing). */
    outside?: Pick<OutsideReads, "pr" | "branch" | "look" | "read">;
    now?: () => number;
  }) {
    this.persist = new WriteBehind({ path: join(directory, WATCH_FILE), encode: v => JSON.stringify(v), forget: () => { this.value = null; this.tells = []; this.heard = []; } });
  }
  private now(): number { return (this.deps.now ?? Date.now)(); }
  async flush(): Promise<void> { await this.persist.flush(); }
  private async load(): Promise<CheckWatch[]> {
    if (this.value) return this.value;
    let file: { watches: CheckWatch[]; told: ToldResult[] }; let tells: Tell[] = [];
    try {
      const raw = JSON.parse(await this.persist.read());
      file = checkWatchFileSchema.parse(raw);
      tells = z.array(tellSchema).catch([]).parse(raw.tells ?? []);
    }
    catch { file = { watches: [], told: [] }; } // A lost file costs the agent a call again, never a broken worker.
    // A worker that stopped mid-answer left the flag on: the call it belonged to is gone, so the watch messages now.
    if (!this.value) { this.heard = file.told; this.tells = tells.map(t => t.answering ? { ...t, answering: false } : t); this.value = file.watches.map(w => w.answering ? { ...w, answering: false } : w); }
    return this.value;
  }
  private save(watches: CheckWatch[]): void {
    this.value = watches;
    this.persist.set({ version: 1, watches, told: this.heard, ...(this.tells.length ? { tells: this.tells } : {}) });
  }
  private saveTells(tells: Tell[]): void { this.tells = tells; this.save(this.value ?? []); }
  private heardOf(agentId: string, prKey: string): HeardResult | undefined {
    return this.heard.find(t => t.agentId === agentId && t.prKey === prKey)?.result;
  }
  /** The agent heard this result of the PR: a green one or a failure is kept for its next wait, any other makes the next green news again. */
  private async hears(agentId: string, prKey: string, result: HeardResult | null): Promise<void> {
    const watches = await this.load();
    const had = this.heardOf(agentId, prKey);
    if (!had && !result) return;
    const from = this.now() - HEARD_KEEP.ms;
    this.heard = [...this.heard.filter(t => !(t.agentId === agentId && t.prKey === prKey) && Date.parse(t.at) > from), ...(result ? [{ agentId, prKey, at: new Date(this.now()).toISOString(), result: { ...result, text: result.text.slice(0, 2000) } }] : [])].slice(-HEARD_KEEP.max);
    this.save(watches);
  }
  /** What a read taught a wait: a failure its check runs again after is forgotten for the agent's next waits too. */
  private learned(watch: CheckWatch, next: CheckWatch): CheckWatch { this.ranAgain(watch.agentId, watch.prKey, watch.told, next.told); return next; }
  /** The same for tell_me_when's wait, PR by PR. */
  private learnedTell(tell: Tell, next: Tell): Tell {
    for (const p of next.prs) this.ranAgain(tell.agentId, p.prKey, tell.prs.find(x => x.prKey === p.prKey)?.told, p.told);
    return next;
  }
  private ranAgain(agentId: string, prKey: string, before: HeardResult | undefined, after: HeardResult | undefined): void {
    const again = before?.kind === "failed" && after ? (before.checks ?? []).filter(name => !after.checks?.includes(name)) : [];
    if (again.length) this.heard = this.heard.map(t => t.agentId === agentId && t.prKey === prKey && t.result.kind === "failed" && t.result.head === before!.head
      ? { ...t, result: { ...t.result, checks: t.result.checks?.filter(name => !again.includes(name)) } } : t);
  }
  async list(agentId?: string): Promise<CheckWatch[]> {
    const all = await this.load();
    return agentId ? all.filter(w => w.agentId === agentId) : all;
  }
  /** Every open wait for checks, by PR, tell_me_when's too: what keeps a task's reminders and closes quiet. A wait of days for a person's approval isn't one. */
  async forChecks(): Promise<Pick<CheckWatch, "agentId" | "prKey" | "until">[]> {
    return [...await this.load(), ...this.tells.filter(t => t.events.includes("checks")).flatMap(t => t.prs.filter(p => !parseBranchRef(p.prKey)).map(p => ({ agentId: t.agentId, prKey: p.prKey, until: t.until })))];
  }
  /** The PRs tell_me_when waits on: the engine reads these in a resting workspace too, and nothing else there; those no workspace follows are `outsideKeys`. */
  awaited(): ReadonlySet<string> { return new Set(this.tells.flatMap(t => t.prs.flatMap(p => p.workspaceId ? p.prKey : []))); }
  /** PRs waited for that no workspace follows: github.ts keeps what it remembers of them as long as the wait lasts. */
  outsideKeys(): string[] { return this.tells.flatMap(t => t.prs.flatMap(p => p.workspaceId || parseBranchRef(p.prKey) ? [] : p.prKey)); }
  async listTells(agentId?: string): Promise<Tell[]> {
    await this.load();
    return agentId ? this.tells.filter(t => t.agentId === agentId) : this.tells;
  }
  /**
   * PR key -> when its oldest watch began: github.ts reads it at the running-checks cadence, and once after that time. A
   * wait only for an approval or a merge asks for that one read, then the PR keeps its own cadence for as long as it lasts.
   */
  watched(): Map<string, number> {
    const out = new Map<string, number>();
    const add = (key: string, from: string) => { const at = Date.parse(from); out.set(key, Math.min(out.get(key) ?? at, at)); };
    for (const w of this.value ?? []) add(w.prKey, w.createdAt);
    for (const t of this.tells) for (const p of t.prs) if (!parseBranchRef(p.prKey) && (t.events.includes("checks") || (this.deps.readAt?.(p.prKey) ?? 0) < Date.parse(t.createdAt))) add(p.prKey, t.createdAt);
    return out;
  }
  /** One watch per agent and PR: asking again restarts its clock and keeps what it learned. */
  async add(input: { agentId: string; workspaceId: string; prKey: string; url: string; ms: number }): Promise<CheckWatch> {
    const watches = await this.load();
    const at = new Date(this.now());
    const existing = watches.find(w => w.agentId === input.agentId && w.prKey === input.prKey);
    if (!existing && watches.filter(w => w.agentId === input.agentId).length >= WATCHES_PER_AGENT) throw new Error(`You already wait on ${WATCHES_PER_AGENT} PRs. End your turn; Follow-up messages you as each finishes.`);
    const heard = this.heardOf(input.agentId, input.prKey);
    const watch: CheckWatch = { id: existing?.id ?? randomUUID(), agentId: input.agentId, workspaceId: input.workspaceId, prKey: input.prKey, url: input.url,
      createdAt: at.toISOString(), until: new Date(at.getTime() + input.ms).toISOString(), answering: true, runningHead: existing?.runningHead ?? null, ...(heard ? { [heardKey(heard)]: heard } : {}) };
    this.save([...watches.filter(w => w !== existing), watch]);
    return watch;
  }
  /**
   * What the tool call's reply says, once its watches are answered (a-result-is-told-once-and-a-merge-always): `done`,
   * its verdicts, count as heard. Returns, by PR key, the results heard before that still stand, for the reply to
   * repeat; one that can't be repeated is forgotten by its wait, which then says how the checks end.
   */
  async replied(agentId: string, workspaceId: string, done: readonly { pr: string; result: string; text: string; verdict: Verdict }[], waiting: readonly string[]): Promise<Map<string, HeardResult>> {
    const w = (await this.deps.snapshot()).workspaces.find(w => w.id === workspaceId);
    for (const d of done) {
      await this.hears(agentId, d.pr, heardOfVerdict(d.verdict, d.text)); // as the reply says it, whatever was read since
      if (w?.mainAgentId === agentId && (d.result === "merged" || w.prRoutes?.[d.pr])) await this.told(agentId, d.pr, d.result);
    }
    const repeats = new Map<string, HeardResult>();
    const watches = await this.load();
    const next = watches.map(x => {
      const had = heardBy(x);
      if (x.agentId !== agentId || !had || had.kind === "failed" || !waiting.includes(x.prKey)) return x;
      if (stillHeard(x, w?.prs.find(p => p.key === x.prKey))) { repeats.set(x.prKey, had); return x; }
      return forgetHeard(x);
    });
    if (next.some((x, i) => x !== watches[i])) this.save(next);
    return repeats;
  }
  /** Ends the tool call's hold: a verdict it reported itself ends the watch; otherwise the watch messages later, with what the call's own read `learned`, unless it was replaced meanwhile. */
  async answered(id: string, ended: boolean, learned?: { watch: CheckWatch; next: CheckWatch }): Promise<void> {
    const watches = await this.load();
    const next = ended ? watches.filter(w => w.id !== id) : watches.map(w => w.id === id && w.answering ? { ...(learned?.watch === w ? this.learned(w, learned.next) : w), answering: false } : w);
    if (next.length !== watches.length || next.some((w, i) => w !== watches[i])) this.save(next);
  }
  async cancel(agentId: string, prKey?: string): Promise<number> {
    const watches = await this.load();
    const next = watches.filter(w => !(w.agentId === agentId && (!prKey || w.prKey === prKey)));
    // Its message may be on the queue: the channel finds the wait gone and drops it.
    const gone = new Set(watches.filter(w => !next.includes(w)).map(w => w.prKey));
    const tells = this.tells.flatMap(t => {
      if (t.agentId !== agentId || prKey && !t.prs.some(p => p.prKey === prKey)) return [t];
      const prs = prKey ? t.prs.filter(p => p.prKey !== prKey) : [];
      for (const p of t.prs) if (!prs.includes(p)) gone.add(p.prKey);
      return prs.length ? [{ ...t, prs }] : [];
    });
    if (gone.size) { this.tells = tells; this.save(next); }
    return gone.size;
  }
  // ---- tell_me_when -------------------------------------------------------------------------------------------------
  /** A new wait. The same question asked again (same PRs, same events) replaces the first: its clock and note are the new ones. */
  async tell(input: { agentId: string; events: TellEvent[]; note: string | null; ms: number; prs: { prKey: string; workspaceId: string; url: string; noLive?: true }[] }): Promise<Tell> {
    await this.load();
    const same = (t: Tell) => t.agentId === input.agentId && String([...t.events].sort()) === String([...input.events].sort()) && String(t.prs.map(p => p.prKey).sort()) === String(input.prs.map(p => p.prKey).sort());
    const rest = this.tells.filter(t => !same(t));
    if (rest.filter(t => t.agentId === input.agentId).length >= TELLS_PER_AGENT) throw new Error(`You already have ${TELLS_PER_AGENT} waits. End your turn; Follow-up messages you as each ends, or cancel the ones you no longer need.`);
    const at = this.now();
    const tell: Tell = { id: randomUUID(), agentId: input.agentId, createdAt: new Date(at).toISOString(), until: new Date(at + input.ms).toISOString(), events: input.events, note: input.note, answering: true, tries: 0, sending: false, prs: input.prs.map(p => {
      // A failure it already heard isn't said again while the rest runs (invariant 876.5).
      const had = input.events.includes("checks") ? this.heardOf(input.agentId, p.prKey) : undefined;
      return { ...p, runningHead: null, known: [], ...(had?.kind === "failed" ? { told: had } : {}) };
    }) };
    this.saveTells([...rest, tell]);
    return tell;
  }
  /** A PR of a wait as last read: in its workspace, in the one it moved to, or outside them all. */
  private seen(state: State, p: Tell["prs"][number]) {
    const holding = state.workspaces.filter(w => w.enable_tracking && !w.archived && w.prs.some(x => x.key === p.prKey));
    const w = holding.find(x => x.id === p.workspaceId) ?? holding[0];
    return { w, pr: w ? w.prs.find(x => x.key === p.prKey) : p.workspaceId ? undefined : this.deps.outside?.pr(p.prKey) };
  }
  /** Every PR of a wait against the stored state. A PR that moved to another workspace is found there. */
  private judge(tell: Tell, state: State): { answers: TellAnswer[]; next: Tell; end: TellEnd | null } {
    const now = this.now();
    const judged = tell.prs.map(p => {
      if (parseBranchRef(p.prKey)) { const b = this.deps.outside?.branch(p.prKey); return judgeBranch(tell, p, b?.prs ?? null, !!b?.unread); }
      const { w, pr } = this.seen(state, p);
      const at = w && w.id !== p.workspaceId ? { ...p, workspaceId: w.id } : p;
      return judgePr(tell, at, pr, { now, live: pr && deployState(pr, now), quietSince: this.deps.quietSince?.(p.prKey), unreadSince: this.deps.unreadSince?.(p.prKey), readAt: this.deps.readAt?.(p.prKey),
        repairer: w && (() => queueRepairer(state.workspaces, w, p.prKey, tell.agentId, now)), covered: (kind, tells) => !!w && this.repaired({ ...w, batches: w.batches.filter(tells), ownerRepairs: w.ownerRepairs?.filter(tells) }, tell, p.prKey, kind) });
    });
    const answers = judged.map(j => j.answer);
    const next = judged.some((j, i) => j.next !== tell.prs[i]) ? { ...tell, prs: judged.map(j => j.next) } : tell;
    return { answers, next, end: tellOver(tell, answers, now) };
  }
  /** a-waited-for-failure-is-sent-once: the agent gets this problem as its repair. */
  private repaired(w: Workspace, tell: Tell, prKey: string, kind: AnswerKind): boolean {
    const kinds = kind === "failed" || kind === "queue-stuck" ? ["checks"] : kind === "conflict" ? ["conflict", "restack"] : kind === "changes" ? ["review"] : [];
    if (!kinds.length) return false;
    const of = kind === "queue-stuck" ? { ...w, ownerRepairs: w.ownerRepairs?.filter(r => r.tasks.some(queueTask)) } : w;
    return coveredByRepair(of, tell.agentId, prKey, tell.createdAt, kinds);
  }
  /** What the message adds about a PR that isn't the agent's to repair (pr-events-go-to-the-pr-owner). */
  private who(tell: Tell, state: State): (a: TellAnswer) => string | null {
    return a => {
      const w = state.workspaces.find(x => x.id === tell.prs.find(p => p.prKey === a.prKey)?.workspaceId);
      if (!w || a.state !== "wrong") return null;
      if (w.mainAgentId !== tell.agentId && !w.contributorAgentIds?.includes(tell.agentId)) return `It is the workspace "${w.title}"'s PR, so its fix is theirs.`;
      const route = w.prRoutes?.[a.prKey] ?? (a.kind === "queue-stuck" ? null : repairAgentOf(w, a.prKey));
      return route && route.agentId !== tell.agentId ? routedVerdictLine(route.title ?? "its own agent", ["failed", "conflict", "changes"].includes(a.kind)) : null;
    };
  }
  /**
   * The tool call's own answer: over already (its text), or what it waits for. A problem that is there while it asks for
   * an approval or a merge is said now and doesn't end the wait.
   */
  async answerTell(id: string): Promise<{ end: TellEnd | null; text: string; answers: TellAnswer[]; standing: string[] } | null> {
    await this.load();
    const tell = this.tells.find(t => t.id === id);
    if (!tell) return null;
    const state = await this.deps.snapshot();
    const standing: string[] = [];
    const asked: Tell = { ...tell, prs: tell.prs.map(p => {
      const pr = parseBranchRef(p.prKey) ? undefined : this.seen(state, p).pr;
      const there = pr ? problemsOf(pr, eventsOf(tell, p)) : [];
      for (const x of there) standing.push(`${p.prKey}: ${x.text}`);
      return there.length ? { ...p, known: there.map(x => x.sig) } : p;
    }) };
    for (const p of tell.prs) { const old = parseBranchRef(p.prKey) && oldBranchPr(tell, p.prKey, this.deps.outside?.branch(p.prKey).prs ?? null); if (old) standing.push(old); }
    const { answers, next, end } = this.judge(asked, state);
    this.learnedTell(asked, next);
    this.saveTells(this.tells.flatMap(t => t.id !== id ? [t] : end ? [] : [{ ...next, answering: false }]));
    for (const [i, a] of answers.entries()) if (!end && a.state === "waiting" && a.head && next.prs[i]!.told?.head === a.head && next.prs[i]!.told!.checks?.length && !next.prs[i]!.known.some(k => k.startsWith("failed:")))
      standing.push(`${a.prKey}: ${next.prs[i]!.told!.checks!.join(", ")} failed on this commit, as you know; the message comes when another check fails or the rest finish`);
    if (end) for (const a of answers) { await this.heardMerge(tell, state, a); await this.heardFailure(tell, a, a.failed); }
    return { end, text: end ? tellText(tell, end, answers, this.who(tell, state)) : "", answers, standing };
  }
  /** Reads what a new wait names and no workspace follows. Later looks come with the engine's passes. */
  async readOutside(id: string): Promise<void> {
    const keys = this.tells.find(t => t.id === id)?.prs.filter(p => !p.workspaceId && !parseBranchRef(p.prKey)).map(p => p.prKey) ?? [];
    if (keys.length) await this.deps.outside?.read(keys, this.watched());
  }
  /** The branches among these whose repository can't be read: nothing is watched there. */
  async readBranches(keys: string[]): Promise<string[]> {
    const outside = this.deps.outside; if (!outside) return keys;
    await outside.read(keys, new Map());
    return keys.filter(k => { const b = outside.branch(k); return b.unread && !b.prs; });
  }
  /** A main agent that heard of its own workspace's merge here doesn't hear it again in its roll-up. */
  private async heardMerge(tell: Tell, state: State, a: TellAnswer | undefined): Promise<void> {
    if (a?.kind !== "merged") return;
    const w = state.workspaces.find(x => x.id === tell.prs.find(p => p.prKey === a.prKey)?.workspaceId);
    if (w?.mainAgentId === tell.agentId) await this.told(tell.agentId, a.prKey, "merged");
  }
  /** What a wait for checks said of a failure counts as heard, for the agent's next wait of either tool; a later result ends that. */
  private async heardFailure(tell: Tell, a: TellAnswer | undefined, checks: string[] | undefined): Promise<void> {
    if (!a || !tell.events.includes("checks")) return;
    if (checks && a.head) await this.hears(tell.agentId, a.prKey, { kind: "failed", head: a.head, text: a.text, checks });
    else if (a.state === "met" && this.heardOf(tell.agentId, a.prKey)?.kind === "failed") await this.hears(tell.agentId, a.prKey, null);
  }
  /** After a pass: each wait whose PRs it read (or whose limit passed). One that is over becomes one message, and stays until that arrived. */
  private async evaluateTells(ids?: ReadonlySet<string>): Promise<void> {
    if (!ids) await this.deps.outside?.look(this.tells, this.watched()).catch(error => console.warn(`[follow-up] couldn't read what a wait names outside the workspaces: ${error instanceof Error ? error.message : String(error)}`));
    if (!this.tells.length) return;
    await this.unstick();
    const state = await this.deps.snapshot();
    for (const tell of this.tells) {
      if (tell.answering || tell.sending || ids && !tell.prs.some(p => ids.has(p.workspaceId)) && this.now() < Date.parse(tell.until)) continue;
      const { answers, next, end } = this.judge(tell, state);
      if (!end) { if (next !== tell) this.saveTells(this.tells.map(t => t === tell ? this.learnedTell(tell, next) : t)); continue; }
      const agent = await this.deps.agent(tell.agentId).catch(() => null);
      // Asked again or cancelled meanwhile: that call has it.
      if (!this.tells.includes(tell)) continue;
      if (agent?.archived) { this.saveTells(this.tells.filter(t => t !== tell)); continue; }
      if (!this.queue) continue;
      const sent: Tell = { ...next, sending: true, tries: tell.tries + 1 };
      this.saveTells(this.tells.map(t => t === tell ? sent : t));
      this.queue.enqueue({ id: tellItemId(sent), kind: "checks", key: agent?.workspaceId ?? (tell.prs[0]!.workspaceId || tell.agentId), ref: { agentId: tell.agentId, prKey: answers[0]!.prKey, tell: tell.id, tries: String(sent.tries), sign: endSign(end, answers), ...(answers.some(a => a.failed) ? { failed: JSON.stringify(Object.fromEntries(answers.flatMap(a => a.failed ? [[a.prKey, a.failed]] : []))) } : {}) },
        messageId: `tell-${tell.id}-${sent.tries}`, text: tellText(sent, end, answers, this.who(sent, state)), priority: "now", state: "queued" });
    }
  }
  /**
   * A wait whose message is on the queue no more, without the wait having heard how it ended (a lost queue file, a stop in
   * between), is settled as the queue says, or waits again. One whose message failed (its agent's conversation is gone, or it was stopped)
   * is left to the developer's Resend until its limit; the limit gets one message more, and then the wait is over.
   */
  private async unstick(): Promise<void> {
    if (!this.queue) return;
    for (const tell of this.tells.filter(t => t.sending)) {
      const item = this.queue.get(tellItemId(tell)), state = item?.state;
      if (state === "queued" || state === "sending" || state === "uncertain" || state === "failed" && this.now() < Date.parse(tell.until)) continue;
      if (item && (state !== "failed" || Date.parse(item.createdAt) >= Date.parse(tell.until))) { await this.tellSettled(item.ref, state === "sent"); continue; }
      this.saveTells(this.tells.map(t => t === tell ? { ...t, sending: false } : t));
    }
  }
  /** Right before a wait's message goes: does it still say what is so? A head that moved or an approval taken back puts the wait back. */
  private async tellStands(ref: Record<string, string>): Promise<string | null> {
    await this.load();
    const tell = this.tells.find(t => t.id === ref.tell && String(t.tries) === ref.tries);
    if (!tell) return "The agent no longer waits for this.";
    const { answers, end } = this.judge(tell, await this.deps.snapshot());
    if (endSign(end, answers) === ref.sign) return null;
    this.saveTells(this.tells.map(t => t === tell ? { ...t, sending: false } : t));
    return "It changed before this was sent, so Follow-up looks again.";
  }
  private async tellSettled(ref: Record<string, string>, sent: boolean): Promise<void> {
    await this.load();
    const tell = this.tells.find(t => t.id === ref.tell && t.sending && String(t.tries) === ref.tries);
    if (!tell) return;
    const state = await this.deps.snapshot();
    const { answers } = this.judge(tell, state);
    this.saveTells(this.tells.filter(t => t !== tell));
    // The names the message said: another check may have failed since.
    const failed = ref.failed ? JSON.parse(ref.failed) as Record<string, string[]> : {};
    for (const p of tell.prs) {
      const a = answers.find(a => a.prKey === p.prKey);
      if (sent) { await this.heardMerge(tell, state, a); await this.heardFailure(tell, a, failed[p.prKey]); }
      if (p.workspaceId && tell.events.includes("checks")) await this.deps.ended?.({ agentId: tell.agentId, workspaceId: p.workspaceId, prKey: p.prKey });
    }
  }
  /** A held verdict went stale: the agent keeps waiting on the PR until the original limit, unless it already waits again. */
  private async rearm(r: { agentId: string; workspaceId: string; prKey: string; url: string; until: string }): Promise<void> {
    const watches = await this.load();
    const at = this.now();
    if (watches.some(w => w.agentId === r.agentId && w.prKey === r.prKey) || !(Date.parse(r.until) > at)) return;
    this.save([...watches, { id: randomUUID(), ...r, createdAt: new Date(at).toISOString(), answering: false, runningHead: null }]);
  }
  /** The verdict for one watch now, from the stored PR (the tool's immediate answer). */
  async check(watch: CheckWatch): Promise<ReturnType<typeof watchVerdict>> {
    const state = await this.deps.snapshot();
    const w = state.workspaces.find(x => x.id === watch.workspaceId);
    return watchVerdict(watch, w?.prs.find(p => p.key === watch.prKey), this.now(), this.deps.quietSince?.(watch.prKey) ?? null, this.deps.unreadSince?.(watch.prKey) ?? null, this.deps.readAt?.(watch.prKey) ?? null, w && (() => queueRepairer(state.workspaces, w, watch.prKey, watch.agentId, this.now())));
  }
  /**
   * After an engine pass: every watch on those workspaces (all when `ids` is absent) against the state the pass left.
   * Pure reads of the snapshot; a verdict saves one queue item and drops the watch. Watches whose tool call is still
   * answering are left to it.
   */
  async evaluate(ids?: ReadonlySet<string>): Promise<void> {
    const watches = await this.load();
    await this.evaluateTells(ids);
    if (!watches.length) return;
    const state = await this.deps.snapshot();
    const now = this.now();
    const changed = new Map<CheckWatch, CheckWatch | null>();
    for (const watch of watches) {
      if (watch.answering || ids && !ids.has(watch.workspaceId)) continue;
      const w = state.workspaces.find(x => x.id === watch.workspaceId);
      const pr = w && w.enable_tracking && !w.archived ? w.prs.find(p => p.key === watch.prKey) : undefined;
      const { fire, next: updated } = watchVerdict(watch, pr, now, this.deps.quietSince?.(watch.prKey) ?? null, this.deps.unreadSince?.(watch.prKey) ?? null, this.deps.readAt?.(watch.prKey) ?? null, w && (() => queueRepairer(state.workspaces, w, watch.prKey, watch.agentId, now)));
      if (!fire && updated === watch) continue;
      changed.set(watch, fire ? null : this.learned(watch, updated));
      if (!fire) continue;
      if (fire.quiet) { this.fired.push({ watch, verdict: fire, sent: false, why: "nothing new" }); continue; }
      // News since the last result: what a later wait may leave out is set again only when this message arrives.
      await this.hears(watch.agentId, watch.prKey, null);
      await this.deliver(watch, fire, w);
      if (fire.kind === "merged" && w?.mainAgentId === watch.agentId) await this.told(watch.agentId, watch.prKey, "merged");
    }
    // A wait that began or was cancelled while a message was being queued stays as that call left it.
    if (changed.size) this.save((await this.load()).flatMap(w => changed.has(w) ? changed.get(w) ?? [] : [w]));
    for (const [watch, next] of changed) if (!next) await this.deps.ended?.(watch);
  }
  private async deliver(watch: CheckWatch, verdict: Verdict, w: Workspace | undefined): Promise<void> {
    // Another repair the PR's own agent has says nothing of a stuck queue.
    const stuck = verdict.kind === "queue-stuck";
    const tells = (r: Parameters<typeof repairTellsMore>[2]) => repairTellsMore(watch, verdict, r, watch.prKey);
    if ((verdict.kind === "failed" || stuck) && w && coveredByRepair(stuck ? { ...w, ownerRepairs: w.ownerRepairs?.filter(r => r.tasks.some(queueTask)) } : { ...w, batches: w.batches.filter(tells), ownerRepairs: w.ownerRepairs?.filter(tells) }, watch.agentId, watch.prKey, watch.createdAt)) {
      // The repair says it: a wait that begins while the rest runs doesn't answer with it again.
      if (!stuck && verdict.head) await this.hears(watch.agentId, watch.prKey, heardOfVerdict(verdict, verdict.text));
      this.fired.push({ watch, verdict, sent: false, why: "repair" }); return;
    }
    if (!w || w.archived) { this.fired.push({ watch, verdict, sent: false, why: "workspace archived" }); return; }
    // Archived: the watch ends with nothing sent. Unknown keeps the message; the channel checks again when it goes.
    const agent = await this.deps.agent(watch.agentId).catch(() => null);
    if (agent?.archived) { this.fired.push({ watch, verdict, sent: false, why: "archived" }); return; }
    if (!this.queue) { this.fired.push({ watch, verdict, sent: false, why: "no queue" }); return; }
    // A verdict about a head (HEAD_VERDICTS) names it, so the send can tell when the PR moved on (resolve).
    const head: Record<string, string> = HEAD_VERDICTS.has(verdict.kind) && verdict.head ? { head: verdict.head, until: watch.until, verdict: verdict.kind, ...(verdict.kind === "failed" ? { failed: JSON.stringify(verdict.failed), rest: verdict.running ? "running" : "finished" } : {}) } : {};
    // pr-events-go-to-the-pr-owner: a coordinator's PR says who has it, so the agent that asked doesn't fix it too.
    const route = w.prRoutes?.[watch.prKey] ?? (stuck ? null : repairAgentOf(w, watch.prKey)) ?? undefined;
    this.queue.enqueue({ id: checksItemId(watch), kind: "checks", key: watch.workspaceId, ref: { agentId: watch.agentId, workspaceId: watch.workspaceId, prKey: watch.prKey, ...head },
      messageId: `checks-${watch.id}-${Date.parse(watch.createdAt).toString(36)}`, text: routedVerdictText(verdict.text, verdict.kind, route, watch.agentId), priority: "now", state: "queued" });
    this.fired.push({ watch, verdict, sent: true, why: "queued" });
    if (w.prRoutes?.[watch.prKey] && watch.agentId === w.mainAgentId) await this.told(watch.agentId, watch.prKey, verdict.kind);
  }
  /** The main agent heard a merge, or a routed PR's state, from its own wait: its roll-up doesn't say it again (hook-state/rollup-<agent>.json). */
  private async told(agentId: string, prKey: string, kind: string): Promise<void> {
    const state = toldState(kind), merged = kind === "merged";
    if (!state && !merged || !/^[\w-]+$/.test(agentId)) return;
    const path = join(this.directory, "hook-state", `rollup-${agentId}.json`);
    const said = await readFile(path, "utf8").then(t => JSON.parse(t) as RollupReceipt).catch((): RollupReceipt => ({}));
    // 876.2: the finished tasks and the merges the agent heard of stay heard.
    await writeFileAtomic(path, JSON.stringify(rollupReceipt(said, { ...(state ? { prs: { ...said.prs, [prKey]: state } } : {}), ...(merged ? { merged: { [prKey]: new Date(this.now()).toISOString() } } : {}) }, this.now())), { mode: 0o600, mkdir: true }).catch(() => undefined);
  }
  /** The queue's `checks` channel: the agent is resolved when the message goes, Paseo reopens unloaded agents; archived targets cancel. */
  attachQueue(queue: MessageQueue): void {
    this.queue = queue;
    queue.register("checks", {
      resolve: async (item): Promise<Resolution> => {
        if (item.ref.tell) {
          let agent: WatchAgent;
          try { agent = await this.deps.agent(item.ref.agentId!); }
          catch { return { defer: "Paseo unreachable" }; }
          if (!agent || agent.archived) return { cancel: "The agent was archived, so this wasn't sent." };
          if (item.state === "queued" && ["running", "initializing"].includes(agent.status)) return { defer: "waits for the agent's turn to end" };
          const stale = item.state === "queued" ? await this.tellStands(item.ref) : null;
          return stale ? { cancel: stale } : { target: { workspaceId: agent.workspaceId, recipients: [item.ref.agentId!] } };
        }
        const w = (await this.deps.snapshot()).workspaces.find(w => w.id === item.ref.workspaceId);
        if (!w || w.archived) return { cancel: "The workspace was archived, so the checks result wasn't sent." };
        let agent: WatchAgent;
        try { agent = await this.deps.agent(item.ref.agentId!); }
        catch { return { defer: "Paseo unreachable" }; }
        if (!agent || agent.archived) return { cancel: "The agent was archived, so the checks result wasn't sent." };
        // checks-belong-to-the-current-head: a verdict held for a busy turn whose PR has a new head since says nothing
        // about it. It is never sent; the wait goes on to the new head (the agent's own new wait, or this one again).
        const pr = item.state === "queued" && item.ref.head ? w.prs.find(p => p.key === item.ref.prKey)?.snapshot : null;
        const current = pr?.head;
        if (current && current !== item.ref.head) {
          await this.rearm({ agentId: item.ref.agentId!, workspaceId: item.ref.workspaceId!, prKey: item.ref.prKey!, url: pr?.url ?? "", until: item.ref.until ?? "" });
          return { cancel: `The PR's head moved from ${item.ref.head!.slice(0, 7)} to ${current.slice(0, 7)} before this was sent, so Follow-up waits on the new head instead.` };
        }
        // Held for a busy turn whose own wait_for_checks call answered with this same result meanwhile (invariant 876.4).
        const heard = this.heardOf(item.ref.agentId!, item.ref.prKey ?? "");
        if (item.state === "queued" && heard && heard.kind === item.ref.verdict && heard.head === item.ref.head && (heard.kind !== "failed" || saysAsMuch(heard, item.ref))) return { cancel: "The agent already heard this result in its own wait_for_checks call." };
        if (item.state === "queued" && ["running", "initializing"].includes(agent.status)) return { defer: "waits for the agent's turn to end" };
        return { target: { workspaceId: agent.workspaceId, recipients: [item.ref.agentId!] } };
      },
      // Heard only once it arrived: a message still held or dropped leaves the next wait to say it.
      project: async item => {
        if (item.ref.tell) { if (item.state === "sent" || item.state === "cancelled") await this.tellSettled(item.ref, item.state === "sent"); return; }
        const { agentId, prKey, head, verdict } = item.ref;
        if (item.state === "sent" && agentId && prKey && head && (isGreen(verdict) || verdict === "failed")) await this.hears(agentId, prKey, { kind: verdict, head, text: item.text, ...(item.ref.failed ? { checks: JSON.parse(item.ref.failed) as string[], finished: item.ref.rest === "finished" } : {}) });
      },
    });
  }
}
