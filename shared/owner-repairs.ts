import type { OwnerRepair, Task, Workspace } from "./model";
import type { ListWorkspace } from "./list";
import { handedOff } from "./coordination";
import { samePrKey } from "./forge";
import { finishedPr } from "./finished";
import { ownerRepairText } from "./agent-text.mjs";
import { openOwnerRepair, ownerRepairFor } from "./owner-line";
import { backlogOnly, conditionId, holdsQueue, IN_PROGRESS_MAX_MS, inProgressHolds, personHeld, queueTask, readSince, SETTLE_MS, UNACKNOWLEDGED_MS } from "./send-decision";
import { isRepair, sendItems } from "./send-words";
export { openOwnerRepair };

/**
 * A repair goes to the agent that opened the PR (invariant a-repair-goes-to-the-prs-agent), with or without a task, in
 * whatever workspace it runs: what Auto-send would send the main agent about that PR goes to it, and waits for its turn to
 * end however long that takes. It gets one try per condition and keeps it while anything moves. Once nothing did for an
 * hour, the agent above it hears, once; without one, or when that didn't help either, the main agent does. A new problem
 * on the PR is the opener's again. An opener that is archived, gone or unused is stood in for by the nearest agent above
 * it that has the task. Everything Auto-send wouldn't send by itself (off, a hold, the backlog, a repair the developer
 * keeps) is as before. What the PR's merge queue says (invariant 1235) goes to the opener like any other repair, and is
 * the one try that gets: what it leaves open is the developer's, never a second agent's (noProgressSends).
 *
 * One agent per PR: while an entry here is open the main agent's messages (batches) carry no repair of its PRs, and
 * while the main agent is on a PR everything new there is its own. The agent has no batch to acknowledge; GitHub says
 * what its turn fixed.
 */

/**
 * What the pass read about an agent (no timeline read, so nothing wakes). Null: archived, gone, failed or unused.
 * `busy` is what holds a repair for the main agent too (MAIN_WAIT, Q96 = A): its own turn, its own background job while
 * Wait for background jobs is on, a permission prompt, a Guard pause, a compaction. `turn`: its own turn runs now.
 * `moving`: its turn or a job of its own runs and waits on nobody's permission.
 */
export type RepairAgent = { title: string | null; busy: boolean; turn?: boolean; moving?: boolean };
/** An agent Paseo couldn't be asked about has no entry: an open repair waits for the next read, a new one stays with the main agent. */
export type RepairAgents = Readonly<Record<string, RepairAgent | null>>;
/** The live agents above each agent, nearest first, up to and with the main agent. */
export type RepairLeads = Readonly<Record<string, readonly string[]>>;

/** How many settled entries a workspace keeps beside those whose conditions are still open. */
export const OWNER_REPAIRS_KEPT = 40;
/** How long a finished try waits for GitHub to be read again before it is judged on the last read. */
export const OWNER_READ_MAX_MS = 15 * 60_000;
/** Nothing moved for this long (no turn or job of its agent, no push, no change on the PR): the next agent hears. */
export const OWNER_QUIET_MS = 60 * 60_000;

/**
 * Each open PR's opener: the agent whose command opened it, else the one that registered it when that isn't the main
 * agent, else (PRs from before the opener was kept) the one agent whose task says it opened it. A PR the main agent
 * opened isn't in here, nor one of an agent that was the main agent here before (the role went on, and its PRs with it),
 * nor one that nobody is known to have opened. A task that only lists the PR (`afterPrs`) may just wait for it.
 */
export function prAgents(w: Pick<Workspace, "mainAgentId" | "mainHistory" | "prs" | "obligations" | "prRoutes">): Map<string, string> {
  const out = new Map<string, string>(), mains = new Set([w.mainAgentId, ...(w.mainHistory ?? []).map(c => c.from)]);
  for (const p of w.prs) {
    if (finishedPr(p) || w.prRoutes?.[p.key]) continue;
    const registered = mains.has(p.registeredAgentId ?? "") ? undefined : p.registeredAgentId;
    const said = p.openedBy ?? registered ? [] : [...new Set(w.obligations.filter(o => handedOff(w, o) && o.opened?.some(k => samePrKey(k, p.key))).map(o => o.workingAgentId!))];
    const by = p.openedBy ?? registered ?? (said.length === 1 ? said[0] : undefined);
    if (by && !mains.has(by)) out.set(p.key, by);
  }
  return out;
}
/** Who takes an opener's repair: itself, else the nearest live agent above it that has an open task here, else its own task's agent. Null: the main agent. */
function takerOf(w: Workspace, opener: string, agents: RepairAgents, leads: RepairLeads): string | null {
  if (agents[opener] !== null) return agents[opener] ? opener : null;
  const tasks = w.obligations.filter(o => handedOff(w, o));
  const above = (leads[opener] ?? []).find(id => id === w.mainAgentId || agents[id] && tasks.some(o => o.workingAgentId === id));
  if (above) return above === w.mainAgentId ? null : above;
  const theirs = new Set(tasks.filter(o => o.linked?.some(l => l.agentId === opener)).map(o => o.workingAgentId!));
  return theirs.size === 1 && agents[[...theirs][0]!] ? [...theirs][0]! : null;
}

/** The agents a pass has to read for this workspace: its PRs' openers, who can stand in for one, and those with a repair or next in line for it. */
export const repairAgentIds = (w: Workspace): string[] => {
  const openers = new Set(prAgents(w).values());
  return [...new Set([...openers, ...w.obligations.filter(o => handedOff(w, o) && o.linked?.some(l => openers.has(l.agentId))).map(o => o.workingAgentId!),
    ...(w.ownerRepairs ?? []).flatMap(r => openOwnerRepair(r) ? [r.agentId] : r.lead ? [r.lead] : [])])];
};

/** The PRs whose own agent has a repair now: no other agent gets one about them meanwhile. */
export const ownerPrs = (w: Pick<Workspace, "ownerRepairs">): Set<string> => new Set((w.ownerRepairs ?? []).filter(openOwnerRepair).flatMap(r => r.tasks.map(t => t.target)));
/** The conditions an agent has now, so the main agent's messages leave them out. */
export const withOwner = (w: Pick<Workspace, "ownerRepairs">): Set<string> => new Set((w.ownerRepairs ?? []).filter(openOwnerRepair).flatMap(r => r.tasks.map(conditionId)));

/** Every condition a message carried before, to either agent. */
const triedConditions = (w: Pick<Workspace, "batches">, list: readonly OwnerRepair[]) => new Set([...w.batches.filter(b => b.sentAt).flatMap(b => b.tasks), ...list.filter(r => r.state !== "queued").flatMap(r => r.tasks)].map(conditionId));
/** The PR's opener that gets this repair on the next pass, as far as the record says (a pass reads the agent too). */
export function nextOwner(w: Workspace, t: Task): string | null {
  return triedConditions(w, w.ownerRepairs ?? []).has(conditionId(t)) ? null : prAgents(w).get(t.target) ?? null;
}
/** What moves on a PR: a push, its checks, its reviews. Short, since it is kept per repair. */
function printOf(w: Workspace, tasks: readonly Task[]): string {
  let h = 5381;
  for (const key of new Set(tasks.map(t => t.target))) {
    const s = w.prs.find(p => p.key === key)?.snapshot;
    const text = JSON.stringify([key, s?.head, s?.draft, s?.conflict, s?.failedChecks, s?.checksPending, s?.checksRunning, s?.reviewDecision, s?.inMergeQueue, s?.threads?.map(x => [x.id, x.updatedAt])]);
    for (let i = 0; i < text.length; i++) h = h * 33 + text.charCodeAt(i) | 0;
  }
  return (h >>> 0).toString(36);
}

/**
 * Brings the workspace's owner repairs up to date. `tasks`: everything open now, those an agent has included. `held`:
 * Auto-send is held everywhere (setup). `onQueue`: that repair's message is still on the queue. `elsewhere`: that agent's
 * own workspace repairs the PR already.
 */
export function planOwnerRepairs(w: Workspace, tasks: readonly Task[], agents: RepairAgents, o: { now: number; held: boolean; onQueue: (id: string) => boolean; /** Its message still waits on the queue, so taking it back means it never went. */ unsent: (id: string) => boolean; /** When the queue delivered it, if its record doesn't say so yet (a crash in between). */ delivered: (id: string) => string | null; /** The main agent's message (a batch id) is on the queue: the developer sent it, or Auto-send did. */ mainQueued: (batchId: string) => boolean; id: () => string; leads?: RepairLeads; elsewhere?: (agentId: string, prKey: string) => boolean }): void {
  const at = new Date(o.now).toISOString(), leads = o.leads ?? {};
  const openNow = new Set(tasks.map(conditionId));
  const list = w.ownerRepairs ?? [];
  const settle = (r: OwnerRepair) => {
    r.state = r.tasks.some(t => openNow.has(conditionId(t))) ? "returned" : "done"; r.settledAt = at; delete r.text;
    const lead = r.state === "returned" && !r.from ? leads[r.agentId]?.[0] : undefined;
    if (lead && lead !== w.mainAgentId) r.lead = lead;
  };
  for (const r of list.filter(openOwnerRepair)) {
    const a = agents[r.agentId], went = r.state === "sending" ? o.delivered(r.id) : null;
    if (went) { r.state = "sent"; r.sentAt = r.activityAt = went; delete r.text; }
    if (fromBefore(r)) r.earlier = true;
    const print = printOf(w, r.tasks);
    if (r.print !== print) { if (r.print) r.changedAt = at; r.print = print; }
    // A job its turn left running is movement for a while only: a dev server never ends, and would keep the repair, and one of Auto-send's turns, for good.
    if (a?.turn) delete r.jobSince; else if (a?.moving) r.jobSince ??= at;
    const left = !!a?.moving && !a.turn && o.now - Date.parse(r.jobSince!) > IN_PROGRESS_MAX_MS, moving = !!a?.moving && !left;
    // At work on it again, so the PR is its own again: nobody else gets one about it meanwhile.
    if (moving) { r.activityAt = at; delete r.triedAt; }
    // Its message left the queue without a word (a lost queue file): never sent, so the next agent gets it.
    if (r.state === "sending" && !o.onQueue(r.id)) { settle(r); continue; }
    const waits = r.state === "queued" || r.state === "sending" && o.unsent(r.id);
    // An agent Paseo can't be asked about never holds it longer than anything holds a message to the main agent.
    if (a === undefined) { if (o.now - Date.parse(r.sentAt ?? r.createdAt) > IN_PROGRESS_MAX_MS && (waits || r.state === "sent")) settle(r); continue; }
    if (a === null) { if (r.state === "sent") settle(r); continue; }
    const open = r.tasks.filter(t => openNow.has(conditionId(t)));
    if (r.state === "sent" && !moving) {
      // Judged on a GitHub read newer than its work: the read from before its push still shows what it fixed.
      const since = r.activityAt ?? r.sentAt ?? at, unread = open.some(t => !readSince(w, t, since));
      if ((!a.busy || left) && o.now - Date.parse(since) > (unread ? OWNER_READ_MAX_MS : UNACKNOWLEDGED_MS)) {
        // Only its merge queue's word is left: the developer's at once (invariant 1235), an hour would change nothing.
        if (open.every(queueTask)) { settle(r); continue; }
        r.triedAt ??= at;
      }
    }
    // The hour counts from when the message was in its line. One it is free for waits for Auto-send's pace, not for it.
    const moved = Math.max(...[r.sentAt ?? r.createdAt, r.activityAt, r.changedAt].map(x => x ? Date.parse(x) : 0));
    if ((r.triedAt || a.busy && !moving && (waits || r.state === "sent")) && o.now - moved > OWNER_QUIET_MS) settle(r);
  }
  const auto = w.enable_tracking && !w.archived && !w.dormant && w.enable_auto_sends && !w.hold && !o.held;
  const owners = auto ? prAgents(w) : new Map<string, string>();
  const manual = new Set(w.manualTasks ?? []);
  const tried = triedConditions(w, list), sentMain = triedConditions(w, []), theirs = withOwner({ ownerRepairs: list.filter(r => r.state !== "queued") });
  // The main agent is on the PR now, so what is new there is its own.
  const withMain = new Set(w.batches.filter(b => holdsQueue(b) || b.state === "pending" && o.mainQueued(b.id) || inProgressHolds(w, b, o.now)).flatMap(b => b.tasks).map(t => t.target));
  type Next = Pick<OwnerRepair, "agentId" | "opener" | "from"> & { tasks: Task[] };
  const fresh = new Map<string, Next>();
  // One line per opener: a record names one, and the message goes only while the PR is still that one's (ownerMoved).
  const lineOf = (r: Pick<OwnerRepair, "agentId" | "from" | "opener">) => `${r.agentId}|${r.from?.agentId ?? ""}|${r.opener ?? ""}`;
  for (const t of tasks) {
    const opener = isRepair(t) ? owners.get(t.target) : undefined, id = conditionId(t);
    if (!opener || theirs.has(id) || manual.has(t.key) || personHeld(w, t) || withMain.has(t.target) || backlogOnly(w, { tasks: [t] })) continue;
    let next: Omit<Next, "tasks"> | null = null;
    if (!tried.has(id)) {
      const agentId = o.elsewhere?.(opener, t.target) ? null : takerOf(w, opener, agents, leads);
      if (agentId) next = { agentId, ...(agentId !== opener ? { opener } : {}) };
    } else if (!sentMain.has(id) && !queueTask(t)) {
      // One try each: the opener had this one. The agent above it hears once, then the main agent.
      const had = list.findLast(r => !openOwnerRepair(r) && r.tasks.some(x => conditionId(x) === id));
      if (had?.lead && had.lead !== w.mainAgentId && agents[had.lead]) next = { agentId: had.lead, from: { agentId: had.agentId, title: had.title, since: had.sentAt ?? had.createdAt } };
    }
    if (!next || !agents[next.agentId]) continue;
    // Another agent had the PR first and is still on it.
    if (list.some(r => r.agentId !== next.agentId && ["sending", "sent"].includes(r.state) && !r.triedAt && r.tasks.some(x => x.target === t.target))) continue;
    const line = lineOf(next), mine = fresh.get(line);
    if (mine) mine.tasks.push(t); else fresh.set(line, { ...next, tasks: [t] });
  }
  // Paseo couldn't be asked about its agent this once: it keeps its place in the line.
  const unread = (r: OwnerRepair) => auto && agents[r.agentId] === undefined && !ownerMoved(w, r) && r.tasks.every(t => openNow.has(conditionId(t)) && !manual.has(t.key));
  const next = list.filter(r => r.state !== "queued" || fresh.has(lineOf(r)) || unread(r));
  for (const [line, { agentId, opener, from, tasks: mine }] of fresh) {
    const title = agents[agentId]!.title;
    const r = next.find(r => r.state === "queued" && lineOf(r) === line);
    if (r) { r.tasks = mine; r.title = title; if (opener) r.opener = opener; else delete r.opener; }
    else next.push({ id: o.id(), agentId, title, tasks: mine, state: "queued", createdAt: at, sentAt: null, activityAt: null, settledAt: null, print: printOf(w, mine), ...(opener ? { opener } : {}), ...(from ? { from } : {}) });
  }
  // A try whose condition is still open is what keeps it the only one, so it never makes room for later ones.
  const needed = (r: OwnerRepair) => openOwnerRepair(r) || r.tasks.some(t => openNow.has(conditionId(t)));
  const settled = next.filter(r => !needed(r)).slice(-OWNER_REPAIRS_KEPT);
  const kept = next.filter(r => needed(r) || settled.includes(r));
  if (kept.length) w.ownerRepairs = kept; else delete w.ownerRepairs;
}

/** The queued repairs that may go now: their settle minute is over, their agent is free and is on no other one, and no other agent is on their PR. */
export function dueOwnerRepairs(w: Workspace, agents: RepairAgents, now: number, settleMs = SETTLE_MS): OwnerRepair[] {
  const list = w.ownerRepairs ?? [], on = list.filter(x => ["sending", "sent"].includes(x.state) && !x.triedAt), due: OwnerRepair[] = [];
  for (const r of list) if (r.state === "queued" && agents[r.agentId]?.busy === false && now - Date.parse(r.createdAt) >= settleMs &&
    ![...on, ...due].some(x => x.agentId === r.agentId || x.tasks.some(a => r.tasks.some(b => a.target === b.target)))) due.push(r);
  return due;
}
/** A repair an older version planned: it kept no print, and gave a helper's PR to the agent of its task without saying so. */
const fromBefore = (r: OwnerRepair) => !!r.earlier || r.print === undefined && !r.opener && !r.from;
/** Why a repair is no longer this agent's: the PR has another opener now. One planned before an update goes as it was planned. */
export function ownerMoved(w: Workspace, r: OwnerRepair): boolean {
  if (r.from) return false;
  const owners = prAgents(w), mine = fromBefore(r) ? w.obligations.filter(o => handedOff(w, o) && o.workingAgentId === r.agentId) : [];
  return r.tasks.some(t => { const by = owners.get(t.target); return by !== (r.opener ?? r.agentId) && !mine.some(o => o.linked?.some(l => l.agentId === by) || o.opened?.some(k => samePrKey(k, t.target))); });
}
/** Who had this condition before and since when, for the agent that hears next. */
export function hadBefore(w: Pick<Workspace, "ownerRepairs">, t: Task): string | null {
  const r = w.ownerRepairs?.findLast(r => r.state === "returned" && r.tasks.some(x => conditionId(x) === conditionId(t)));
  return r ? `with ${r.title?.trim() || "the PR's own agent"} (agent ${r.agentId.slice(0, 8)}) since ${(r.sentAt ?? r.createdAt).slice(0, 16).replace("T", " ")} UTC, still open` : null;
}

/** The PR's repair is with its own agent now, for the words that tell another agent so. */
export const repairAgentOf = (w: Pick<Workspace, "ownerRepairs">, prKey: string): { agentId: string; title: string | null } | null =>
  ownerRepairFor(w, prKey) ?? null;

/** The message: the task it belongs to, what the PRs need, and what to do when it can't. `lines`: each repair's own line. */
export function ownerRepairMessage(w: Pick<Workspace, "mainAgentId" | "obligations">, r: Pick<OwnerRepair, "agentId" | "from">, lines: string): string {
  const task = w.obligations.find(o => handedOff(w, o) && o.workingAgentId === r.agentId);
  return ownerRepairText({ lines, task: task ? task.id.slice(0, 8) : null, lead: !!r.from });
}

/** "2 repairs", the line's count on the Messages card. */
export const ownerRepairItems = (r: Pick<OwnerRepair, "tasks">) => sendItems(r.tasks);
export const openOwnerRepairs = (w: Pick<ListWorkspace, "ownerRepairs">): OwnerRepair[] => (w.ownerRepairs ?? []).filter(openOwnerRepair) as OwnerRepair[];
