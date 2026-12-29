import { finishedTask, taskStage } from "../shared/finished";
import { checkedCommand } from "../shared/terminal-command";
import { randomUUID } from "node:crypto";
import type { Obligation, Workspace } from "../shared/model";
import { lifecycleWrite } from "../shared/follow-up";
import { communicationKey, communicationSchema, replyRecorded, type Communication } from "../shared/communication";
import { storedTrigger, type TaskTrigger, type TaskTriggerInput } from "../shared/task-trigger";
import { currentQuestion } from "../shared/questions";
import { RECHECK_DAYS } from "../shared/task-due";
import { linksFor, pointsAtLinks, pointsOutside } from "../shared/points-at";
import { ASK_LINKS_MAX, askLinksFor, linksStillAsked } from "../shared/ask-links";
import { checkedText } from "../shared/ask-text";
import { resolveTask, sameTask, similarLines, similarOpen, tasksListed } from "../shared/task-dup";
import { dropEvidence } from "../shared/still-needed";

type Update = {
  /** Required for a new task; an update by id keeps the stored title when it is left out. */
  id?: string; title?: string; status: Obligation["status"]; afterPrs?: string[]; evidence?: string;
  /** While blocked: the developer's question. Kept across blocked updates that omit it; dropped when the task leaves blocked. */
  ask?: string;
  /** While blocked: the question (Q7) the task waits on, instead of an ask. Its words become the ask, and it covers the task. */
  question?: string;
  /** While blocked: what the ask wants of the developer, a decision or an action they take and report back. */
  need?: "decision" | "action";
  /** With an action ask: the one line the developer runs (Copy, Open in terminal). Kept like need; "" clears it. */
  command?: string;
  /** Background for whoever works it (Make a task: the question and its answer). Kept when an update leaves it out. */
  note?: string;
  dependencyStage?: "merged" | "deployed" | "released"; enable_follow_up?: boolean; communication?: Pick<Communication, "threadUrl" | "recipient"> & Partial<Communication>;
  trigger?: TaskTriggerInput | TaskTrigger | null;
  /** due-by-fact: when to look at it again, "YYYY-MM-DD" or an ISO time. An open task with no PRs gets RECHECK_DAYS out by default. */
  recheck?: string;
  /** The clock (tests); defaults to Date.now(). */
  now?: number;
  /** The calling agent (from the daemon, never an argument). */
  caller?: string;
  /** The agent actually doing it, when the caller names another (an orchestrator's subagent). */
  workingAgentId?: string;
  /** Add it even when a similar open task exists (a-new-task-is-checked-once). */
  new?: boolean;
  /** The files it edits, paths or globs (coordination's lanes and hot files). [] clears them; left out keeps them. */
  touches?: string[];
  /** What a blocked ask is about, on its card (an-ask-carries-what-it-points-at). [] clears them; left out keeps them while the ask stays. */
  links?: Obligation["links"];
  /** What the developer sends or pastes for the ask (an-ask-carries-its-text). "" clears it; left out keeps it while the ask stays. */
  text?: string;
  /** False with agent cards off: the refusal then never says to show one. */
  canShow?: boolean;
  /** An upstream issue or PR link it waits for (working-means-something-is-moving); null clears, left out keeps. */
  waitsFor?: string | null;
  /** every-developer-turn-has-a-disposition: the developer turn this write records (one ask, one task). */
  fromTurn?: string;
};
/**
 * a-new-task-is-checked-once: a write without an id is checked against this workspace's open tasks, once, here. The
 * caller's own exact title updates that task (a repeated write); a similar title is refused with up to DUP_MAX lines
 * naming each by id, unless the agent passes new=true. Clean: nothing. Only agent writes (a caller) are checked.
 */
function newTaskCheck(w: Workspace, input: Update): Obligation | undefined {
  if (!input.caller || input.new) return undefined;
  const same = sameTask(w, input.title!, input.caller);
  if (same) return same;
  const similar = similarOpen(w, input.title!);
  if (similar.length) throw tasksListed(similarLines(similar));
  return undefined;
}

/**
 * every-developer-turn-has-a-disposition: `fromTurn` records the developer turn the write is for on the task (`turns`).
 * One ask, one task: when the task already holds a different turn, `out.secondAsk` names it for the reply.
 */
export function updateObligation(w: Workspace, input: Update, out?: { secondAsk?: string }): Obligation {
  const prior = input.fromTurn ? new Map(w.obligations.map(o => [o.id, o.turns ?? []])) : null;
  const task = applyUpdate(w, input);
  if (out) delete out.secondAsk;
  if (input.fromTurn && prior) {
    const turns = prior.get(task.id) ?? [];
    if (!turns.includes(input.fromTurn)) {
      if (turns.length && out) out.secondAsk = task.title;
      task.turns = [...turns, input.fromTurn].slice(-10);
    }
  }
  return task;
}
function applyUpdate(w: Workspace, input: Update): Obligation {
  const { id, dependencyStage, enable_follow_up, communication } = input;
  let status = input.status;
  // An update by id keeps its title (title-kept-by-id): after a compaction agents know the id, not the exact words.
  if (!id && !input.title?.trim()) throw new Error("title is required for a new task; an update by id keeps the stored title.");
  const existing = id ? resolveTask(w, id) : (communication ? w.obligations.find(o => o.communication && !finishedTask(o) && communicationKey(o.communication) === communicationKey(communicationSchema.parse(communication))) : undefined) ?? newTaskCheck(w, input);
  const addsPr = !!existing && !!input.afterPrs?.some(k => !existing.afterPrs.includes(k));
  if (existing?.status === "done" && status === "done") {
    // 985.4 (a-new-pr-or-question-reopens-a-closed-task): a new PR on a task Follow-up closed reopens it, whatever status
    // the agent passed; the PR is more work on it.
    if (addsPr && existing.closedBy) status = "waiting";
    // 985.3 (done-on-a-closed-task-is-a-no-op): done again on a done task (Follow-up closed it, or the agent did) is a
    // success, never an error: an agent that closes its own work after Follow-up did must not hear a refusal it then
    // works around. Only words it gives change (a new title renames, title-kept-by-id; new evidence is kept); nothing
    // else is checked or touched.
    else if (!addsPr) {
      const title = input.title?.trim();
      const evidence = input.evidence?.trim();
      if (title && title !== existing.title) { existing.title = title; existing.revision++; }
      if (evidence && evidence !== existing.evidence) existing.evidence = input.evidence!;
      return existing;
    }
  }
  const title = input.title ?? existing!.title;
  const afterPrs = input.afterPrs ?? existing?.afterPrs ?? [];
  const evidence = input.evidence ?? existing?.evidence ?? "";
  // question="Q7": blocked on an open (or answered) question; its words become the ask and it covers the task, so the
  // task makes no second card (one-decision-one-card).
  const pointed = input.question ? currentQuestion(w.questions, input.question) : null;
  if (input.question) {
    if (status !== "blocked") throw new Error("question goes with status=blocked: the task waits on that question.");
    if (input.ask) throw new Error("Pass question or ask, not both: question points at a question you already asked.");
    if (!pointed) throw new Error(`No question ${input.question} in this workspace that still asks something. Ask it with ask_question (task set to this task) first.`);
    if (pointed.taskRevision !== null) throw new Error(`${pointed.id} is a blocked task's own card. Point at a question you asked with ask_question.`);
  }
  const asked = pointed ? `${pointed.id}: ${pointed.question}`.slice(0, 1000) : input.ask;
  const ask = status === "blocked" ? (asked ?? (existing?.status === "blocked" ? existing.ask : undefined))?.trim() || undefined : undefined;
  // Kept like the ask across blocked updates that leave it out; a new ask without need is read afresh.
  const need = ask ? input.need ?? (existing?.status === "blocked" && !input.ask && !input.question ? existing.need : undefined) : undefined;
  if (input.need && !ask) throw new Error("need goes with a blocked task's ask (or question).");
  // ask-to-run-shows-the-command: an action's command is one line, kept like need while the same task stays blocked.
  const givenCommand = input.command === undefined || input.command === "" ? input.command : checkedCommand(input.command);
  if (givenCommand && (!ask || pointed)) throw new Error("command goes with a blocked task's own ask (status=blocked, ask, need=action), not with question.");
  if (givenCommand && input.need === "decision") throw new Error("command goes with need=action: something the developer runs and reports back.");
  const command = !ask || pointed ? undefined : givenCommand !== undefined ? givenCommand || undefined : input.need === "decision" || (input.ask && input.ask.trim() !== existing?.ask) ? undefined : existing?.status === "blocked" ? existing.command : undefined;
  if (input.links?.length && (!ask || pointed)) throw new Error("links go with a blocked task's own ask (status=blocked, ask); a question asked with ask_question has its own.");
  // Only an agent's new ask is read for a pointer: a status write on the same ask is never refused.
  const sameAsk = !!ask && existing?.status === "blocked" && existing.ask === ask;
  const givenText = checkedText(input.text);
  if (givenText && (!ask || pointed)) throw new Error("text goes with a blocked task's own ask (status=blocked, ask); a question asked with ask_question has its own.");
  const text = !ask || pointed ? undefined : givenText !== undefined ? givenText || undefined : sameAsk ? existing?.text : undefined;
  // an-ask-shows-its-links: what the evidence and the workspace's PRs link answers "links below". The card reads them itself
  // (syncTaskQuestions).
  const allPages = pointsAtLinks(pointsOutside({ question: ask }));
  // Cleared from the same ask: its words are read again, for the text may have been all they pointed at.
  const cleared = givenText === "" && !!existing?.text;
  const found = (o: { evidence?: string; note?: string }, given?: Obligation["links"]) => askLinksFor(w, { words: [ask], task: { ...o, afterPrs }, given, allPages });
  const read = () => linksFor({ question: ask }, undefined, { cards: w.shownCards ?? [], agentId: input.caller!, kept: existing?.links, canShow: input.canShow, found: found({ evidence, note: input.note ?? existing?.note }), text });
  if (sameAsk && cleared && !pointed && !input.links && input.caller) read();
  const links = !ask || pointed ? [] : input.links ?? (sameAsk || !input.caller ? existing?.links ?? [] : read());
  // New evidence on the same ask: what the old one linked stays only while the ask names it or says links are below. Apart
  // from the agent's own links, so the card reads it again each time (a PR that ended since goes).
  const earlier = sameAsk && !pointed && !input.links ? existing!.pastLinks ?? [] : [];
  const replaced = sameAsk && !pointed && !input.links && evidence !== existing!.evidence ? found({ evidence: existing!.evidence }, existing!.links).links : [];
  const pastLinks = linksStillAsked(w, ask ?? "", [...replaced, ...earlier.filter(l => !replaced.some(r => r.url === l.url))], allPages).slice(0, ASK_LINKS_MAX);
  const needWithCommand = command ? "action" as const : need;
  if (finishedTask({ status }) && !(existing?.status === status ? evidence.trim() : input.evidence?.trim())) throw new Error("Completed or waived work requires result evidence.");
  if (afterPrs.some(key => !w.prs.some(p => p.key === key))) throw new Error("Register dependency PRs before referencing them.");
  if (lifecycleWrite(existing, { title, afterPrs })) throw new Error("PR approval, merging and deployment belong in Pull requests. Record a concrete follow-up action such as verifying behavior after deployment, with afterPrs and dependencyStage=deployed.");
  const destination = communication ? communicationSchema.parse({ ...existing?.communication, ...communication }) : existing?.communication;
  if (destination?.replyUrl && !replyRecorded(destination)) throw new Error("The reply receipt must be a different message in the original Slack workspace/channel/thread.");
  if (destination && status === "done" && !replyRecorded(destination)) throw new Error("A draft is not a sent reply. Record communication.replyUrl before completing this task; use blocked when posting is unavailable or uncertain.");
  const now = input.now ?? Date.now();
  // An at trigger's time is resolved and checked here (inMinutes from now, an ISO time with its offset); the same time
  // again keeps whether it already went out (a-scheduled-task-arrives-once-at-its-time).
  const trigger = input.trigger === undefined ? existing?.trigger : storedTrigger(input.trigger, existing?.trigger, now);
  if (trigger?.event === "now" && (afterPrs.length || trigger.delayDays)) throw new Error("Now requires no PR dependencies or delay. Choose a merge/deploy trigger for delayed work.");
  if (trigger && (trigger.event === "merge" || trigger.event === "deploy") && !afterPrs.length) throw new Error("Select at least one owned PR for a merge/deploy trigger.");
  const stage = trigger?.event === "merge" ? "merged" : trigger?.event === "deploy" ? "deployed" : dependencyStage ?? taskStage(existing ?? {});
  const followUp = enable_follow_up ?? (input.trigger !== undefined ? !!trigger : existing?.enable_follow_up ?? false);
  // due-by-fact: every open task knows what moves it. With no PRs that is a re-check date: the agent's, else
  // RECHECK_DAYS from this update (an update is the agent looking at it). A finished task records when.
  const recheck = input.recheck === undefined ? undefined : /^\d{4}-\d{2}-\d{2}$/.test(input.recheck) ? Date.parse(`${input.recheck}T00:00:00Z`) : Date.parse(input.recheck);
  if (recheck !== undefined && !Number.isFinite(recheck)) throw new Error("recheck is a date: \"YYYY-MM-DD\" or an ISO time.");
  const finished = finishedTask({ status });
  const kept = existing?.recheckAt && Date.parse(existing.recheckAt) > now ? existing.recheckAt : undefined;
  // A task blocked on the developer gets none by default: the answer (or the question closing) is what moves it, and a
  // default date would hold that (shared/task-due.ts taskDue). Only a recheck the agent passes holds it.
  const recheckAt = finished ? undefined : recheck !== undefined ? new Date(recheck).toISOString() : ask ? undefined : kept ?? (afterPrs.length ? undefined : new Date(now + RECHECK_DAYS * 86_400_000).toISOString());
  // The ask's own time: kept while the same ask stays blocked, new when the task blocks again or asks something else.
  const blockedAt = ask ? (existing?.status === "blocked" && existing.ask === ask ? existing.blockedAt : undefined) ?? new Date(now).toISOString() : undefined;
  const finishedAt = finished ? (existing && finishedTask(existing) ? existing.finishedAt : undefined) ?? new Date(now).toISOString() : undefined;
  const record = { title, status, afterPrs, evidence: evidence || (destination ? `Reply to ${destination.recipient}: ${destination.threadUrl}` : ""), enable_follow_up: followUp, dependencyStage: stage === "merged" ? "merged" as const : "deployed" as const, category: "follow_up" as const, ...(destination ? { communication: destination } : {}), ...(trigger !== undefined ? { trigger } : {}) };
  // Who is working on it: set whenever status is working (the named agent, else the caller); kept as history otherwise.
  const worker = status === "working" ? input.workingAgentId ?? input.caller ?? existing?.workingAgentId : input.workingAgentId ?? existing?.workingAgentId;
  if (worker) Object.assign(record, { workingAgentId: worker });
  // coordination: every write stamps the task, so a quiet hand-off counts from the last word on it.
  Object.assign(record, { updatedAt: new Date(now).toISOString() });
  if (existing) {
    const before = existing.revision;
    const reopened = ["done", "waived", "blocked"].includes(existing.status) && ["pending", "waiting"].includes(status);
    if (reopened || existing.title !== title || JSON.stringify(existing.afterPrs) !== JSON.stringify(afterPrs) || existing.dependencyStage !== record.dependencyStage || !!existing.untilReleased !== (stage === "released") || JSON.stringify(existing.communication) !== JSON.stringify(destination) || JSON.stringify(existing.trigger) !== JSON.stringify(trigger) || existing.enable_follow_up !== followUp || (existing.ask ?? "") !== (ask ?? "") || existing.need !== needWithCommand || existing.recheckAt !== recheckAt) existing.revision++;
    // a-task-s-card-keeps-its-title: a new name isn't a new ask, so the card the developer answered or dismissed still
    // stands for it and doesn't come back as a new one.
    if (ask && existing.status === "blocked" && existing.ask === ask && existing.title !== title) {
      for (const q of w.questions) if (q.taskId === existing.id && q.taskRevision === before && q.question === ask) q.taskRevision = existing.revision;
    }
    // A changed ask is a new decision: what covered the old one doesn't cover it (syncTaskQuestions looks again).
    if ((existing.ask ?? "") !== (ask ?? "")) delete existing.coveredBy;
    Object.assign(existing, record);
    if (stage === "released") existing.untilReleased = true; else delete existing.untilReleased;
    if (ask) existing.ask = ask; else delete existing.ask;
    if (needWithCommand) existing.need = needWithCommand; else delete existing.need;
    if (command) existing.command = command; else delete existing.command;
    if (links.length) existing.links = links; else delete existing.links;
    if (text) existing.text = text; else delete existing.text;
    if (pastLinks.length) existing.pastLinks = pastLinks; else delete existing.pastLinks;
    if (recheckAt) existing.recheckAt = recheckAt; else delete existing.recheckAt;
    if (finishedAt) existing.finishedAt = finishedAt; else delete existing.finishedAt;
    if (blockedAt) existing.blockedAt = blockedAt; else delete existing.blockedAt;
    if (status !== "waived") delete existing.waivedBy;
    if (!finished) delete existing.closedBy;
    if (pointed && ask) existing.coveredBy = pointed.id;
    if (input.note) existing.note = input.note;
    if (input.touches) { if (input.touches.length) existing.touches = [...new Set(input.touches)]; else delete existing.touches; }
    if (input.waitsFor === null) delete existing.waitsFor;
    else if (input.waitsFor && input.waitsFor !== existing.waitsFor?.url) existing.waitsFor = { url: input.waitsFor, at: new Date().toISOString() };
    return existing;
  }
  const added = { ...record, ...(stage === "released" ? { untilReleased: true } : {}), ...(recheckAt ? { recheckAt } : {}), ...(finishedAt ? { finishedAt } : {}), ...(blockedAt ? { blockedAt } : {}), ...(ask ? { ask } : {}), ...(needWithCommand ? { need: needWithCommand } : {}), ...(command ? { command } : {}), ...(links.length ? { links } : {}), ...(text ? { text } : {}), ...(pointed && ask ? { coveredBy: pointed.id } : {}), ...(input.caller ? { createdBy: input.caller } : {}), ...(input.note ? { note: input.note } : {}), ...(input.touches?.length ? { touches: [...new Set(input.touches)] } : {}), ...(input.waitsFor ? { waitsFor: { url: input.waitsFor, at: new Date().toISOString() } } : {}), id: randomUUID(), revision: 0 };
  w.obligations.push(added); return added;
}

/**
 * a-developer-can-retire-one-task (#633): the developer's Not needed on one open task. It waives that task through the
 * agent's own path (updateObligation, status waived, the reason as evidence), marks it as the developer's, and touches
 * nothing else: the other tasks stay as they are, and no agent is sent anything (a waived task is in no message).
 */
export function waiveTask(w: Workspace, input: { obligationId: string; expectedRevision: number; reason: string; now?: number; by?: string }): Obligation {
  const reason = input.reason.trim();
  if (!reason) throw new Error("Say in a few words why the task isn't needed: the reason is kept in Activity.");
  const o = w.obligations.find(x => x.id === input.obligationId);
  if (!o || o.revision !== input.expectedRevision || finishedTask(o)) throw new Error("Task changed or is already finished. Refresh it before marking it not needed.");
  const waived = updateObligation(w, { id: o.id, status: "waived", evidence: reason, now: input.now });
  waived.waivedBy = input.by ?? "developer";
  return waived;
}

/**
 * 985.5 (reopen-is-an-agent-tool): Reopen on a finished task, the agent's reopen_task and the developer's alike. A done or
 * waived task goes back to waiting, with what closed it dropped (closedBy, waivedBy, finishedAt) and its revision
 * bumped; an open task is left as it is (a success, never an error).
 */
export function reopenTask(w: Workspace, input: { obligationId: string; now?: number }): { task: Obligation; reopened: boolean } {
  const o = resolveTask(w, input.obligationId);
  if (!finishedTask(o)) return { task: o, reopened: false };
  const task = updateObligation(w, { id: o.id, status: "waiting", now: input.now });
  return { task, reopened: true };
}

/** 985.4: an open question asked about a task Follow-up closed reopens it (askQuestion calls this). */
export function reopenForQuestion(w: Workspace, taskId: string | null, now: number): boolean {
  const o = taskId ? w.obligations.find(x => x.id === taskId) : undefined;
  if (!o || o.status !== "done" || !o.closedBy) return false;
  updateObligation(w, { id: o.id, status: "waiting", now });
  return true;
}

/**
 * The Still needed? row's answer on one task (shared/still-needed.ts; one-row-for-old-tasks, tasks-are-never-dropped-silently):
 * Keep stamps it kept (quiet again for another period; its revision and everything else stay), Drop waives it with the
 * note (or the default words) through the same path as Not needed. The only way a quiet task is dropped.
 */
export function answerStillNeeded(w: Workspace, input: { obligationId: string; expectedRevision?: number; answer: "keep" | "drop"; note?: string; days: number | null; now?: number; by: string }): Obligation {
  const o = w.obligations.find(x => x.id === input.obligationId);
  if (!o || finishedTask(o)) throw new Error("That task is already finished or gone. Refresh Needs you.");
  if (input.expectedRevision !== undefined && o.revision !== input.expectedRevision) throw new Error("That task changed since you looked. Refresh Needs you and answer again.");
  const now = input.now ?? Date.now();
  if (input.answer === "keep") { o.kept = { at: new Date(now).toISOString(), by: input.by }; return o; }
  return waiveTask(w, { obligationId: o.id, expectedRevision: o.revision, reason: dropEvidence(input.note, input.days), now, by: input.by });
}
