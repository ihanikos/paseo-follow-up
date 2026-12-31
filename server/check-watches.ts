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

export const WATCH_FILE = "check-watches.json";
/** Verdicts about one head: a held one is dropped when the PR's head moved before it went out. */
const HEAD_VERDICTS = new Set<Verdict["kind"]>(["passed", "failed", "cancelled", "unreported", "conflict", "stack-waits", "queue-waits", "queue-stuck"]);
export const checksItemId = (w: Pick<CheckWatch, "agentId" | "id">) => `checks:${w.agentId}:${w.id}`;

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
  readonly persist: WriteBehind<{ version: 1; watches: CheckWatch[]; told: ToldResult[] }>;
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
    ended?: (watch: CheckWatch) => Promise<void>;
    now?: () => number;
  }) {
    this.persist = new WriteBehind({ path: join(directory, WATCH_FILE), encode: v => JSON.stringify(v), forget: () => { this.value = null; } });
  }
  private now(): number { return (this.deps.now ?? Date.now)(); }
  async flush(): Promise<void> { await this.persist.flush(); }
  private async load(): Promise<CheckWatch[]> {
    if (this.value) return this.value;
    let file: { watches: CheckWatch[]; told: ToldResult[] };
    try { file = checkWatchFileSchema.parse(JSON.parse(await this.persist.read())); }
    catch { file = { watches: [], told: [] }; } // A lost file costs the agent a call again, never a broken worker.
    // A worker that stopped mid-answer left the flag on: the call it belonged to is gone, so the watch messages now.
    if (!this.value) { this.heard = file.told; this.value = file.watches.map(w => w.answering ? { ...w, answering: false } : w); }
    return this.value;
  }
  private save(watches: CheckWatch[]): void {
    this.value = watches;
    this.persist.set({ version: 1, watches, told: this.heard });
  }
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
  private learned(watch: CheckWatch, next: CheckWatch): CheckWatch {
    const again = watch.told?.kind === "failed" && next.told ? (watch.told.checks ?? []).filter(name => !next.told!.checks?.includes(name)) : [];
    if (again.length) this.heard = this.heard.map(t => t.agentId === watch.agentId && t.prKey === watch.prKey && t.result.kind === "failed" && t.result.head === watch.told!.head
      ? { ...t, result: { ...t.result, checks: t.result.checks?.filter(name => !again.includes(name)) } } : t);
    return next;
  }
  async list(agentId?: string): Promise<CheckWatch[]> {
    const all = await this.load();
    return agentId ? all.filter(w => w.agentId === agentId) : all;
  }
  /** PR key -> when its oldest watch began: github.ts reads it at the running-checks cadence, and once after that time. */
  watched(): Map<string, number> {
    const out = new Map<string, number>();
    for (const w of this.value ?? []) { const at = Date.parse(w.createdAt); out.set(w.prKey, Math.min(out.get(w.prKey) ?? at, at)); }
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
    if (next.length !== watches.length) this.save(next);
    return watches.length - next.length;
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
        const { agentId, prKey, head, verdict } = item.ref;
        if (item.state === "sent" && agentId && prKey && head && (isGreen(verdict) || verdict === "failed")) await this.hears(agentId, prKey, { kind: verdict, head, text: item.text, ...(item.ref.failed ? { checks: JSON.parse(item.ref.failed) as string[], finished: item.ref.rest === "finished" } : {}) });
      },
    });
  }
}
