/**
 * The review written on a PR's description (docs/prs.md#reviews-on-the-description, invariants 384 and 385): the
 * per-host store of unsent comments (`pr-review-drafts.json`) and the one GitHub write that sends them as a review.
 *
 * Nothing reaches GitHub until Submit. Submit reads the PR once (its id, state, head, changed files and the developer's
 * pending review there), then sends one review. Each comment is its own file-level thread in it (invariant 1122), so the
 * author can resolve it: a pending review (`addPullRequestReview` with no verdict, pinned to the head seen, or the one
 * the developer started on github.com, since GitHub keeps one per person per PR), one `addPullRequestReviewThread` per
 * comment, then `submitPullRequestReview` with the summary and the verdict. A PR with no changed files has nowhere for
 * a thread: its comments go as quotes in the one review body, as before.
 *
 * A comment can also go by itself (`send`, `one-comment-goes-by-itself`): the same way, as a review of that one comment with no verdict.
 */
import { withGithub } from "./github-usage";
import { cacheAge } from "../shared/cache-age";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { WriteBehind } from "./write-behind";
import { checkRecords, readRecords } from "./kept-records";
import { ABOUT_TO_GO, COMMENT_ABOUT_TO_GO, COMMENT_ON_ITS_WAY, HeldReviews, LANDING_MS, NotAsked, ON_ITS_WAY, Refused, SETTLED_KEEP, type Arrived, type Mark } from "./held-reviews";
import type { Timers } from "./delivery";
import { actorBy, type Actor } from "../shared/actor";
import { forgeOf, parsePrKey, isGithubRepo, prRef } from "../shared/forge";
import { REPLY_MAX } from "../shared/pr-inbox";
import {
  ALREADY, APPROVED_ALREADY, GONE, GITHUB_EVENT, NEW_COMMITS, OPEN_THERE, REVIEW_COMMENTS_MAX, heldKey, QUOTE_MAX, areaWords, commentWhere, foundWaiting, linesOf, oldCode, onBase, outThreads, type CodeLine, type DiffFile, type OutThread, type WaitingComment, descriptionImages, descriptionText, fitBox, gitlabPlanBody, locateQuote, quoteOf, reviewBody, reviewDraftSchema, reviewRefusal, reviewView, heldView, fold,
  REVIEW_STATE, type HeldReview, type PendingReview, type ReviewAct, type ReviewDraft, type ReviewDrafts, type ReviewEvent, type ReviewPlan, type ReviewResult, type ReviewView,
  REVIEW_EVENTS,
} from "../shared/pr-review";

type Node = Record<string, any>;
import type { ReviewComments as ReviewCommentsMode } from "../shared/pr-workflow";

/** The PR as Submit reads it, once: never guessed from the list. */
export type PrForReview = { id: string; open: boolean; head: string; /** `baseOf`. */ base?: string | undefined; mine: boolean | undefined; body: string; pending: PendingReview | null; /** The newest hundred comments on the pending review (GitHub only). */ waiting?: WaitingComment[];
  /** The newest reviews submitted there, anyone's, oldest first (GitHub only); `more`: there are older ones. */ reviews?: { all: SubmittedReview[]; more: boolean };
  /** Its changed files in diff order (the first page): where each comment's thread sits. Empty on GitLab. */ files: DiffFile[] };
/** A review on GitHub. A reply on a thread is one too, with no words. `body` and `commit` only when asked for. */
export type SubmittedReview = { id: string; state: string; at: string; mine: boolean; url: string | null; body?: string; commit?: string };
/** What PrReviews needs of server/gitlab-review.ts, loaded on demand (invariant 335). */
export type GitlabReviewer = Pick<import("./gitlab-review").GitlabReview, "read" | "submit">;
/** How long a GitLab read for the review box's "you started on GitLab" line is kept. */
export const GITLAB_DRAFTS_KEEP_MS = 60_000;

export type PrReviewsDeps = {
  dir: string;
  now?: () => number;
  /** Drives the 8 seconds a held review waits. */ timers?: Timers;
  graphql: (repo: string, query: string, variables: Record<string, string>) => Promise<Node>;
  /** Decides whose the review is before it is read to be sent: a review someone started on GitHub is seen only by them (invariant 394). */
  settle?: (repo: string) => Promise<unknown>;
  /** The description the pane last read (no request); null when none is kept. */
  kept?: (key: string) => { body: string; pending: PendingReview | null; base?: string | undefined } | null;
  /** Whether the list says the developer's approval stands (dismissed or changed since: false); undefined: not on the list. */
  approved?: (key: string) => boolean | undefined;
  /** The repository's Review comments setting (invariant 245): an agent's review runs only under "reply". */
  reviewComments?: (repo: string) => ReviewCommentsMode;
  /** After a review is sent: the pane's kept read and the list read again. */
  sent?: (key: string, /** None: a comment by itself. */ event?: ReviewEvent) => void;
  /** Puts the box of an image comment on a picture of its own, right before the review goes (server/box-picture.ts). Never fails; without it the box goes in words. */
  pictures?: <C extends Pick<ReviewDraft["comments"][number], "image">>(key: string, comments: readonly C[], again: boolean) => Promise<C[]>;
  /** GitLab merge requests (invariant 410): the reader and writer, loaded on the first GitLab review. */
  gitlab?: () => Promise<GitlabReviewer>;
};

/** `words`: the submitted reviews' words and commits too, to look for one whose sending was cut off. */
/** When a PR got another base, or its base was rewritten. */
export const REBASED = "baseRefName rebased: timelineItems(itemTypes: [BASE_REF_CHANGED_EVENT, AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT, BASE_REF_FORCE_PUSHED_EVENT]) { filteredCount }";
/** `PrDetail.base`; undefined when GitHub didn't say. */
export const baseOf = (pr: Node): string | undefined => pr?.baseRefName && typeof pr.rebased?.filteredCount === "number" ? `${pr.baseRefName} ${pr.rebased.filteredCount}` : undefined;
export const reviewQuery = (number: number, words = false) => `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pullRequest(number: ${Math.trunc(number)}) { id state headRefOid viewerDidAuthor body ${REBASED}
  submitted: reviews(states: [APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED], last: 50) { pageInfo { hasPreviousPage } nodes { id state submittedAt viewerDidAuthor${words ? " url body commit { oid }" : ""} } }
  reviews(states: [PENDING], first: 5) { nodes { id body viewerDidAuthor commit { oid } comments(last: 100) { totalCount nodes { id body path originalLine replyTo { id } } } } }
  files(first: 100) { nodes { path changeType } } } } }`;
// The commit and the verdict are written into the query text (RepoApi.graphql sends string values only): the commit a
// checked hex object id, the verdict one of GITHUB_EVENT's three words.
const oid = (sha: string) => { if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error("GitHub didn't give this PR a head commit."); return sha; };
const addReview = (commit: string, event: string) => `mutation($pr: ID!, $body: String!) { addPullRequestReview(input: { pullRequestId: $pr, commitOID: "${oid(commit)}", body: $body, event: ${event} }) { pullRequestReview { id url state } } }`;
/** A pending review to hang the threads on: no verdict yet, pinned to the head the developer saw. */
const startPending = (commit: string) => `mutation($pr: ID!) { addPullRequestReview(input: { pullRequestId: $pr, commitOID: "${oid(commit)}" }) { pullRequestReview { id } } }`;
/** One comment's thread on a file, no line (`subjectType: FILE`): resolvable, and counted by "require conversation resolution". */
const addThread = "mutation($review: ID!, $path: String!, $body: String!) { addPullRequestReviewThread(input: { pullRequestReviewId: $review, path: $path, body: $body, subjectType: FILE }) { thread { id comments(first: 1) { nodes { id } } } } }";
/** One comment's thread on lines of code. The numbers and sides are written into the text (string variables only), checked by the schema. */
const SIDE = { old: "LEFT", new: "RIGHT" } as const;
const addCodeThread = (l: { line: number; from?: number; side: CodeLine["side"] }) => `mutation($review: ID!, $path: String!, $body: String!) { addPullRequestReviewThread(input: { pullRequestReviewId: $review, path: $path, body: $body, line: ${Math.trunc(l.line)}, side: ${SIDE[l.side]}${l.from ? `, startLine: ${Math.trunc(l.from)}, startSide: ${SIDE[l.side]}` : ""} }) { thread { id comments(first: 1) { nodes { id commit { oid } } } } } }`;
const addAnswer = "mutation($review: ID!, $thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewId: $review, pullRequestReviewThreadId: $thread, body: $body }) { comment { id } } }";
/** One review of the developer's by its id, whether it waits or was sent, with its comments. */
const oneReview = "query($review: ID!) { node(id: $review) { ... on PullRequestReview { id comments(last: 100) { totalCount nodes { id body path originalLine replyTo { id } } } } } }";
/** Which thread an answer is in: GitHub says of an answer only the thread's first comment. */
const firstOf = "query($thread: ID!) { node(id: $thread) { ... on PullRequestReviewThread { comments(first: 1) { nodes { id } } } } }";
/** Takes a comment off the pending review. The last one takes the review with it. */
const dropComment = "mutation($id: ID!) { deletePullRequestReviewComment(input: { id: $id }) { pullRequestReview { id } } }";
const dropReview = "mutation($id: ID!) { deletePullRequestReview(input: { pullRequestReviewId: $id }) { pullRequestReview { id } } }";
const submitPending = (event: string) => `mutation($review: ID!, $body: String!) { submitPullRequestReview(input: { pullRequestReviewId: $review, body: $body, event: ${event} }) { pullRequestReview { id url state } } }`;

/** The developer's own pending review in a PR read (GitHub shows a pending review only to its author). */
export function pendingOf(pr: Node | undefined): PendingReview | null {
  const n = (pr?.reviews?.nodes ?? []).find((r: Node) => r && typeof r.id === "string" && r.viewerDidAuthor !== false);
  return n ? { id: n.id, comments: Number(n.comments?.totalCount) || 0, body: String(n.body ?? ""), ...(n.commit !== undefined ? { commit: String(n.commit?.oid ?? "") } : {}),
    ...(n.comments?.nodes ? { there: (n.comments.nodes as Node[]).filter(c => c && typeof c.id === "string").map(c => ({ id: c.id, words: wordsHash(String(c.body ?? "")) })) } : {}) } : null;
}

function waitingOf(pr: Node, id: string | undefined): WaitingComment[] {
  const n = id ? (pr.reviews?.nodes ?? []).find((r: Node) => r?.id === id) : null;
  return ((n?.comments?.nodes ?? []) as Node[]).filter(c => c && typeof c.id === "string").map(c => ({ id: c.id, body: String(c.body ?? ""), path: String(c.path ?? ""), line: typeof c.originalLine === "number" ? c.originalLine : null, replyTo: c.replyTo ? String(c.replyTo.id ?? "") : null }));
}

/** The submitted reviews in the order they were submitted: one started long ago may have gone last. */
function submittedOf(pr: Node): NonNullable<PrForReview["reviews"]> {
  const all = ((pr.submitted?.nodes ?? []) as Node[]).filter(r => r && typeof r.id === "string").map((r: Node): SubmittedReview => ({
    id: r.id, state: String(r.state), at: String(r.submittedAt ?? ""), mine: r.viewerDidAuthor === true, url: typeof r.url === "string" ? r.url : null,
    ...(typeof r.body === "string" ? { body: r.body } : {}), ...(typeof r.commit?.oid === "string" ? { commit: r.commit.oid } : {}) }));
  return { all: all.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0), more: pr.submitted?.pageInfo?.hasPreviousPage === true };
}
/** The words of a review as a short hash; GitHub may trim them or change their line ends. */
const wordsHash = (body: string) => createHash("sha256").update(body.replace(/\r\n?/g, "\n").trim()).digest("hex").slice(0, 32);
const SENT_ALREADY = "These very words were sent already. Press again to send them once more.";
const SENT_PART = "Part of this was sent already. Take it out, or press again to send all of it.";
const ARRIVED = "Your review is on GitHub: it arrived on the first try. What you wrote since is still here.";
/** A review went with some of its comments: how many, and which are still here. */
const partly = (went: number, rest: ReviewDraft["comments"]) => `Your review is on GitHub with ${went === 1 ? "1 comment" : `${went} comments`} from here. ${rest.length === 1 ? "1 comment isn't there and still waits" : `${rest.length} comments aren't there and still wait`} here: ${rest.slice(0, 3).map(commentWhere).join(", ")}${rest.length > 3 ? ` and ${rest.length - 3} more` : ""}. Submit again to send ${rest.length === 1 ? "it" : "them"}.`;
const TOO_MANY_SENT = "Your review on GitHub has too many comments to read them all, so it isn't clear which of yours went with it. All of them are still here. Look there before you send them again.";
const TOO_MANY = "Your unsent review on GitHub has too many comments to read them all, so it isn't clear which of yours are there. Send or discard that one on GitHub first.";
/** An edit made from words that aren't there any more: both stay, and the developer picks. */
const OTHERS = "That comment was changed meanwhile, so yours wasn't saved over it.", NOT_DELETED = "That comment was changed meanwhile, so it wasn't deleted.", NOT_SENT = "That comment was changed meanwhile, so it wasn't sent.";
/** This computer never had it, or it is long gone: nobody here can say what became of it. */
const NOT_HERE = "That comment isn't in the review on this computer.";
const ONLY_GITHUB = "Only a comment on GitHub can go by itself; submit this one.", goesAlone = (a: ReviewAct) => a.op === "send" || !!a.now;
/** One more would go in twice: the first may still get there. */
const LANDING = "GitHub may still be taking what you sent last. Nothing is lost; try again in a few seconds.";
const CANT_TELL = "There is a newer review of yours on this PR, so it isn't clear whether this one arrived. Look there before you send it again.";
/**
 * Whether the held review `h` is among the reviews there: one of the developer's, newer than what was there right before
 * it was sent, with its verdict and its words, in its pending review or on its commit. Anything else of theirs that is
 * newer (a reply on a thread, a review on github.com) proves nothing either way.
 */
export function foundAmong(h: HeldReview, reviews: PrForReview["reviews"]): Arrived {
  const { all, more } = reviews ?? { all: [], more: true };
  const newer = all.filter(r => r.mine && r.id !== h.before && r.at >= (h.since ?? ""));
  // GitHub may dismiss an approval by itself once commits follow it.
  const word = { approved: "APPROVED", changes: "CHANGES_REQUESTED", commented: "COMMENTED" }[REVIEW_STATE[h.event]];
  const hit = newer.find(r => (r.state === word || r.state === "DISMISSED") && r.body !== undefined && wordsHash(r.body) === h.words
    && (h.review === undefined ? r.commit === h.head : r.id === h.review));
  if (hit) return { sent: true, url: hit.url };
  // More reviews since than one read holds: it may be among those not read.
  const unread = more && (all[0]?.at ?? "") > (h.since ?? "");
  return newer.length || unread ? { sent: false, why: CANT_TELL } : { sent: false };
}
const ADDED = "A comment was added to this review since you looked. Read it, then send.";
/** What boxes may change in the texts of a dry run. */
const boxNote = (boxes: number) => boxes ? { pictures: `${boxes === 1 ? "1 box may go as a copy of its image" : `${boxes} boxes may go as copies of their images`} with the box drawn in red, uploaded to the PR's repository when it is sent. Such a comment has that picture for the image, and no "In the image above" before the words. Only a PNG that may be copied; any other goes as shown here.` } : {};
/** The request ended and GitHub said nothing, so it may still be at work on it. */
class Unanswered extends Error {}
/** What GitHub was asked to add or must take back in another review than the one that went: a comment on its own way may be in it. */
const stillOpen = (d: ReviewDraft | undefined, went: string | null | undefined): Pick<ReviewDraft, "adding" | "stale"> | undefined => {
  const adding = d?.adding && d.adding.review !== went ? d.adding : undefined, stale = d?.stale?.filter(x => x.review !== went);
  return adding || stale?.length ? { ...(adding ? { adding } : {}), ...(stale?.length ? { stale } : {}) } : undefined;
};
const without = (all: ReviewDrafts, key: string): ReviewDrafts => { const next = { ...all }; delete next[key]; return next; };

export class PrReviews {
  private value: ReviewDrafts | null = null;
  private loading: Promise<void> | null = null;
  /** The last GitLab read per key, for the review box's line about drafts the developer started on GitLab. */
  private labRead = new Map<string, { at: number; mr: Promise<import("./gitlab-review").GitlabMrForReview> }>();
  private store: WriteBehind<ReviewDrafts> | null = null;
  private now: () => number;
  /** Reviews that wait their 8 seconds for Undo (server/held-reviews.ts). */
  readonly held: HeldReviews;
  constructor(private d: PrReviewsDeps) {
    this.now = d.now ?? Date.now;
    this.held = new HeldReviews({ dir: d.dir, now: this.now, ...(d.timers ? { timers: d.timers } : {}), arrived: h => this.arrived(h),
      send: async (h, writing) => {
        const key = prOf(h), kept = (await this.all())[key], draft = { ...kept ?? { summary: h.summary, head: h.head, at: this.now() }, comments: kept?.comments.filter(c => goesWith(h, c.id)) ?? [] };
        if (h.comment) {
          const c = draft.comments[0]; if (!c) throw new Error(GONE);
          await this.submit({ key, op: "submit", event: "comment", summary: "", ...(c.line ? { head: c.line.head } : {}) }, { ...draft, summary: "", head: "" }, { h, writing })
            // Started on GitHub since the PR was last read, which nothing else says: read anew, so Send all can say what waits there.
            .catch(e => { if ((e as Error).message === OPEN_THERE) this.d.sent?.(key); throw e; });
          return { url: null };
        }
        const { sent } = await this.submit({ key: h.key, op: "submit", event: h.event, summary: h.summary, head: h.head }, draft, { h, writing });
        return { url: sent?.url ?? null, comments: sent?.comments ?? 0 };
      } });
  }

  private get path() { return join(this.d.dir, "pr-review-drafts.json"); }
  private async all(): Promise<ReviewDrafts> {
    if (this.value) return this.value;
    await (this.loading ??= (async () => {
      this.store ??= new WriteBehind<ReviewDrafts>({ path: this.path, encode: v => JSON.stringify(v), forget: () => { this.value = null; this.loading = null; } });
      const { records, found } = await this.store.reading(readRecords<ReviewDraft>(this.path, reviewDraftSchema as never));
      // "save" tells it what went without waiting for it, and nothing of a review is shown without knowing whether it waits.
      await this.held.ready();
      this.value = records; if (found) this.store.set(records);
    })().catch(e => { this.loading = null; throw e; }));
    return this.value!;
  }
  private save(next: ReviewDrafts) {
    checkRecords(this.value ?? {}, next, reviewDraftSchema as never);
    const gone = Object.entries(this.value ?? {}).flatMap(([k, d]) => d === next[k] ? [] : d.comments.filter(c => !next[k]?.comments.some(x => x.id === c.id)).map(c => `${k} ${c.id} ${wordsHash(c.body)}`));
    this.value = next; this.store?.set(next); if (gone.length) void this.held.forgo(gone);
    // One that came back and is deleted, or went with a review after all, has nothing more to say.
    for (const g of gone) void this.held.clear(g.slice(0, g.lastIndexOf(" ")));
  }

  /** Unsent comments per PR key (the list's "Submit review - N" and the batch refusal, invariant 385). */
  async counts(): Promise<Record<string, number>> {
    const all = await Promise.all(Object.entries(await this.all()).map(async ([k, d]) => [k, d.comments.length - (await this.held.alone(k)).length] as const));
    return Object.fromEntries(all.filter(([, n]) => n > 0));
  }
  /** One PR's review as the pane draws it, from what is kept (no GitHub read). */
  async view(key: string, description?: string | null): Promise<ReviewView> {
    const kept = this.d.kept?.(key) ?? null;
    const d = settled((await this.all())[key], kept?.pending);
    // Threads a failed Submit already added to the pending review are this review's comments, not ones started there.
    const pending = kept?.pending;
    const view = reviewView(key, d, description ?? kept?.body ?? null, pending ? this.theirs({ pending }, d) : await this.labDrafts(key, d));
    const held = await this.held.view(key), ones = await this.held.ones(key);
    const comments = onBase(view.comments, kept?.base).map(c => { const h = ones.get(c.id); return !h || h.state === "sent" ? c : { ...c, alone: { state: h.state, left: heldView(h, this.now()).left, ...(h.why ? { why: h.why } : {}) } }; });
    return { ...view, comments, undoById: true, ...(isGithubRepo(parsePrKey(key)?.repo ?? "") ? { onCode: true, single: true } : {}), ...(!kept && isGithubRepo(parsePrKey(key)?.repo ?? "") ? { unread: true } : {}), ...(held ? { held } : {}) };
  }
  /** The review, and what became of one comment that isn't in it any more. It changes nothing (`asking-changes-nothing`). */
  async ask(key: string, of?: { id: string; body: string }): Promise<ReviewView> {
    if (!of) return this.view(key);
    await this.turns.get(key)?.catch(() => undefined);
    const v = await this.view(key), was = v.comments.some(c => c.id === of.id) ? null : await this.held.goneWords(key, of.id);
    // A Summary is asked about by the commit it went on.
    for (const e of REVIEW_EVENTS) if (await this.held.isGone(this.wentWith(key, of.id, e, of.body))) return { ...v, became: "same" };
    return was === null ? v : { ...v, became: was === wordsHash(of.body) ? "same" : "other" };
  }
  /**
   * On a GitLab host before 19.7, publishing sends every draft the developer has on the merge request, so the review box
   * says how many they started on GitLab (invariant 410). Read only while something is written, kept a minute.
   */
  private async labDrafts(key: string, d: ReviewDraft | undefined): Promise<number> {
    if (!this.d.gitlab || forgeOf(parsePrKey(key)?.repo ?? "") !== "gitlab" || !d || !(d.comments.length || d.summary.trim())) return 0;
    const mr = await this.gitlabRead(key, false).catch(() => null);
    return mr && !mr.only ? mr.drafts : 0;
  }
  private gitlabRead(key: string, fresh: boolean) {
    const hit = this.labRead.get(key);
    if (!fresh && hit && cacheAge(this.now(), hit.at) < GITLAB_DRAFTS_KEEP_MS) return hit.mr;
    const mr = this.d.gitlab!().then(g => g.read(key));
    this.labRead.set(key, { at: this.now(), mr }); void mr.catch(() => this.labRead.delete(key));
    return mr;
  }
  /** Drafts of PRs no longer open (the list read them merged or closed) go: nothing left to send them to. */
  async prune(closed: readonly string[]) {
    // One that waits or is going right now keeps its words until GitHub answers.
    const busy = new Set(await this.held.pending());
    const gone: string[] = [];
    for (const k of closed) if (!busy.has(k) && !(await this.held.alone(k)).length) { gone.push(k); await this.held.clear(k); }
    const all = await this.all();
    if (!gone.some(k => all[k])) return;
    const next = { ...all }; for (const k of gone) delete next[k];
    this.save(next);
  }

  private agentBlocked(key: string, actor: Actor): string | null {
    if (actor.kind !== "agent") return null;
    const repo = parsePrKey(key)?.repo ?? "";
    const mode = this.d.reviewComments?.(repo) ?? "reply";
    return mode === "reply" ? null
      : `Review comments for ${repo} are left to people (Settings → Pull requests → How they ship → Review comments: ${mode === "fix" ? "Fix only" : "Off"}), so an agent doesn't write or send a review there.`;
  }
  private async read(key: string, words = false): Promise<PrForReview> {
    const ref = parsePrKey(key);
    if (ref && forgeOf(ref.repo) === "gitlab") {
      if (!this.d.gitlab) throw new Error("Reviews on GitLab merge requests aren't available on this host.");
      const mr = await this.gitlabRead(key, true);
      // A host before 19.7 publishes every draft the developer has there: they go along, as GitHub's pending review does.
      return { id: key, open: mr.open, head: mr.head, mine: mr.mine, body: mr.body, pending: mr.only || !mr.drafts ? null : { id: "", comments: mr.drafts, body: "" }, files: [] };
    }
    if (!ref || !isGithubRepo(ref.repo)) throw new Error("Not a pull request key.");
    const [owner, name] = ref.repo.split("/");
    const reply = await withGithub({ path: "pr-details" }, () => this.d.graphql(ref.repo, reviewQuery(ref.number, words), { owner: owner!, name: name! }));
    const pr = reply?.data?.repository?.pullRequest, pending = pendingOf(pr);
    if (!pr || typeof pr.id !== "string") throw new Error(reply?.errors?.[0]?.message ?? `GitHub didn't return ${prRef(key)}.`);
    return { id: pr.id, open: pr.state === "OPEN", head: String(pr.headRefOid ?? ""), base: baseOf(pr), mine: typeof pr.viewerDidAuthor === "boolean" ? pr.viewerDidAuthor : undefined, body: String(pr.body ?? ""), pending, waiting: waitingOf(pr, pending?.id), reviews: submittedOf(pr),
      files: (pr.files?.nodes ?? []).filter((f: Node) => f && typeof f.path === "string").map((f: Node) => ({ path: f.path, change: String(f.changeType ?? "").toLowerCase() === "deleted" ? "removed" : "changed" })) };
  }

  /** What a change would do (pr_review's dry run): where a comment lands, the exact body Submit sends, any refusal. */
  async plan(a: ReviewAct, actor: Actor): Promise<ReviewPlan> {
    const blocked = this.agentBlocked(a.key, actor);
    const kept = (await this.all())[a.key], d = a.op === "submit" || a.op === "hold" ? await this.rest(a.key, kept) : kept;
    // The words of the review that these would replace; confirming names them as the ones that were seen.
    const base = { key: a.key, op: a.op, comments: d?.comments.length ?? 0, ...(a.summary !== undefined && (a.op === "summary" || a.op === "submit" || a.op === "hold") ? { was: d?.summary ?? "" } : {}) };
    const local = this.localRefusal(a, d) ?? await this.heldRefusal(a);
    const one = a.op === "send" ? d?.comments.find(c => c.id === a.id) : undefined;
    if (one) {
      try {
        const pr = await this.read(a.key), t = outThreads([one], pr.body, pr.files)[0]?.t, head = one.line?.head ?? pr.head;
        return { ...base, event: "comment", head, onGithub: 0, was: one.body, body: reviewBody("", inBody([one], pr), pr.body), ...(t ? { threads: [{ ...t }] } : {}), ...boxNote(this.d.pictures && one.image?.box ? 1 : 0),
          refused: blocked ?? local ?? (this.openThere(pr, { ...d, comments: [one] }) ? OPEN_THERE : null) ?? reviewRefusal({ key: a.key, event: "comment", mine: pr.mine, open: pr.open, pinned: head, head: pr.head, comments: 1, onGithub: 0, summary: "", exact: !!one.line }) ?? oldCode(onBase([one], pr.base), head) };
      } catch (e) { return { ...base, onGithub: 0, refused: blocked ?? (e as Error).message }; }
    }
    if (a.op === "submit" || a.op === "hold" || a.op === "add") {
      let pr: PrForReview;
      let now = d, went = false;
      try { pr = await this.read(a.key); if (d && a.op !== "add") { now = await this.settle(a.key, pr, d); went = (await this.went(a.key, pr, now.comments)).length > 0; } } catch (e) { return { ...base, onGithub: 0, refused: blocked ?? (e as Error).message }; }
      if (a.op === "add" && a.image) {
        const img = descriptionImages(pr.body)[a.image - 1];
        return { ...base, onGithub: pr.pending?.comments ?? 0, where: img ? `on image ${img.index} ("${short(img.alt)}"), ${a.box ? areaWords(a.box) : "the whole image"}` : `nowhere: the description has ${imagesWord(pr.body)}`,
          refused: blocked ?? local ?? (img ? null : noImage(a.image, pr.body)) };
      }
      const gone = a.op === "add" && a.head && a.head !== pr.head ? NEW_COMMITS_READ : null;
      if (a.op === "add" && (a.line || a.reply)) return { ...base, onGithub: pr.pending?.comments ?? 0, where: a.line ? `on ${a.line.path} ${linesOf(a.line)}${a.line.side === "old" ? ", before the change" : ""}` : "in that thread", refused: blocked ?? local ?? (a.line ? gone : null) };
      if (a.op === "add") {
        const where = a.quote ? locateQuote(descriptionText(pr.body), a.quote) : -1;
        return { ...base, onGithub: pr.pending?.comments ?? 0, where: where >= 0 ? `under "${short(a.quote!.exact)}"` : "nowhere: that text isn't in the description",
          refused: blocked ?? local ?? (where < 0 ? "That text isn't in the description. Quote it as the description has it (pr_detail's body)." : null) };
      }
      const event = a.event ?? "comment";
      const summary = a.summary ?? d?.summary ?? "";
      const pinned = a.head ?? d?.head ?? pr.head;
      const lab = forgeOf(parsePrKey(a.key)?.repo ?? "") === "gitlab";
      const comments = this.found(pr, now?.comments ?? []);
      const theirs = this.theirs(pr, { ...now, comments });
      const threads = lab ? [] : outThreads(comments, pr.body, pr.files).filter(({ c }) => !pr.pending || c.sent !== pr.pending.id).map(({ t }) => ({ ...t }));
      const boxes = lab || !this.d.pictures ? 0 : comments.filter(c => c.image?.box && !(c.sent && c.sent === pr.pending?.id)).length;
      return { ...base, event, head: pinned, onGithub: theirs,
        body: lab ? gitlabPlanBody(parsePrKey(a.key)!.repo, summary, comments, pr.body, event, theirs) : reviewBody(summary, inBody(comments, pr), pr.body, pr.pending?.body),
        ...(threads.length ? { threads } : {}),
        ...boxNote(boxes),
        refused: blocked ?? local ?? (went ? ARRIVED : null) ?? reviewRefusal({ key: a.key, event, mine: pr.mine, open: pr.open, pinned, head: pr.head, comments: comments.length, onGithub: theirs, summary, exact: a.op === "hold" || onCode(comments), startedOn: this.oursAlone(pr, { ...now, comments }) ? undefined : pr.pending?.commit, half: comments.some(c => c.sent && c.sent === pr.pending?.id) }) ?? oldCode(comments, pinned) };
    }
    const was = a.op === "edit" || a.op === "remove" ? d?.comments.find(c => c.id === a.id)?.body : undefined;
    return { ...base, onGithub: this.d.kept?.(a.key)?.pending?.comments ?? 0, refused: blocked ?? local, ...(was === undefined ? {} : { was }) };
  }
  /**
   * Comments the developer started on the forge, less the threads a failed Submit of this review already added there. By
   * which they are, never by how many: one of ours deleted there and one of theirs added is still one of theirs.
   */
  private theirs({ pending: p }: Pick<PrForReview, "pending">, d: Pick<ReviewDraft, "comments" | "stale"> | undefined): number {
    if (!p?.id) return p?.comments ?? 0;
    const ours = this.oursOn(p, d), all = p.there && p.there.length >= p.comments;
    return Math.max(0, p.comments - ours.length + (all ? ours.filter(o => o.id && !p.there!.some(t => t.id === o.id)).length : 0));
  }
  /** This review's comments on the pending review, those changed or deleted here since included. One of these that was changed there too is the developer's own by now. */
  private oursOn(p: PendingReview, d: Pick<ReviewDraft, "comments" | "stale"> | undefined): { id?: string; words?: string }[] {
    return [...(d?.comments ?? []).filter(c => c.sent === p.id).map(c => ({ id: c.sentId, words: c.sentWords })), ...(d?.stale ?? []).filter(x => x.review === p.id && !changedThere(p, x))];
  }
  /** Every comment on the pending review there is one of this review's with the words that were sent, and all of them were read: nothing the developer wrote on GitHub goes with it. */
  private oursAlone({ pending: p }: PrForReview, d: Pick<ReviewDraft, "comments" | "stale">): boolean {
    const ours = p?.id ? this.oursOn(p, d) : []; return !!p?.there && p.there.length >= p.comments && !p.body.trim() && p.there.every(t => ours.some(o => o.id === t.id && o.words === t.words));
  }
  /** A review of the developer's is open there with more than these comments: GitHub takes no other one beside it. */
  private openThere(pr: PrForReview, d: Pick<ReviewDraft, "comments" | "stale">): boolean { return !!pr.pending && !this.oursAlone(pr, d); }
  /** The review without the comments that are on their way by themselves. */
  private async rest<D extends ReviewDraft | undefined>(key: string, d: D): Promise<D> {
    const alone = d ? await this.held.alone(key) : []; return alone.length ? { ...d!, comments: d!.comments.filter(c => !alone.includes(c.id)) } : d;
  }
  /** The comment whose adding nobody saw the end of, by GitHub's ids, its words and its place there: ours from here on, or it never arrived. */
  private async settle(key: string, pr: PrForReview, d: ReviewDraft): Promise<ReviewDraft> {
    // One a read didn't bring is not seen, which says neither that it is gone nor that its words are still ours.
    const p = pr.pending, short = !!p?.there && p.there.length < p.comments, unsure = () => { throw new Error(TOO_MANY); };
    if (short && d.stale?.some(x => x.review === p.id && !p.there!.some(t => t.id === x.id))) unsure();
    const a = d.adding; if (!a) return d;
    // Not waiting any more: it was sent on github.com, with these words in it or not, or it was deleted.
    const on = p?.id === a.review ? { p, waiting: pr.waiting ?? [] } : await this.reviewAt(key, a.review);
    let first: string | null = null;
    if (a.reply && on) {
      const out = await withGithub({ path: "pr-actions" }, () => this.d.graphql(parsePrKey(key)!.repo, firstOf, { thread: a.reply! }));
      if (!out?.data) throw new Error(out?.errors?.[0]?.message ?? "GitHub didn't say what became of your reply. Nothing is lost; try again.");
      first = String(out.data.node?.comments?.nodes?.[0]?.id ?? "");
    }
    const out = settled(d, on?.p, id => !!on?.waiting.some(w => w.id === id && w.replyTo === first && (first !== null || w.path === a.path && (a.line === undefined || w.line === a.line))));
    if (on && (on.p.there?.length ?? 0) < on.p.comments && out.comments === d.comments && out.stale === d.stale) { if (on.p !== p) throw new Error(TOO_MANY_SENT); unsure(); }
    // Not there yet says nothing as long as GitHub may still be working on it.
    if (on && out.comments === d.comments && out.stale === d.stale && cacheAge(this.now(), a.at ?? 0) < LANDING_MS) throw new Error(LANDING);
    return out;
  }
  /** A review of the developer's by its id; null: there is none (any more). */
  private async reviewAt(key: string, review: string): Promise<{ p: PendingReview; waiting: WaitingComment[] } | null> {
    const out = await withGithub({ path: "pr-actions" }, () => this.d.graphql(parsePrKey(key)!.repo, oneReview, { review }));
    const n = out?.data?.node; if (!n && (!out?.data || out.errors?.length) && out?.errors?.[0]?.type !== "NOT_FOUND") throw new Error(out?.errors?.[0]?.message ?? "GitHub didn't say what became of what was sent before. Nothing is lost; try again.");
    const pr = { reviews: { nodes: [n] } }, p = typeof n?.id === "string" ? pendingOf(pr) : null; return p && { p, waiting: waitingOf(pr, p.id) };
  }
  /** The comments whose review went out: by a try whose answer never came before a restart, or by the developer on GitHub. */
  private async went(key: string, pr: PrForReview, comments: ReviewDraft["comments"]): Promise<ReviewDraft["comments"]> {
    const sent = new Set<string>();
    for (const id of new Set(comments.map(c => c.sent))) if (id && id !== pr.pending?.id && (pr.reviews?.all.some(r => r.id === id) || await this.reviewAt(key, id))) sent.add(id);
    return comments.filter(c => c.sent && sent.has(c.sent));
  }
  private found(pr: PrForReview, comments: ReviewDraft["comments"]): ReviewDraft["comments"] {
    if (!pr.pending?.id || !pr.waiting?.length) return comments;
    return foundWaiting(comments, pr.pending.id, pr.waiting, pr.body, pr.files).map((c, i) => c === comments[i] ? c : { ...c, sentWords: pr.pending!.there?.find(t => t.id === c.sentId)?.words });
  }
  /** Refusals that need no read: a missing id, empty words, the cap. */
  private localRefusal(a: ReviewAct, d: ReviewDraft | undefined): string | null {
    // An edit may only say where its lines are now: the words are then whatever they are here, not what a page last saw.
    if ((a.op === "add" || a.op === "edit" && !(a.line && a.body === undefined)) && !a.body?.trim()) return "Write the comment first.";
    if (a.op === "add" && [a.quote, a.image, a.line, a.reply].filter(Boolean).length > 1) return a.quote && a.image && !a.line && !a.reply ? "A comment is on quoted text or on an image, not both." : "A comment is on one thing: quoted text, an image, lines of code, or a thread it answers.";
    if (a.line || a.op === "add" && a.reply) {
      if (!isGithubRepo(parsePrKey(a.key)?.repo ?? "")) return "Comments on lines of code go with a review only on GitHub.";
      if (a.line && !a.head) return "Name the commit you read (head).";
      if (a.line?.from && a.line.from > a.line.line) return "The first line comes after the last one.";
    }
    if (a.op === "edit" && a.line && d?.comments.some(c => c.id === a.id && !c.line)) return "That comment isn't on a line of code.";
    if (a.op === "add" && !a.quote?.exact.trim() && !a.image && !a.line && !a.reply) return "Quote the text the comment is about, or name the image (1-based).";
    if (a.box && !fitBox(a.box)) return "That box is too small; draw it around the part you mean.";
    if (a.box && a.op === "add" && !a.image) return "A box goes with an image.";
    if (a.op === "add" && (d?.comments.length ?? 0) >= REVIEW_COMMENTS_MAX) return `A review here holds at most ${REVIEW_COMMENTS_MAX} comments; submit it first.`;
    if (goesAlone(a) && !isGithubRepo(parsePrKey(a.key)?.repo ?? "")) return ONLY_GITHUB;
    if ((a.op === "edit" || a.op === "remove" || a.op === "send") && !d?.comments.some(c => c.id === a.id)) return "That comment isn't in this review any more.";
    if (a.op === "submit" && a.shown?.some(id => !d?.comments.some(c => c.id === id))) return "The review changed since you looked, so nothing was sent. Check its comments, then submit again.";
    if (a.op === "submit" && a.shown && d?.comments.some(c => !a.shown!.includes(c.id))) return ADDED;
    if (a.op === "discard" && !d) return "Nothing to discard.";
    if (a.op === "hold" && !isGithubRepo(parsePrKey(a.key)?.repo ?? "")) return "Only a review on GitHub can wait for Undo; submit this one.";
    if (a.op === "hold" && !a.head) return "Name the commit you looked at (head).";
    return null;
  }
  /** While a review waits or is going, it is the one that goes: nothing changes under it. A new verdict replaces one that waits. */
  private async heldRefusal(a: ReviewAct): Promise<string | null> {
    const h = await this.held.get(a.key), one = a.id && a.op !== "add" ? await this.held.get(heldKey(a.key, a.id)) : null;
    if (a.op === "undo" && a.id) return one?.state === "held" ? null : one?.state === "sending" ? COMMENT_ON_ITS_WAY : "That comment isn't waiting to be sent.";
    if (one?.state === "sending") return COMMENT_ON_ITS_WAY;
    if (one?.state === "held") return COMMENT_ABOUT_TO_GO;
    if (a.op === "undo") return a.hold ? null : h?.state === "held" ? null : h?.state === "sending" ? ON_ITS_WAY : "No review is waiting to be sent on this PR.";
    if (h?.state === "sending") return ON_ITS_WAY;
    if (a.op === "hold" && await this.approvedAlready(a, h)) return APPROVED_ALREADY;
    return h?.state === "held" && a.op !== "hold" && a.op !== "submit" ? ABOUT_TO_GO : null;
  }

  /** The same approval of the same commit with nothing to say: it went from here, and as far as the list knows it still stands. */
  private async approvedAlready(a: ReviewAct, h: HeldReview | null): Promise<boolean> {
    if (h?.state !== "sent" || a.event !== "approve" || h.event !== "approve" || a.head !== h.head) return false;
    const d = await this.rest(a.key, (await this.all())[a.key]);
    return !(a.summary ?? d?.summary ?? "").trim() && !d?.comments.length && !this.d.kept?.(a.key)?.pending?.comments && this.d.approved?.(a.key) !== false;
  }

  /** Each PR's changes, one after another: two at the same moment would each write over the other's. */
  private turns = new Map<string, Promise<unknown>>();
  /** PRs whose review Submit is sending now, and those whose Submit ended without GitHub's answer. */
  private direct = new Set<string>();
  private tries = new Map<string, { h: HeldReview; had: Set<string>; at: number; /** The words that were saved here then. */ was: string }>();

  /** A review's words as they are remembered once they went on a commit with a verdict, and who was asked about them last. */
  private wentWith = (key: string, head: string, event: ReviewEvent, summary: string) => `${key} ${head} ${event} ${wordsHash(summary.trim())}`;
  private asked = new Map<string, string>();
  /** The last words sent on each PR with each verdict: more may have been typed after them while they went, or a box still has a part of them. */
  private lastSent = new Map<string, { head: string; text: string }>();
  /** The verdicts pressed on each PR since its last review went. More than one: one was replaced or undone, or arrived as another, and the box that still has its words offers all of them. */
  private pressed = new Map<string, ReviewEvent[]>();
  private press(key: string, event: ReviewEvent) { this.pressed.set(key, [event, ...(this.pressed.get(key) ?? []).filter(e => e !== event)]); }
  private async sentWords(key: string, head: string, summary: string, event: ReviewEvent) {
    this.press(key, event); const events = this.pressed.get(key)!.length > 1 ? REVIEW_EVENTS : [event], text = summary.trim(); this.pressed.delete(key); if (!text) return;
    const ids = events.map(e => { this.lastSent.set(`${key} ${e}`, { head, text }); return this.wentWith(key, head, e, text); });
    for (const old of [...this.lastSent.keys()].slice(0, -SETTLED_KEEP)) this.lastSent.delete(old);
    for (const id of ids) this.asked.delete(id);
    await this.held.forgo(ids);
  }
  /**
   * A box may still have words that went: its page was closed before the answer came, or they were typed on in another window. The same ones on the
   * same commit with the same verdict, and a part of them or more with any verdict, go again only when they are pressed again.
   */
  private async wentAlready(key: string, head: string, event: ReviewEvent, summary: string, by: string) {
    /** Whole words, wherever the spaces and line ends are. */
    const flat = (x: string) => ` ${x.trim().replace(/\s+/g, " ")} `, id = this.wentWith(key, head, event, summary), text = summary.trim(), now = flat(summary);
    const sent = REVIEW_EVENTS.flatMap(e => { const last = this.lastSent.get(`${key} ${e}`); return last?.head === head && (e === event || flat(last.text) !== now) ? [flat(last.text)] : []; });
    const went = sent.some(x => x.includes(now)) || await this.held.isGone(id);
    if (!text || this.asked.get(id) === by || !went && !sent.some(x => now.includes(x))) {
      // One that waits is replaced now; it is on disk, so this holds over a restart too.
      const h = await this.held.get(key); if (h?.state === "held") this.press(key, h.event);
      this.press(key, event); return;
    }
    this.asked.set(id, by); throw new Error(went ? SENT_ALREADY : SENT_PART);
  }

  /** Runs one change: the pane's buttons at once, pr_review once confirmed. */
  async act(a: ReviewAct, actor: Actor): Promise<ReviewResult> {
    const blocked = this.agentBlocked(a.key, actor);
    if (blocked) throw new Error(blocked);
    // Undo has seconds, and changes nothing of the words.
    if (a.op === "undo") return this.change(a, actor);
    // What is written while the review is going would go away with it: it stays with who wrote it.
    if (this.direct.has(a.key)) throw new Error(ON_ITS_WAY);
    if (a.op === "submit") this.direct.add(a.key);
    const before = this.turns.get(a.key), mine = (async () => { await before?.catch(() => undefined); return this.change(a, actor); })();
    this.turns.set(a.key, mine);
    try { return await mine; }
    finally { if (a.op === "submit") this.direct.delete(a.key); if (this.turns.get(a.key) === mine) this.turns.delete(a.key); }
  }

  /**
   * A Submit whose answer never came may have arrived: looked for before anything goes again. There: its words are done
   * with, and only what was written since is kept, also in a window this one hasn't seen it from. Null: it isn't there, or there was none.
   */
  private async earlier(a: ReviewAct): Promise<ReviewResult | null> {
    const t = this.tries.get(a.key); if (!t) return null;
    await withGithub({ path: "pr-actions" }, () => this.d.settle?.(parsePrKey(a.key)!.repo));
    const pr = await this.read(a.key, true), there = foundAmong(t.h, pr.reviews), mine = ((await this.all())[a.key]?.comments ?? []).filter(c => t.had.has(c.id + c.body));
    // Every comment on a line is marked before Submit sends its review. One that isn't: that review broke off, and whoever finished it on GitHub sent only what was there. Submit looks up which those are (`a-review-that-broke-off-keeps-the-rest`).
    if (t.h.review && (there.sent || there.why) && outThreads(mine, pr.body, pr.files).some(({ c }) => c.sent !== t.h.review)) { this.tries.delete(a.key); return null; }
    if (!there.sent && !there.why && cacheAge(this.now(), t.at) < LANDING_MS) throw new Error(LANDING);
    this.tries.delete(a.key);
    if (!there.sent) { if (there.why) throw new Error(there.why); return null; }
    // Those on their own way go by themselves: nothing the developer still has to send.
    const alone = await this.held.alone(a.key), all = await this.all(), d = all[a.key], said = a.summary ?? d?.summary ?? "";
    const comments = (d?.comments ?? []).filter(c => !t.had.has(c.id + c.body)), own = said.trim() === t.h.summary.trim() ? "" : said, saved = d?.summary.trim() ?? "";
    const theirs = !own.includes(saved) && ![t.h.summary, t.was, ...a.seen ?? [said]].some(x => x.trim() === saved), summary = theirs ? [saved, own].filter(Boolean).join("\n\n") : own;
    const more = comments.some(c => !alone.includes(c.id)) || !!own.trim();
    const open = stillOpen(d, t.h.review);
    this.save(comments.length || more || theirs || open ? { ...all, [a.key]: { summary, head: d?.head ?? "", comments, at: this.now(), ...open } } : without(all, a.key));
    this.d.sent?.(a.key, t.h.event); this.press(a.key, a.event ?? "comment"); await this.sentWords(a.key, t.h.head, t.h.summary, t.h.event);
    if (more || (a.event ?? "comment") !== t.h.event) throw new Error(ARRIVED);
    // The very same verdict from the session: it is this one, so the page is told what it is told of its own.
    if (a.op === "hold") await this.held.found({ ...t.h, ...(a.hold ? { id: a.hold } : {}), url: there.url, comments: t.had.size });
    return { review: await this.view(a.key), sent: { event: t.h.event, comments: t.had.size, url: there.url } };
  }

  /** `names`: told which comment an add or an edit stands for, when there is one: its words may be another's too. */
  private async change(a: ReviewAct, actor: Actor, names?: (id: string) => void): Promise<ReviewResult> {
    // Its Undo came first: nothing of it is kept, words typed since least of all.
    if (a.op === "hold" && a.hold && this.held.isTaken(a.hold)) return { review: await this.view(a.key) };
    if (a.op === "submit" || a.op === "hold") { const there = await this.earlier(a); if (there) return there; }
    // Said before its words are kept: an error after that would read as if they weren't.
    if (a.now && !isGithubRepo(parsePrKey(a.key)?.repo ?? "")) throw new Error(ONLY_GITHUB);
    // A review nobody saw the end of may have this comment in it.
    if (a.op === "send" || a.now) await this.earlier(a);
    if (a.now) {
      const { now: _, ...act } = a; let id = a.id; const { review } = await this.change(act, actor, x => { id = x; }), c = review.comments.find(c => c.id === id);
      return c && !c.alone ? this.change({ key: a.key, op: "send", id: c.id, head: a.head }, actor) : { review };
    }
    const all = await this.all();
    const d = all[a.key];
    // An agent names no base: it is the one the PR was read with.
    if (a.line?.side === "old" && !a.line.base) a = { ...a, line: { ...a.line, base: this.d.kept?.(a.key)?.base } };
    const added = a.op === "add" && a.line ? { added: wordsHash(JSON.stringify([a.line, a.head])) } : {};
    const words = wordsHash(a.body ?? ""), had = (id: string) => d?.comments.find(c => c.id === id);
    // The page names the comment it adds. The same words under that name are that comment, wherever its lines are by now; other words are one of their own (`a-comment-says-what-it-changes`).
    if (a.op === "add") for (let id = a.id; id; id = wordsHash(id + words).slice(0, 12) + (/@.*/.exec(id)?.[0] ?? "")) {
      const c = had(id), was = c ? wordsHash(c.body) : await this.held.goneWords(a.key, id);
      if (was === words && !c) throw new Error(ALREADY);
      if (was === words) { names?.(id); if (!a.line || c!.added === added.added) return { review: await this.view(a.key) }; const { body: _, ...at } = a; a = { ...at, op: "edit", id }; break; }
      if (was === null) { a = { ...a, id }; break; }
    }
    // Add pressed in two windows at the same moment: each names it for itself, and it is one comment.
    const twin = a.op === "add" && (a.line || a.reply) && d?.comments.find(c => c.by === actorBy(actor) && wordsHash(c.body) === words && (a.line ? c.added === added.added : c.reply === a.reply) && cacheAge(this.now(), c.at) < LANDING_MS);
    if (twin) { names?.(twin.id); return { review: await this.view(a.key) }; }
    if (a.op === "add") { a = { ...a, id: a.id ?? randomUUID().slice(0, 12) }; names?.(a.id!); }
    // An edit is done only on the words it was made from. Its comment is gone: with these very words, which is as good, or it is said.
    if (a.op === "edit" && a.body?.trim()) {
      const c = had(a.id ?? ""), was = c ? wordsHash(c.body) : await this.held.goneWords(a.key, a.id ?? "");
      if (!c && was === words) return { review: await this.view(a.key) };
      if (!c) throw new Error(was === null ? NOT_HERE : GONE);
      if (a.was !== undefined && was !== words && was !== wordsHash(a.was)) throw new Error(OTHERS);
    }
    // A comment on its way by itself isn't in the review Submit sends, and the page doesn't show it there.
    const local = this.localRefusal(a, a.op === "submit" ? await this.rest(a.key, d) : d) ?? await this.heldRefusal(a);
    if (local) throw new Error(local);
    // Words saved from another window or computer since the caller looked: nobody saw them, so they aren't deleted.
    if (a.op === "remove" && a.was !== undefined && wordsHash(had(a.id!)!.body) !== wordsHash(a.was)) throw new Error(NOT_DELETED);
    if (a.op === "send" && a.was !== undefined && wordsHash(had(a.id!)!.body) !== wordsHash(a.was)) throw new Error(NOT_SENT);
    const now = (): ReviewDraft => (this.value ?? all)[a.key] ?? { summary: "", head: a.head ?? "", comments: [], at: this.now() }, draft = now();
    /** What a review takes along, and Discard throws away. */
    const rest = await this.rest(a.key, draft);
    // Words saved from another window or device since the caller looked: only one that has them, or takes them along, goes over them.
    const there = draft.summary.trim();
    if (a.seen && a.summary !== undefined && !a.summary.includes(there) && !a.seen.some(x => x.trim() === there)) {
      if (a.op === "summary" && actor.kind !== "agent") return { review: await this.view(a.key), unseen: true };
      throw new Error("Something was written in this review since you looked. Read it, then send.");
    }
    /** Saves a change to the review as it is at that moment: a comment sent by itself may have left it since `draft` was read. */
    const put = (to: (d: ReviewDraft) => ReviewDraft) => { const n = { ...(this.value ?? all) }, next = to(now()); if (next.comments.length || next.summary.trim()) n[a.key] = next; else if (next.stale?.length || next.adding) n[a.key] = { ...next, summary: "", head: "", comments: [] }; else delete n[a.key]; this.save(n); };
    /** A comment that is on a pending review already: what is there goes before the review is sent. */
    const off = (d: ReviewDraft, cs: ReviewDraft["comments"]) => { const more = cs.flatMap(c => c.sent && c.sentId ? [{ review: c.sent, id: c.sentId, ...(c.sentWords ? { words: c.sentWords } : {}) }] : []); return more.length ? { stale: [...d.stale ?? [], ...more].slice(-500) } : {}; };
    /** The words being added are no longer this comment's. */
    const other = (d: ReviewDraft, is: (id: string) => boolean) => d.adding && is(d.adding.id) ? { adding: { ...d.adding, id: "" } } : {};
    switch (a.op) {
      case "add": {
        if (a.line || a.reply) {
          const comment = { id: a.id!, ...(a.line ? { line: { ...a.line, head: a.head! }, ...added } : { reply: a.reply! }), body: a.body!.trim().slice(0, REPLY_MAX), at: this.now(), by: actorBy(actor),
            ...(actor.kind === "agent" && actor.title ? { byName: actor.title } : {}) };
          put(d => ({ ...d, head: d.head || a.head || "", comments: [...d.comments, comment], at: this.now() }));
          break;
        }
        if (a.image) {
          // The image comes from the description as the pane last read it (an agent's from a fresh read): its alt and
          // the source the body writes, so the review re-embeds a link that doesn't expire.
          const body = actor.kind !== "agent" && this.d.kept?.(a.key)?.body || (await this.read(a.key)).body;
          const img = descriptionImages(body)[a.image - 1];
          if (!img) throw new Error(noImage(a.image, body));
          const box = a.box ? fitBox(a.box)! : undefined;
          const comment = { id: a.id!, image: { index: img.index, alt: img.alt.slice(0, 300), src: img.src, ...(box ? { box } : {}) }, body: a.body!.trim().slice(0, REPLY_MAX), at: this.now(), by: actorBy(actor),
            ...(actor.kind === "agent" && actor.title ? { byName: actor.title } : {}) };
          put(d => ({ ...d, head: d.head || a.head || "", comments: [...d.comments, comment], at: this.now() }));
          break;
        }
        let quote = a.quote!;
        if (actor.kind === "agent") {
          // An agent gives the words; they must be in the description, and get their context from it.
          const pr = await this.read(a.key);
          const text = fold(descriptionText(pr.body));
          const at = locateQuote(text, quote);
          if (at < 0) throw new Error("That text isn't in the description. Quote it as the description has it (pr_detail's body).");
          quote = quoteOf(text, at, at + fold(quote.exact).length);
        }
        const comment = { id: a.id!, quote: { ...quote, exact: quote.exact.slice(0, QUOTE_MAX) }, body: a.body!.trim().slice(0, REPLY_MAX), at: this.now(), by: actorBy(actor),
          ...(actor.kind === "agent" && actor.title ? { byName: actor.title } : {}) };
        put(d => ({ ...d, head: d.head || a.head || "", comments: [...d.comments, comment], at: this.now() }));
        break;
      }
      // An edit may move an image comment's box too (the viewer's numbered boxes).
      case "edit": {
        const was = now().comments.find(c => c.id === a.id); if (!was) throw new Error(GONE);
        const next = { ...was, ...(a.body === undefined ? {} : { body: a.body.trim().slice(0, REPLY_MAX) }), ...(was.image && a.box ? { image: { ...was.image, box: fitBox(a.box)! } } : {}), ...(a.line ? { line: { ...a.line, head: a.head! }, ...added } : {}) };
        const moved = JSON.stringify(next) !== JSON.stringify(was);
        if (moved) { delete next.sent; delete next.sentId; delete next.sentWords; }
        put(d => ({ ...d, comments: d.comments.map(c => c === was ? next : c), ...(moved ? { ...off(d, [was]), ...other(d, id => id === was.id) } : {}) })); await this.held.clear(heldKey(a.key, was.id)); break;
      }
      case "remove": put(d => ({ ...d, comments: d.comments.filter(c => c.id !== a.id), ...off(d, d.comments.filter(c => c.id === a.id)), ...other(d, id => id === a.id) })); break;
      case "summary": put(d => ({ ...d, summary: (a.summary ?? "").slice(0, REPLY_MAX), head: d.head || a.head || "" })); break;
      case "send": {
        const c = draft.comments.find(c => c.id === a.id)!;
        await this.held.hold({ key: heldKey(a.key, c.id), comment: c.id, event: "comment", summary: "", head: c.line?.head || a.head || draft.head || "-", by: actorBy(actor), ...(actor.kind === "agent" && actor.title ? { byName: actor.title } : {}) });
        break;
      }
      case "discard": { const out = (c: { id: string }) => rest.comments.some(x => x.id === c.id); put(d => ({ ...d, summary: "", comments: d.comments.filter(c => !out(c)), ...off(d, d.comments.filter(out)), ...other(d, id => out({ id })) })); } await this.held.clear(a.key); break;
      case "submit": {
        await this.wentAlready(a.key, a.head || draft.head, a.event ?? "comment", a.summary ?? draft.summary, actorBy(actor));
        // One that waits is replaced by this one, and one that came back is over.
        const waiting = (await this.held.get(a.key))?.state;
        // Its 8 seconds ended since this Submit was checked: it takes these words along, so they never go a second time.
        if (waiting === "sending") throw new Error(ON_ITS_WAY);
        if (waiting === "held") await this.held.undo(a.key); else await this.held.clear(a.key);
        // Never at the same moment as a comment by itself or a held review: GitHub has room for one open review.
        return this.held.inLine(async () => {
          const draft = await this.rest(a.key, this.value?.[a.key] ?? rest);
          // While this one waited for its turn, a comment on its way by itself can have come back (Undo, or it wasn't sent), or one the box listed can have gone.
          const since = a.shown ? this.localRefusal(a, draft) : null;
          if (since) throw new Error(since);
          const h: HeldReview = { id: "", key: a.key, state: "sending", event: a.event ?? "comment", head: a.head || draft.head, summary: a.summary ?? draft.summary, at: this.now(), sendAt: 0, by: actorBy(actor) };
          const had = new Set(draft.comments.map(c => c.id + c.body));
          try { return await this.submit(a, draft, undefined, async mark => { Object.assign(h, mark); }); }
          catch (e) { if (h.before !== undefined && !(e instanceof Refused)) this.tries.set(a.key, { h, had, was: draft.summary, at: e instanceof Unanswered ? this.now() : 0 }); throw e; }
        });
      }
      case "hold": {
        const event = a.event ?? "comment"; const summary = (a.summary ?? draft.summary).slice(0, REPLY_MAX);
        // What can be said without asking GitHub is said now; the rest when it is sent.
        const why = reviewRefusal({ key: a.key, event, mine: undefined, open: true, pinned: a.head!, head: a.head!, comments: rest.comments.length, onGithub: this.d.kept?.(a.key)?.pending?.comments ?? 0, summary }) ?? oldCode(onBase(rest.comments, this.d.kept?.(a.key)?.base), a.head!)
          ?? (a.listed && rest.comments.some(c => !a.listed!.includes(c.id)) ? ADDED : null);
        if (why) throw new Error(why);
        await this.wentAlready(a.key, a.head!, event, summary, actorBy(actor));
        // Undone while the above was looked up: whatever was written since stays as it is.
        if (a.hold && this.held.isTaken(a.hold)) break;
        // The words are the PR's unsent review until GitHub has them, so Undo and a failure have nothing to put back.
        put(d => ({ ...d, summary, at: this.now() }));
        await this.held.hold({ key: a.key, event, head: a.head!, summary, ...(rest === draft ? {} : { left: draft.comments.filter(c => !rest.comments.includes(c)).map(c => c.id) }), ...(a.hold ? { id: a.hold } : {}), by: actorBy(actor), ...(actor.kind === "agent" && actor.title ? { byName: actor.title } : {}) });
        break;
      }
      case "undo": { if (a.id) { await this.held.undo(heldKey(a.key, a.id)); break; } const undone = await this.held.undo(a.key, a.hold); return { review: await this.view(a.key), ...(a.hold ? { undone } : {}) }; }
    }
    return { review: await this.view(a.key) };
  }

  /** Whether a held review whose sending was cut off is on GitHub. Its words go only when that very review is there. */
  private async arrived(h: HeldReview): Promise<Arrived> {
    const key = prOf(h), repo = parsePrKey(key)!.repo;
    await withGithub({ path: "pr-actions" }, () => this.d.settle?.(repo));
    const there = foundAmong(h, (await this.read(key, true)).reviews);
    if (there.sent) await this.gone(h);
    return there;
  }
  private async gone(h: HeldReview) {
    const key = prOf(h); await this.over(key, c => goesWith(h, c), h.review, !!h.comment);
    this.d.sent?.(key, h.comment ? undefined : h.event); if (!h.comment) await this.sentWords(key, h.head, h.summary, h.event);
  }
  /** Takes what went out of the review: these comments, and unless it was one `alone` all else but the comments on their own way. */
  private async over(key: string, went: (id: string) => boolean, review: string | null | undefined, alone = false) {
    const all = await this.all(), d = all[key]; if (!d) return;
    const comments = d.comments.filter(c => !went(c.id)), open = stillOpen(d, review), kept = { summary: alone ? d.summary : "", head: d.head, comments, at: alone ? d.at : this.now(), ...open };
    this.save(comments.length || kept.summary.trim() || open ? { ...all, [key]: kept } : without(all, key));
  }
  /** `held`: a held review's. Its `writing` runs right before the first write, which waits for it. */
  private async submit(a: ReviewAct, draft: ReviewDraft, held?: { h: HeldReview; writing: (mark: Mark) => Promise<void> }, writing = held?.writing): Promise<ReviewResult> {
    const at = parsePrKey(a.key)!.repo, one = !!held?.h.comment, ids = new Set(draft.comments.map(c => c.id));
    /** With the comments this review leaves alone. */
    const all = (comments: ReviewDraft["comments"]) => [...comments, ...(this.value?.[a.key]?.comments ?? []).filter(c => !ids.has(c.id))];
    /** An earlier try nobody saw the end of: this read, the last one before the write, says whether it is there. */
    const again = held?.h.before !== undefined ? held.h : null;
    const first = async () => {
      if (forgeOf(at) !== "gitlab") await withGithub({ path: "pr-actions" }, () => this.d.settle?.(at));
      return this.read(a.key, !!again);
    };
    let pr = again ? await first().catch(e => { throw new NotAsked((e as Error).message); }) : await first();
    if (again) {
      const there = foundAmong(again, pr.reviews);
      if (there.sent) { await this.gone(again); return { review: await this.view(a.key), sent: { event: again.event, comments: draft.comments.length, url: there.url } }; }
      if (there.why) throw new Error(there.why);
    }
    const event: ReviewEvent = a.event ?? "comment";
    const summary = a.summary ?? draft.summary;
    const repo = parsePrKey(a.key)!.repo;
    const ask = (query: string, variables: Record<string, string>) => withGithub({ path: "pr-actions" }, () => this.d.graphql(repo, query, variables)).catch(e => { throw new Unanswered((e as Error).message, { cause: e }); });
    // What GitHub was asked to add without us seeing its answer: looked for before anything is added, taken back or counted.
    if (draft.adding || draft.stale) { draft = await this.settle(a.key, pr, draft); const found = draft.stale ?? []; this.patch(a.key, d => ({ comments: all(draft.comments), stale: [...d.stale ?? [], ...found.filter(x => !d.stale?.some(y => y.id === x.id))], adding: undefined })); }
    const gone = await this.went(a.key, pr, draft.comments);
    if (gone.length) {
      this.patch(a.key, { comments: all(draft.comments.filter(c => !gone.includes(c))) }); this.d.sent?.(a.key, one ? undefined : event);
      if (one) return { review: await this.view(a.key) };
      const rest = draft.comments.filter(c => !gone.includes(c)); throw new Refused(rest.length ? partly(gone.length, rest) : ARRIVED);
    }
    if (one && this.openThere(pr, draft)) throw new Error(OPEN_THERE);
    // Started by another send nobody saw the end of: still open, so that one didn't go. Its request may take a moment to land.
    if (pr.pending) {
      const t = this.tries.get(a.key), mine = t?.h.review === pr.pending.id;
      if (mine && cacheAge(this.now(), t!.at) < LANDING_MS || !await this.held.takeOver(pr.pending.id, held?.h.key ?? a.key)) throw held ? new NotAsked(LANDING) : new Error(LANDING);
      if (mine) this.tries.delete(a.key);
    }
    // Words changed or deleted since a try that failed halfway: the old ones go first. The last to go takes the pending review with it, so the PR is read again.
    const stale = (draft.stale ?? []).filter(x => x.review === pr.pending?.id);
    if (stale.length) {
      for (const x of stale) {
        // Changed on GitHub as well: those words are nowhere else, so they stay there and go along.
        if (changedThere(pr.pending!, x)) continue;
        const out = await ask(dropComment, { id: x.id });
        if (!out?.data?.deletePullRequestReviewComment && out?.errors?.[0]?.type !== "NOT_FOUND") throw new Error(`GitHub didn't take back a comment you changed: ${out?.errors?.[0]?.message ?? "no answer"}. Nothing is lost; Submit again to finish.`);
      }
      this.patch(a.key, d => ({ stale: d.stale?.filter(x => !stale.some(y => y.id === x.id)) }));
      // Gone from there: counted on, they would make as many of the developer's own comments look like ours.
      draft = { ...draft, stale: undefined };
      pr = await this.read(a.key, !!again);
    }
    // A try that failed halfway before a push left our own review on the older commit, and GitHub sends no other commit in it.
    if (pr.open && pr.pending?.commit && pr.pending.commit !== pr.head && this.oursAlone(pr, { ...draft, comments: this.found(pr, draft.comments) })) {
      const out = await ask(dropReview, { id: pr.pending.id });
      if (!out?.data?.deletePullRequestReview && out?.errors?.[0]?.type !== "NOT_FOUND") throw new Error(`GitHub didn't take back what was sent before: ${out?.errors?.[0]?.message ?? "no answer"}. Nothing is lost; Submit again to finish.`);
      pr = await this.read(a.key, !!again);
    }
    // Marks of an older version get their ids before anything is added.
    const before = draft.comments;
    draft = { ...draft, comments: this.found(pr, before), stale: undefined };
    for (const c of draft.comments) if (!before.includes(c)) this.mark(a.key, c);
    const pinned = a.head ?? draft.head ?? pr.head;
    const theirs = this.theirs(pr, draft);
    const why = reviewRefusal({ key: a.key, event, mine: pr.mine, open: pr.open, pinned: pinned || pr.head, head: pr.head, comments: draft.comments.length, onGithub: theirs, summary, exact: !!held && !one || onCode(draft.comments), startedOn: pr.pending?.commit, half: draft.comments.some(c => c.sent && c.sent === pr.pending?.id) }) ?? oldCode(onBase(draft.comments, pr.base), pinned || pr.head);
    if (why) throw new Error(one && why === NEW_COMMITS ? "Commits were pushed since you looked." : why);
    if (forgeOf(parsePrKey(a.key)!.repo) === "gitlab") {
      // Invariant 410: draft notes, one publish with the verdict's state, then Approve pinned to the head seen.
      const mr = await this.gitlabRead(a.key, false);
      const out = await (await this.d.gitlab!()).submit(a.key, mr, { comments: draft.comments, summary, event, head: pinned || pr.head });
      this.save(without(await this.all(), a.key)); this.labRead.delete(a.key);
      // What GitLab took: an approval that didn't go leaves the sent comments a Comment, and the warning says why.
      const took: ReviewEvent = out.warning && event === "approve" ? "comment" : event;
      this.d.sent?.(a.key, took); await this.sentWords(a.key, pinned || pr.head, summary, took);
      return { review: await this.view(a.key), sent: { event: took, comments: out.published, url: out.url, ...(out.warning ? { warning: out.warning } : {}) } };
    }
    // Only for comments still to go. A review that may be there already gets no new picture: nothing is waited for between that read and the write.
    if (this.d.pictures && draft.comments.some(c => c.image?.box)) {
      const ready = draft.comments.filter(c => c.image?.box && !(c.sent && c.sent === pr.pending?.id)), drawn = await this.d.pictures(a.key, ready, !!again);
      draft = { ...draft, comments: draft.comments.map(c => drawn[ready.indexOf(c)] ?? c) };
    }
    // Invariant 1122: with changed files, every comment is its own resolvable thread; without, those on the description are quotes in the body.
    const threads = outThreads(draft.comments, pr.body, pr.files), threaded = threads.length > 0;
    const body = reviewBody(summary, inBody(draft.comments, pr), pr.body, pr.pending?.body);
    /** GitHub's own no is an answer; anything else (its time limit too) leaves open whether it took it. */
    const no = (reply: Node, text: string) => { const says = one && /one pending review/i.test(reply?.errors?.[0]?.message ?? "") ? OPEN_THERE : text; return NO.has(reply?.errors?.[0]?.type) ? new Refused(says) : new Error(says); };
    const finish = one ? "" : " Nothing is lost; Submit again to finish.", it = one ? "your comment" : "the review";
    // A second try keeps the first one's "before": the first may still turn up.
    await writing?.({ words: wordsHash(body), ...(pr.pending ? { review: pr.pending.id } : threaded ? { review: null } : {}),
      ...(again ? {} : { before: pr.reviews?.all.findLast(r => r.mine)?.id ?? null, since: pr.reviews?.all.at(-1)?.at ?? null, ...(one ? { head: pinned || pr.head } : {}) }) });
    let review: Node | undefined, startedAs: string | undefined;
    if (threaded) {
      let pendingId = pr.pending?.id ?? "";
      if (!pendingId) {
        const started = await ask(startPending(pinned || pr.head), { pr: pr.id });
        pendingId = started?.data?.addPullRequestReview?.pullRequestReview?.id ?? "";
        if (!pendingId) throw no(started, `GitHub didn't take ${it}: ${started?.errors?.[0]?.message ?? "no answer"}`);
        await writing?.({ review: startedAs = pendingId });
      }
      // Each thread is marked on its comment once added, so a retry after a failure never adds it twice.
      for (const { c, t } of threads) {
        if (c.sent === pendingId) continue;
        const what = t.reply ? "your reply" : `the comment on ${t.path}${t.line ? ` ${linesOf({ line: t.line, from: t.from })}` : ""}`;
        // Kept before it is asked for: without its answer, the next try knows what to look for, whatever was changed here since.
        const words = wordsHash(t.body), adding = { id: c.id, review: pendingId, words, had: pr.pending?.there?.filter(x => x.words === words).map(x => x.id) ?? [], path: t.path, ...(t.line ? { line: t.line } : {}), ...(t.reply ? { reply: t.reply } : {}) };
        const kept = (at?: number) => this.patch(a.key, { adding: { ...adding, ...(at ? { at } : {}) } });
        kept(this.now()); await this.store?.flush();
        const out = await ask(...asks(pendingId, t)).catch(e => { kept(this.now()); throw e; });
        const there = t.reply ? out?.data?.addPullRequestReviewThreadReply?.comment : out?.data?.addPullRequestReviewThread?.thread;
        if (!there) {
          kept();
          // A line it has no place for comes back as an empty thread with no error: a no, and the review must not go without it.
          if (!out?.errors?.length && out?.data && (t.line || t.reply)) throw new Refused(`GitHub has no place for ${what}${one ? "" : ", so your review wasn't sent"}.`);
          throw no(out, `GitHub didn't take ${what}: ${out?.errors?.[0]?.message ?? "no answer"}.${finish}`);
        }
        const first = t.reply ? there : there.comments?.nodes?.[0];
        this.mark(a.key, { id: c.id, sent: pendingId, ...(typeof first?.id === "string" ? { sentId: first.id } : {}), sentWords: words });
        // GitHub puts it on the newest commit, whichever the review was started on: one pushed this moment moves the lines.
        if (t.line && first?.commit?.oid && first.commit.oid !== (pinned || pr.head)) throw new Refused(NEW_COMMITS);
      }
      const done = await ask(submitPending(GITHUB_EVENT[event]), { review: pendingId, body });
      review = done?.data?.submitPullRequestReview?.pullRequestReview;
      if (!review) throw no(done, `GitHub didn't take ${it}: ${done?.errors?.[0]?.message ?? "no answer"}.${finish}`);
    } else {
      const reply = pr.pending
        ? await ask(submitPending(GITHUB_EVENT[event]), { review: pr.pending.id, body })
        : await ask(addReview(pinned || pr.head, GITHUB_EVENT[event]), { pr: pr.id, body });
      review = reply?.data?.[pr.pending ? "submitPullRequestReview" : "addPullRequestReview"]?.pullRequestReview;
      // A failure keeps everything and says what GitHub said.
      if (!review) throw no(reply, `GitHub didn't take ${it}: ${reply?.errors?.[0]?.message ?? "no answer"}`);
    }
    await this.over(a.key, id => ids.has(id), pr.pending?.id ?? startedAs, one);
    if (one) { this.d.sent?.(a.key); return { review: await this.view(a.key) }; }
    this.d.sent?.(a.key, event); await this.sentWords(a.key, pinned || pr.head, summary, event);
    return { review: await this.view(a.key), sent: { event, comments: draft.comments.length + theirs, url: typeof review.url === "string" ? review.url : null } };
  }
  /** Marks one comment as already on a pending review (its thread was added). */
  private mark(key: string, { id, sent, sentId, sentWords }: Pick<ReviewDraft["comments"][number], "id" | "sent" | "sentId" | "sentWords">) {
    this.patch(key, { adding: undefined, comments: this.value?.[key]?.comments.map(c => c.id === id ? { ...c, sent, ...(sentId ? { sentId, sentWords } : {}) } : c) });
  }
  private patch(key: string, part: Partial<ReviewDraft> | ((d: ReviewDraft) => Partial<ReviewDraft>)) { const d = this.value?.[key]; if (d) this.save({ ...this.value!, [key]: { ...d, ...typeof part === "function" ? part(d) : part } }); }

  async flush() { await Promise.all([this.store?.flush(), this.held.flush()]); }
  async close() { await this.held.close(); await this.flush().catch(() => undefined); }
}

/** A draft once it is known what became of the comment being added: it is there (marked; or, changed or deleted here since, to be taken back) or it isn't. */
function settled<D extends ReviewDraft | undefined>(d: D, p: PendingReview | null | undefined, fits = (_id: string) => true): D {
  const a = d?.adding; if (!d || !a) return d;
  const known = [...a.had, ...d.comments.map(c => c.sentId), ...d.stale?.map(x => x.id) ?? []];
  const hit = p?.id === a.review ? p.there?.find(t => t.words === a.words && !known.includes(t.id) && fits(t.id)) : undefined;
  const here = !!hit && d.comments.some(c => c.id === a.id);
  return { ...d, adding: undefined, ...(here ? { comments: d.comments.map(c => c.id === a.id ? { ...c, sent: a.review, sentId: hit!.id, sentWords: a.words } : c) } : hit ? { stale: [...d.stale ?? [], { review: a.review, id: hit.id, words: a.words }] } : {}) };
}
/** The PR of a held record, and whether a comment goes with it. */
const prOf = (h: HeldReview) => h.key.split(" ")[0]!, goesWith = (h: HeldReview, id: string) => h.comment ? h.comment === id : !h.left?.includes(id);
/** A comment of ours whose words are others on GitHub now. */
const changedThere = (p: PendingReview, x: { id: string; words?: string }) => !!x.words && !!p.there?.some(t => t.id === x.id && t.words !== x.words);
const onCode = (comments: ReviewDraft["comments"]) => comments.some(c => c.line);
/** The comments the review's body carries: on the description of a PR with no changed files. */
const inBody = (comments: ReviewDraft["comments"], pr: PrForReview) => pr.files.length ? [] : comments.filter(c => !c.line && !c.reply);
/** The request that adds one comment to the pending review. */
const asks = (review: string, t: OutThread): [string, Record<string, string>] => t.reply ? [addAnswer, { review, thread: t.reply, body: t.body }]
  : [t.line ? addCodeThread({ line: t.line, from: t.from, side: t.side! }) : addThread, { review, path: t.path, body: t.body }];
const NEW_COMMITS_READ = "Commits were pushed since the one you read. Read the diff again; the lines may have moved.";
/** The error types with which GitHub refuses a request, as opposed to failing at it. */
const NO = new Set(["UNPROCESSABLE", "FORBIDDEN", "NOT_FOUND", "INSUFFICIENT_SCOPES"]);
const imagesWord = (body: string) => { const n = descriptionImages(body).length; return n ? `${n} ${n === 1 ? "image" : "images"}` : "no images"; };
const noImage = (n: number, body: string) => `The description has no image ${n} (it has ${imagesWord(body)}; count them from 1 in pr_detail's body).`;
const short = (s: string) => { const f = fold(s); return f.length > 60 ? `${f.slice(0, 60)}…` : f; };
