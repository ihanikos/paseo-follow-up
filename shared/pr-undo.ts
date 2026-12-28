/**
 * Undo on the Pull requests page (invariant 372, `prs-undo-takes-it-back`). After Auto-merge, Turn off auto-merge,
 * Ready for review, Mark as draft, Add reviewers or Pick reviewers…, one toast for the whole batch offers Undo for
 * UNDO_MS; Undo runs the inverse through `follow.pr-batch`, the path `pr_batch` takes too, so an agent undoes the same
 * way with the same plan → confirm. A merge has no inverse unless it only joined a label queue (out of the queue again,
 * invariant 1234), nor does Approve on GitHub, which can't take one back; on
 * GitLab Approve's inverse is `unapprove` (invariant 409), so its toast offers Undo there.
 *
 * A batch's plan also reads the page's own writes (`afterWrite`, kept for WRITE_KEEP_MS): GitHub's search lags a write
 * by seconds, and a read that still showed the old state would refuse the Undo ("auto-merge is off"). The rows stay as
 * read, so nothing jumps section under the developer.
 */
import { changeNoun, forgeOf, parsePrKey, refOf } from "./forge";
import { english } from "./i18n";
import { hasLabel, joinLabels, labelQueue } from "./merge-queue";
import type { BatchKind, InboxPr } from "./pr-inbox";

/** How long the Undo toast stays. */
export const UNDO_MS = 8_000;
/** How long an Undo toast shown before the forge answers waits for that answer (a batch that never answers still goes). */
export const UNDO_WAIT_MS = 120_000;
/** How long a batch's plan reads the server's own write while GitHub's search catches up. */
export const WRITE_KEEP_MS = 2 * 60_000;

/** Each action's inverse. Merge is absent (a merge is final; joining a label queue isn't one yet: `inverseOf`); Approve's only on GitLab (`undoable`). */
export const UNDO_OF: Partial<Record<BatchKind, BatchKind>> = {
  auto_merge: "auto_merge_off", auto_merge_off: "auto_merge",
  approve: "unapprove",
  ready: "draft", draft: "ready",
  add_reviewers: "remove_reviewers",
  // Back to the branch it left (invariant 1014): the worker kept that branch with its own write.
  retarget: "unretarget",
  add_labels: "remove_labels", add_assignees: "remove_assignees",
};
/** An action's inverse; a merge's counts only where it put a label queue's label on a PR (`BatchResult.undo`, invariant 1234). */
const inverseOf = (action: BatchKind): BatchKind | undefined => joins(action) ? "dequeue" : UNDO_OF[action];
/** Actions that may only have put a label queue's labels on: a merge, and the same with its fast-track label. */
const joins = (action: BatchKind) => action === "merge" || action === "fast_track";

/** An action that adds named people or labels: its Undo takes back exactly the ones it added, which only the answer says. */
export const addsNames = (action: string) => action.startsWith("add_");
/** An action that names people or labels, an Undo's too: a Retry sends the same names again. */
export const takesNames = (action: string) => /^(add|remove)_/.test(action);

/** One batch's outcome, as `follow.pr-batch` answers it. `reviewers`: who an add_reviewers run asked, or the labels or people the + added. */
export type BatchResult = { key: string; state: string; result: string; reviewers?: string[]; /** People GitHub wouldn't assign. */ left?: string[]; /** A merge that put its label on this PR: the one Undo takes it off. */ undo?: boolean };
/** One inverse call: the keys it takes, and for the inverse of an add (`addsNames`) who or what to take back. */
export type UndoRun = { action: BatchKind; keys: string[]; reviewers?: string[] };
export type UndoToast = { message: string; runs: UndoRun[] };

/** Words that read the same over one PR's number and over a count. */
const same = (say: (what: string) => string) => ({ one: say, many: (n: number, shorts: string) => say(`${n} ${shorts}`) });
const WORDS: Partial<Record<BatchKind, { one: (ref: string) => string; many: (n: number, shorts: string) => string }>> = {
  auto_merge: { one: r => `Auto-merge on for ${r}`, many: (n, s) => `Auto-merge on for ${n} ${s}` },
  auto_merge_off: { one: r => `Auto-merge off for ${r}`, many: (n, s) => `Auto-merge off for ${n} ${s}` },
  ready: { one: r => `${r} is ready for review`, many: (n, s) => `${n} ${s} ready for review` },
  draft: { one: r => `${r} is a draft again`, many: (n, s) => `${n} ${s} back to draft` },
  add_reviewers: { one: r => `Reviewers asked on ${r}`, many: (n, s) => `Reviewers asked on ${n} ${s}` },
  add_labels: same(pr => english("prs.add.labelsOn", { pr })), add_assignees: same(pr => english("prs.add.assignedTo", { pr })),
  approve: { one: r => `Approved ${r}`, many: (n, s) => `Approved ${n} ${s}` },
  fast_track: { one: r => english("prs.queue.fastOne", { pr: r }), many: (n, s) => english("prs.queue.fastMany", { count: n, noun: s }) },
  merge: { one: r => english("prs.queue.addedOne", { pr: r }), many: (n, s) => english("prs.queue.addedMany", { count: n, noun: s }) },
  retarget: { one: r => english("prs.baseMerged.doneOne", { pr: r }), many: (n, s) => english("prs.baseMerged.doneMany", { count: n, noun: s }) },
};
/** Whether a done run can be taken back: an approval only on GitLab, which can unapprove (invariant 409). */
const undoable = (action: BatchKind, key: string) => action !== "approve" || forgeOf(parsePrKey(key)?.repo ?? "") === "gitlab";

/**
 * The toast a batch gets: one for the whole batch, over the PRs it changed (a refused or failed one has nothing to
 * take back), or null when the action has no Undo or nothing changed. Add reviewers' Undo takes back exactly who each
 * PR was asked, one call per distinct list. `say`: the caller's own message over what changed (an Assistant card's
 * "Asked Ana, Ben to review #2241"); the page keeps its own.
 */
/**
 * A page batch's answer, read from follow.pr-inbox's outcomes (a-page-batch-replies-once-queued): null while any of its
 * PRs still runs, else one result per key, the shape the waiting reply gave. A PR a later batch took over counts as
 * uncertain: this batch's own outcome is gone, so its Undo offers nothing for it.
 */
export const RESTARTED_BEFORE_ANSWER = "Follow-up restarted before GitHub answered";
export const NO_ANSWER_KEPT = "Follow-up no longer has GitHub's answer";
/**
 * `boot`: the worker's boot the batch was queued under and the one this read came from. Same boot, a PR with no outcome
 * is a read from before the batch (a refresh in flight): wait, never settle on it. Another boot (a restart, a kill, a
 * write held past the stop's deadline): every PR not settled reads uncertain, RESTARTED_BEFORE_ANSWER. `stale`: waited
 * so long (past the server's 10-minute keep) that a missing outcome can't come back: uncertain too.
 */
/** A batch id's place in its worker's order (`b<seq>-<ms>`, PrInbox.batch); unknown shapes sort first. */
export function batchSeq(id: string): number { const m = /^b(\d+)-/.exec(id); return m ? Number(m[1]) : -1; }
export function batchResults(outcomes: Readonly<Record<string, { state: string; result: string; batch?: string; reviewers?: string[]; left?: string[]; undo?: boolean }>>, batch: string, keys: readonly string[], o: { queued?: string; read?: string; stale?: boolean } = {}): BatchResult[] | null {
  const restarted = !!o.queued && !!o.read && o.queued !== o.read;
  const out: BatchResult[] = [];
  for (const key of keys) {
    const x = outcomes[key];
    if (restarted && (!x || x.batch !== batch || x.state === "running")) { out.push({ key, state: "uncertain", result: RESTARTED_BEFORE_ANSWER }); continue; }
    // An outcome from an EARLIER batch (a read that left before this batch's ack) says nothing about this one yet:
    // the same as no outcome. Only a later batch (higher sequence, same worker) is a takeover.
    const older = !!x && x.batch !== batch && batchSeq(x.batch ?? "") < batchSeq(batch);
    if ((!x || older) && o.queued && !o.stale) return null;
    // Gone after the wait: the page shows it unconfirmed. Taken over by a later batch (""): that batch's row speaks.
    if (!x || older) { out.push({ key, state: "uncertain", result: o.queued ? NO_ANSWER_KEPT : "" }); continue; }
    if (x.batch !== batch) { out.push({ key, state: "uncertain", result: "" }); continue; }
    if (x.state === "running") return null;
    out.push({ key, state: x.state, result: x.result, ...(x.reviewers?.length ? { reviewers: x.reviewers } : {}), ...(x.left?.length ? { left: x.left } : {}), ...(x.undo ? { undo: true } : {}) });
  }
  return out;
}

/** What a batch with no Undo says once it ran: the server's own words, once each; null when nothing went through. */
export function doneWords(results: readonly BatchResult[]): string | null {
  return [...new Set(results.filter(r => r.state === "submitted" && r.result).map(r => r.result))].join(" ") || null;
}

export function undoToast(action: BatchKind, results: readonly BatchResult[], say?: (done: readonly BatchResult[]) => string): UndoToast | null {
  const inverse = inverseOf(action); const words = WORDS[action];
  if (!inverse || !words) return null;
  const done = results.filter(r => r.state === "submitted" && undoable(action, r.key) && (!addsNames(action) || r.reviewers?.length));
  if (!done.length || joins(action) && !done.some(r => r.undo)) return null;
  const repos = done.map(r => parsePrKey(r.key)?.repo ?? "");
  const first = parsePrKey(done[0]!.key);
  const message = say ? say(done) : done.length === 1 && first ? words.one(refOf(first.repo, first.number)) : words.many(done.length, changeNoun(repos).shorts);
  if (!addsNames(action)) return { message, runs: [{ action: inverse, keys: done.filter(r => !joins(action) || r.undo).map(r => r.key) }] };
  const byList = new Map<string, UndoRun>();
  for (const r of done) {
    const list = [...r.reviewers!].sort(); const id = JSON.stringify(list);
    const run = byList.get(id) ?? { action: inverse, keys: [], reviewers: list };
    run.keys.push(r.key); byList.set(id, run);
  }
  return { message, runs: [...byList.values()] };
}

const sameLogin = (a: string, b: string) => a.replace(/^@/, "").toLowerCase() === b.replace(/^@/, "").toLowerCase();
/**
 * A row with the developer's own review on it before the forge's read shows it. A stacked PR's count (`needs`, no decision
 * from GitHub) takes a new approval off at once, never one the read counted already; the next read puts right what this
 * can't know (a code owner's rule). Where GitHub decides, its next answer does.
 */
export function afterReview(p: InboxPr, review: InboxPr["yourReview"], logins: readonly string[]): InboxPr {
  const left = p.needs && p.decision === "none" ? p.needs.left + Number(p.yourReview?.state === "approved") - Number(review?.state === "approved") : null;
  return { ...p, yourReview: review, ...(left === null ? {} : { needs: left > 0 ? { ...p.needs, left } : undefined }),
    ...(review ? { reviewers: p.reviewers.map(x => !x.team && logins.some(l => sameLogin(l, x.login)) ? { ...x, state: review.state } : x) } : {}) };
}
/** A row as the page's own write left it (`logins`: the developer's own), before GitHub's search shows it. Only a merge that joined a label queue shows here. */
export function afterWrite(p: InboxPr, action: BatchKind, reviewers: readonly string[] = [], logins: readonly string[] = []): InboxPr {
  switch (action) {
    case "auto_merge": return { ...p, autoMerge: true };
    case "auto_merge_off": return { ...p, autoMerge: false };
    case "ready": return { ...p, draft: false };
    case "draft": return { ...p, draft: true };
    case "add_reviewers": {
      const add = reviewers.filter(l => !p.reviewers.some(x => sameLogin(x.login, l)));
      return add.length ? { ...p, reviewers: [...p.reviewers, ...add.map(login => ({ login, ...(login.includes("/") ? { team: true } : {}), state: "waiting" as const }))] } : p;
    }
    case "remove_reviewers": return { ...p, reviewers: p.reviewers.filter(x => x.state !== "waiting" || !reviewers.some(l => sameLogin(x.login, l))) };
    case "add_labels": case "remove_labels": case "add_assignees": case "remove_assignees": {
      const field = action.endsWith("labels") ? "labels" as const : "assignees" as const;
      // A label's own @ is part of its name.
      const rest = (p[field] ?? []).filter(x => field === "labels" ? !hasLabel(reviewers, x) : !reviewers.some(l => sameLogin(x, l)));
      // Only the pane's read knows a GitHub PR's assignees (the worker keeps that read right): a row without them stays without.
      return field === "assignees" && !p.assignees ? p : { ...p, [field]: addsNames(action) ? [...rest, ...reviewers] : rest };
    }
    // Approve's write shows as the developer's approval, so its Undo (unapprove, GitLab) isn't refused as "not approved".
    case "approve": return afterReview(p, { state: "approved", at: Date.now() }, logins);
    case "unapprove": return afterReview(p, null, logins);
    // Joining a label queue shows as its label on the PR, so its Undo isn't refused as "not in the merge queue".
    case "merge": return labelQueue(p.queue) && !hasLabel(p.labels, p.queue.label) ? { ...p, labels: [...p.labels ?? [], p.queue.label] } : p;
    case "fast_track": return labelQueue(p.queue) ? { ...p, labels: [...p.labels ?? [], ...joinLabels(p.queue, true).filter(l => !hasLabel(p.labels, l))] } : p;
    case "dequeue": { const q = p.queue; return labelQueue(q) ? { ...p, labels: (p.labels ?? []).filter(l => !joinLabels(q, true).some(x => hasLabel([l], x))) } : p; }
    // Retarget's write shows the PR on its new base at once, so the row's Retarget doesn't come back before GitHub's search.
    case "retarget": return p.baseMerged ? { ...p, baseRef: p.baseMerged.into, baseMerged: undefined } : p;
    default: return p;
  }
}
/** Which of a row's writes replace each other: an Undo replaces what it undoes; labels and people added one after another each stay. */
export const writeSlot = (action: BatchKind, names: readonly string[] = []) => /_(labels|assignees)$/.test(action) ? `${action.replace(/^[a-z]+_/, "")}:${JSON.stringify([...names].sort())}` : action === "auto_merge" || action === "auto_merge_off" ? "auto" : action === "ready" || action === "draft" ? "draft" : action === "add_reviewers" || action === "remove_reviewers" ? "reviewers" : action === "approve" || action === "unapprove" ? "approval" : action === "retarget" || action === "unretarget" ? "base" : action === "merge" || action === "fast_track" || action === "dequeue" ? "queue" : null;

/** What the page does with the Undo toast: push, narrow, take away, and run an inverse through follow.pr-batch. */
export type UndoEffects = {
  /** `waiting`: shown before the forge answers, so it keeps no clock until `update` starts its Undo window. */
  push: (message: string, onUndo: () => void, waiting: boolean) => number;
  /** New words and a fresh Undo window (`UNDO_MS`) from now. */
  update: (id: number, message: string, onUndo: () => void) => void;
  dismiss: (id: number) => void;
  run: (action: BatchKind, keys: string[], reviewers?: string[]) => void;
};
/**
 * The Undo toast for one batch, shown the moment the action is pressed (`undo-shows-at-once`): the forge's write
 * takes seconds, and an Undo that comes after it reads as nothing happened. It names every key the batch asked for;
 * `settle` with the forge's answer narrows it to what changed (or takes it away when nothing did), and an Undo pressed
 * before the answer runs once the answer says what to take back. The early toast keeps no clock while the forge
 * hasn't answered; a merge waits for it too (only a queued one has an Undo); the Undo window starts when the answer lands, so a slow write still leaves all of it. Add reviewers waits for the answer as before: its
 * Undo takes back exactly who was asked, which only the answer says. Labels and assignees show it at once: the
 * picker offers only ones the PR doesn't have. Actions with no inverse get no toast.
 */
export function undoFlow(action: BatchKind, keys: readonly string[], fx: UndoEffects, say?: (done: readonly BatchResult[]) => string): { settle: (results: readonly BatchResult[]) => void; undo: () => void } {
  const early = action === "add_reviewers" || joins(action) ? null : undoToast(action, keys.map(key => ({ key, state: "submitted", result: "", reviewers: [""] })));
  let runs: UndoRun[] | null = null; let pressed = false; let done = false;
  const go = () => { if (done || !runs) return; done = true; for (const r of runs) fx.run(r.action, r.keys, r.reviewers); };
  const undo = () => { pressed = true; go(); };
  const id = early ? fx.push(early.message, undo, true) : null;
  return {
    undo,
    settle(results) {
      const t = undoToast(action, results, say);
      runs = t?.runs ?? [];
      if (pressed) { go(); return; }
      if (!t) { if (id !== null) fx.dismiss(id); return; }
      if (id === null) fx.push(t.message, undo, false); else fx.update(id, t.message, undo);
    },
  };
}

/**
 * The outcomes a queued reply stands for, to put into the page's read at once (a-page-batch-replies-once-queued): each
 * PR still running carries the batch's id, so a read without them never settles the batch as unconfirmed.
 */
export function queuedOutcomes(batch: string, action: string, results: readonly { key: string; state: string }[], at = Date.now()): Record<string, { batch: string; action: string; state: "running"; result: string; at: number }> {
  return Object.fromEntries(results.filter(r => r.state === "running").map(r => [r.key, { batch, action, state: "running" as const, result: "", at }]));
}
