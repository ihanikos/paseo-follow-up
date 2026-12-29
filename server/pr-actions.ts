import { STOP_WAIT_MS, settleWithin, type Deadline } from "./teardown";
import { GithubOffError } from "../shared/github-setup";
import { randomUUID } from "node:crypto";
import { english } from "../shared/i18n";
import { ago, tagsPr } from "../shared/pr-inbox";
import { blockedByDesign, hasLabel, inQueue, joinLabels, joinsByLabel, labelQueue, queueLabelIn } from "../shared/merge-queue";
import { prQueue, prQueueState } from "../shared/pr-actions";
import { autoMergeAllowed, landingBranch, stackLanding, GITLAB_NO_PIPELINE, gitlabPipelineOnHead, realPrError, downstack, forgeMerges, forgeName, prRefs, mergeBlockers, stackBlockers, prActionBlocks, readinessChanged, type ActionPlan, type BrowserPr, type MergeStage, type PrActionKind } from "../shared/pr-actions";
import type { MergeMethod } from "../shared/pr-workflow";
import { AGENTS_ASK, maintainersLine, mayLabel, whoMerges } from "../shared/pr-workflow";
import type { State, Workspace, Pr } from "../shared/model";
import { ALREADY_MERGED, alreadyMergedText } from "../shared/merge-click";
import { recordSnapshot } from "./deployment-anchor";
import { findWorkspace } from "./engine";
import { Store } from "./store";
import type { Github } from "./github";
import { GraphiteWriteError, type Graphite } from "./graphite";
import { BrowserBridge } from "./browser-bridge";
import { allAssigned, alreadyAsked, askedFor, noteAsked, noReviewers, reviewerLabel, sameLogin, withoutAuthor, type ReviewerEntry } from "../shared/reviewers";
import { chooseMethod, GithubWriteError, ReviewRequestError } from "./github";
import { errorText, plainError } from "../shared/errors";
import { forgeOf, prRef, repoOfKey, refOf, samePrKey, sameRepo } from "../shared/forge";
import { cacheAge } from "../shared/cache-age";
import { RERUN_HOLD_MS, rerunBlock, rerunResultText, type RerunSubject } from "../shared/rerun-checks";

/** One PR to rerun the failed checks of (invariant 476): what `rerunBlock` reads, plus its key, number and failing names. */
export type RerunTarget = RerunSubject & { key: string; number: number; failedNames: string[] };

function active(w: Workspace) {
  if (!w.enable_tracking || w.archived) throw new Error("This workspace is not actively tracked.");
}
function identity(prs: Pr[], landing?: string | null) { return JSON.stringify([prs.map(p => [p.key, p.parent, p.snapshot?.head, p.snapshot?.base, p.snapshot?.trunk]), landing ?? null]); }
/**
 * What a merge confirmation covers: the stack's unmerged PRs and the branch it lands on. Every read a confirm makes
 * must agree with it, so the landing branch the merge uses is the one readiness checked (invariant 419).
 */
function stackIdentity(all: Pr[], target: string) { const prs = downstack(all, target); return identity(prs, prs.length ? stackLanding(all, prs[0].key) : null); }
/** The service that ships these PRs, for messages: GitHub or GitLab when the forge merges them, else Graphite. */
/**
 * How a Merge goes out (invariant 829), one answer for every path that sends or confirms one: the queue's label (Graphite's, or a label queue's),
 * the forge (GitHub or GitLab, which is also how GitHub's own merge queue is entered, whatever the shipping workflow:
 * `gh pr merge` adds the PR to the queue), or Graphite's merge. The row's "Add to merge queue", the plan, the dispatch
 * and the result all follow it, so a PR that offers a queue add is never merged another way.
 */
export function mergeRoute(s: Pr["snapshot"]): "label" | "forge" | "graphite" {
  const queue = prQueue(s);
  if (joinsByLabel(queue)) return "label";
  return queue.kind === "github" || forgeMerges(s) ? "forge" : "graphite";
}
const via = (prs: Pr[]) => { const direct = prs.find(p => forgeMerges(p.snapshot) || labelQueue(prQueue(p.snapshot))); return direct ? forgeName(direct.snapshot) : "Graphite"; };
const onGitlab = (repo: string) => forgeOf(repo) === "gitlab";
/** Auto-merge can't work where only the queue's app may push to main: joining the queue is what waits there. */
const autoMergeRefused = (s: Pr["snapshot"]): string | null => blockedByDesign(prQueue(s)) ? "This repository merges through a queue, so auto-merge does nothing here" : null;
const AUTO_MERGE_OFF = "Auto-merge is off in this repository's settings. Turn on Allow auto-merge in the repository's GitHub settings to use When ready.";
function wire(prs: Pr[]) { return prs.map(p => ({ number: p.number, head: p.snapshot!.head, trunk: p.snapshot!.trunk })); }

export class PrActions {
  private plans = new Map<string, { plan: ActionPlan; identity: string }>();
  private reads = new Map<string, Promise<BrowserPr[]>>();
  private running = new Set<Promise<unknown>>();
  private reviewerRequests = new Map<string, Promise<{ state: "submitted" | "failed" | "uncertain"; result: string }>>();
  /** Reruns in flight and the last submitted one per PR head (invariant 476): a second click shares or answers from it. */
  private reruns = new Map<string, Promise<{ state: "submitted" | "failed" | "uncertain"; result: string }>>();
  private rerunAt = new Map<string, { at: number; result: string }>();
  /** The repository's saved merge method (Settings), used when GitHub still allows it. */
  savedMethod: (repo: string) => MergeMethod | null = () => null;
  /** Pause between a parent's merge and its child's, while GitHub recomputes the child's mergeability. */
  settle = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  /** Re-derives a workspace's queued tasks inside the write that records a merge (Engine.settleTasks). */
  settleTasks: (w: Workspace) => void = () => undefined;
  constructor(private store: Store, private github: Pick<Github, "observe"> & Partial<Pick<Github, "requestReviewers" | "merge" | "autoMerge" | "retarget" | "offNow" | "writeOffNow" | "approve" | "unapprove" | "ready" | "removeReviewers" | "rerunFailed" | "queueLabel" | "setLabels" | "setAssignees" | "enqueue" | "dequeue">>, private graphite: Pick<Graphite, "merge" | "invalidate">, readonly browser: BrowserBridge, private now = Date.now, private reviewersFor: (repo: string) => ReviewerEntry[] = repo => askedFor(repo, null).reviewers) {}

  private async fresh(workspaceId: string): Promise<Workspace> {
    const saved = findWorkspace(await this.store.snapshot(), workspaceId); active(saved);
    this.graphite.invalidate();
    const observations = await this.github.observe(saved.prs, { action: true });
    return this.store.mutate(state => {
      const w = findWorkspace(state, workspaceId); active(w);
      for (const p of w.prs) { const observed = observations.get(p.key); if (observed) { p.error = observed.error; if (observed.snapshot) recordSnapshot(p, observed.snapshot, this.now()); } }
      return w;
    });
  }
  /**
   * The forge said these merged (invariant `merged-stays-merged`): every workspace that tracks one says so now, not only
   * the one clicked in. 2026-12-22: a PR tracked by two workspaces merged from one, and the other's Merge stayed.
   */
  private async markMerged(keys: readonly string[], also?: (s: State) => void): Promise<void> {
    // A PR another workspace registered and hasn't read yet counts too: its first read may already be on its way, saying open.
    const has = (p: Pr) => (!p.snapshot || p.snapshot.state === "OPEN") && keys.some(k => samePrKey(k, p.key));
    const known = keys.length ? (await this.store.snapshot()).workspaces : [];
    const ids = known.filter(w => w.prs.some(has)).map(w => w.id);
    const readOf = (key: string) => known.flatMap(w => w.prs).find(p => p.snapshot && samePrKey(p.key, key))?.snapshot;
    if (!ids.length && !also) return;
    await this.store.mutate(s => {
      also?.(s);
      const at = new Date(this.now()).toISOString();
      for (const id of ids) {
        const w = findWorkspace(s, id);
        for (const p of w.prs) if (has(p)) {
          const read = p.snapshot ?? readOf(p.key);
          if (read) p.snapshot = { ...read, state: "MERGED", mergedAt: read.mergedAt ?? at, closedAt: null }; // closedAt null: not read yet (mergeUnread)
        }
        w.updatedAt = at;
        // Tasks and Needs you agree too: a queued repair for a PR that just merged goes now, not on the nudged tick.
        if (w.enable_tracking && !w.archived) this.settleTasks(w);
      }
    });
  }
  private async read(prs: Pr[]): Promise<BrowserPr[]> {
    const result = await this.browser.request("read", prs[0].repo, wire(prs));
    if (result.outcome !== "completed") throw new Error(result.error || "Graphite state could not be read.");
    return prs.map(p => {
      const matching = result.prs.filter(r => sameRepo(r.repo, p.repo) && r.number === p.number);
      if (matching.length !== 1 || matching[0].head !== p.snapshot?.head || matching[0].state !== p.snapshot.state) throw new Error("GitHub and Graphite show different PR revisions. Refresh before continuing.");
      return matching[0];
    });
  }
  async status(workspaceId: string, key: string) {
    const w = findWorkspace(await this.store.snapshot(), workspaceId); active(w);
    const p = w.prs.find(p => p.key === key);
    if (!p) throw new Error("This PR is outside the workspace's inventory.");
    if (forgeMerges(p.snapshot)) {
      // GitHub mode and GitLab: auto-merge is read with the PR itself; no browser companion is involved.
      const s = p.snapshot!;
      const allowed = autoMergeAllowed(s);
      const browser = allowed ? { ready: true, reason: null } : { ready: false, reason: AUTO_MERGE_OFF };
      if (!allowed || realPrError(p.error) || !s.complete || s.state !== "OPEN") return { browser, pr: null, error: null };
      return { browser, pr: { repo: p.repo, number: p.number, head: s.head, state: s.state, mergeWhenReady: s.mergeWhenReady === "on", merging: !!s.inMergeQueue }, error: null };
    }
    const browser = this.browser.status(p.repo);
    if (!browser.ready || realPrError(p.error) || !p.snapshot?.complete || p.snapshot.state !== "OPEN") return { browser, pr: null, error: null };
    const cached = this.browser.cached(p.repo, p.number, p.snapshot.head);
    if (cached) return { browser, pr: cached, error: null };
    const rows = w.prs.filter(row => sameRepo(row.repo, p.repo) && !realPrError(row.error) && row.snapshot?.complete && row.snapshot.state === "OPEN");
    const readKey = `${w.id}:${identity(rows)}`;
    if (!this.reads.has(readKey)) this.reads.set(readKey, this.read(rows).finally(() => this.reads.delete(readKey)));
    try { return { browser, pr: (await this.reads.get(readKey)!).find(row => row.number === p.number) ?? null, error: null }; }
    catch (error) { return { browser: this.browser.status(), pr: null, error: error instanceof Error ? errorText(plainError(error)) : "Could not read Graphite state." }; }
  }
  /** GitHub off (works-without-github): the action answers in one line, before reading or planning anything. Never for a GitLab repository. */
  private async needGithub(what: string, write: boolean, repo?: string) {
    if (repo && onGitlab(repo)) return;
    // From the last known state, never waiting on a gh check (a confirm replies at once: an-ack-never-waits-on-the-disk).
    const off = write ? this.github.writeOffNow?.() : this.github.offNow?.();
    if (off) throw new GithubOffError(off, what);
  }
  async prepare(workspaceId: string, key: string, kind: PrActionKind): Promise<ActionPlan> {
    await this.needGithub(kind === "merge" ? "Merging" : "Merge when ready", false, repoOfKey(key));
    const w = await this.fresh(workspaceId);
    const prs = downstack(w.prs, key);
    if (!prs.length || prs.at(-1)?.key !== key) {
      if (w.prs.find(p => p.key === key)?.snapshot?.state === "MERGED") await this.markMerged([key]);
      throw new Error(ALREADY_MERGED);
    }
    const blockers: string[] = [];
    // An earlier request still unconfirmed (a merge Graphite never answered) is checked against this fresh read first:
    // a read that shows it queued or merged settles it, and one that shows it went nowhere lets this click through.
    // Only one still in doubt refuses, saying which and since when (the developer's 2026-12-15 screenshot read "Merge
    // failed: Check the previous PR action before sending another." with a Retry that could only fail the same way).
    let pending = false;
    for (const a of w.prActions.filter(a => prActionBlocks(a, prs.map(p => p.key)))) {
      const settled = await this.check(workspaceId, a.id).catch(() => null);
      if (settled && settled.state !== "uncertain") continue;
      pending = true;
      blockers.push(`${via(prs)} hasn't confirmed the ${a.kind === "merge" ? "merge" : a.kind === "request_reviewers" ? "review request" : "merge when ready change"} sent ${ago(this.now() - Date.parse(a.createdAt))} ago. Check the PR: Follow-up settles it once a read shows it queued or merged.`);
      break;
    }
    if (kind === "merge" && w.prActions.some(a => a.kind === "merge" && a.state === "submitted" && prs.some(p => a.heads[p.key] === p.snapshot?.head) && this.now() - Date.parse(a.createdAt) < 30_000)) blockers.push(`A merge was just submitted for this revision. Wait for ${via(prs)}'s result.`);
    const blocked = kind === "merge" ? stackBlockers(prs) : [];
    const rows = prs.map((p, i) => ({ key: p.key, repo: p.repo, number: p.number, title: p.snapshot?.title ?? p.stack, head: p.snapshot?.head ?? "", parent: p.parent, base: p.snapshot?.base ?? "", trunk: p.snapshot?.trunk ?? "", blockers: kind === "merge" ? blocked[i]! : realPrError(p.error) || !p.snapshot?.complete || p.snapshot.state !== "OPEN" ? ["Refresh an open PR"] : kind === "enable_mwr" && p.snapshot.draft ? ["Draft"] : [] }));
    // A PR the developer's GitHub access can't merge refuses up front, in the words its sheet uses (a-pr-you-cant-merge-never-asks-you).
    for (const [i, p] of prs.entries()) if (whoMerges(p) === "maintainers") rows[i].blockers.push(maintainersLine(p.repo));
    if (kind === "merge") {
      for (let i = 0; i < prs.length; i++) {
        const s = prs[i].snapshot;
        // The bottom unmerged PR lands where its stack does: the default branch or a long-lived one such as `dev`, never
        // on another PR's branch, nor on a merged parent's old branch (invariant 419).
        const expectedBase = i ? prs[i - 1].snapshot?.headBranch : stackLanding(w.prs, prs[0].key);
        // A base that is a merged PR's branch already says so, with where to retarget (invariant 1014).
        if (s?.baseMerged) continue;
        if (!s || !expectedBase || s.base !== expectedBase) rows[i].blockers.push("Refresh the stack's parent relationships");
      }
    } else if (kind === "enable_mwr" && autoMergeRefused(prs.at(-1)!.snapshot)) {
      rows.at(-1)!.blockers.push(autoMergeRefused(prs.at(-1)!.snapshot)!);
    } else if (forgeMerges(prs.at(-1)!.snapshot)) {
      for (const [i, p] of prs.entries()) if (!autoMergeAllowed(p.snapshot) && !rows[i].blockers.length) rows[i].blockers.push(AUTO_MERGE_OFF);
      if (kind === "enable_mwr") for (const [i, p] of prs.entries()) if (onGitlab(p.repo) && !gitlabPipelineOnHead(p.snapshot) && !rows[i].blockers.length) rows[i].blockers.push(GITLAB_NO_PIPELINE);
      if (kind === "enable_mwr" && prs.at(-1)!.snapshot?.inMergeQueue) rows.at(-1)!.blockers.push("Merge already in progress");
    } else if (!rows.at(-1)!.blockers.length) {
      const remote = await this.read(prs.slice(-1));
      if (kind === "enable_mwr" && remote[0].merging && !remote[0].mergeWhenReady) rows.at(-1)!.blockers.push("Merge already in progress");
    }
    const github = forgeMerges(prs.at(-1)!.snapshot) || kind === "merge" && mergeRoute(prs.at(-1)!.snapshot) === "forge";
    const gitlab = onGitlab(prs[0].repo);
    // GitLab: the saved method when there is one, else none named (the project's own squash setting applies).
    const gitlabMethod = gitlab ? this.savedMethod(prs[0].repo) : null;
    const queue = prQueue(prs.at(-1)!.snapshot);
    const plan: ActionPlan = { id: randomUUID(), workspaceId, target: key, kind, expiresAt: new Date(this.now() + 60_000).toISOString(), prs: rows, blockers, ...(pending ? { pending: true } : {}),
      ...(gitlab ? { via: "gitlab" as const, ...(gitlabMethod ? { method: gitlabMethod } : {}), mergeQueue: false }
        : github ? { via: "github" as const, method: chooseMethod(prs[0].snapshot?.repoMerge, this.savedMethod(prs[0].repo)), mergeQueue: false } : {}),
      ...(kind === "merge" && queue.kind !== "none" && !gitlab ? { queue, mergeQueue: true } : {}) };
    for (const [id, saved] of this.plans) if (Date.parse(saved.plan.expiresAt) <= this.now()) this.plans.delete(id);
    this.plans.set(plan.id, { plan, identity: stackIdentity(w.prs, key) });
    return plan;
  }
  /** The repository a pending plan acts on (its target's), or null once it's gone. */
  planRepo(planId: string): string | null { const saved = this.plans.get(planId); return saved ? repoOfKey(saved.plan.target) : null; }
  /** `by`: an agent asks, so a label only the developer may add is refused at the write (invariant 1234.3). */
  confirm(planId: string, scope: "target" | "downstack", by?: "agent") {
    const work = this.execute(planId, scope, by); this.running.add(work);
    void work.finally(() => this.running.delete(work)).catch(() => undefined);
    return work;
  }
  /** The Add reviewers button: the saved list, else who was last asked on the repository (invariant 395). An agent may name logins instead (agent parity). `defaults`: the list as a plan showed it, asked even when the saved one changed since. */
  requestReviewers(workspaceId: string, key: string, logins?: string[], defaults?: string[]) {
    const requestKey = JSON.stringify([workspaceId, key, logins ?? null, defaults ?? null]);
    const pending = this.reviewerRequests.get(requestKey);
    if (pending) return pending;
    const work = this.executeReviewers(workspaceId, key, logins, defaults);
    this.reviewerRequests.set(requestKey, work); this.running.add(work);
    void work.finally(() => { this.reviewerRequests.delete(requestKey); this.running.delete(work); }).catch(() => undefined);
    return work;
  }
  private async executeReviewers(workspaceId: string, key: string, logins?: string[], defaults?: string[]) {
    await this.needGithub("Adding reviewers", true, repoOfKey(key));
    const w = await this.fresh(workspaceId);
    const pr = w.prs.find(p => p.key === key);
    if (!pr) throw new Error("This PR is outside the workspace's inventory.");
    if (realPrError(pr.error) || !pr.snapshot?.complete || !pr.snapshot.reviewers?.complete) throw new Error("Reviewer status is unavailable. Refresh before requesting reviews.");
    if (pr.snapshot.state !== "OPEN" || pr.snapshot.draft) throw new Error("Request reviews on an open PR that is ready for review.");
    // Explicit logins (the picker, or an agent) keep the saved display names where there are any.
    const saved = this.reviewersFor(pr.repo), named = logins?.length ? logins : defaults;
    const chosen: ReviewerEntry[] = named?.length ? named.map(login => saved.find(r => sameLogin(r.login, login)) ?? { login, name: null }) : saved;
    if (!chosen.length) throw new Error(`No reviewers set for ${pr.repo}. Pick who to ask, or set them in Settings → Pull requests → Reviewers.`);
    if (!this.github.requestReviewers) throw new Error("Requesting reviewers isn't available here.");
    // The default list keeps today's rule (a PR with reviewers is left alone); a pick asks only those not already asked,
    // so the page's Undo takes back this click's requests and never one that was open before it (invariant 376).
    const picked = !!logins?.length;
    if (!picked && !noReviewers(pr)) return { state: "submitted" as const, result: "Reviewers already assigned." };
    const pickable = withoutAuthor(chosen, pr.snapshot!.reviewers!.author);
    if (!pickable.length) throw new Error("Only the PR author was picked. Pick someone else to review.");
    const reviewers = picked ? pickable.filter(r => !alreadyAsked(r.login, pr.snapshot!.reviewers!)) : pickable;
    if (!reviewers.length) throw new Error("Everyone picked is already asked.");
    const id = randomUUID();
    await this.store.mutate(state => {
      const current = findWorkspace(state, workspaceId); active(current);
      if (current.prActions.some(a => prActionBlocks(a, [key]))) throw new Error("Check the previous PR action before sending another.");
      const latest = current.prs.find(p => p.key === key);
      const moved = picked ? !latest?.snapshot?.reviewers || reviewers.some(r => alreadyAsked(r.login, latest.snapshot!.reviewers!)) : !latest || !noReviewers(latest);
      if (!latest || latest.snapshot?.head !== pr.snapshot!.head || moved) throw new Error("PR status changed. Refresh before requesting reviews.");
      current.prActions.push({ id, kind: "request_reviewers", reviewers: reviewers.map(r => r.login), prs: [key], heads: { [key]: pr.snapshot!.head }, createdAt: new Date(this.now()).toISOString(), state: "sending", result: `Waiting for ${forgeName(pr.snapshot)} to confirm the review request.` });
    });
    let state: "submitted" | "failed" | "uncertain" = "uncertain";
    let result = "Review request sent; check state to confirm the reviewers.";
    try {
      await this.github.requestReviewers(pr, reviewers.map(r => r.login));
      const observed = (await this.github.observe([pr])).get(key);
      if (observed) await this.store.mutate(saved => { const p = findWorkspace(saved, workspaceId).prs.find(p => p.key === key)!; p.error = observed.error; if (observed.snapshot) recordSnapshot(p, observed.snapshot, this.now()); });
      const assigned = observed?.snapshot?.reviewers;
      // The raw error on purpose: a confirm read during a rate-limit pause is the last status, never a confirmation.
      if (!observed?.error && assigned?.complete && allAssigned(reviewers.map(r => r.login), assigned)) {
        state = "submitted"; result = `Requested ${names(reviewers.map(reviewerLabel))}.`;
      }
    } catch (error) {
      state = error instanceof ReviewRequestError && !error.uncertain ? "failed" : "uncertain";
      result = error instanceof Error ? error.message : `${forgeName(pr.snapshot)} could not confirm the review request. Check state before retrying.`;
    }
    await this.store.mutate(saved => { const action = findWorkspace(saved, workspaceId).prActions.find(a => a.id === id)!; action.state = state; action.result = result; });
    // Add reviewers' recent source (invariant 395): the next PR in this repository with nobody set asks them again.
    if (state === "submitted") noteAsked(pr.repo, reviewers.map(r => r.login), this.now(), key);
    // Who was asked, so the page's Undo takes back exactly them (invariant 372).
    return { state, result, ...(state === "submitted" ? { asked: reviewers.map(r => r.login) } : {}) };
  }
  /**
   * Rerun failed checks (invariant 476, `rerun-failed-checks-is-one-action`): the one server path every surface and
   * agent tool reaches (the PR sheet, Needs you's card and the `rerun_checks` tool through `follow.rerun-checks`, the
   * Pull requests page and `pr_batch` through `PrInbox.act`). The rule (`rerunBlock`) is asked again here, a second
   * click at the same head inside `RERUN_HOLD_MS` answers from the first (no second request to GitHub), and two clicks
   * in flight share one run.
   */
  rerunChecks(t: RerunTarget): Promise<{ state: "submitted" | "failed" | "uncertain"; result: string }> {
    const at = `${t.key}@${t.head}`;
    const pending = this.reruns.get(at);
    if (pending) return pending;
    const held = this.rerunAt.get(at);
    if (held && cacheAge(this.now(), held.at) < RERUN_HOLD_MS) return Promise.resolve({ state: "submitted", result: held.result });
    const work = this.executeRerun(t).then(out => {
      // Only the holds still inside their window are kept, so the map stays as small as the last two minutes' clicks.
      for (const [k, v] of this.rerunAt) if (cacheAge(this.now(), v.at) >= RERUN_HOLD_MS) this.rerunAt.delete(k);
      if (out.state === "submitted") this.rerunAt.set(at, { at: this.now(), result: out.result });
      return out;
    });
    this.reruns.set(at, work); this.running.add(work);
    void work.finally(() => { this.reruns.delete(at); this.running.delete(work); }).catch(() => undefined);
    return work;
  }
  /** A tracked PR's rerun target, from its stored snapshot: required and optional failures alike (any red check reruns), and required checks cancelled with nothing newer (invariant 855). */
  async rerunTarget(workspaceId: string, key: string): Promise<RerunTarget> {
    const w = findWorkspace(await this.store.snapshot(), workspaceId);
    const p = w.prs.find(x => x.key === key);
    if (!p) throw new Error("This PR is outside the workspace's inventory.");
    const s = p.snapshot;
    const failedNames = [...s?.failedChecks ?? [], ...s?.otherFailedChecks ?? [], ...s?.cancelledChecks ?? []];
    return { key: p.key, repo: p.repo, number: p.number, head: s?.head ?? "", state: s?.state ?? "UNKNOWN", failed: failedNames.length, failedNames };
  }
  private async executeRerun(t: RerunTarget): Promise<{ state: "submitted" | "failed" | "uncertain"; result: string }> {
    await this.needGithub("Rerunning checks", true, t.repo);
    const block = rerunBlock(t);
    if (block) return { state: "failed", result: `Can't rerun checks on ${refOf(t.repo, t.number)}: ${block}.` };
    if (!this.github.rerunFailed) return { state: "failed", result: "Rerunning checks isn't available here." };
    try {
      const out = await this.github.rerunFailed({ repo: t.repo, number: t.number }, t.head, t.failedNames);
      const words = rerunResultText(t.repo, t.number, out);
      const forge = onGitlab(t.repo) ? "GitLab" : "GitHub";
      // GitHub was asked for nothing (every failure is a commit status, named or past the page the row read): not a
      // rerun, so no surface says one is running. GitLab's retry has already gone out when it answers.
      if (!onGitlab(t.repo) && !out.reran.length && !out.external.length) return { state: "failed", result: words };
      return { state: "submitted", result: out.refused.length ? `${words} ${forge} refused ${out.refused.join("; ")}.` : words };
    } catch (error) {
      return { state: error instanceof GithubWriteError && error.uncertain ? "uncertain" : "failed", result: error instanceof Error ? errorText(plainError(error)) : `${onGitlab(t.repo) ? "GitLab" : "GitHub"} did not confirm the rerun.` };
    }
  }
  /**
   * The Pull requests page's actions (docs/prs.md#actions-without-a-workspace, invariant 327). Where the PRs come from
   * is the inventory: `workspace` is today's path (a tracked PR goes through its workspace, so its panel, Home and Needs
   * you move with it), `inbox` is a chain of PRs the page's search found in no workspace (base first, the target last),
   * which is read fresh here exactly as `fresh` reads a workspace's. The rules don't change with the inventory:
   * mergeBlockers, the maintainers' refusal, the stack's bases, githubExecute's bottom-up merge, Graphite for Graphite
   * repositories. Approve is pinned to the head the row showed (`heads`), so a push since is refused, never approved.
   */
  inboxAct(action: InboxAction, chain: Pr[], heads: Record<string, string>, logins?: string[], base?: string, by?: "agent"): Promise<{ state: "submitted" | "failed" | "uncertain"; result: string; merge?: MergeStage; merged?: string[]; asked?: string[]; left?: string[]; from?: string }> {
    const work = this.executeInbox(action, chain, heads, logins, base, by); this.running.add(work);
    void work.finally(() => this.running.delete(work)).catch(() => undefined);
    // A workspace may track it too, one the page didn't act through (tracking off, another stack).
    return work.then(async (out: Awaited<ReturnType<PrActions["inboxAct"]>>) => { if (out.merged?.length) await this.markMerged(out.merged).catch(() => undefined); return out; });
  }
  /** Why this chain can't merge as one, each named by its PR: its own blockers, who merges there, a stack out of step. */
  private joinRefusals(prs: Pr[]): string[] {
    const each = stackBlockers(prs);
    const blockers = prs.flatMap((p, i) => [...each[i]!, ...(whoMerges(p) === "maintainers" ? [maintainersLine(p.repo)] : [])].map(b => `${refOf(p.repo, p.number)}: ${b}`));
    for (let i = 1; i < prs.length; i++) if (prs[i].snapshot!.base !== prs[i - 1].snapshot!.headBranch) blockers.push(`${refOf(prs[i].repo, prs[i].number)}: Refresh the stack's parent relationships`);
    return blockers;
  }
  private async executeInbox(action: InboxAction, chain: Pr[], heads: Record<string, string>, logins?: string[], base?: string, by?: "agent") {
    if (!chain.length) throw new Error("Nothing to act on.");
    // A GitLab merge request is never gated by GitHub's off state (invariant 336).
    await this.needGithub(INBOX_WORDS[action], true, chain.at(-1)!.repo);
    this.graphite.invalidate();
    const observed = await this.github.observe(chain);
    const prs = chain.map(p => { const o = observed.get(p.key); return { ...p, error: o ? o.error : p.error, snapshot: o?.snapshot ?? p.snapshot }; });
    const target = prs.at(-1)!;
    for (const p of prs) if (realPrError(p.error) || !p.snapshot?.complete) throw new Error(`${refOf(p.repo, p.number)}'s status couldn't be read. Refresh and try again.`);
    // Merged already (another device, a click the page never heard back from) is what Merge asked for, never a failure.
    if (action === "merge" && target.snapshot!.state === "MERGED") return { state: "submitted" as const, result: alreadyMergedText(refOf(target.repo, target.number)), merge: "merged" as const, merged: prs.filter(p => p.snapshot!.state === "MERGED").map(p => p.key) };
    // A push since changes nothing about a label or an assignee.
    if (!tagsPr(action)) for (const p of prs) if (heads[p.key] && p.snapshot!.head !== heads[p.key]) throw new Error(`New commits on ${refOf(p.repo, p.number)} since you looked. Look again first.`);
    const s = target.snapshot!;
    if (s.state !== "OPEN") throw new Error(s.state === "MERGED" ? "Already merged." : "This PR is closed.");
    const gh = this.github;
    try {
      switch (action) {
        case "approve":
          if (!gh.approve) throw new Error("Approving isn't available here.");
          if (s.draft) throw new Error("A draft can't be approved.");
          await gh.approve(target, heads[target.key] ?? s.head);
          return { state: "submitted" as const, result: `Approved ${refOf(target.repo, target.number)}.` };
        case "unapprove":
          // Approve's Undo on GitLab (invariant 409); GitHub can't take an approval back.
          if (!gh.unapprove) throw new Error("Taking an approval back isn't available here.");
          await gh.unapprove(target);
          return { state: "submitted" as const, result: `Took your approval of ${refOf(target.repo, target.number)} back.` };
        case "ready":
          if (!gh.ready) throw new Error("Marking ready isn't available here.");
          if (!s.draft) return { state: "submitted" as const, result: `${refOf(target.repo, target.number)} is already ready for review.` };
          await gh.ready(target);
          return { state: "submitted" as const, result: `${refOf(target.repo, target.number)} is ready for review.` };
        case "draft":
          if (!gh.ready) throw new Error("Marking as draft isn't available here.");
          await gh.ready(target, true);
          return { state: "submitted" as const, result: `${refOf(target.repo, target.number)} is a draft again.` };
        case "add_reviewers": {
          if (!gh.requestReviewers) throw new Error("Requesting reviewers isn't available here.");
          if (s.draft) throw new Error("Request reviews on a PR that is ready for review.");
          // Pick reviewers... (or an agent's reviewers) asks those logins, with the saved display names where there are any.
          const saved = this.reviewersFor(target.repo);
          const chosen: ReviewerEntry[] = logins?.length ? logins.map(login => saved.find(r => sameLogin(r.login, login)) ?? { login, name: null }) : saved;
          if (!chosen.length) throw new Error(`No reviewers set for ${target.repo}. Pick who to ask, or set them in Settings → Pull requests → Reviewers.`);
          const pickable = s.reviewers ? withoutAuthor(chosen, s.reviewers.author) : chosen;
          if (!pickable.length) throw new Error("Only the PR author was picked. Pick someone else to review.");
          // Only new requests: Undo takes back what this click asked, never a request that was open before it.
          const reviewers = s.reviewers ? pickable.filter(r => !alreadyAsked(r.login, s.reviewers!)) : pickable;
          if (!reviewers.length) throw new Error("Everyone picked is already asked.");
          await gh.requestReviewers(target, reviewers.map(r => r.login));
          return { state: "submitted" as const, result: `Requested ${names(reviewers.map(reviewerLabel))}.`, asked: reviewers.map(r => r.login) };
        }
        case "remove_reviewers": {
          // Add reviewers' Undo (invariant 372): takes back exactly these review requests, nothing else.
          if (!gh.removeReviewers) throw new Error("Taking back review requests isn't available here.");
          if (!logins?.length) throw new Error("Name the reviewers whose request to take back.");
          await gh.removeReviewers(target, logins);
          return { state: "submitted" as const, result: `Took back the review request${logins.length > 1 ? "s" : ""} on ${refOf(target.repo, target.number)}.` };
        }
        case "add_labels": case "remove_labels": {
          // The + beside Labels and its Undo (invariant 1468). A queue's label is a merge, so it is refused here too, read fresh.
          if (!gh.setLabels) throw new Error("Labels aren't available here.");
          if (!logins?.length) throw new Error("Name the labels.");
          if (queueLabelIn(prQueue(s), logins)) throw new Error(english("prs.add.queueLabel"));
          const add = action === "add_labels", want = await gh.setLabels(target, logins, add);
          return { state: "submitted" as const, result: want.length ? `${add ? "Added" : "Removed"} ${names(want)}.` : `Nothing to change on ${refOf(target.repo, target.number)}.`, asked: want };
        }
        case "add_assignees": case "remove_assignees": {
          if (!gh.setAssignees) throw new Error("Assigning isn't available here.");
          if (!logins?.length) throw new Error("Name who to assign.");
          const add = action === "add_assignees", { done, left } = await gh.setAssignees(target, logins, add);
          return { state: "submitted" as const, ...(add && left.length ? { left } : {}), result: done.length ? `${add ? "Assigned" : "Unassigned"} ${names(done)}.${add && left.length ? ` ${english("prs.add.left", { who: names(left) })}.` : ""}` : `Nothing to change on ${refOf(target.repo, target.number)}.`, asked: done };
        }
        case "retarget": {
          // Invariant 1014: a PR whose base is a merged PR's branch moves to where that PR merged, read fresh here.
          if (!gh.retarget) throw new Error("Retargeting isn't available here.");
          if (!s.baseMerged) throw new Error(`${refOf(target.repo, target.number)}'s base ${s.base} isn't a merged PR's branch, so there is nothing to retarget.`);
          await gh.retarget(target, s.baseMerged.into);
          return { state: "submitted" as const, result: `Retargeted ${refOf(target.repo, target.number)} to ${s.baseMerged.into}`, from: s.base };
        }
        case "unretarget": {
          // Retarget's Undo (invariant 372): back to the branch it left, named by the page's write record.
          if (!gh.retarget) throw new Error("Retargeting isn't available here.");
          if (!base) throw new Error("Name the branch to put it back on.");
          if (s.base === base) return { state: "submitted" as const, result: `${refOf(target.repo, target.number)} is already on ${base}.` };
          await gh.retarget(target, base);
          return { state: "submitted" as const, result: `Moved ${refOf(target.repo, target.number)} back to ${base}.` };
        }
        case "auto_merge":
          if (s.draft) throw new Error("Draft");
          if (autoMergeRefused(s)) throw new Error(autoMergeRefused(s)!);
          if (forgeMerges(s) && !autoMergeAllowed(s)) throw new Error(AUTO_MERGE_OFF);
          if (whoMerges(target) === "maintainers") throw new Error(maintainersLine(target.repo));
          if (!forgeMerges(s)) throw new Error("Turn on merge when ready in this repository's workspace, through Graphite.");
          return this.githubExecute("enable_mwr", [target]);
        case "auto_merge_off":
          if (!forgeMerges(s)) throw new Error("Turn off merge when ready in this repository's workspace, through Graphite.");
          return this.githubExecute("disable_mwr", [target]);
        case "dequeue": {
          // Remove from merge queue (invariant 829): GitHub's dequeue, or the queue's label taken off.
          const queue = prQueue(s);
          if (!inQueue(prQueueState(target, this.now()))) throw new Error(`${refOf(target.repo, target.number)} isn't in the merge queue.`);
          // In a label queue only the top PR has the label: taking it off there takes the ones under it out too.
          const above = labelQueue(queue) ? target.snapshot!.queueAbove : undefined;
          if (above) throw new Error(`${refOf(target.repo, target.number)} is in the queue with ${refOf(target.repo, above)}. Remove ${refOf(target.repo, above)} instead: it takes both out`);
          if (joinsByLabel(queue)) {
            if (!gh.queueLabel) throw new Error("Removing from the merge queue isn't available here.");
            // Its fast-track goes first: if that fails the PR is still in the queue, so Remove can finish the job. Left
            // behind, it would make a later merge jump the line (invariant 1235.2).
            if (labelQueue(queue) && queue.fast && hasLabel(target.snapshot!.labels, queue.fast)) await gh.queueLabel(target, queue.fast, false);
            await gh.queueLabel(target, queue.label, false);
          } else if (queue.kind === "github") {
            if (!gh.dequeue) throw new Error("Removing from the merge queue isn't available here.");
            await gh.dequeue(target);
          } else throw new Error("This repository has no merge queue.");
          return { state: "submitted" as const, result: `Removed ${refOf(target.repo, target.number)} from the merge queue.` };
        }
        case "fast_track": {
          // GitHub's queue takes a jump (admins only, GitHub decides); Graphite fast-tracks only from its own queue dialog.
          const queue = prQueue(s);
          if (queue.kind === "graphite") throw new Error("Graphite fast-tracks only from its queue dialog. Open the PR on Graphite to fast-track it.");
          if (labelQueue(queue)) {
            if (!queue.fast) throw new Error("This repository's merge queue has no fast-track set.");
            if (!gh.queueLabel) throw new Error("Fast-track isn't available here.");
            const blockers = inQueue(prQueueState(target, this.now())) ? s.queueAbove ? [`${refOf(target.repo, target.number)} is in the queue with ${refOf(target.repo, s.queueAbove)}. Fast-track ${refOf(target.repo, s.queueAbove)} instead: it takes both to the front`] : [] : this.joinRefusals(prs);
            if (blockers.length) throw new Error(blockers[0]);
            return this.labelEnqueue(prs, joinLabels(queue, true), by);
          }
          if (queue.kind !== "github") throw new Error("This repository has no merge queue.");
          if (prs.length > 1) throw new Error("Fast-track takes one PR at a time. Merge the PRs below it first, or add the stack to the merge queue.");
          const blockers = [...mergeBlockers(target), ...(whoMerges(target) === "maintainers" ? [maintainersLine(target.repo)] : [])];
          if (blockers.length) throw new Error(blockers[0]);
          if (!gh.enqueue) throw new Error("Fast-track isn't available here.");
          await gh.enqueue(target, { head: heads[target.key] ?? s.head, jump: true });
          return { state: "submitted" as const, result: `Added ${refOf(target.repo, target.number)} to the front of the merge queue.`, merge: "queued" as const };
        }
        case "merge": {
          const blockers = this.joinRefusals(prs);
          if (blockers.length) throw new Error(blockers[0]);
          const route = mergeRoute(s);
          if (route === "label") return this.labelEnqueue(prs, [prQueue(s).label!], by);
          if (route === "forge") return this.githubExecute("merge", prs);
          await this.graphite.merge(target.repo, prs.map(p => p.number), landingBranch(prs[0].snapshot) ?? s.trunk);
          return { state: "submitted" as const, result: `Merge submitted to Graphite for ${prRefs(prs.map(p => refOf(p.repo, p.number)))}.`, merge: "requested" as const };
        }
      }
    } catch (error) {
      const state = (error instanceof GraphiteWriteError || error instanceof GithubWriteError || error instanceof ReviewRequestError) && error.uncertain ? "uncertain" as const : "failed" as const;
      return { state, result: error instanceof Error ? errorText(plainError(error)) : "GitHub action failed." };
    }
  }
  private async execute(planId: string, scope: "target" | "downstack", by?: "agent") {
    const saved = this.plans.get(planId);
    await this.needGithub("Merging", false, saved ? repoOfKey(saved.plan.target) : undefined);
    if (!saved || Date.parse(saved.plan.expiresAt) <= this.now()) throw new Error("The confirmation expired. Check readiness again.");
    this.plans.delete(planId);
    const { plan } = saved;
    const w = await this.fresh(plan.workspaceId);
    // Merged since the check, from anywhere: what Merge asked for, never "the stack changed" (merged-stays-merged).
    const landed = async () => {
      await this.markMerged([plan.target]);
      return { state: "submitted" as const, result: alreadyMergedText(prRef(plan.target)), merge: "merged" as const, merged: [plan.target] };
    };
    if (plan.kind === "merge" && w.prs.find(p => p.key === plan.target)?.snapshot?.state === "MERGED") return landed();
    const full = downstack(w.prs, plan.target);
    if (stackIdentity(w.prs, plan.target) !== saved.identity) throw new Error("PR revisions or stack membership changed. Review a fresh confirmation.");
    const prs = scope === "target" ? full.slice(-1) : full;
    if (plan.kind === "merge") {
      if (scope === "target" && full.length > 1) throw new Error("This PR still depends on downstack PRs. Merge the listed stack together or cancel.");
      const updated = await this.prepare(plan.workspaceId, plan.target, plan.kind).catch((e: unknown) => { if ((e as Error)?.message === ALREADY_MERGED) return null; throw e; });
      if (!updated) return landed();
      this.plans.delete(updated.id);
      if (updated.blockers.length || updated.prs.some(p => p.blockers.length)) throw new Error(readinessChanged(plan, updated));
      if (stackIdentity(findWorkspace(await this.store.snapshot(), plan.workspaceId).prs, plan.target) !== saved.identity) throw new Error("The stack changed during readiness verification.");
    } else {
      if (prs.some(p => realPrError(p.error) || !p.snapshot?.complete || p.snapshot.state !== "OPEN" || plan.kind === "enable_mwr" && p.snapshot.draft)) throw new Error("A selected PR is no longer eligible.");
      if (forgeMerges(prs[0].snapshot)) {
        if (prs.some(p => !autoMergeAllowed(p.snapshot))) throw new Error(AUTO_MERGE_OFF);
        if (plan.kind === "enable_mwr" && prs.some(p => onGitlab(p.repo) && !gitlabPipelineOnHead(p.snapshot))) throw new Error(GITLAB_NO_PIPELINE);
        if (plan.kind === "enable_mwr" && prs.some(p => p.snapshot!.inMergeQueue)) throw new Error("A selected PR is already merging.");
      } else {
        const remote = await this.read(prs);
        if (plan.kind === "enable_mwr" && remote.some(p => p.merging && !p.mergeWhenReady)) throw new Error("A selected PR is already merging.");
      }
    }
    const id = randomUUID();
    await this.store.mutate(state => {
      const current = findWorkspace(state, w.id); active(current);
      if (current.prActions.some(a => prActionBlocks(a, prs.map(p => p.key)))) throw new Error("A PR action is already in progress or needs checking.");
      if (plan.kind === "merge" && current.prActions.some(a => a.kind === "merge" && a.state === "submitted" && prs.some(p => a.heads[p.key] === p.snapshot?.head) && this.now() - Date.parse(a.createdAt) < 30_000)) throw new Error(`A merge was just submitted for this revision. Wait for ${via(prs)}'s result.`);
      if (stackIdentity(current.prs, plan.target) !== saved.identity) throw new Error("The stack changed before submission.");
      current.prActions.push({ id, kind: plan.kind, prs: prs.map(p => p.key), heads: Object.fromEntries(prs.map(p => [p.key, p.snapshot!.head])), createdAt: new Date(this.now()).toISOString(), state: "sending", result: plan.kind === "merge" ? { label: "Waiting for GitHub to confirm the merge queue label.", forge: `Waiting for ${forgeName(prs[0].snapshot)} to confirm.`, graphite: "Waiting for Graphite to confirm." }[mergeRoute(prs.at(-1)!.snapshot)] : forgeMerges(prs[0].snapshot) ? `Waiting for ${forgeName(prs[0].snapshot)} to confirm.` : "Confirm this PR setting change in the Send to Paseo extension in Chrome." });
      current.completion = null; current.declaration = null;
    });
    let state: "submitted" | "failed" | "uncertain" = "submitted";
    let result: string;
    let merge: MergeStage | undefined; let merged: string[] | undefined;
    // The branch the stack lands on, as every read of this confirm agreed (stackIdentity).
    const landing = stackLanding(w.prs, full[0].key) ?? prs[0].snapshot!.trunk;
    const route = plan.kind === "merge" ? mergeRoute(prs.at(-1)!.snapshot) : null;
    try {
      if (route === "label") ({ state, result, merge } = await this.labelEnqueue(prs, [prQueue(prs.at(-1)!.snapshot).label!], by));
      else if (route === "forge" || route === null && forgeMerges(prs[0].snapshot)) ({ state, result, merge, merged } = await this.githubExecute(plan.kind, prs, landing));
      else if (plan.kind === "merge") {
        await this.graphite.merge(prs[0].repo, prs.map(p => p.number), landing);
        merge = "requested";
        result = `Merge submitted to Graphite for ${prs.length} PR${prs.length === 1 ? "" : "s"}. Waiting for the merge result.`;
      } else {
        const reply = await this.browser.request(plan.kind, prs[0].repo, wire(prs));
        state = reply.outcome === "completed" ? "submitted" : reply.outcome;
        const changed = prRefs(reply.applied.map(n => refOf(prs[0].repo, n)));
        result = reply.outcome === "completed" ? `Merge when ready ${plan.kind === "enable_mwr" ? "enabled" : "disabled"} for ${changed}.` : `${changed ? `Changed ${changed}. ` : ""}${reply.error || "Graphite could not confirm every selected PR."}`;
      }
    } catch (error) {
      state = (error instanceof GraphiteWriteError || error instanceof GithubWriteError) && error.uncertain ? "uncertain" : "failed";
      result = error instanceof Error ? errorText(plainError(error)) : `${via(prs)} action failed.`;
    }
    // The result crosses an RPC as textSchema (2000 chars): a long one ends in an ellipsis, it never fails the reply.
    if (result.length > 2000) result = `${result.slice(0, 1999)}…`;
    // a-merge-outcome-reads-the-same-everywhere: GitHub answered that it merged these PRs, so every surface says so now
    // (header, rows, progress, Needs you), not after the next PR read, which keeps its backoff. That read confirms. A
    // stack that stopped partway marks the PRs that did merge.
    await this.markMerged(merged ?? [], s => {
      const current = findWorkspace(s, w.id);
      const action = current.prActions.find(a => a.id === id)!; action.state = state; action.result = result; if (state === "submitted" && merge) action.merge = merge;
      // A client keeps the newer of its live copy and a fresh read by updatedAt (useWorkspace): without this bump the
      // read after the click lost to the stale copy, and the panel said "Waiting for GitHub to confirm" beside "Merged".
      current.updatedAt = new Date(this.now()).toISOString();
    });
    this.graphite.invalidate();
    return { state, result, ...(state === "submitted" && merge ? { merge } : {}), ...(merged?.length ? { merged } : {}) };
  }
  /**
   * A queue joined by a label (invariant 829): the label on the stack's top PR. Graphite labels the PRs below it and
   * queues the stack as one, in order; a label queue lands them through that one label. A PR not ready yet waits. GitHub's answer to the label
   * write is the confirmation (a write it refused says so; one that timed out is uncertain, never a Retry). Where every PR
   * needs the label (invariant 1243) each gets it, the lowest first, so a write that fails leaves none queued over one that isn't.
   */
  private async labelEnqueue(prs: Pr[], [label, ...also]: string[], by?: "agent"): Promise<{ state: "submitted" | "failed" | "uncertain"; result: string; merge?: MergeStage }> {
    const top = prs.at(-1)!;
    // A label queue's label is the merge (invariant 1234.3). Held here, on the queue the write itself goes by: what an
    // earlier plan read may not have known the queue yet.
    if (by === "agent" && labelQueue(prQueue(top.snapshot)) && !await this.agentMayLabel(prs)) return { state: "failed", result: `Can't: ${AGENTS_ASK}` };
    await this.needGithub("Adding to the merge queue", true, top.repo);
    if (!this.github.queueLabel) throw new Error("Adding to the merge queue isn't available here.");
    const refs = (list: Pr[]) => prRefs(list.map(p => refOf(p.repo, p.number)));
    const on = prQueue(top.snapshot).every ? prs.filter(p => p === top || ![label!, ...also].every(l => hasLabel(p.snapshot!.labels, l))) : [top];
    const done: Pr[] = [];
    try {
      for (const p of on) { await this.github.queueLabel(p, label!, true, also); done.push(p); }
      return { state: "submitted", result: `Added ${refs(prQueue(top.snapshot).every ? on : prs)} to the merge queue${prQueue(top.snapshot).kind === "graphite" ? " on Graphite" : ""} (label${also.length ? "s" : ""} ${[label, ...also].join(" and ")}).`, merge: "queued" };
    } catch (error) {
      const why = error instanceof Error ? errorText(plainError(error)) : "GitHub did not confirm the merge queue label.";
      return { state: error instanceof GithubWriteError && !error.uncertain ? "failed" : "uncertain", result: done.length ? `Added ${refs(done)} to the merge queue. Then ${refOf(on[done.length]!.repo, on[done.length]!.number)}: ${why}` : why };
    }
  }
  /** Whether agents merge every one of these PRs (`mayLabel`), a tracked one by what its workspace says of it. */
  private async agentMayLabel(prs: readonly Pr[]): Promise<boolean> {
    const tracked = (await this.store.snapshot()).workspaces.filter(w => !w.archived).flatMap(w => w.prs);
    return prs.every(p => tracked.filter(t => samePrKey(t.key, p.key)).every(mayLabel) && mayLabel(p));
  }
  /**
   * Plain GitHub, and GitLab (the same steps through `glab api PUT .../merge` with `sha` / `glab mr update --target-branch`, routed by
   * Github's write funnel). Merge goes bottom to top with `gh pr merge` pinned to each reviewed head; after a parent
   * merges, its child is retargeted to trunk with `gh pr edit --base` when GitHub hasn't already, and gets a few seconds
   * for GitHub to recompute mergeability. When ready is the forge's auto-merge. Partial progress is reported as it happened.
   */
  private async githubExecute(kind: PrActionKind, prs: Pr[], landing = landingBranch(prs[0].snapshot) ?? prs[0].snapshot!.trunk): Promise<{ state: "submitted" | "failed" | "uncertain"; result: string; merge?: MergeStage; merged?: string[] }> {
    const gh = this.github;
    const forge = forgeName(prs[0].snapshot);
    await this.needGithub("Merging", true, prs[0].repo);
    if (!gh.merge || !gh.autoMerge || !gh.retarget) throw new Error(`${forge} merging isn't available here.`);
    // What happened so far, as numbers: said with prRefs, so a long stack's result stays one short paragraph.
    const retargeted: number[] = [], merged: number[] = [], toggled: number[] = []; let queued: number | null = null;
    const refs = (ns: number[]) => prRefs(ns.map(n => refOf(prs[0].repo, n)));
    /** Every PR the forge said it merged, on a run that stopped partway too. */
    const landed = () => merged.length ? { merged: prs.filter(p => merged.includes(p.number)).map(p => p.key) } : {};
    // Children move to `landing`, the branch the stack lands on, which may be an integration branch, not the default one (invariant 419).
    const progress = () => [retargeted.length ? `Retargeted ${refs(retargeted)} to ${landing}.` : "", merged.length ? `Merged ${refs(merged)}.` : "",
      queued !== null ? `Added ${refOf(prs[0].repo, queued)} to the merge queue.` : "", toggled.length ? `Auto-merge ${kind === "enable_mwr" ? "on" : "off"} for ${refs(toggled)}.` : ""].filter(Boolean).join(" ");
    const partial = (error: unknown) => { const message = error instanceof Error ? error.message : `${forge} action failed.`; const done = progress(); return done ? `${done} Then: ${message}` : message; };
    // GitLab names a method only when one is saved; GitHub falls back to what the repository allows.
    const method = (p: Pr) => onGitlab(p.repo) ? this.savedMethod(p.repo) : chooseMethod(p.snapshot!.repoMerge, this.savedMethod(p.repo));
    try {
      if (kind === "merge") {
        const queue = prQueue(prs.at(-1)!.snapshot).kind === "github";
        for (const [i, p] of prs.entries()) {
          const s = p.snapshot!;
          if (i > 0 && s.base !== landing) { await gh.retarget(p, landing); retargeted.push(p.number); }
          for (let attempt = 0; ; attempt++) {
            try { await gh.merge(p, { method: method(p), head: s.head, mergeQueue: queue }); break; }
            catch (error) {
              // A child just behind its merged parent: GitHub needs a moment before it can merge it. Never a rate limit: the
              // host is paused, a retry in seconds only meets the same 429 (gitlab-merge-gateway-is-uncertain).
              if (i === 0 || attempt >= 3 || !(error instanceof GithubWriteError) || error.uncertain || error.limited) throw error;
              await this.settle(3_000);
            }
          }
          if (queue) queued = p.number; else merged.push(p.number);
          if (queue) break; // The queue merges the rest in order once the first lands; GitHub retargets nothing yet.
        }
        return { state: "submitted", result: progress(), merge: queue ? "queued" : "merged", ...landed() };
      }
      for (const p of prs) {
        const done = await gh.autoMerge(p, kind === "enable_mwr" ? { enable: true, method: method(p), head: p.snapshot!.head, mergeQueue: !!p.snapshot!.repoMerge?.mergeQueue } : { enable: false });
        // GitLab merged it at once (nothing left to wait for): said as a merge, and the stack goes on.
        if (done?.merged) merged.push(p.number); else toggled.push(p.number);
      }
      return { state: "submitted", result: progress(), ...landed() };
    } catch (error) {
      return { state: error instanceof GithubWriteError && !error.uncertain ? "failed" : "uncertain", result: partial(error), ...landed() };
    }
  }
  /** How long close waits on actions in flight (a gh or gt call can hang for good); tests shorten it. */
  stopWaitMs = STOP_WAIT_MS;
  async close(within?: Deadline) { this.plans.clear(); this.browser.close(); await settleWithin(Promise.allSettled([...this.running]), within ?? this.stopWaitMs); }
  async check(workspaceId: string, actionId: string) {
    const w = await this.fresh(workspaceId);
    const action = w.prActions.find(a => a.id === actionId);
    if (!action || !["sending", "uncertain"].includes(action.state)) throw new Error("This action does not need checking.");
    if (action.kind === "request_reviewers") {
      const pr = w.prs.find(p => p.key === action.prs[0]);
      const s = pr?.snapshot; const reviewers = s?.reviewers;
      const observed = pr && !realPrError(pr.error) && s?.complete && reviewers?.complete;
      const confirmed = observed && (s.state !== "OPEN" || !!action.reviewers?.length && action.reviewers.every(login => [...reviewers.requested, ...reviewers.reviewed].some(current => current.toLowerCase() === login.toLowerCase())));
      const state = confirmed ? "submitted" as const : observed && this.now() - Date.parse(action.createdAt) >= 30_000 ? "failed" as const : "uncertain" as const;
      const result = state === "submitted" ? "Reviewer request confirmed." : state === "failed" ? "The requested reviewers are not assigned. Click Add reviewers to try again." : "Reviewer status is still uncertain. No request was resent.";
      await this.store.mutate(saved => { const a = findWorkspace(saved, workspaceId).prActions.find(a => a.id === actionId)!; a.state = state; a.result = result; });
      return { state, result };
    }
    const prs = action.prs.map(key => w.prs.find(p => p.key === key));
    if (prs.some(p => !p || realPrError(p.error) || !p.snapshot?.complete)) return { state: "uncertain" as const, result: "PR status is unavailable. Check again after refresh." };
    const open = (prs as Pr[]).filter(p => p.snapshot!.state === "OPEN");
    let confirmed = !open.length && (prs as Pr[]).every(p => p.snapshot!.state === "MERGED");
    let inactive = false;
    const github = (prs as Pr[]).some(p => forgeMerges(p.snapshot) || action.kind === "merge" && (mergeRoute(p.snapshot) === "forge" || labelQueue(prQueue(p.snapshot))));
    const forge = forgeName((prs as Pr[])[0]?.snapshot);
    if (open.some(p => action.heads[p.key] !== p.snapshot!.head)) return { state: "uncertain" as const, result: `A PR revision changed. Check its ${github ? forge : "Graphite"} state before starting another action.` };
    // In the repository's merge queue, whichever queue and whichever workflow (invariant 829), is the merge going ahead.
    const queued = (p: Pr) => !!p.snapshot!.inMergeQueue || inQueue(prQueueState(p, this.now()));
    // GitHub's queue takes a stack's base only (githubExecute stops after it; the rest follow once it lands), so there the
    // first open PR in stack order queued is the whole merge going ahead; Graphite's label queues every PR of the stack.
    const githubQueue = prQueue((prs as Pr[]).at(-1)!.snapshot).kind === "github";
    const inQueueNow = action.kind === "merge" && !confirmed && open.length > 0 && !(prs as Pr[]).some(p => p.snapshot!.state === "CLOSED") && (githubQueue ? queued(open[0]) : open.every(queued));
    confirmed ||= inQueueNow;
    if (github) {
      const closed = (prs as Pr[]).some(p => p.snapshot!.state === "CLOSED");
      if (action.kind === "merge") {
        inactive = closed || open.length > 0 && open.every(p => !queued(p) && mergeBlockers(p).length === 0);
      } else {
        confirmed ||= !closed && open.length > 0 && open.every(p => p.snapshot!.mergeWhenReady === (action.kind === "enable_mwr" ? "on" : "off"));
        inactive = closed || open.every(p => p.snapshot!.mergeWhenReady === (action.kind === "enable_mwr" ? "off" : "on"));
      }
    } else if (action.kind === "merge") {
      confirmed ||= open.length > 0 && !(prs as Pr[]).some(p => p.snapshot!.state === "CLOSED") && open.every(p => ["QUEUED_TO_MERGE", "WAITING_TO_MERGE", "REBASING", "HANDED_OFF_TO_EXTERNAL_MERGE_QUEUE"].includes(p.snapshot!.graphiteMergeStatus ?? ""));
      inactive = (prs as Pr[]).some(p => p.snapshot!.state === "CLOSED") || open.length > 0 && open.every(p => !!p.snapshot!.graphiteMergeStatus && mergeBlockers(p).length === 0);
    } else if ((prs as Pr[]).some(p => p.snapshot!.state === "CLOSED")) {
      inactive = true;
    } else if (open.length) {
      const rows = await this.read(open);
      confirmed ||= !(prs as Pr[]).some(p => p.snapshot!.state === "CLOSED") && rows.every(p => p.mergeWhenReady === (action.kind === "enable_mwr"));
      inactive = rows.every(p => p.mergeWhenReady !== (action.kind === "enable_mwr"));
    }
    const state = confirmed ? "submitted" as const : inactive && this.now() - Date.parse(action.createdAt) >= 30_000 ? "failed" as const : "uncertain" as const;
    const result = state === "submitted" ? `Current ${github ? forge : "Graphite/PR"} state confirms the requested action.` : state === "failed" ? "Current state shows the action is not active. A new explicit click is required to try again." : "The result is still uncertain. Check state again; no request was resent.";
    // Confirmed by the queue, it reads as one: "Added to merge queue", never "Merged" (the inbox's `queued` likewise).
    const merge = state === "submitted" && action.kind === "merge" ? (inQueueNow ? "queued" as const : open.length ? undefined : "merged" as const) : undefined;
    await this.store.mutate(s => { const a = findWorkspace(s, w.id).prActions.find(a => a.id === actionId)!; a.state = state; a.result = result; if (merge) a.merge = merge; });
    return { state, result, ...(merge ? { merge } : {}) };
  }
}

/** What the Pull requests page can do to a PR in no workspace (`inboxAct`). */
export type InboxAction = "merge" | "dequeue" | "fast_track" | "approve" | "unapprove" | "auto_merge" | "auto_merge_off" | "ready" | "draft" | "add_reviewers" | "remove_reviewers" | "retarget" | "unretarget" | "add_labels" | "remove_labels" | "add_assignees" | "remove_assignees";
const INBOX_WORDS: Record<InboxAction, string> = { merge: "Merging", dequeue: "Removing from the merge queue", fast_track: "Fast-track", approve: "Approving", unapprove: "Taking an approval back", auto_merge: "Auto-merge", auto_merge_off: "Turning auto-merge off", ready: "Marking ready", draft: "Marking as draft", add_reviewers: "Adding reviewers", remove_reviewers: "Taking back review requests", retarget: "Retargeting", unretarget: "Retargeting", add_labels: "Adding labels", remove_labels: "Removing labels", add_assignees: "Assigning", remove_assignees: "Unassigning" };
/**
 * Where an action's PRs come from (invariant 327): a tracked workspace (today's path, keyed by its id) or the Pull
 * requests page's search (PRs in no workspace).
 */
export type Inventory = { kind: "workspace"; id: string } | { kind: "inbox" };

const names = (list: string[]) => list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0] ?? "";
