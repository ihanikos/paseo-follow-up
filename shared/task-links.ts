import { clipText } from "./clip-text";
import { TASK_AUDIT_MAX, TASK_LINKS_MAX, type Obligation, type State, type Workspace } from "./model";
import { finishedTask } from "./finished";
import { TASK_ID_PREFIX_MIN } from "./task-dup";
import { idWords } from "./turn-checks.mjs";
import { samePrKey } from "./forge";
import { isAgentNote } from "./message-sender";

/**
 * a-hand-off-carries-its-task (docs/coordination.md, Hand-offs link themselves): a new agent whose first prompt names
 * an open task by id (the full id or its first 8 characters, the forms agents already type) is linked to that task.
 * The link is a fact on the task (`Obligation.linked`) and a key on the agent (`TASK_LINK_KEY` in Paseo's agent
 * metadata). A linked agent that is not a root agent may call register_pr and update_obligation for that task only;
 * workspace_status lists every task's linked agents. The Hand-offs link their task switch
 * (`enable_task_links`, shared/features.mjs) turns all of it off.
 *
 * a-task-s-agent-updates-its-task: the same narrow write is open to the task's working agent (`workingAgentId`), when
 * it isn't a root agent, and any agent it started, at any depth (`ownerChain`, `writerTask`), so a status change no longer goes through the root agent. Either way
 * the write may set status, evidence, recheck, afterPrs, dependencyStage, trigger and waitsFor of that one task, never create, reassign or waive
 * (`linkedUpdate`), and each write is audited on the task with its caller (`auditTask`). The same agents register their
 * task's PRs (`registerTasks`), never one that another task has (`prRefusal`).
 *
 * Everything here is pure: the worker reads the first prompt and calls these.
 */
export const TASK_LINK_KEY = "follow-up.task";
export { TASK_AUDIT_MAX, TASK_LINKS_MAX } from "./model";
const open = (o: Obligation) => !finishedTask(o);
const live = (w: Workspace) => w.enable_tracking && !w.archived;

/** Whether an id-shaped word names this task: its full id, or its first TASK_ID_PREFIX_MIN characters. */
const names = (word: string, id: string) => { const key = id.toLowerCase(); return word === key || (word.length === TASK_ID_PREFIX_MIN && key.startsWith(word)); };

export type TaskRef = { workspaceId: string; taskId: string };
/** Who started the new agent and where: its parent (Paseo's parentAgentId), and the workspaces to look in. */
export type BriefScope = { parentAgentId: string | null; workspaceIds: readonly (string | null | undefined)[] };

/**
 * The open task a first prompt names, or null. Looked up, in order: the open tasks of the given workspaces (the new
 * agent's and its parent's) and the open tasks its parent owns anywhere (`workingAgentId`: a coordinator in another
 * workspace). Without a parent (a hand-off made independent on purpose: another workspace's main agent, `paseo run`
 * with no caller) every tracked workspace's open tasks, where a word must name exactly one task. The first id the
 * prompt names wins; a word that names two tasks names neither.
 */
export function briefTask(text: string, workspaces: readonly Workspace[], scope: BriefScope): TaskRef | null {
  const words = idWords(text);
  if (!words.length) return null;
  const tracked = workspaces.filter(live);
  const near = new Set(scope.workspaceIds.filter((id): id is string => !!id));
  const candidates: TaskRef[] = [];
  for (const w of tracked) for (const o of w.obligations) if (open(o) && (near.has(w.id) || (!!scope.parentAgentId && o.workingAgentId === scope.parentAgentId))) candidates.push({ workspaceId: w.id, taskId: o.id });
  const pick = (pool: TaskRef[]) => {
    for (const word of words) {
      const hits = pool.filter(c => names(word, c.taskId));
      if (hits.length === 1) return hits[0];
    }
    return null;
  };
  const found = pick(candidates);
  if (found || scope.parentAgentId) return found;
  const everywhere: TaskRef[] = [];
  for (const w of tracked) for (const o of w.obligations) if (open(o)) everywhere.push({ workspaceId: w.id, taskId: o.id });
  return pick(everywhere);
}

/** Records the link on the task (idempotent: an agent is linked once). Returns false when nothing changed. */
export function linkTask(w: Workspace, taskId: string, agent: { id: string; title: string | null }, at: string): boolean {
  const o = w.obligations.find(o => o.id === taskId);
  if (!o || !open(o) || o.linked?.some(l => l.agentId === agent.id)) return false;
  o.linked = [...(o.linked ?? []), { agentId: agent.id, title: agent.title ? clipText(agent.title, 200) : null, at }].slice(-TASK_LINKS_MAX);
  return true;
}

/** The task an agent is linked to (its newest link, open or not), or null. */
export function linkOf(state: Pick<State, "workspaces">, agentId: string): (TaskRef & { at: string }) | null {
  let best: (TaskRef & { at: string }) | null = null;
  for (const w of state.workspaces) for (const o of w.obligations) {
    const l = o.linked?.find(l => l.agentId === agentId);
    if (l && (!best || l.at > best.at)) best = { workspaceId: w.id, taskId: o.id, at: l.at };
  }
  return best;
}

/**
 * Open task ids (8 characters) per tracked workspace, for scopes.json: the hook says its one line when a create_agent
 * brief names none of the caller's. Only workspaces with open tasks are listed.
 */
export function openTaskIds(workspaces: readonly Workspace[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const w of workspaces) {
    if (!live(w)) continue;
    const ids = w.obligations.filter(open).map(o => o.id.slice(0, TASK_ID_PREFIX_MIN));
    if (ids.length) out[w.id] = ids;
  }
  return out;
}

/** How a non-root agent may write a task: through its link, or as its working agent (or one of that agent's descendants). */
export type WriteVia = "linked" | "owner";
/** The fields a non-root agent's update_obligation may carry (besides the agent ids). */
const WRITABLE = new Set(["id", "status", "evidence", "recheck", "afterPrs", "dependencyStage", "trigger", "workingAgentId", "waitsFor"]);

/**
 * What a non-root agent's update_obligation may do: update its own task by id, setting only status, evidence, recheck,
 * what it waits for (afterPrs, dependencyStage, waitsFor) and its trigger. A write with no id (a create) or another task's id, a new workingAgentId (a reassign), status waived
 * or blocked (blocked puts an item in Needs you, the root agent's call), or any other field is refused with the one call that works (errors-teach-with-an-example). The task's recorded owner
 * stays: the coordinator keeps it, and the link already says who builds.
 */
export function linkedUpdate<T extends { id?: string; workingAgentId?: string; status?: string }>(input: T, task: Obligation, matches: (id: string) => boolean, via: WriteVia = "linked"): T & { id: string; workingAgentId?: string } {
  const key = task.id.slice(0, TASK_ID_PREFIX_MIN);
  const example = `Call update_obligation {id: "${key}", status: "working", evidence: "<what changed>"}`;
  const yours = via === "linked" ? "the task your brief named" : "the task you (or the agent that started you) work on";
  if (!input.id || !matches(input.id)) throw new Error(`You can update only ${yours}: ${key} "${clipText(task.title, 80)}". ${example}; anything else goes to the agent that started you.`);
  if (input.workingAgentId !== undefined && input.workingAgentId !== task.workingAgentId) throw new Error(`You can't reassign task ${key}: leave workingAgentId out. ${example}; a new owner is the root agent's call.`);
  if (input.status === "waived") throw new Error(`You can't waive task ${key}: only the root agent or the developer drops a task. Use status "waiting" with evidence, and send the decision to the agent that started you.`);
  // Blocked waits on the developer and puts an item in Needs you; only the root agent decides what goes there.
  if (input.status === "blocked") throw new Error(`You can't set status "blocked" on task ${key}: blocked puts it in the developer's Needs you, which only the root agent decides. Use status "waiting" with evidence, and send the decision to the agent that started you.`);
  const extra = Object.entries(input).filter(([k, v]) => v !== undefined && !WRITABLE.has(k)).map(([k]) => k);
  if (extra.length) throw new Error(`You can set only status, evidence, recheck, afterPrs, dependencyStage, trigger and waitsFor on task ${key}, not ${extra.join(", ")}. ${example}.`);
  return { ...input, id: task.id, workingAgentId: input.workingAgentId ?? task.workingAgentId };
}

/**
 * The task a non-root agent may write, or null. `owners` is the caller's owner chain (`ownerChain`: the caller, then
 * the agents above it, cut below the first root agent); `id` is the id the call names (full or its first 8
 * characters). An open task of a tracked workspace whose working agent is in `owners` is the caller's as `owner`; a
 * root agent's task never is. Otherwise its link (#977), when the id names the linked task or is left out, is
 * `linked`. Without an id the owner path finds nothing: it never creates.
 */
export function writerTask(state: Pick<State, "workspaces">, agentId: string, owners: readonly string[], id: string | undefined): (TaskRef & { via: WriteVia }) | null {
  const word = id?.trim().toLowerCase();
  if (word && owners.length) {
    const hits: TaskRef[] = [];
    for (const w of state.workspaces) if (live(w)) for (const o of w.obligations) if (open(o) && !!o.workingAgentId && owners.includes(o.workingAgentId) && names(word, o.id)) hits.push({ workspaceId: w.id, taskId: o.id });
    if (hits.length === 1) return { ...hits[0], via: "owner" };
  }
  const link = openLink(state, agentId);
  if (link && (!word || names(word, link.taskId))) return { ...link, via: "linked" };
  return null;
}

/**
 * The refusal for a non-root agent whose id names an open task it may not write (a root agent's, or another agent's),
 * naming the call that works: its own task's update_obligation, else a report to the agent that started it. Null when
 * the id names no open task, so the call takes its usual path.
 */
export function writerRefusal(state: Pick<State, "workspaces">, agentId: string, owners: readonly string[], id: string): string | null {
  const word = id.trim().toLowerCase();
  const named = state.workspaces.filter(live).flatMap(w => w.obligations.filter(o => open(o) && names(word, o.id)));
  if (named.length !== 1) return null;
  const task = named[0];
  const key = task.id.slice(0, TASK_ID_PREFIX_MIN);
  const mineRef = openLink(state, agentId) ?? (() => { for (const w of state.workspaces) if (live(w)) for (const o of w.obligations) if (open(o) && !!o.workingAgentId && owners.includes(o.workingAgentId)) return { workspaceId: w.id, taskId: o.id }; return null; })();
  const why = `You can't update task ${key} "${clipText(task.title, 80)}": only its working agent${task.workingAgentId ? ` (${task.workingAgentId})` : ""} or the workspace's root agent updates it.`;
  if (mineRef) return `${why} Update your own task instead: update_obligation {id: "${mineRef.taskId.slice(0, TASK_ID_PREFIX_MIN)}", status: "working", evidence: "<what changed>"}, and report the rest to the agent that started you.`;
  const parent = owners[1] ?? null;
  return `${why} Report what changed to the agent that started you${parent ? ` (${parent})` : ""}: paseo send ${parent ?? "<its id>"} "<task ${key}: what changed>".`;
}

/** Records a non-root agent's write on the task (`Obligation.audit`), newest last, at most TASK_AUDIT_MAX. */
export function auditTask(task: Obligation, entry: { agentId: string; via: WriteVia; at: string }): void {
  task.audit = [...(task.audit ?? []), { agentId: entry.agentId, via: entry.via, status: task.status, at: entry.at }].slice(-TASK_AUDIT_MAX);
}

/**
 * The caller's owner chain for `writerTask`: the agent, then its parent, grandparent and so on (Paseo's parent label),
 * cut below the first root agent, which is left out: a root agent's tasks stay its own, so the agents under it never
 * match them. Empty for a root agent or an unknown one; the walk stops at an unknown agent, a cycle or ANCESTRY_MAX.
 */
export const ANCESTRY_MAX = 8;
export type ChainLookup = (id: string) => Promise<{ parent: string | null; root: boolean } | null>;
export async function ownerChain(agentId: string, lookup: ChainLookup): Promise<string[]> {
  const out: string[] = [];
  let next: string | null = agentId;
  while (next && out.length < ANCESTRY_MAX && !out.includes(next)) {
    const at: { parent: string | null; root: boolean } | null = await lookup(next).catch(() => null);
    if (!at || at.root) break;
    out.push(next); next = at.parent;
  }
  return out;
}

/** The agent's link when it can act on it: the task is open and its workspace tracked. */
export function openLink(state: Pick<State, "workspaces">, agentId: string): TaskRef | null {
  const link = linkOf(state, agentId);
  if (!link) return null;
  const w = state.workspaces.find(w => w.id === link.workspaceId);
  const o = w?.obligations.find(o => o.id === link.taskId);
  return w && live(w) && o && open(o) ? { workspaceId: link.workspaceId, taskId: link.taskId } : null;
}

/**
 * Whether a non-root agent opening now could be or is linked, so its session gets the linked role's tools: it already
 * is, or its workspace has open tasks, or its parent owns one, or an agent of its owner chain (`owners`) does. Paseo opens a new agent's session before its first
 * prompt, so the tools come with the chance of a link; each call re-checks the link itself (`openLink`).
 */
export function linkPossible(state: Pick<State, "workspaces">, agentId: string, workspaceId: string | null, parentAgentId: string | null, owners: readonly string[] = []): boolean {
  if (openLink(state, agentId)) return true;
  // a-task-s-agent-updates-its-task: or it, or a non-root agent above it (`owners`, ownerChain), works on an open task.
  return state.workspaces.some(w => live(w) && w.obligations.some(o => open(o) && (w.id === workspaceId || (!!parentAgentId && o.workingAgentId === parentAgentId) || (!!o.workingAgentId && owners.includes(o.workingAgentId)))));
}

/** Whether an agent of the owner chain (`ownerChain`, never a root agent) works on an open task now: the owner side of the linked role's tools. */
export function ownsOpenTask(state: Pick<State, "workspaces">, chain: readonly string[]): boolean {
  return state.workspaces.some(w => live(w) && w.obligations.some(o => open(o) && !!o.workingAgentId && chain.includes(o.workingAgentId)));
}

/**
 * The first prompt of a timeline page, or null: the text of its first user message or, when another agent wrote the
 * brief, of its first agent note (Paseo keeps create_agent's prompt as one; a finish notice is no brief).
 */
export function firstPrompt(items: readonly unknown[]): string | null {
  for (const item of items) {
    const i = item as { type?: unknown; text?: unknown; agentMessage?: { event?: unknown; text?: unknown }; detail?: { text?: unknown } } | null;
    if (!i) continue;
    const text = i.type === "user_message" ? i.text
      : isAgentNote(i) && (i.agentMessage?.event ?? "message") === "message" ? i.agentMessage?.text ?? i.detail?.text
      : null;
    if (typeof text === "string") return text;
  }
  return null;
}

/** The open tasks a non-root agent registers PRs for, all of one workspace. */
export type RegisterCall = { workspaceId: string; taskIds: string[] };
/**
 * The tasks a non-root agent may register a PR for, or null: the task it is linked to and those it is the working agent
 * of; with none of its own, those of the nearest agent above it (`owners`, ownerChain) that has some. Tasks in several
 * workspaces: the one that has the PR (`key`), else the linked task's, else the agent's own, else the last updated one's.
 */
export function registerTasks(state: Pick<State, "workspaces">, agentId: string, owners: readonly string[], key: string, home: string | null = null): RegisterCall | null {
  const link = openLink(state, agentId);
  const tasksOf = (id: string) => state.workspaces.filter(live).map(w => ({ w, tasks: w.obligations.filter(o => open(o) && (o.workingAgentId === id || (id === agentId && link?.workspaceId === w.id && link.taskId === o.id))) })).filter(x => x.tasks.length);
  for (const id of [agentId, ...owners.filter(o => o !== agentId)]) {
    const found = tasksOf(id);
    if (!found.length) continue;
    const newest = (x: (typeof found)[number]) => x.tasks.map(o => o.updatedAt ?? "").sort().at(-1)!;
    const at = found.find(x => x.w.prs.some(p => samePrKey(p.key, key))) ?? found.find(x => x.w.id === link?.workspaceId) ?? found.find(x => x.w.id === home)
      ?? [...found].sort((a, b) => newest(b).localeCompare(newest(a)))[0];
    return { workspaceId: at.w.id, taskIds: at.tasks.map(o => o.id) };
  }
  return null;
}

/**
 * Why a non-root agent may not register a PR Follow-up already follows, or null when it may: it registered it itself,
 * an agent of its own task did, or its task lists it (afterPrs) and no other task has it. Another task has a PR when it
 * lists it or one of its agents registered it. A PR nobody follows yet is the caller's.
 */
export function prRefusal(state: Pick<State, "workspaces">, agentId: string, owners: readonly string[], call: RegisterCall, key: string): string | null {
  const agentsOf = (o: Obligation) => [o.workingAgentId, ...(o.linked ?? []).map(l => l.agentId)];
  const mine = (w: Workspace, o: Obligation) => w.id === call.workspaceId && call.taskIds.includes(o.id);
  const all = state.workspaces.filter(live).flatMap(w => w.obligations.map(o => ({ w, o })));
  for (const w of state.workspaces.filter(live)) for (const p of w.prs) {
    if (!samePrKey(p.key, key)) continue;
    const by = p.registeredAgentId ?? w.mainAgentId;
    if (by === agentId) continue;
    const listed = w.obligations.filter(o => o.afterPrs.some(k => samePrKey(k, key)));
    const listsMine = listed.some(o => mine(w, o));
    const other = listed.find(o => !mine(w, o));
    const teammate = owners.includes(by) || all.some(({ w, o }) => mine(w, o) && agentsOf(o).includes(by));
    if (teammate && (listsMine || !other)) continue;
    const theirs = other ?? all.find(({ w, o }) => !mine(w, o) && open(o) && agentsOf(o).includes(by))?.o;
    if (listsMine && !theirs) continue;
    const whose = theirs ? `belongs to task ${theirs.id.slice(0, TASK_ID_PREFIX_MIN)} "${clipText(theirs.title, 80)}"` : `was registered by another agent (${by})`;
    return `You can't register ${p.key}: it ${whose}. You register only your own task's PRs. If it is yours, tell the agent that started you${owners[1] ? ` (${owners[1]})` : ""}.`;
  }
  return null;
}
