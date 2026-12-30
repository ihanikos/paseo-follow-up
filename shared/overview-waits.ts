import type { ListPr as Pr, ListWorkspace as Workspace } from "./list";
import { prTone, type PrTone } from "./pr-tone";
import { checksState, compactPrStatus } from "./pr-status";
import { whoMerges } from "./pr-workflow";
import { taskSchedule } from "./task-trigger";
import { finishedPr, finishedTask } from "./finished";
import { lowerLead } from "./now";
import { ownerWait, HELD_REASON, sendingOf, sinceWords } from "./sending";
import { ownerName, ownerRepairFor, ownerSent } from "./owner-line";
import { reviewAsks } from "./send-decision";
import { answersWait, someoneElses, waitingOnWords, waitsOnReviewer } from "./pr-ownership";
import { refIn } from "./forge";

/**
 * an-overview-row-says-what-it-waits-on (invariant 295): the Overview's "Waiting on" rows, the one source of their words
 * on every surface (the tab, the side panel, a phone). Each open PR that isn't approved says what it waits on and who
 * moves it, from what Follow-up already holds, first match wins:
 *   a repair the agent, or the PR's own agent, has (sent, or queued: why it waits, from Home's Sending answer, the governor's hold included) › an open task that names it (its timing: a re-check date,
 *   a time, the PRs it waits for) › its repository's maintainers (they start checks or merge) › running checks ›
 *   an unhandled conflict or failed check (the only red) › review threads › a draft › reviewers › checks not started.
 * Rows that wait on the same thing in the same repository collapse to one row with a count once there are GROUP_MIN.
 */
export const GROUP_MIN = 3;

type Why = { code: "agent" | "queued" | "task" | "maintainers-checks" | "maintainers" | "running" | "fix" | "threads" | "draft" | "reviewers" | "not-started" | "author"; words: string };
export type PrWait = { key: string; number: number; repo: string; title: string; state: string; why: Why; words: string; tone: PrTone };
export type WaitRow = ({ kind: "pr" } & PrWait) | { kind: "group"; key: string; repo: string; words: string; tone: PrTone; prs: PrWait[] };

const LIVE = new Set(["pending", "sending", "sent", "uncertain"]);

/** What a workspace's queued fix waits on: the hold (or not) and Send now, from what Home's Sending group reads. */
export type QueuedFix = { batchId: string; line: string; why: string; what: string; hold: string | null; canSendNow: boolean;
  /** Invariant 463: queued past its settle minute and still waiting: since when (ISO), else null. */
  since: string | null };

/**
 * The workspace's queued repairs, said as Home's Sending row says them (sendingOf): "1 repair queued · next when
 * auto-sends resume". `hold` is the machine-wide hold line (shared/sending.ts autoSendHold) or null; it is kept only
 * when it is what this send waits for. Null when nothing is queued to go out on its own (a send that waits on the
 * developer is a Needs-you item with its own Send).
 */
export function queuedFix(w: Workspace, now: number, hold: string | null): QueuedFix | null {
  const s = sendingOf(w, now, { held: !!hold });
  if (!s || s.state !== "queued") return null;
  return { batchId: s.batchId, line: s.line, why: s.why, what: s.what, hold: hold && s.why === HELD_REASON ? hold : null, canSendNow: s.canSendNow, since: s.since ?? null };
}

function why(p: Pr, w: Workspace, now: number, hold: string | null): Why {
  const s = p.snapshot!;
  const batch = (w.batches ?? []).find(b => LIVE.has(b.state) && b.tasks.some(x => x.target === p.key));
  if (batch?.state === "sent") return { code: "agent", words: "the agent is fixing it" };
  const own = ownerRepairFor(w, p.key);
  if (own && ownerSent(own)) return { code: "agent", words: `${ownerName(own)} is fixing it` };
  if (own) { const wait = ownerWait(own.createdAt, now, !!hold); return { code: "queued", words: `repair queued for ${ownerName(own)}${wait.words}, ${wait.why}` }; }
  if (batch) {
    const fix = queuedFix(w, now, hold);
    return { code: "queued", words: fix?.batchId === batch.id ? `repair ${fix.since ? sinceWords(fix.since, now) : "queued"}, ${fix.why}` : "queued, goes with your Send" };
  }
  const task = (w.obligations ?? []).find(o => !finishedTask(o) && refIn(o.title, p.repo, p.number));
  if (task) return { code: "task", words: `held by a task: ${lowerLead(taskSchedule(task, w, now).label)}` };
  const checks = checksState(s);
  if (whoMerges(p) === "maintainers") return checks === "not-started"
    ? { code: "maintainers-checks", words: `waiting for ${p.repo}'s maintainers to start its checks` }
    : { code: "maintainers", words: `waiting for ${p.repo}'s maintainers to merge it` };
  if (checks === "running") return { code: "running", words: "checks running" };
  // Someone else's PR (invariant 381): its fixes are its author's, never "needs a fix" from this workspace's agent.
  if (someoneElses(s)) return { code: "author", words: "waiting for its author" };
  if (s.conflict || s.failedChecks?.length) return { code: "fix", words: "needs a fix" };
  // A required check cancelled with nothing newer (invariant 855): not a failure, it needs a rerun.
  if (checks === "cancelled") return { code: "fix", words: "a required check was cancelled" };
  if (reviewAsks(s) || s.otherFailedChecks?.length) return { code: "threads", words: "waits on the agent's reply" };
  if (answersWait(s)) return { code: "threads", words: "its answers wait for you" };
  if (s.draft) return { code: "draft", words: "its agent marks it ready" };
  // Answered review waits on its reviewer (invariant 383).
  const reviewer = waitsOnReviewer(s);
  if (reviewer !== null) return { code: "reviewers", words: lowerLead(waitingOnWords(reviewer)) };
  if (checks === "not-started") return { code: "not-started", words: "checks not started" };
  return { code: "reviewers", words: "waiting for reviewers" };
}

/**
 * Whether a PR's conflict or failed check is in someone's hands: a repair queued or with the agent, an open task that
 * names it, its maintainers, running checks. The one handled test (invariant 295, red-only-when-unhandled): the Overview's
 * rows, the head's "N to fix", the stack bar, the index's PULL REQUESTS count and stack rows and the stack ladder all
 * read it, so a fix on its way is never red on one surface and calm on another. False for anything else, a fix that
 * needs the person included.
 */
export function fixHandled(p: Pr, w: Workspace, now: number): boolean {
  return prTone(p) === "danger" && why(p, w, now, null).code !== "fix";
}

/** prTone as the view paints it: a handled fix reads as waiting ("pending"), never red. */
export function shownTone(p: Pr, w: Workspace, now: number): PrTone {
  return fixHandled(p, w, now) ? "pending" : prTone(p);
}

/** One PR's row: its state in the index's words, then what it waits on. Red only for what nobody handles. */
export function prWait(p: Pr, w: Workspace, now: number, o: { hold?: string | null } = {}): PrWait {
  const y = why(p, w, now, o.hold ?? null);
  const raw = prTone(p);
  const state = compactPrStatus(p).label;
  const word = ({ Conflicts: "conflict", "Checks failed": "check failed", Checking: "checks running", "Checks not started": "checks not started" } as Record<string, string>)[state] ?? state.toLowerCase();
  // The state word only when it adds something the reason doesn't say.
  const quiet = y.code === "running" || y.code === "maintainers-checks" || y.code === "maintainers" || y.code === "reviewers" || y.code === "not-started" || (y.code === "draft" && word === "draft");
  const words = y.code === "draft" ? `draft · ${y.words}` : quiet ? y.words : `${word} · ${y.words}`;
  const tone: PrTone = y.code === "fix" ? "danger" : raw === "danger" ? "pending" : raw === "warning" && y.code !== "threads" ? "pending" : raw;
  return { key: p.key, number: p.number, repo: p.repo, title: p.snapshot?.title ?? "", state: word, why: y, words, tone };
}

const GROUP_WORDS: Partial<Record<Why["code"], string>> = {
  "maintainers-checks": "waiting for its maintainers to start their checks",
  maintainers: "waiting for its maintainers to merge them",
};
const RANK: Record<Why["code"], number> = { fix: 0, threads: 1, queued: 2, agent: 3, running: 4, draft: 5, task: 6, reviewers: 7, "not-started": 8, maintainers: 9, "maintainers-checks": 10, author: 11 };

/**
 * The Overview's PR tile (invariant 343, a count lists what it counts): every open PR (prTally's open, finishedPr) as a
 * row: the waits first (overviewWaits), then the ones that wait on nothing here (approved, or not read yet) under one
 * "ready" row once there are GROUP_MIN of them.
 */
export function overviewPrRows(w: Workspace, now: number, o: { hold?: string | null } = {}): WaitRow[] {
  const waits = overviewWaits(w, now, o);
  const seen = new Set(waits.flatMap(r => r.kind === "pr" ? [r.key] : r.prs.map(x => x.key)));
  const rest = w.prs.filter(p => !finishedPr(p) && !seen.has(p.key)).map(p => {
    const x = prWait(p, w, now, o);
    return prTone(p) === "approved" ? { ...x, tone: "approved" as PrTone, words: "approved · ready to merge" } : x;
  });
  if (rest.length < GROUP_MIN) return [...waits, ...rest.map(x => ({ kind: "pr" as const, ...x }))];
  const ready = rest.filter(x => x.tone === "approved").length;
  return [...waits, { kind: "group", key: "group:ready", repo: rest[0]!.repo, tone: "approved", prs: rest, words: ready === rest.length ? `${rest.length} PRs approved · ready to merge` : `${rest.length} PRs waiting on nothing here` }];
}

/** The Overview's PR rows: open and not approved, alike ones grouped, what needs action first. */
export function overviewWaits(w: Workspace, now: number, o: { hold?: string | null } = {}): WaitRow[] {
  const waits = w.prs.filter(p => p.snapshot?.state === "OPEN" && prTone(p) !== "approved").map(p => prWait(p, w, now, o));
  const byParty = new Map<string, PrWait[]>();
  for (const x of waits) { const k = `${x.repo}|${x.why.code}|${x.words}`; byParty.set(k, [...byParty.get(k) ?? [], x]); }
  const rows: WaitRow[] = [];
  for (const [k, prs] of byParty) {
    if (prs.length < GROUP_MIN) { rows.push(...prs.map(x => ({ kind: "pr" as const, ...x }))); continue; }
    const first = prs[0]!;
    rows.push({ kind: "group", key: `group:${k}`, repo: first.repo, tone: first.tone, prs, words: `${prs.length} PRs on ${first.repo} · ${GROUP_WORDS[first.why.code] ?? first.why.words}` });
  }
  const code = (r: WaitRow) => r.kind === "pr" ? r.why.code : r.prs[0]!.why.code;
  return rows.sort((a, b) => RANK[code(a)] - RANK[code(b)] || Number(a.kind === "group") - Number(b.kind === "group"));
}
