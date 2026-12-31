import type { Obligation, Pr, Workspace } from "./model";
import { communicationReady } from "./communication";
import { deployState } from "./follow-up";
import { finishedTask, taskStage } from "./finished";
import { fullRefOf, refOf } from "./forge";
import { reachedDependency } from "./task-due";
import { waitWakeLine } from "./agent-text.mjs";

/**
 * A waiting task wakes the agent that waits (a-waiting-task-wakes-its-own-agent, docs/workspaces.md "A waiting task wakes
 * its own agent").
 *
 * A task that waits for its PRs named what it waits for, and that is a fact Follow-up sees by itself: they merged, are
 * deployed or are out in a release, or one closed unmerged. The task's own agent (`workingAgentId`, else the main agent)
 * hears it in one message, once per task and fact, so no other agent has to remember to pass it on. Only a fact does
 * that: a quiet task, an idle agent or a re-check date starts nothing here (a-stopped-task-wakes-nobody).
 *
 * One channel per agent: the main agent's own tasks go in its Auto-send message, as they did (server/tasks.ts); every
 * other agent's go through server/wait-wakes.ts.
 *
 * Pure: the server side reads the agents, keeps what was said and sends.
 */

/** From the fact to the message: PRs land in groups, and whoever was about to pass it on, or the agent itself, is often quicker. */
export const WAKE_SETTLE_MS = 5 * 60_000;
/** A fact nobody could be told for this long (a paused workspace, a busy agent) is old news. */
export const WAKE_MAX_AGE_MS = 3 * 86_400_000;
/** At most this many agents start a turn per pass (one a minute): one release can be what a dozen tasks wait for. */
export const WAKES_PER_PASS = 2;
/** The tasks one message names; the others come with the agent's next one. */
export const WAKE_TASKS_SHOWN = 10;

export type WakeMode = "off" | "dry-run" | "live";
/** `key` is stable while the fact holds, `at` is when it became true. */
export type WaitFact = { key: string; at: number; fact: string };

const time = (iso: string | null | undefined): number | null => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };
/** "#7", or "example/web#7" where the workspace has PRs in several repositories: there the number alone can be two PRs. */
const refsIn = (w: Pick<Workspace, "prs">) => {
  const ref = new Set(w.prs.map(p => p.repo.toLowerCase())).size > 1 ? fullRefOf : refOf;
  return (prs: readonly Pr[]) => prs.map(p => ref(p.repo, p.number)).join(", ");
};
/** The stage a task's PRs have to reach: its trigger's, else the one it names. */
const stageOf = (o: Pick<Obligation, "trigger" | "dependencyStage" | "untilReleased">) => o.trigger?.event === "merge" ? "merged" : o.trigger?.event === "deploy" ? "deployed" : taskStage(o);
/** A trigger that isn't a time and that Follow-up follows: the task was told to go then, whatever its agent knows. */
const ordered = (o: Obligation) => !!o.trigger && o.trigger.event !== "at" && o.enable_follow_up;
/** The agent a task belongs to. */
export const waitOwner = (o: Pick<Obligation, "workingAgentId">, w: Pick<Workspace, "mainAgentId">): string => o.workingAgentId ?? w.mainAgentId;

/** A task that waits for something Follow-up can see happen. */
const waits = (o: Obligation) => !finishedTask(o) && !o.movedTo && communicationReady(o.communication) && (o.status === "waiting" || o.status === "pending" && ordered(o)) && (!!o.afterPrs.length || o.trigger?.event === "now" && o.enable_follow_up);

/**
 * How far one merged PR is, for a task that waits for `stage`. A repository with no deploy check that publishes releases
 * reaches "deployed" with the release: merged there is only half of the way. Null: not yet, or not known yet.
 */
function reached(p: Pr, stage: "merged" | "deployed" | "released", now: number): { at: number; kind: "merged" | "deployed" | "released"; words: string } | null {
  const mergedAt = time(p.snapshot!.mergedAt) ?? time(p.snapshot!.observedAt);
  if (mergedAt === null) return null;
  if (stage === "merged") return { at: mergedAt, kind: "merged", words: "merged" };
  const r = p.release;
  const out = r?.state === "out" ? { at: time(r.at) ?? mergedAt, kind: "released" as const, words: `is out in ${r.version}` } : null;
  if (stage === "released") return out;
  const deploy = deployState(p, now);
  if (deploy === "deployed") return { at: time(p.deploymentAnchor?.at) ?? mergedAt, kind: "deployed", words: "deployed" };
  if (deploy !== "none") return null;
  return out ?? (r?.state === "none" ? { at: mergedAt, kind: "merged", words: "merged (no deploy check)" } : null);
}

/**
 * What a waiting task waited for, once it is true; null until then. A re-check date never holds it: agents set one in
 * case nothing happens, and this is what happened.
 */
export function waitFact(o: Obligation, w: Pick<Workspace, "prs">, now: number): WaitFact | null {
  if (!waits(o)) return null;
  if (o.trigger?.event === "now" && o.enable_follow_up) {
    const at = time(o.updatedAt);
    return at === null || o.trigger.sentAt ? null : { key: `now:${o.revision}`, at, fact: "it is set to go now" };
  }
  const prs = o.afterPrs.map(k => w.prs.find(p => p.key === k));
  if (prs.some(p => !p?.snapshot?.complete)) return null;
  const all = prs as Pr[], keys = o.afterPrs.join(","), refs = refsIn(w);
  const closed = all.find(p => p.snapshot!.state === "CLOSED");
  if (closed) { const at = time(closed.snapshot!.closedAt); return at === null ? null : { key: `closed:${keys}`, at, fact: `${refs([closed])} closed unmerged` }; }
  if (all.some(p => p.snapshot!.state !== "MERGED")) return null;
  const stage = stageOf(o), got = all.map(p => reached(p, stage, now));
  if (got.some(g => !g)) return null;
  const done = got as NonNullable<(typeof got)[number]>[];
  const kind = (["released", "deployed", "merged"] as const).find(k => done.some(g => g.kind === k))!;
  const words = new Map<string, Pr[]>();
  done.forEach((g, i) => words.set(g.words, [...(words.get(g.words) ?? []), all[i]!]));
  const delay = ordered(o) ? (o.trigger!.delayDays ?? 0) * 86_400_000 : 0;
  // "are out in v2.1.0" for several, "is out in v2.1.0" for one.
  const fact = [...words].map(([text, ps]) => `${refs(ps)} ${ps.length > 1 ? text.replace(/^is /, "are ") : text}`).join("; ");
  return { key: `${kind}:${keys}`, at: Math.max(...done.map(g => g.at)) + delay, fact: delay ? `${fact}, ${o.trigger!.delayDays}d ago` : fact };
}

/**
 * The fact a message says: one that came true after `since` (wakes were switched on) and after the task was last
 * written. Whoever wrote it could see an earlier one, and that turn's end names it (dueByAgent). A trigger goes either way.
 */
export function wakeFact(o: Obligation, w: Pick<Workspace, "prs">, now: number, since: number): WaitFact | null {
  const f = waitFact(o, w, now);
  if (!f || f.at <= since || f.at > now) return null;
  return ordered(o) || f.at > (time(o.updatedAt) ?? 0) ? f : null;
}

/** Whether one of the task's PRs ended, or its fact came true, after `since`: from then on wakeFact decides, not what came before it. */
export const waitsSince = (o: Obligation, w: Pick<Workspace, "prs">, now: number, since: number): boolean =>
  o.afterPrs.some(k => { const s = w.prs.find(p => p.key === k)?.snapshot; return (time(s?.mergedAt) ?? time(s?.closedAt) ?? 0) > since; }) || (waitFact(o, w, now)?.at ?? 0) > since;

/** The developer keeps this task (Auto off on its row): its fact is held in the main agent's message, and wakes nobody. */
export const autoOff = (o: Pick<Obligation, "id">, w: Pick<Workspace, "manualTasks">): boolean => !!w.manualTasks?.includes(`obligation:${o.id}`);

/** A task whose fact goes to its own agent (server/wait-wakes.ts), so the main agent's message leaves it out. */
export function goesToOwner(o: Obligation, w: Workspace, now: number, since: number | null): boolean {
  if (since === null || !w.enable_auto_sends || waitOwner(o, w) === w.mainAgentId || autoOff(o, w)) return false;
  if (o.trigger?.event === "now") return (time(o.updatedAt) ?? 0) > since;
  return waitsSince(o, w, now, since);
}

/** One thing to say: the task, its fact, and the key it is said once under. */
export type Wake = { said: string; workspaceId: string; taskId: string; mainAgentId: string; owner: string; key: string; at: number; line: string };
export const wakeOf = (w: Workspace, o: Obligation, f: WaitFact): Wake => ({ said: `${o.id}|${f.key}`, workspaceId: w.id, taskId: o.id, mainAgentId: w.mainAgentId, owner: waitOwner(o, w), key: f.key, at: f.at, line: waitWakeLine({ id: o.id.slice(0, 8), title: o.title, fact: f.fact }) });

/** Whether this workspace may start a turn by itself now; `off`: what comes true meanwhile is never said later. */
export function wakeGate(w: Workspace): "go" | "wait" | "off" {
  if (!w.enable_tracking || w.archived || !w.enable_auto_sends) return "off";
  return w.hold || w.dormant ? "wait" : "go";
}

/**
 * Every fact not said yet: `due` may go now, `passed` never will (Auto-send is off, or it is too old), and the main
 * agent's own tasks are listed only for the dry run's log (`main`), since its Auto-send message carries them; those it
 * carries today too (a trigger, a-merged-dependency-reaches-its-agent) are left out.
 */
export function planWakes(workspaces: readonly Workspace[], said: Readonly<Record<string, unknown>>, now: number, since: number): { due: Wake[]; passed: Wake[]; main: Wake[] } {
  const out = { due: [] as Wake[], passed: [] as Wake[], main: [] as Wake[] };
  for (const w of workspaces) for (const o of w.obligations) {
    const f = autoOff(o, w) ? null : wakeFact(o, w, now, since);
    if (!f) continue;
    const wake = wakeOf(w, o, f), gate = wakeGate(w);
    if (Object.hasOwn(said, wake.said)) continue;
    if (wake.owner === w.mainAgentId && (ordered(o) || reachedDependency(o, w, now))) continue;
    if (gate === "off" || now - f.at > WAKE_MAX_AGE_MS) out.passed.push(wake);
    else if (gate === "go" && now - f.at >= WAKE_SETTLE_MS) (wake.owner === w.mainAgentId ? out.main : out.due).push(wake);
  }
  return out;
}

/**
 * The PRs whose release a task needs to know: merged, not known to be out yet. A task that names the release needs it
 * whatever its status, since it comes due and closes by it; one that waits for a deploy only for its wake (`wakes`).
 */
export function releasesWanted(workspaces: readonly Workspace[], now: number, wakes = true): Pr[] {
  const out = new Map<string, Pr>();
  for (const w of workspaces) if (w.enable_tracking && !w.archived) for (const o of w.obligations) {
    if (finishedTask(o) || o.movedTo || o.trigger?.event === "now" || stageOf(o) === "merged" || stageOf(o) === "deployed" && !(wakes && waits(o))) continue;
    for (const k of o.afterPrs) {
      const p = w.prs.find(p => p.key === k), s = p?.snapshot;
      if (!p || !s?.complete || s.state !== "MERGED" || !s.mergeCommit || p.release?.state === "out") continue;
      if (stageOf(o) === "deployed" && deployState(p, now) !== "none") continue;
      out.set(p.key, p);
    }
  }
  return [...out.values()];
}
