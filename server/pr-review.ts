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
 */
import { withGithub } from "./github-usage";
import { cacheAge } from "../shared/cache-age";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { WriteBehind } from "./write-behind";
import { ABOUT_TO_GO, HeldReviews, NotAsked, ON_ITS_WAY, Refused, type Arrived, type Mark } from "./held-reviews";
import type { Timers } from "./delivery";
import { actorBy, type Actor } from "../shared/actor";
import { forgeOf, parsePrKey, isGithubRepo, prRef } from "../shared/forge";
import { REPLY_MAX } from "../shared/pr-inbox";
import {
  APPROVED_ALREADY, GITHUB_EVENT, REVIEW_COMMENTS_MAX, QUOTE_MAX, areaWords, descriptionThreads, threadFile, threadBody, imageIn, type DiffFile, descriptionImages, descriptionText, fitBox, gitlabPlanBody, locateQuote, quoteOf, reviewBody, reviewDraftsFileSchema, reviewRefusal, reviewView, fold, inDescriptionOrder,
  REVIEW_STATE, type HeldReview, type PendingReview, type ReviewAct, type ReviewDraft, type ReviewDrafts, type ReviewEvent, type ReviewPlan, type ReviewResult, type ReviewView,
} from "../shared/pr-review";

type Node = Record<string, any>;
import type { ReviewComments as ReviewCommentsMode } from "../shared/pr-workflow";

/** The PR as Submit reads it, once: never guessed from the list. */
export type PrForReview = { id: string; open: boolean; head: string; mine: boolean | undefined; body: string; pending: PendingReview | null;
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
  kept?: (key: string) => { body: string; pending: PendingReview | null } | null;
  /** Whether the list says the developer's approval stands (dismissed or changed since: false); undefined: not on the list. */
  approved?: (key: string) => boolean | undefined;
  /** The repository's Review comments setting (invariant 245): an agent's review runs only under "reply". */
  reviewComments?: (repo: string) => ReviewCommentsMode;
  /** After a review is sent: the pane's kept read and the list read again. */
  sent?: (key: string, event: ReviewEvent) => void;
  /** GitLab merge requests (invariant 410): the reader and writer, loaded on the first GitLab review. */
  gitlab?: () => Promise<GitlabReviewer>;
};

/** `words`: the submitted reviews' words and commits too, to look for one whose sending was cut off. */
export const reviewQuery = (number: number, words = false) => `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pullRequest(number: ${Math.trunc(number)}) { id state headRefOid viewerDidAuthor body
  submitted: reviews(states: [APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED], last: 50) { pageInfo { hasPreviousPage } nodes { id state submittedAt viewerDidAuthor${words ? " url body commit { oid }" : ""} } }
  reviews(states: [PENDING], first: 5) { nodes { id body viewerDidAuthor commit { oid } comments { totalCount } } }
  files(first: 100) { nodes { path changeType } } } } }`;
// The commit and the verdict are written into the query text (RepoApi.graphql sends string values only): the commit a
// checked hex object id, the verdict one of GITHUB_EVENT's three words.
const oid = (sha: string) => { if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error("GitHub didn't give this PR a head commit."); return sha; };
const addReview = (commit: string, event: string) => `mutation($pr: ID!, $body: String!) { addPullRequestReview(input: { pullRequestId: $pr, commitOID: "${oid(commit)}", body: $body, event: ${event} }) { pullRequestReview { id url state } } }`;
/** A pending review to hang the threads on: no verdict yet, pinned to the head the developer saw. */
const startPending = (commit: string) => `mutation($pr: ID!) { addPullRequestReview(input: { pullRequestId: $pr, commitOID: "${oid(commit)}" }) { pullRequestReview { id } } }`;
/** One comment's thread on a file, no line (`subjectType: FILE`): resolvable, and counted by "require conversation resolution". */
const addThread = "mutation($review: ID!, $path: String!, $body: String!) { addPullRequestReviewThread(input: { pullRequestReviewId: $review, path: $path, body: $body, subjectType: FILE }) { thread { id } } }";
const submitPending = (event: string) => `mutation($review: ID!, $body: String!) { submitPullRequestReview(input: { pullRequestReviewId: $review, body: $body, event: ${event} }) { pullRequestReview { id url state } } }`;

/** The developer's own pending review in a PR read (GitHub shows a pending review only to its author). */
export function pendingOf(pr: Node | undefined): PendingReview | null {
  const n = (pr?.reviews?.nodes ?? []).find((r: Node) => r && typeof r.id === "string" && r.viewerDidAuthor !== false);
  return n ? { id: n.id, comments: Number(n.comments?.totalCount) || 0, body: String(n.body ?? ""), ...(n.commit !== undefined ? { commit: String(n.commit?.oid ?? "") } : {}) } : null;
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
const without = (all: ReviewDrafts, key: string): ReviewDrafts => { const next = { ...all }; delete next[key]; return next; };

export class PrReviews {
  private value: ReviewDrafts | null = null;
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
        const draft = (await this.all())[h.key] ?? { summary: h.summary, head: h.head, comments: [], at: this.now() };
        const { sent } = await this.submit({ key: h.key, op: "submit", event: h.event, summary: h.summary, head: h.head }, draft, { h, writing });
        return { url: sent?.url ?? null, comments: sent?.comments ?? 0 };
      } });
  }

  private get path() { return join(this.d.dir, "pr-review-drafts.json"); }
  private async all(): Promise<ReviewDrafts> {
    if (this.value) return this.value;
    try { const p = reviewDraftsFileSchema.safeParse(JSON.parse(await readFile(this.path, "utf8"))); this.value = p.success ? p.data : {}; }
    catch { this.value = {}; }
    this.store ??= new WriteBehind<ReviewDrafts>({ path: this.path, encode: v => JSON.stringify(v) });
    return this.value;
  }
  private save(next: ReviewDrafts) { this.value = next; this.store?.set(next); }

  /** Unsent comments per PR key (the list's "Submit review - N" and the batch refusal, invariant 385). */
  async counts(): Promise<Record<string, number>> {
    const all = await this.all();
    return Object.fromEntries(Object.entries(all).filter(([, d]) => d.comments.length).map(([k, d]) => [k, d.comments.length]));
  }
  /** One PR's review as the pane draws it, from what is kept (no GitHub read). */
  async view(key: string, description?: string | null): Promise<ReviewView> {
    const kept = this.d.kept?.(key) ?? null;
    const d = (await this.all())[key];
    // Threads a failed Submit already added to the pending review are this review's comments, not ones started there.
    const pending = kept?.pending; const ours = pending ? (d?.comments ?? []).filter(c => c.sent === pending.id).length : 0;
    const view = reviewView(key, d, description ?? kept?.body ?? null, pending ? Math.max(0, pending.comments - ours) : await this.labDrafts(key, d));
    const held = await this.held.view(key);
    return { ...view, undoById: true, ...(!kept && isGithubRepo(parsePrKey(key)?.repo ?? "") ? { unread: true } : {}), ...(held ? { held } : {}) };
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
    const gone = closed.filter(k => !busy.has(k));
    for (const k of gone) await this.held.clear(k);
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
    const pr = reply?.data?.repository?.pullRequest;
    if (!pr || typeof pr.id !== "string") throw new Error(reply?.errors?.[0]?.message ?? `GitHub didn't return ${prRef(key)}.`);
    return { id: pr.id, open: pr.state === "OPEN", head: String(pr.headRefOid ?? ""), mine: typeof pr.viewerDidAuthor === "boolean" ? pr.viewerDidAuthor : undefined, body: String(pr.body ?? ""), pending: pendingOf(pr), reviews: submittedOf(pr),
      files: (pr.files?.nodes ?? []).filter((f: Node) => f && typeof f.path === "string").map((f: Node) => ({ path: f.path, change: String(f.changeType ?? "").toLowerCase() === "deleted" ? "removed" : "changed" })) };
  }

  /** What a change would do (pr_review's dry run): where a comment lands, the exact body Submit sends, any refusal. */
  async plan(a: ReviewAct, actor: Actor): Promise<ReviewPlan> {
    const blocked = this.agentBlocked(a.key, actor);
    const d = (await this.all())[a.key];
    const base = { key: a.key, op: a.op, comments: d?.comments.length ?? 0 };
    const local = this.localRefusal(a, d) ?? await this.heldRefusal(a);
    if (a.op === "submit" || a.op === "hold" || a.op === "add") {
      let pr: PrForReview;
      try { pr = await this.read(a.key); } catch (e) { return { ...base, onGithub: 0, refused: blocked ?? (e as Error).message }; }
      if (a.op === "add" && a.image) {
        const img = descriptionImages(pr.body)[a.image - 1];
        return { ...base, onGithub: pr.pending?.comments ?? 0, where: img ? `on image ${img.index} ("${short(img.alt)}"), ${a.box ? areaWords(a.box) : "the whole image"}` : `nowhere: the description has ${imagesWord(pr.body)}`,
          refused: blocked ?? local ?? (img ? null : noImage(a.image, pr.body)) };
      }
      if (a.op === "add") {
        const where = a.quote ? locateQuote(descriptionText(pr.body), a.quote) : -1;
        return { ...base, onGithub: pr.pending?.comments ?? 0, where: where >= 0 ? `under "${short(a.quote!.exact)}"` : "nowhere: that text isn't in the description",
          refused: blocked ?? local ?? (where < 0 ? "That text isn't in the description. Quote it as the description has it (pr_detail's body)." : null) };
      }
      const event = a.event ?? "comment";
      const summary = a.summary ?? d?.summary ?? "";
      const pinned = a.head ?? d?.head ?? pr.head;
      const lab = forgeOf(parsePrKey(a.key)?.repo ?? "") === "gitlab";
      const comments = d?.comments ?? [];
      const theirs = this.theirs(pr, comments);
      const threads = lab ? [] : descriptionThreads(comments.filter(c => !pr.pending || c.sent !== pr.pending.id), pr.body, pr.files);
      return { ...base, event, head: pinned, onGithub: theirs,
        body: lab ? gitlabPlanBody(parsePrKey(a.key)!.repo, summary, comments, pr.body, event, theirs) : reviewBody(summary, pr.files.length ? [] : comments, pr.body, pr.pending?.body),
        ...(threads.length ? { threads } : {}),
        refused: blocked ?? local ?? reviewRefusal({ key: a.key, event, mine: pr.mine, open: pr.open, pinned, head: pr.head, comments: comments.length, onGithub: theirs, summary, exact: a.op === "hold", startedOn: pr.pending?.commit }) };
    }
    return { ...base, onGithub: this.d.kept?.(a.key)?.pending?.comments ?? 0, refused: blocked ?? local };
  }
  /** Comments the developer started on the forge, less the threads a failed Submit of this review already added there. */
  private theirs(pr: PrForReview, comments: readonly ReviewDraft["comments"][number][]): number {
    const ours = pr.pending?.id ? comments.filter(c => c.sent === pr.pending!.id).length : 0;
    return Math.max(0, (pr.pending?.comments ?? 0) - ours);
  }
  /** Refusals that need no read: a missing id, empty words, the cap. */
  private localRefusal(a: ReviewAct, d: ReviewDraft | undefined): string | null {
    if ((a.op === "add" || a.op === "edit") && !a.body?.trim()) return "Write the comment first.";
    if (a.op === "add" && a.quote && a.image) return "A comment is on quoted text or on an image, not both.";
    if (a.op === "add" && !a.quote?.exact.trim() && !a.image) return "Quote the text the comment is about, or name the image (1-based).";
    if (a.box && !fitBox(a.box)) return "That box is too small; draw it around the part you mean.";
    if (a.box && a.op === "add" && !a.image) return "A box goes with an image.";
    if (a.op === "add" && (d?.comments.length ?? 0) >= REVIEW_COMMENTS_MAX) return `A review here holds at most ${REVIEW_COMMENTS_MAX} comments; submit it first.`;
    if ((a.op === "edit" || a.op === "remove") && !d?.comments.some(c => c.id === a.id)) return "That comment isn't in this review any more.";
    if (a.op === "discard" && !d) return "Nothing to discard.";
    if (a.op === "hold" && !isGithubRepo(parsePrKey(a.key)?.repo ?? "")) return "Only a review on GitHub can wait for Undo; submit this one.";
    if (a.op === "hold" && !a.head) return "Name the commit you looked at (head).";
    return null;
  }
  /** While a review waits or is going, it is the one that goes: nothing changes under it. A new verdict replaces one that waits. */
  private async heldRefusal(a: ReviewAct): Promise<string | null> {
    const h = await this.held.get(a.key);
    if (a.op === "undo") return a.hold ? null : h?.state === "held" ? null : h?.state === "sending" ? ON_ITS_WAY : "No review is waiting to be sent on this PR.";
    if (h?.state === "sending") return ON_ITS_WAY;
    if (a.op === "hold" && await this.approvedAlready(a, h)) return APPROVED_ALREADY;
    return h?.state === "held" && a.op !== "hold" && a.op !== "submit" ? ABOUT_TO_GO : null;
  }

  /** The same approval of the same commit with nothing to say: it went from here, and as far as the list knows it still stands. */
  private async approvedAlready(a: ReviewAct, h: HeldReview | null): Promise<boolean> {
    if (h?.state !== "sent" || a.event !== "approve" || h.event !== "approve" || a.head !== h.head) return false;
    const d = (await this.all())[a.key];
    return !(a.summary ?? d?.summary ?? "").trim() && !d?.comments.length && !this.d.kept?.(a.key)?.pending?.comments && this.d.approved?.(a.key) !== false;
  }

  /** Runs one change: the pane's buttons at once, pr_review once confirmed. */
  async act(a: ReviewAct, actor: Actor): Promise<ReviewResult> {
    const blocked = this.agentBlocked(a.key, actor);
    if (blocked) throw new Error(blocked);
    // Its Undo came first: nothing of it is kept, words typed since least of all.
    if (a.op === "hold" && a.hold && this.held.isTaken(a.hold)) return { review: await this.view(a.key) };
    const all = await this.all();
    const d = all[a.key];
    const local = this.localRefusal(a, d) ?? await this.heldRefusal(a);
    if (local) throw new Error(local);
    // As it is now: something else may have changed it since the first look.
    const draft: ReviewDraft = (this.value ?? all)[a.key] ?? { summary: "", head: a.head ?? "", comments: [], at: this.now() };
    const put = (next: ReviewDraft | null) => { const n = { ...(this.value ?? all) }; if (next && (next.comments.length || next.summary.trim())) n[a.key] = next; else delete n[a.key]; this.save(n); };
    switch (a.op) {
      case "add": {
        if (a.image) {
          // The image comes from the description as the pane last read it (an agent's from a fresh read): its alt and
          // the source the body writes, so the review re-embeds a link that doesn't expire.
          const body = actor.kind !== "agent" && this.d.kept?.(a.key)?.body || (await this.read(a.key)).body;
          const img = descriptionImages(body)[a.image - 1];
          if (!img) throw new Error(noImage(a.image, body));
          const box = a.box ? fitBox(a.box)! : undefined;
          const comment = { id: randomUUID().slice(0, 12), image: { index: img.index, alt: img.alt.slice(0, 300), src: img.src, ...(box ? { box } : {}) }, body: a.body!.trim().slice(0, REPLY_MAX), at: this.now(), by: actorBy(actor),
            ...(actor.kind === "agent" && actor.title ? { byName: actor.title } : {}) };
          put({ ...draft, head: draft.head || a.head || "", comments: [...draft.comments, comment], at: this.now() });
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
        const comment = { id: randomUUID().slice(0, 12), quote: { ...quote, exact: quote.exact.slice(0, QUOTE_MAX) }, body: a.body!.trim().slice(0, REPLY_MAX), at: this.now(), by: actorBy(actor),
          ...(actor.kind === "agent" && actor.title ? { byName: actor.title } : {}) };
        put({ ...draft, head: draft.head || a.head || "", comments: [...draft.comments, comment], at: this.now() });
        break;
      }
      // An edit may move an image comment's box too (the viewer's numbered boxes).
      case "edit": put({ ...draft, comments: draft.comments.map(c => c.id === a.id ? { ...c, body: a.body!.trim().slice(0, REPLY_MAX), ...(c.image && a.box ? { image: { ...c.image, box: fitBox(a.box)! } } : {}) } : c) }); break;
      case "remove": put({ ...draft, comments: draft.comments.filter(c => c.id !== a.id) }); break;
      case "summary": put({ ...draft, summary: (a.summary ?? "").slice(0, REPLY_MAX), head: draft.head || a.head || "" }); break;
      case "discard": put(null); await this.held.clear(a.key); break;
      case "submit": {
        // One that waits is replaced by this one, and one that came back is over.
        if ((await this.held.get(a.key))?.state === "held") await this.held.undo(a.key); else await this.held.clear(a.key);
        return this.submit(a, draft);
      }
      case "hold": {
        const event = a.event ?? "comment"; const summary = (a.summary ?? draft.summary).slice(0, REPLY_MAX);
        // What can be said without asking GitHub is said now; the rest when it is sent.
        const why = reviewRefusal({ key: a.key, event, mine: undefined, open: true, pinned: a.head!, head: a.head!, comments: draft.comments.length, onGithub: this.d.kept?.(a.key)?.pending?.comments ?? 0, summary });
        if (why) throw new Error(why);
        // Undone while the above was looked up: whatever was written since stays as it is.
        if (a.hold && this.held.isTaken(a.hold)) break;
        // The words are the PR's unsent review until GitHub has them, so Undo and a failure have nothing to put back.
        put({ ...draft, summary, at: this.now() });
        await this.held.hold({ key: a.key, event, head: a.head!, summary, ...(a.hold ? { id: a.hold } : {}), by: actorBy(actor), ...(actor.kind === "agent" && actor.title ? { byName: actor.title } : {}) });
        break;
      }
      case "undo": { const undone = await this.held.undo(a.key, a.hold); return { review: await this.view(a.key), ...(a.hold ? { undone } : {}) }; }
    }
    return { review: await this.view(a.key) };
  }

  /** Whether a held review whose sending was cut off is on GitHub. Its words go only when that very review is there. */
  private async arrived(h: HeldReview): Promise<Arrived> {
    const repo = parsePrKey(h.key)!.repo;
    await withGithub({ path: "pr-actions" }, () => this.d.settle?.(repo));
    const there = foundAmong(h, (await this.read(h.key, true)).reviews);
    if (there.sent) await this.gone(h);
    return there;
  }
  private async gone(h: HeldReview) { this.save(without(await this.all(), h.key)); this.d.sent?.(h.key, h.event); }
  /** `held`: a held review's. Its `writing` runs right before the first write, which waits for it. */
  private async submit(a: ReviewAct, draft: ReviewDraft, held?: { h: HeldReview; writing: (mark: Mark) => Promise<void> }): Promise<ReviewResult> {
    const at = parsePrKey(a.key)!.repo;
    /** An earlier try nobody saw the end of: this read, the last one before the write, says whether it is there. */
    const again = held?.h.before !== undefined ? held.h : null;
    const first = async () => {
      if (forgeOf(at) !== "gitlab") await withGithub({ path: "pr-actions" }, () => this.d.settle?.(at));
      return this.read(a.key, !!again);
    };
    const pr = again ? await first().catch(e => { throw new NotAsked((e as Error).message); }) : await first();
    if (again) {
      const there = foundAmong(again, pr.reviews);
      if (there.sent) { await this.gone(again); return { review: await this.view(a.key), sent: { event: again.event, comments: draft.comments.length, url: there.url } }; }
      if (there.why) throw new Error(there.why);
    }
    const event: ReviewEvent = a.event ?? "comment";
    const summary = a.summary ?? draft.summary;
    const pinned = a.head ?? draft.head ?? pr.head;
    const theirs = this.theirs(pr, draft.comments);
    const why = reviewRefusal({ key: a.key, event, mine: pr.mine, open: pr.open, pinned: pinned || pr.head, head: pr.head, comments: draft.comments.length, onGithub: theirs, summary, exact: !!held, startedOn: pr.pending?.commit });
    if (why) throw new Error(why);
    if (forgeOf(parsePrKey(a.key)!.repo) === "gitlab") {
      // Invariant 410: draft notes, one publish with the verdict's state, then Approve pinned to the head seen.
      const mr = await this.gitlabRead(a.key, false);
      const out = await (await this.d.gitlab!()).submit(a.key, mr, { comments: draft.comments, summary, event, head: pinned || pr.head });
      this.save(without(await this.all(), a.key)); this.labRead.delete(a.key);
      // What GitLab took: an approval that didn't go leaves the sent comments a Comment, and the warning says why.
      const took: ReviewEvent = out.warning && event === "approve" ? "comment" : event;
      this.d.sent?.(a.key, took);
      return { review: await this.view(a.key), sent: { event: took, comments: out.published, url: out.url, ...(out.warning ? { warning: out.warning } : {}) } };
    }
    const repo = parsePrKey(a.key)!.repo;
    // Invariant 1122: with changed files, every comment is its own resolvable thread; without, quotes in the body.
    const threaded = pr.files.length > 0 && draft.comments.length > 0;
    const body = reviewBody(summary, threaded ? [] : draft.comments, pr.body, pr.pending?.body);
    const ask = (query: string, variables: Record<string, string>) => withGithub({ path: "pr-actions" }, () => this.d.graphql(repo, query, variables));
    /** GitHub's own no is an answer; anything else (its time limit too) leaves open whether it took it. */
    const no = (reply: Node, text: string) => NO.has(reply?.errors?.[0]?.type) ? new Refused(text) : new Error(text);
    // A second try keeps the first one's "before": the first may still turn up.
    await held?.writing({ words: wordsHash(body), ...(pr.pending ? { review: pr.pending.id } : threaded ? { review: null } : {}),
      ...(again ? {} : { before: pr.reviews?.all.findLast(r => r.mine)?.id ?? null, since: pr.reviews?.all.at(-1)?.at ?? null }) });
    let review: Node | undefined;
    if (threaded) {
      let pendingId = pr.pending?.id ?? "";
      if (!pendingId) {
        const started = await ask(startPending(pinned || pr.head), { pr: pr.id });
        pendingId = started?.data?.addPullRequestReview?.pullRequestReview?.id ?? "";
        if (!pendingId) throw no(started, `GitHub didn't take the review: ${started?.errors?.[0]?.message ?? "no answer"}`);
        await held?.writing({ review: pendingId });
      }
      // Each thread is marked on its comment once added, so a retry after a failure never adds it twice.
      for (const c of inDescriptionOrder(draft.comments, pr.body)) {
        if (c.sent === pendingId) continue;
        const file = threadFile(c, pr.files)!;
        const out = await ask(addThread, { review: pendingId, path: file.path, body: threadBody(c, file, c.image ? imageIn(pr.body, c.image)?.index : undefined) });
        if (!out?.data?.addPullRequestReviewThread?.thread) {
          throw no(out, `GitHub didn't take the comment on ${file.path}: ${out?.errors?.[0]?.message ?? "no answer"}. Nothing is lost; Submit again to finish.`);
        }
        this.mark(a.key, c.id, pendingId);
        // A held one may be picked up by another worker, which reads the mark from disk.
        if (held) await this.store?.flush();
      }
      const done = await ask(submitPending(GITHUB_EVENT[event]), { review: pendingId, body });
      review = done?.data?.submitPullRequestReview?.pullRequestReview;
      if (!review) throw no(done, `GitHub didn't take the review: ${done?.errors?.[0]?.message ?? "no answer"}. Nothing is lost; Submit again to finish.`);
    } else {
      const reply = pr.pending
        ? await ask(submitPending(GITHUB_EVENT[event]), { review: pr.pending.id, body })
        : await ask(addReview(pinned || pr.head, GITHUB_EVENT[event]), { pr: pr.id, body });
      review = reply?.data?.[pr.pending ? "submitPullRequestReview" : "addPullRequestReview"]?.pullRequestReview;
      // A failure keeps everything and says what GitHub said.
      if (!review) throw no(reply, `GitHub didn't take the review: ${reply?.errors?.[0]?.message ?? "no answer"}`);
    }
    this.save(without(await this.all(), a.key));
    this.d.sent?.(a.key, event);
    return { review: await this.view(a.key), sent: { event, comments: draft.comments.length + theirs, url: typeof review.url === "string" ? review.url : null } };
  }
  /** Marks one comment as already on the pending review `review` (its thread was added). */
  private mark(key: string, id: string, review: string) {
    const all = this.value ?? {}; const d = all[key]; if (!d) return;
    this.save({ ...all, [key]: { ...d, comments: d.comments.map(c => c.id === id ? { ...c, sent: review } : c) } });
  }

  async flush() { await Promise.all([this.store?.flush(), this.held.flush()]); }
  async close() { await this.held.close(); await this.flush().catch(() => undefined); }
}

/** The error types with which GitHub refuses a request, as opposed to failing at it. */
const NO = new Set(["UNPROCESSABLE", "FORBIDDEN", "NOT_FOUND", "INSUFFICIENT_SCOPES"]);
const imagesWord = (body: string) => { const n = descriptionImages(body).length; return n ? `${n} ${n === 1 ? "image" : "images"}` : "no images"; };
const noImage = (n: number, body: string) => `The description has no image ${n} (it has ${imagesWord(body)}; count them from 1 in pr_detail's body).`;
const short = (s: string) => { const f = fold(s); return f.length > 60 ? `${f.slice(0, 60)}…` : f; };
