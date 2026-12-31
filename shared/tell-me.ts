import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import { fullRefOf, numberOfKey, parseBranchRef, repoOfKey } from "./forge";
import type { DeployState } from "./follow-up";
import { landing } from "./merge-queue";
import type { Snapshot } from "./model";
import { realPrError } from "./pr-error";
import { WATCH_HEADER, repairTellsMore, checkWatchSchema, failedOf, verdictText, watchVerdict, type CheckWatch, type VerdictKind, type WatchedPr } from "./check-watch";

/**
 * tell_me_when (docs/wait-for-checks.md#tell-me-when): an agent names PRs and what should happen to them, ends its turn,
 * and gets one message: when all of it happened, at once when something goes wrong, or at its limit. Its own note comes
 * back with it (`a-wait-ends-with-one-message-and-its-note`). Pure: server/check-watches.ts keeps the waits and sends.
 * Everything is judged from the reads Follow-up already makes; "checks" is `watchVerdict`'s own answer.
 */
export const TELL_EVENTS = ["checks", "approved", "merged", "live"] as const;
export type TellEvent = typeof TELL_EVENTS[number];
const HOUR = 60 * 60_000;
/** The limit when the agent names none: a run is over in hours, a person may answer tomorrow. */
export const tellLimitMs = (events: readonly TellEvent[]): number => events.every(e => e === "checks") ? 3 * HOUR : 24 * HOUR;
/** The longest limit, in minutes. */
export const TELL_MAX_MINUTES = 7 * 24 * 60;
export const TELL_NOTE_MAX = 500;
/** Its deploy can't be seen for this long: the wait ends and says so (`a-wait-for-live-says-when-it-cant-see`). */
export const TELL_BLIND_MS = 10 * 60_000;
/** At most this many waits per agent: this only stops a runaway loop. */
export const TELLS_PER_AGENT = 50;

/** A PR a branch has or had. */
export type BranchPr = { number: number; url: string; state: "OPEN" | "MERGED" | "CLOSED"; createdAt: string };

/** One PR of a wait: what `watchVerdict` keeps between reads, and the problems that don't end it. */
export const tellPrSchema = lazySchema(() => checkWatchSchema.pick({ prKey: true, workspaceId: true, url: true, runningHead: true, queued: true, outAt: true, told: true }).extend({
  /** Problems the agent already has: there when it asked (the reply said so), or carried by its repair. Dropped once a read shows them gone. */
  known: z.array(z.string().max(20_000)).default([]),
  /** Empty: no workspace follows it, so the wait has it read itself (server/tell-outside.ts). A branch is always so. */
  workspaceId: z.string().max(200),
  /** Nobody can see its deploys, as the reply said: `live` isn't waited for here, the other events are. */
  noLive: z.literal(true).optional(),
  /** Merged, and since when its deploy check can't be read. */
  blindAt: z.string().optional(),
}));
export type TellPr = z.infer<typeof tellPrSchema>;
export const tellSchema = lazySchema(() => z.object({
  id: z.string().min(1).max(200), agentId: z.string().min(1).max(200), createdAt: z.string(), until: z.string(),
  events: z.array(z.enum(TELL_EVENTS)).min(1), note: z.string().max(TELL_NOTE_MAX).nullable().default(null),
  /** The tool call that made it is still answering. */
  answering: z.boolean().default(false),
  /** Its message is on the queue: this many were made. It leaves this list when the message arrived, and is judged again right before it goes. */
  tries: z.number().int().default(0), sending: z.boolean().default(false),
  prs: z.array(tellPrSchema).min(1),
}));
export type Tell = z.infer<typeof tellSchema>;

export type AnswerKind = VerdictKind | "approved" | "changes" | "live" | "blind" | "opened" | "waiting";
/** What is waited for on this PR. */
export const eventsOf = (tell: Pick<Tell, "events">, p: Pick<TellPr, "noLive">): TellEvent[] => p.noLive ? tell.events.filter(e => e !== "live") : tell.events;
/** One PR of a wait, now. `met`: all of its events happened. `wrong`: it ends the wait. */
export type TellAnswer = { prKey: string; state: "met" | "wrong" | "waiting"; kind: AnswerKind; head: string | null; text: string;
  /** The failed checks the text names. */ failed?: string[] };
type S = NonNullable<WatchedPr["snapshot"]> & Partial<Pick<Snapshot, "stackReview" | "approvedByAnyone" | "approvedBy" | "changesRequested" | "deployment">>;
export type TellablePr = Omit<WatchedPr, "snapshot"> & { snapshot: S | null };

const short = (sha: string | null | undefined) => (sha ?? "").slice(0, 7);
const nameOf = (prKey: string) => parseBranchRef(prKey) ? prKey : fullRefOf(repoOfKey(prKey), Number(numberOfKey(prKey)) || 0);
/** `verdictText` without its header: the wait's message names the PR itself. */
const said = (text: string, prKey: string) => text.replace(`${WATCH_HEADER} ${nameOf(prKey)}: `, "").replace(/\.$/, "");
export const andList = (items: readonly string[]): string => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/**
 * Who approved it, on which commit, or null when it isn't approved: the forge's own decision; for a PR on another PR's
 * branch what its stack asks (`stackReview`); without any rule, one approval nobody's request for changes stands against.
 */
export function approvalOf(s: S): string | null {
  const by = s.approvedBy ?? [];
  const open = s.reviewDecision === "" || s.reviewDecision === undefined;
  const unsure = open && s.stackReview === "UNKNOWN";
  if (!(s.reviewDecision === "APPROVED" || open && (s.stackReview === "APPROVED" || s.stackReview !== "REVIEW_REQUIRED" && s.approvedByAnyone !== false && !s.changesRequested && by.length > 0))) return null;
  const who = by.map(a => `${a.by}${a.commit ? a.commit === s.head ? ` on ${short(a.commit)}, its current commit` : ` on ${short(a.commit)}, an earlier commit (it is at ${short(s.head)} now)` : ""}`);
  return `approved${who.length ? ` by ${who.join("; ")}` : ""}${unsure ? "; whether that is enough for its stack isn't known" : ""}`;
}
/** Changes are requested and nothing overruled it since. */
const changesOf = (s: S) => s.reviewDecision === "CHANGES_REQUESTED" || !s.reviewDecision && s.approvedByAnyone !== true && !!s.changesRequested ? s.changesRequested ?? { at: "", commit: null } : null;

type Problem = { kind: AnswerKind; sig: string; text: string };
const failedSig = (names: readonly string[]) => `failed:${JSON.stringify([...names].sort())}`;
const failedIn = (sig: string): string[] => sig.startsWith("failed:[") ? JSON.parse(sig.slice(7)) as string[] : [];
/** A failed check as a wait for checks says it: the ones that aren't required too. */
const anyFailed = (s: S) => failedSig(failedOf(s));
/** What stands in the way of an approval or a merge now. A failed check that isn't required doesn't, and checks finishing is `watchVerdict`'s. */
export function problemsOf(pr: TellablePr, events: readonly TellEvent[]): Problem[] {
  const s = pr.snapshot;
  if (!s || s.state !== "OPEN" || events.every(e => e === "checks")) return [];
  const out: Problem[] = [];
  const add = (kind: AnswerKind, text: string, sig: string = kind) => out.push({ kind, sig, text });
  const changes = changesOf(s);
  if (changes) add("changes", `changes requested${"by" in changes && changes.by ? ` by ${changes.by}` : ""}${changes.commit ? ` on ${short(changes.commit)}` : ""}`, `changes:${changes.at}`);
  if (events.includes("checks")) return out;
  if (s.conflict) add("conflict", said(verdictText("conflict", pr), pr.key));
  if (s.failedChecks.length && (!s.checksHead || s.checksHead === s.head)) add("failed", said(verdictText("failed", pr, { failed: s.failedChecks, running: s.runningChecks?.length || !s.stackChecks?.length && (s.checksRunning ?? s.checksPending) ? true : undefined }), pr.key), failedSig(s.failedChecks));
  return out;
}

export type TellReads = { now: number; quietSince?: number | null; unreadSince?: number | null; readAt?: number | null;
  /** Who else gets the repair of a PR its queue can't merge (`watchVerdict`). */
  repairer?: () => string | null;
  /** Where its merge stands in production (`deployState`). */
  live?: DeployState;
  /** The agent gets this problem as its repair anyway, so the wait doesn't say it too (`a-waited-for-failure-is-sent-once`). */
  covered?: (kind: AnswerKind, tells: (r: Repair) => boolean) => boolean };
type Repair = Parameters<typeof repairTellsMore>[2];
const FINAL = new Set<VerdictKind>(["closed", "gone", "unread", "queue-out"]);
const NOT_YET: Record<TellEvent, string> = { checks: "its checks haven't finished", approved: "not approved yet", merged: "not merged yet", live: "not merged yet, so not live" };
const notYet = (left: readonly TellEvent[]) => left.filter(e => e !== "live" || !left.includes("merged")).map(e => NOT_YET[e]);
/** Why nobody can say whether a merged PR is live, or null. */
const blindTo = (s: S): string | null => { const d = s.deployment; return !d ? null : d.notSetUp ? "no deploy check is set up for its repository" : d.failing ?? (d.state === "unknown" ? "the deploy check can't compare it with what runs in production" : null); };
export const cantSeeLive = (why: string): string => `I can't see whether it is live, because ${why}`;

/**
 * One PR of a wait against Follow-up's last read of it. A merge meets every event but `live`, which its deploy meets. Closed, unread, gone, out of its
 * queue or stuck in it end the wait whatever was asked; failed checks, a conflict and requested changes do unless the
 * agent already has them (`known`) or gets them as its repair (`covered`): then the wait goes on for what comes after.
 */
export function judgePr(tell: Pick<Tell, "events" | "createdAt">, p: TellPr, pr: TellablePr | undefined, r: TellReads): { answer: TellAnswer; next: TellPr } {
  // The limit is the whole wait's (tellOver), so the PR's own watch never runs out.
  const watch: CheckWatch = { id: "tell", agentId: "tell", workspaceId: p.workspaceId, prKey: p.prKey, url: p.url, createdAt: tell.createdAt, until: "9999-01-01T00:00:00.000Z", answering: false, runningHead: p.runningHead, ...(p.queued ? { queued: p.queued } : {}), ...(p.outAt ? { outAt: p.outAt } : {}), ...(p.told ? { told: p.told } : {}) };
  const events = eventsOf(tell, p), wants = (e: TellEvent) => events.includes(e);
  // An outage says nothing about an approval or a merge: that wait goes on, and its limit is its end.
  const v = watchVerdict(watch, pr, r.now, r.quietSince ?? null, wants("checks") ? r.unreadSince ?? null : null, r.readAt ?? null, r.repairer);
  const { runningHead, queued, outAt, told } = v.next;
  const moved = runningHead !== p.runningHead || queued !== p.queued || outAt !== p.outAt || told !== p.told;
  let next: TellPr = moved ? { prKey: p.prKey, workspaceId: p.workspaceId, url: p.url, known: p.known, runningHead, ...(queued ? { queued } : {}), ...(outAt ? { outAt } : {}), ...(told ? { told } : {}), ...(p.noLive ? { noLive: true as const } : {}), ...(p.blindAt ? { blindAt: p.blindAt } : {}) } : p;
  const s = pr?.snapshot ?? null;
  const head = s?.head ?? null;
  const answer = (state: TellAnswer["state"], kind: AnswerKind, text: string) => ({ answer: { prKey: p.prKey, state, kind, head, text, ...(kind === "failed" && s ? { failed: failedOf(s) } : {}) }, next });
  const fire = v.fire;
  if (fire?.kind === "merged") {
    if (!wants("live")) return answer("met", "merged", "merged");
    if (r.live === "deployed") return answer("met", "live", "merged and live");
    const why = blindTo(s!);
    if (!why) { if (next.blindAt) { const { blindAt: _, ...rest } = next; next = rest; } return answer("waiting", "waiting", "merged, not live yet"); }
    if (!next.blindAt) next = { ...next, blindAt: new Date(r.now).toISOString() };
    return r.now - Date.parse(next.blindAt!) >= TELL_BLIND_MS ? answer("wrong", "blind", `merged. ${cantSeeLive(why)}`) : answer("waiting", "waiting", `merged. ${cantSeeLive(why)}`);
  }
  if (fire && FINAL.has(fire.kind)) return answer("wrong", fire.kind, said(fire.text, p.prKey));
  const missing = () => answer("waiting", "waiting", [...notYet(events), ...(r.unreadSince ? ["Follow-up can't read it at the moment"] : [])].join(", "));
  const fresh = !!pr && !!s && s.complete && !realPrError(pr.error) && Math.max(Date.parse(s.observedAt), r.readAt ?? 0) >= Date.parse(tell.createdAt);
  if (!pr || !s || !fresh || landing(s, r.now)) return missing();
  const problems = problemsOf(pr, events);
  if (fire && (fire.kind === "queue-stuck" || wants("checks") && ["failed", "cancelled", "unreported", "conflict"].includes(fire.kind))) problems.unshift({ kind: fire.kind, sig: fire.kind === "failed" ? anyFailed(s) : fire.kind, text: said(fire.text, p.prKey) });
  // A problem that went away is news when it comes back. Failed checks are gone while a new run is on.
  const stands = (sig: string) => problems.some(x => x.sig === sig) || sig === "queue-stuck" && queued === "stuck" || wants("checks") && (sig === "conflict" ? s.conflict : sig === anyFailed(s));
  const known = p.known.filter(stands);
  // Fewer of the failures its repair carries (one runs again, or passed since) are no news.
  if (p.known.some(k => k.startsWith("failed:")) && failedOf(s).length && failedOf(s).every(name => told?.checks?.includes(name)) && !known.includes(anyFailed(s))) known.push(anyFailed(s));
  // Nor are fewer of the failures it already has, on a new commit too. A wait for checks says how they ended.
  const had = new Set(p.known.flatMap(failedIn));
  if (!wants("checks")) for (const x of problems) if (x.kind === "failed" && !known.includes(x.sig) && failedIn(x.sig).every(name => had.has(name))) known.push(x.sig);
  // A repair already sent says a failure only when it names it, and never how the rest ended (repairTellsMore).
  const tells = (x: Problem) => (repair: Repair) => x.kind !== "failed" || repairTellsMore({ createdAt: tell.createdAt, told }, { head, failed: failedOf(s) }, repair, p.prKey);
  for (const x of problems) {
    if (known.includes(x.sig)) continue;
    if (!r.covered?.(x.kind, tells(x))) { if (known.length !== p.known.length) next = { ...next, known }; return answer("wrong", x.kind, x.text); }
    known.push(x.sig);
    if (x.kind === "failed" && wants("checks")) next = { ...next, told: { kind: "failed", head: s.head, text: "", checks: failedOf(s) } };
  }
  if (known.length !== p.known.length || known.some((k, i) => k !== p.known[i])) next = { ...next, known };
  const approval = wants("approved") ? approvalOf(s) : null;
  const passed = fire?.kind === "passed" || fire?.kind === "queue-waits" || fire?.kind === "stack-waits";
  const left = events.filter(e => e === "checks" ? !passed : e === "approved" ? !approval : true);
  if (!left.length) return answer("met", approval ? "approved" : fire!.kind, [passed && wants("checks") ? said(fire!.text, p.prKey) : null, approval].filter(Boolean).join("; "));
  const now = problems.filter(x => known.includes(x.sig)).map(x => x.text);
  return answer("waiting", "waiting", [...(approval ? [approval] : []), ...notYet(left), ...now].join(", "));
}

/**
 * A branch of a wait: its first PR. One that is open counts whenever it was made, a landed or closed one only when it
 * came after the question: an older one is what the branch was used for before. `prs`: null until a read worked.
 */
export function judgeBranch(tell: Pick<Tell, "createdAt">, p: TellPr, prs: readonly BranchPr[] | null, unread: boolean): { answer: TellAnswer; next: TellPr } {
  const answer = (state: TellAnswer["state"], kind: AnswerKind, text: string, head: string | null = null) => ({ answer: { prKey: p.prKey, state, kind, head, text }, next: p });
  const repo = parseBranchRef(p.prKey)?.repo ?? "";
  const hit = prs?.find(x => x.state === "OPEN") ?? prs?.find(x => Date.parse(x.createdAt) >= Date.parse(tell.createdAt));
  if (hit) return answer("met", "opened", `its PR is ${fullRefOf(repo, hit.number)}${hit.state === "OPEN" ? "" : `, ${hit.state.toLowerCase()} already`} (${hit.url})`, String(hit.number));
  return answer("waiting", "waiting", `no PR yet${unread ? ", and Follow-up can't read it at the moment" : ""}`);
}
/** The PR a branch had before the question, for the reply: it is never taken for the new one. */
export function oldBranchPr(tell: Pick<Tell, "createdAt">, prKey: string, prs: readonly BranchPr[] | null): string | null {
  const old = prs?.find(x => x.state !== "OPEN" && Date.parse(x.createdAt) < Date.parse(tell.createdAt));
  return old ? `${fullRefOf(parseBranchRef(prKey)?.repo ?? "", old.number)} from ${prKey} is ${old.state.toLowerCase()}, so a new one is waited for` : null;
}

/** Whether the wait is over, and how. Null: it goes on. */
export type TellEnd = "met" | "wrong" | "limit";
export function tellOver(tell: Pick<Tell, "until">, answers: readonly TellAnswer[], now: number): TellEnd | null {
  if (answers.some(a => a.state === "wrong")) return "wrong";
  if (answers.every(a => a.state === "met")) return "met";
  return now >= Date.parse(tell.until) ? "limit" : null;
}
/** Two ends that say the same: a message held for a busy turn goes only while this stands. */
export const endSign = (end: TellEnd | null, answers: readonly TellAnswer[]): string => JSON.stringify([end, answers.map(a => [a.prKey, a.state, a.kind, a.state === "waiting" ? null : a.head])]);

export function spanText(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  const [n, unit] = min % 1440 === 0 ? [min / 1440, "day"] : min % 60 === 0 ? [min / 60, "hour"] : [min, "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}
/** What the wait is for, in words: "approved and merged". */
export const eventWords = (events: readonly TellEvent[]): string => andList(TELL_EVENTS.filter(e => events.includes(e)).map(e => e === "checks" ? "done with their checks" : e));
/** The message (or the reply, when it is already so). `who`: what to add about a PR somebody else has. */
export function tellText(tell: Pick<Tell, "note" | "createdAt" | "until" | "prs">, end: TellEnd, answers: readonly TellAnswer[], who: (a: TellAnswer) => string | null = () => null): string {
  const line = (a: TellAnswer) => `${nameOf(a.prKey)}: ${a.text}.${who(a) ? ` ${who(a)}` : ""}`;
  const limit = spanText(Date.parse(tell.until) - Date.parse(tell.createdAt));
  const lead = end === "met" ? null : end === "limit" ? `${limit} passed, so the wait is over.` : answers.length > 1 ? "Something went wrong, so the wait is over." : null;
  // What went wrong comes first, then what happened, then what is still open.
  const order = { wrong: 0, met: 1, waiting: 2 };
  const lines = [...answers].sort((a, b) => order[a.state] - order[b.state]).map(line);
  const body = lines.length === 1 ? `Follow-up: ${lead ? `${lead} ` : ""}${lines[0]}` : [`Follow-up: ${lead ?? "all of it happened."}`, ...lines.map(l => `- ${l}`)].join("\n");
  return [body, tell.note ? `You wanted to: ${tell.note}` : null, end === "met" ? null : "Nothing is watched any more; call tell_me_when again to keep waiting."].filter(Boolean).join("\n");
}
