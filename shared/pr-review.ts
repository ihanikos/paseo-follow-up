/**
 * A review written on a PR's description (docs/prs.md#reviews-on-the-description, invariants 384 and 385): comments on
 * quoted text of the description, kept per host until the developer (or an agent, planned) sends them as one GitHub
 * review with a verdict. GitHub has no thread for text outside the diff, so each comment becomes a quoted section of
 * the review's body, under the summary (design option A, 2026-12-10).
 *
 * Pure: the quote selector, the body GitHub gets, the refusals, the words and the agent's view. The store and the
 * GitHub calls are server/pr-review.ts; the pane is client/pr-review.tsx.
 */
import { z } from "zod";
import { imageAt, markdownText } from "./markdown";
import { bodyMarkdown, REPLY_MAX } from "./pr-inbox";
import { changeNoun, forgeOf, gitlabUpload, refOf, parsePrKey } from "./forge";
import { lazySchema } from "./lazy-schema";

/** The three verdicts a review is sent with (GitHub's COMMENT, APPROVE, REQUEST_CHANGES). */
export const REVIEW_EVENTS = ["comment", "approve", "request_changes"] as const;
export type ReviewEvent = typeof REVIEW_EVENTS[number];
export const GITHUB_EVENT: Record<ReviewEvent, "COMMENT" | "APPROVE" | "REQUEST_CHANGES"> = { comment: "COMMENT", approve: "APPROVE", request_changes: "REQUEST_CHANGES" };
/** The row's `yourReview.state` a sent review leaves (the pane's submit, before GitHub's search shows it). */
export const REVIEW_STATE: Record<ReviewEvent, "approved" | "changes" | "commented"> = { comment: "commented", approve: "approved", request_changes: "changes" };
export const EVENT_LABEL: Record<ReviewEvent, string> = { comment: "Comment", approve: "Approve", request_changes: "Request changes" };

/** Characters of context kept on each side of a quote (a text-quote selector), so it finds its place again. */
export const QUOTE_CONTEXT = 32;
/** The longest quote kept (a selection across the whole description is still one comment). */
export const QUOTE_MAX = 4000;
/** Comments one PR's review holds. */
export const REVIEW_COMMENTS_MAX = 50;
export const SUMMARY_MAX = REPLY_MAX;

export const quoteSchema = lazySchema(() => z.object({ exact: z.string().min(1).max(QUOTE_MAX), prefix: z.string().max(QUOTE_CONTEXT * 2).default(""), suffix: z.string().max(QUOTE_CONTEXT * 2).default("") }));
export type Quote = z.infer<typeof quoteSchema>;
/** A box on an image, as fractions of its width and height from the top left (design §3, part 2). */
const fraction = lazySchema(() => z.number().min(0).max(1));
export const boxSchema = lazySchema(() => z.object({ x: fraction, y: fraction, w: fraction, h: fraction }));
export type Box = z.infer<typeof boxSchema>;
/** Images one description can be commented on (the pane loads at most 12; the rest stay link chips). */
export const REVIEW_IMAGES_MAX = 50;
/**
 * A comment on a description image: its place (1-based, in description order), its alt words and its source as the
 * body writes it (never the signed bodyHTML URL, which expires), and a box, or none for the whole image.
 */
export const imageRefSchema = lazySchema(() => z.object({ index: z.number().int().min(1).max(REVIEW_IMAGES_MAX), alt: z.string().max(300), src: z.string().min(1).max(2000), box: boxSchema.optional() }));
export type ImageRef = z.infer<typeof imageRefSchema>;
/** Lines of code one comment keeps as they read when it was written. */
export const CODE_KEPT = 100;
const lineNumber = lazySchema(() => z.number().int().min(1).max(10_000_000));
/**
 * The lines of a file's diff a comment is on, as GitHub counts them: `side` new is the code after the change, old the
 * code before it. `code` is what they said, for when they are gone; `head` the commit whose diff they are in.
 */
const linePlace = () => ({ path: z.string().min(1).max(1000), side: z.enum(["old", "new"]), line: lineNumber, /** The first line, of several. */ from: lineNumber.optional() });
/** Its code: for when it is gone. */
const lineCode = () => ({ code: z.array(z.string().max(2000)).max(CODE_KEPT).default([]), /** A deleted line's: which base of the PR it was counted on (`PrDetail.base`). */ base: z.string().max(300).optional() });
export const codeLineSchema = lazySchema(() => z.object({ ...linePlace(), ...lineCode(), head: z.string().min(1).max(200) }));
export type CodeLine = z.infer<typeof codeLineSchema>;
/** One pending comment: on quoted text (`quote`), on an image (`image`), on lines of code (`line`) or an answer in a thread (`reply`, its id): one of them. */
export const reviewCommentSchema = lazySchema(() => z.object({
  id: z.string().min(1).max(64), quote: quoteSchema.optional(), image: imageRefSchema.optional(), line: codeLineSchema.optional(), reply: z.string().min(1).max(200).optional(), body: z.string().min(1).max(REPLY_MAX), at: z.number(),
  /** A hash of the lines its page last asked for with Add: the same ones again only mean that the answer was lost, wherever it was moved since. */
  added: z.string().max(64).optional(),
  /** "developer", or "agent:<id>" for an agent's (planned and confirmed) comment. */
  by: z.string().max(200),
  /** The agent's title, for the card's "Added by ...". */
  byName: z.string().max(200).optional(),
  /**
   * The pending GitHub review this comment's thread was already added to (a Submit that failed after it): a retry on
   * the same pending review skips it instead of adding the thread twice.
   */
  sent: z.string().max(200).optional(), /** Its id there, and a hash of the words that went: changed there since, they are the developer's own. */ sentId: z.string().max(200).optional(), sentWords: z.string().max(64).optional(),
}));
export type ReviewComment = z.infer<typeof reviewCommentSchema>;
/** One PR's unsent review: the summary, the comments, and the head the developer saw when they started it. */
export const reviewDraftSchema = lazySchema(() => z.object({ summary: z.string().max(SUMMARY_MAX).default(""), head: z.string().max(200).default(""), comments: z.array(reviewCommentSchema).max(REVIEW_COMMENTS_MAX).default([]), at: z.number().default(0),
  /** Comments already on a pending GitHub review and changed or deleted since: they go from there before the review is sent. */
  stale: z.array(z.object({ review: z.string().max(200), id: z.string().max(200), words: z.string().max(64).optional() })).max(500).optional(),
  /**
   * The one being added to the pending GitHub review, kept before it is asked for: its comment here ("" once that one was
   * changed or deleted), a hash of its words and its place. The next try looks for it there before anything else; `had`
   * are those there with the same words that aren't it.
   */
  adding: z.object({ id: z.string().max(64), review: z.string().max(200), words: z.string().max(64), path: z.string().max(1000), line: z.number().optional(), reply: z.string().max(200).optional(), had: z.array(z.string().max(200)).max(100), /** When it was asked for, or when that ended without an answer; none: GitHub answered. */ at: z.number().optional() }).optional() }));
export type ReviewDraft = z.infer<typeof reviewDraftSchema>;
/** pr-review-drafts.json: PR key -> its unsent review. */
export type ReviewDrafts = Record<string, ReviewDraft>;

/** A review GitHub holds unsent for the developer (one they started on github.com): it goes with Follow-up's. `commit`: the one it was started on ("" when that is gone), only when asked for. */
export const pendingReviewSchema = lazySchema(() => z.object({ id: z.string(), comments: z.number(), body: z.string(), commit: z.string().optional(),
  /** Its newest hundred comments: which they are, and a hash of their words. */ there: z.array(z.object({ id: z.string(), words: z.string() })).optional() }));
export type PendingReview = z.infer<typeof pendingReviewSchema>;

/**
 * A review the worker holds for UNDO_MS before it sends it (server/held-reviews.ts), then what became of it: `sent`, or
 * `returned` with why, its words still the PR's unsent review.
 */
export const HELD_STATES = ["held", "sending", "sent", "returned"] as const;
export const heldReviewSchema = lazySchema(() => z.object({
  id: z.string().max(64), key: z.string().max(300), event: z.enum(REVIEW_EVENTS), summary: z.string().max(SUMMARY_MAX),
  /** The commit the developer saw. The review goes to that one or not at all. */ head: z.string().min(1).max(200),
  /** When it was held; once settled, when it settled. */ at: z.number(), sendAt: z.number(), state: z.enum(HELD_STATES),
  by: z.string().max(200), byName: z.string().max(200).optional(),
  /** The developer's newest review on the PR right before this one's first write (null: none); absent until then. A send that is tried again keeps the first. */
  before: z.string().max(200).nullable().optional(),
  /** When anyone's newest review there was submitted, at that same moment (null: there were none). */ since: z.string().max(40).nullable().optional(),
  /** A hash of the exact words sent. */ words: z.string().max(64).optional(),
  /** The pending review it goes in, once GitHub gave it an id (null: not started yet); absent for one that goes whole. */ review: z.string().max(200).nullable().optional(),
  why: z.string().max(2000).optional(), url: z.string().max(2000).nullable().optional(), comments: z.number().optional(),
  /** This one comment, sent by itself; its record stands under `heldKey`, beside the PR's review. */ comment: z.string().max(64).optional(),
  /** Comments that were on their own way when it was finished: they don't go with it. */ left: z.array(z.string().max(64)).max(REVIEW_COMMENTS_MAX).optional(),
}));
/** Where the record of a comment sent by itself stands: no PR's key has a space. */
export const heldKey = (key: string, comment: string) => `${key} ${comment}`;
export type HeldReview = z.infer<typeof heldReviewSchema>;
/** pr-review-held.json: PR key -> its held review. */
export type HeldFile = Record<string, HeldReview>;
export const heldViewSchema = lazySchema(() => z.object({
  id: z.string(), state: z.enum(HELD_STATES), event: z.enum(REVIEW_EVENTS), head: z.string(), at: z.number(),
  /** Milliseconds Undo still has, by the worker's clock (0 once it is being sent). */ left: z.number(),
  why: z.string().optional(), url: z.string().nullable().optional(), comments: z.number().optional(),
}));
export type HeldView = z.infer<typeof heldViewSchema>;
export const heldView = (h: HeldReview, now: number): HeldView => ({
  id: h.id, state: h.state, event: h.event, head: h.head, at: h.at, left: h.state === "held" ? Math.max(0, h.sendAt - now) : 0,
  ...(h.why ? { why: h.why } : {}), ...(h.url !== undefined ? { url: h.url } : {}), ...(h.comments !== undefined ? { comments: h.comments } : {}),
});

/** The pane's and pr_detail's view of one PR's review (`follow.pr-review`). */
export const reviewViewSchema = lazySchema(() => z.object({
  key: z.string(), summary: z.string(), head: z.string(),
  comments: z.array(reviewCommentSchema.extend({ found: z.boolean(),
    /** Sent by itself, without a review: waiting for Undo (`left` ms of it), on its way, or back with why. */ alone: z.object({ state: z.enum(["held", "sending", "returned"]), left: z.number(), why: z.string().optional() }).optional() })),
  /** Comments the developer started on github.com (their pending review there), sent along on Submit. */
  onGithub: z.number(),
  /** GitHub wasn't read for this PR yet, so `onGithub` isn't known. */ unread: z.boolean().optional(),
  /** A review held for Undo, on its way, or what became of it. */ held: heldViewSchema.optional(),
  /** This worker holds a review for Undo and takes back the one an Undo names. Absent: an older Follow-up, whose PRs a review session only shows. */
  undoById: z.boolean().optional(),
  /** This worker sends one comment by itself. Absent: GitLab, or an older Follow-up. */ single: z.boolean().optional(),
  /** This worker takes comments on lines of code and answers in threads. Absent: an older Follow-up. */ onCode: z.boolean().optional(),
  /** The comment asked about isn't among `comments`: it was sent or deleted, with the words asked about (`same`) or others (`other`). Absent: it is, or this computer doesn't know it. */
  became: z.enum(["same", "other"]).optional(),
}));
/** `host`: the computer that answered, put there by the page (client/prs-fleet.tsx). */
export type ReviewView = z.infer<typeof reviewViewSchema> & { host?: string };
/** It waits for Undo or is on its way: its words went with it, and that computer sends it. */
export const going = (v: Pick<ReviewView, "held"> | undefined) => v?.held?.state === "held" || v?.held?.state === "sending";
/** The comments that wait for the developer: not those on their way by themselves. */
export const unsent = <C extends Pick<ReviewView["comments"][number], "alone">>(comments: readonly C[]): C[] => comments.filter(c => !c.alone || c.alone.state === "returned");

export const REVIEW_OPS = ["add", "edit", "remove", "summary", "submit", "discard", "hold", "undo", "send"] as const;
export type ReviewOp = typeof REVIEW_OPS[number];
/** One change to a PR's review: the pane's buttons and pr_review send the same. */
export const reviewActSchema = lazySchema(() => z.object({
  key: z.string().min(1).max(300), op: z.enum(REVIEW_OPS),
  /** add: the quoted text (with its context); an agent gives `exact` only, which must be in the description. */
  quote: quoteSchema.optional(),
  /** add: the description image (1-based) the comment is on, instead of a quote; add, edit: its box (none: the whole image). */
  image: z.number().int().min(1).max(REVIEW_IMAGES_MAX).optional(), box: boxSchema.optional(),
  /** add: the lines of code the comment is on (`head`: the commit read); edit: where they are now. */
  line: z.object({ ...linePlace(), ...lineCode() }).optional(),
  /** add, edit: `send` it right after. */ now: z.boolean().optional(),
  /** add: the thread it answers. */ reply: z.string().min(1).max(200).optional(),
  /** hold: the comments that were shown with it. One that isn't among them stops it. */ listed: z.array(z.string().max(64)).max(REVIEW_COMMENTS_MAX).optional(),
  /** summary, hold, submit: the review's words the caller had seen or sent itself. Others there by now are never written over. */ seen: z.array(z.string().max(SUMMARY_MAX)).optional(),
  /** add, edit: the comment's words; an edit of only its `line` leaves them. */ body: z.string().max(REPLY_MAX).optional(),
  /** edit, remove, send: the words it changes, deletes or sends. Others there by now: refused. */ was: z.string().max(REPLY_MAX).optional(),
  /** edit, remove, send: which comment; undo: the comment it takes back, instead of the review; add: the caller's own id for it, the same when it asks again. */ id: z.string().min(1).max(64).optional(),
  /** submit, hold: the verdict; summary: the review's top text (submit may carry it too). */
  event: z.enum(REVIEW_EVENTS).optional(), summary: z.string().max(SUMMARY_MAX).optional(),
  /** submit: the comments the caller shows; one that isn't here, or one here that isn't among them, refuses it. Edits made elsewhere aren't checked. */
  shown: z.array(z.string().max(64)).max(REVIEW_COMMENTS_MAX).optional(),
  /** The head the caller shows (the pane's row): Approve and Request changes are pinned to it, and all of a hold. */
  head: z.string().max(200).optional(),
  /** hold: the caller's own id for it. undo: the hold it takes back, whichever waits now; without it, the one that waits. */
  hold: z.string().min(1).max(64).optional(),
}));
export type ReviewAct = z.infer<typeof reviewActSchema>;
/** What a review change would do (the dry run of pr_review). For submit, `body` is exactly what GitHub gets, but for `pictures`. */
export const reviewPlanSchema = lazySchema(() => z.object({
  key: z.string(), op: z.enum(REVIEW_OPS), refused: z.string().nullable(),
  /** Where an added or edited comment lands: the quote as the description has it, or that it isn't there. */
  where: z.string().optional(),
  event: z.enum(REVIEW_EVENTS).optional(), body: z.string().optional(), comments: z.number(), onGithub: z.number(),
  /** The head the review is pinned to. */ head: z.string().optional(),
  /** The words an edit, or a `summary` given with the act, replaces, as they are now. */ was: z.string().optional(),
  /** GitHub: each comment's own resolvable thread, the file it sits on and its exact body (invariant 1122). */
  threads: z.array(z.object({ path: z.string(), body: z.string(), line: z.number().optional(), from: z.number().optional(), side: z.enum(["old", "new"]).optional(), /** An answer in this thread. */ reply: z.string().optional() })).optional(),
  /** GitHub: what a box may change in those texts on Submit, which nothing is uploaded for before. */ pictures: z.string().optional(),
}));
export type ReviewPlan = z.infer<typeof reviewPlanSchema>;
/** `warning`: what didn't go though the rest did (GitLab: the comments published, the approval refused). */
export const reviewResultSchema = lazySchema(() => z.object({ review: reviewViewSchema, sent: z.object({ event: z.enum(REVIEW_EVENTS), comments: z.number(), url: z.string().nullable(), warning: z.string().optional() }).optional(),
  /** An undo that named its hold: true, that one never goes (also when it hasn't arrived yet); false, too late or it came back. */ undone: z.boolean().optional(),
  /** A summary wasn't saved: the review has words by now that weren't among those `seen`. */ unseen: z.boolean().optional() }));
export type ReviewResult = z.infer<typeof reviewResultSchema>;

// ---------- quotes ----------

/** Whitespace folded to one space, so a DOM selection, its rendered text and the parsed Markdown compare alike. */
export const fold = (s: string) => s.replace(/\s+/g, " ").trim();

/** The description as words a reader sees (what a selection can quote): the parser's plain view of the body. */
export function descriptionText(body: string): string {
  return markdownText(bodyMarkdown(body));
}

/** A selection as a quote: the selected words and up to QUOTE_CONTEXT characters of the text on each side. */
export function quoteOf(text: string, start: number, end: number): Quote {
  const a = Math.max(0, Math.min(start, end)); const b = Math.min(text.length, Math.max(start, end));
  return { exact: text.slice(a, b).trim().slice(0, QUOTE_MAX), prefix: fold(text.slice(Math.max(0, a - QUOTE_CONTEXT), a)).slice(-QUOTE_CONTEXT), suffix: fold(text.slice(b, b + QUOTE_CONTEXT)).slice(0, QUOTE_CONTEXT) };
}

/**
 * Where a quote sits in `text` (folded offsets), or -1 when it isn't there any more. With several matches, the one
 * whose surrounding words agree most with the quote's prefix and suffix wins (a text-quote selector).
 */
export function locateQuote(text: string, q: Pick<Quote, "exact"> & Partial<Quote>): number {
  const hay = fold(text); const exact = fold(q.exact);
  if (!exact) return -1;
  let best = -1; let bestScore = -1;
  for (let i = hay.indexOf(exact); i >= 0; i = hay.indexOf(exact, i + 1)) {
    const before = hay.slice(0, i).trimEnd(); const after = hay.slice(i + exact.length).trimStart();
    const prefix = fold(q.prefix ?? ""); const suffix = fold(q.suffix ?? "");
    const score = common(before, prefix, true) + common(after, suffix, false);
    if (score > bestScore) { best = i; bestScore = score; }
  }
  return best;
}
function common(text: string, context: string, fromEnd: boolean): number {
  let n = 0;
  while (n < context.length && n < text.length && (fromEnd ? text[text.length - 1 - n] === context[context.length - 1 - n] : text[n] === context[n])) n++;
  return n;
}

/**
 * The description cut into blocks the pane draws one by one (so a comment's card sits under its paragraph): split on
 * blank lines outside a code fence or a `<details>` fold, each with its plain words.
 */
export function descriptionBlocks(body: string): { source: string; plain: string }[] {
  const lines = bodyMarkdown(body).split("\n");
  const out: string[][] = []; let cur: string[] = [];
  let fence: string | null = null; let details = 0;
  for (const line of lines) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) { cur.push(line); if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length) fence = null; continue; }
    if (f) { fence = f[1]!; cur.push(line); continue; }
    details += (line.match(/<details\b/gi) ?? []).length - (line.match(/<\/details\s*>/gi) ?? []).length;
    if (details < 0) details = 0;
    if (!line.trim() && !details) { if (cur.length) out.push(cur); cur = []; continue; }
    cur.push(line);
  }
  if (cur.length) out.push(cur);
  return out.map(l => { const source = l.join("\n"); return { source, plain: markdownText(source) }; });
}

/** Which block a quote ends in (-1: not in the description any more). */
export function blockOfQuote(blocks: readonly { plain: string }[], q: Quote): number {
  const joined = blocks.map(b => fold(b.plain)).join(" ");
  const at = locateQuote(joined, q);
  if (at < 0) return -1;
  const end = at + fold(q.exact).length;
  let start = 0;
  for (let i = 0; i < blocks.length; i++) {
    const len = fold(blocks[i]!.plain).length;
    if (end <= start + len) return i;
    start += len + 1;
  }
  return blocks.length - 1;
}

/** Which block holds an image (by its source as the body writes it); -1 when it isn't in the description any more. */
export const blockOfImage = (blocks: readonly { source: string }[], src: string): number => blocks.findIndex(b => b.source.includes(src));

// ---------- the body GitHub gets ----------

/** A quote as Markdown: every line under `> ` (GitHub's Quote reply). */
export const quoteMarkdown = (exact: string) => exact.trim().split("\n").map(l => l.trim() ? `> ${l.trimEnd()}` : ">").join("\n");
export const REVIEW_RULE = "\n\n---\n\n";

/** A comment's place in the description (folded offset), or -1 when its text or image isn't there any more. */
export function placeIn(c: Pick<ReviewComment, "quote" | "image">, description: string, text = descriptionText(description)): number {
  if (c.quote) return locateQuote(text, c.quote);
  const img = c.image ? imageIn(description, c.image) : null;
  return img ? img.at : -1;
}

/** The comments in description order (a quote or image no longer there goes last, oldest first). */
export function inDescriptionOrder<C extends Pick<ReviewComment, "quote" | "image" | "at">>(comments: readonly C[], description: string): C[] {
  const text = descriptionText(description);
  const at = new Map(comments.map(c => [c, placeIn(c, description, text)] as const));
  return [...comments].sort((a, b) => {
    const x = at.get(a)!; const y = at.get(b)!;
    if (x < 0 || y < 0) return x < 0 && y < 0 ? a.at - b.at : x < 0 ? 1 : -1;
    return x - y || a.at - b.at;
  });
}

// ---------- images ----------

/** The description's images in order: each one's place (1-based), alt words, source as written, and folded offset. */
export function descriptionImages(body: string): { index: number; alt: string; src: string; at: number }[] {
  const md = bodyMarkdown(body); const out: { index: number; alt: string; src: string; at: number }[] = [];
  for (let i = md.indexOf("!["); i >= 0 && out.length < REVIEW_IMAGES_MAX; i = md.indexOf("![", i + 2)) {
    if (i > 0 && md[i - 1] === "\\") continue;
    const img = imageAt(md, i); if (!img) continue;
    out.push({ index: out.length + 1, alt: img.alt, src: img.src, at: fold(markdownText(md.slice(0, i))).length });
  }
  return out;
}
/** Where a comment's image is now: found by its source (images move when the description changes), else null. */
export function imageIn(description: string, ref: Pick<ImageRef, "src">) {
  return descriptionImages(description).find(i => i.src === ref.src) ?? null;
}

const round = (n: number) => String(Math.round(n * 1000) / 1000);
/** Where a box sits, in plain words: "the top right", "the middle", "the left side". */
export function boxWhere(b: Box): string {
  const cx = b.x + b.w / 2; const cy = b.y + b.h / 2;
  const v = cy < 1 / 3 ? "top" : cy > 2 / 3 ? "bottom" : "middle";
  const h = cx < 1 / 3 ? "left" : cx > 2 / 3 ? "right" : "center";
  if (v === "middle") return h === "center" ? "the middle" : `the ${h} side`;
  return `the ${v} ${h === "center" ? "middle" : h}`;
}
/** A box as words people can follow on github.com: "top right, about a third of the width". */
export function areaWords(b: Box): string {
  if (b.w >= 0.9 && b.h >= 0.9) return "most of the image";
  const size = b.w < 0.2 ? "a small area" : b.w < 0.42 ? "about a third of the width" : b.w < 0.6 ? "about half the width" : b.w < 0.9 ? "most of the width" : "the full width";
  return `${boxWhere(b).replace(/^the /, "")}, ${size}`;
}
/** A box kept inside the image (a drag past the edge stops at it); null when it is too small to mean an area. */
export function fitBox(b: Box): Box | null {
  const x = Math.min(Math.max(b.x, 0), 1); const y = Math.min(Math.max(b.y, 0), 1);
  const w = Math.min(Math.max(b.w, 0), 1 - x); const h = Math.min(Math.max(b.h, 0), 1 - y);
  return w < 0.01 || h < 0.01 ? null : { x, y, w, h };
}
/** The hidden marker Follow-up reads back to draw the box (GitHub doesn't show HTML comments). */
export const boxMarker = (image: number, box?: Box) =>
  `<!-- follow-up:box v1 image=${image}${box ? ` x=${round(box.x)} y=${round(box.y)} w=${round(box.w)} h=${round(box.h)}` : ""} -->`;
const MARKER = /<!--\s*follow-up:box v1 image=(\d+)(?: x=([\d.]+) y=([\d.]+) w=([\d.]+) h=([\d.]+))?\s*-->/;
export function parseBoxMarker(text: string): { image: number; box?: Box } | null {
  const m = MARKER.exec(text); if (!m) return null;
  const [image, x, y, w, h] = m.slice(1).map(Number) as [number, ...number[]];
  // Without its four numbers it is the whole image.
  const { data } = boxSchema.safeParse({ x, y, w, h });
  return data ? { image, box: data } : { image };
}
const unattr = (s: string) => s.replace(/&lt;/g, "<").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
/** The tag `imageSection` writes: its source, its alt, and the image's own source where another picture stands. */
const IMAGE = /<img src="([^"]+)"[^>]*? alt="([^"]*)"(?: data-from="([^"]+)")?>/;
/**
 * An image section read back, or null for any other text. `src` is the description's image, on which the pane draws the
 * box itself; `at`, the picture the comment shows (the same, or one with the box in it already), is for when that image is
 * gone from the description. Only what `imageSection` added goes: the place in a drawn picture's alt, or else the lead
 * before the words. One like it that the developer or the image's author wrote stays.
 */
function readImage(text: string) {
  const marker = parseBoxMarker(text), img = IMAGE.exec(text); if (!marker || !img) return null;
  const [, at, shown, from] = img.map(s => s && unattr(s)), alt = from ? shown!.replace(/ ?\(red box: [^(]*$/, "") : shown!, words = text.replace(img[0], "").replace(MARKER, "").trim();
  return { ...marker, src: from ?? at!, at: at!, alt, words: alt === shown ? drawnWords(words) : words };
}
/** The width the image is embedded at in a review body. */
export const REVIEW_IMAGE_WIDTH = 360;
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
/** The alt of a picture with its box drawn in: the image's own, then where the box is. */
const drawnAlt = (alt: string, box: Box) => `${alt} (red box: ${areaWords(box)})`.trim();
/** What the images of comments say of a picture made for them on Submit: `drawn`, where the image with the box in it is (server/box-picture.ts). */
export type SentImage = ImageRef & { drawn?: string };
/**
 * One image comment's section: the image again (its own source, small), the box in words, the words, the marker. With
 * `drawn` that picture shows the place, so the words follow it directly; its alt says the place to whoever reads the text
 * (`drawnAlt`), and the tag keeps the image's own source in `data-from`, which GitHub leaves out of the page.
 */
export function imageSection(image: SentImage, words: string, index = image.index): string {
  if (image.drawn && image.box) return `<img src="${attr(image.drawn)}" width="${REVIEW_IMAGE_WIDTH}" alt="${attr(drawnAlt(image.alt, image.box))}" data-from="${attr(image.src)}">\n\n${words.trim()}\n${boxMarker(index, image.box)}`;
  const lead = image.box ? `**In the image above, ${areaWords(image.box)}:**` : "**On the image above:**";
  return `<img src="${attr(image.src)}" width="${REVIEW_IMAGE_WIDTH}" alt="${attr(image.alt)}">\n\n${lead} ${words.trim()}\n${boxMarker(index, image.box)}`;
}
/** A description image embedded again as GitLab markdown (its own upload, unchanged): a box on it goes in words. */
export const originalImage = (image: Pick<ImageRef, "alt" | "src">) => `![${image.alt.replace(/[[\]\n]/g, " ").trim()}](${image.src})`;
/**
 * One comment as a GitLab draft note (invariants 410, 411): a quote and the words, or an image comment. With `uploaded`
 * (GitLab markdown for the image) and a box: `drawn`, the PNG with its box drawn into it, has the place in its alt and the words right after it;
 * otherwise (the original image, a type Follow-up doesn't draw on) "In the image above", the box only in words. Without
 * `uploaded` (not one of the project's uploads, or a whole-image comment) it is the GitHub section (the image again from
 * its own source, the area in words). Every image note keeps Follow-up's marker.
 */
export function gitlabNote(c: Pick<ReviewComment, "quote" | "image" | "body">, index: number | undefined, uploaded?: string | null, drawn = true): string {
  if (!c.image) return `${quoteMarkdown(c.quote?.exact ?? "")}\n\n${c.body.trim()}`;
  if (uploaded && c.image.box) return `${drawn ? uploaded.replace(/^!\[[^\]]*\]/, () => `![${drawnAlt(c.image!.alt.replace(/[[\]\n]/g, " ").trim(), c.image!.box!)}]`) : uploaded}\n\n${drawn ? "" : `**In the image above (${areaWords(c.image.box)}):** `}${c.body.trim()}\n${boxMarker(index ?? c.image.index, c.image.box)}`;
  return imageSection(c.image, c.body, index ?? c.image.index);
}

/** "line 12", "lines 10–12". */
export const linesOf = (l: Pick<CodeLine, "line" | "from">) => l.from && l.from < l.line ? `lines ${l.from}–${l.line}` : `line ${l.line}`;

/** How a comment is named in the review box and the composer: its quote, or the image and where on it. */
export function commentWhere(c: Pick<ReviewComment, "quote" | "image" | "line" | "reply">): string {
  if (c.line) return `${c.line.path} ${linesOf(c.line)}`;
  if (c.reply) return "Reply";
  if (c.quote) return `“${fold(c.quote.exact)}”`;
  const { image } = c, alt = image?.alt, name = alt && !/^image$/i.test(alt) ? alt : `Image ${image?.index ?? ""}`.trim();
  return `${name} · ${image?.box ? `box at ${boxWhere(image.box)}` : "whole image"}`;
}

// ---------- reading a sent review back ----------

export type ReviewSection =
  | { kind: "text"; markdown: string }
  | { kind: "quote"; quote: string; words: string }
  | { kind: "box"; image: number; src: string; alt: string; box?: Box; words: string; at: string };
/**
 * A submitted review's body as sections the pane draws: Follow-up's image sections (read by their marker) draw the
 * box on the image, a quoted section can jump to its place in the description, anything else is plain Markdown.
 */
/** A box section's words without their lead ("**In the image above, the top right:**"): the pane draws the box itself. */
export const drawnWords = (words: string) => words.replace(/^\*\*(In|On) the (image|box drawn) above[^*]*:\*\*\s*/, "");

export function reviewSections(body: string): ReviewSection[] {
  return body.split(/\n\n---\n\n/).map((part): ReviewSection => {
    const img = readImage(part);
    if (img) return { kind: "box", ...img };
    const lines = part.split("\n"); let n = 0;
    while (n < lines.length && /^>/.test(lines[n]!)) n++;
    if (n && n < lines.length) return { kind: "quote", quote: lines.slice(0, n).map(l => l.replace(/^> ?/, "")).join("\n").trim(), words: lines.slice(n).join("\n").trim() };
    return { kind: "text", markdown: part.trim() };
  }).filter(s => s.kind !== "text" || s.markdown);
}

/**
 * The review's body as GitHub gets it (design §1, option A): the summary, then one section per comment in description
 * order (the quote, then the words), rules between. A pending review's own body (started on github.com) follows the
 * summary, so nothing written there is lost.
 */
export function reviewBody(summary: string, comments: readonly Pick<ReviewComment, "quote" | "image" | "body" | "at">[], description: string, pendingBody = ""): string {
  const section = (c: Pick<ReviewComment, "quote" | "image" | "body">) => c.image
    ? imageSection(c.image, c.body, imageIn(description, c.image)?.index ?? c.image.index)
    : `${quoteMarkdown(c.quote?.exact ?? "")}\n\n${c.body.trim()}`;
  const parts = [summary.trim(), pendingBody.trim(), ...inDescriptionOrder(comments, description).map(section)].filter(Boolean);
  return parts.join(REVIEW_RULE);
}

/**
 * What GitLab gets on Submit, for pr_review's plan (invariant 410): each draft note in description order (a box on one of
 * the project's uploads goes as that image with the box drawn on it, uploaded first), then the one publish: the summary,
 * the reviewer state, the drafts it takes, and Approve pinned to the head.
 */
export function gitlabPlanBody(repo: string, summary: string, comments: readonly Pick<ReviewComment, "quote" | "image" | "body" | "at">[], description: string, event: ReviewEvent, theirs = 0): string {
  const notes = inDescriptionOrder(comments, description).map((c, i) => {
    // Only a PNG gets the box drawn in (read on Submit; the plan goes by its name), anything else is embedded as it is.
    const upload = c.image?.box && gitlabUpload(repo, c.image.src);
    const drawn = !!upload && /\.png$/i.test(c.image!.src);
    const shown = upload ? drawn ? "![the image with the box drawn on it](uploaded on Submit)" : originalImage(c.image!) : null;
    return `Note ${i + 1} (its own discussion):\n${gitlabNote(c, c.image ? imageIn(description, c.image)?.index : undefined, shown, drawn)}`;
  });
  const state = event === "comment" ? "reviewed" : event === "request_changes" ? "requested_changes" : null;
  const publish = [`Publish ${comments.length} ${comments.length === 1 ? "note" : "notes"}${theirs ? ` and the ${theirs} you started on GitLab` : ""}`,
    summary.trim() ? `with the summary:\n${summary.trim()}` : "with no summary", state ? `reviewer state: ${state}` : "", event === "approve" ? "then approve, pinned to the head you saw" : ""].filter(Boolean).join("; ");
  return [...notes, publish].join(REVIEW_RULE);
}

// ---------- description comments as resolvable threads (invariant 1122) ----------

/**
 * GitHub resolves only threads on files, and "require conversation resolution" counts only those, so each comment on the
 * description or one of its images is sent as its own file-level thread (`subjectType: FILE`, no line) in the review.
 * The hidden marker lets Follow-up draw the thread back at its place in the description.
 */
export const DESCRIPTION_MARKER = "<!-- follow-up:description v1 -->";
const NO_GENERAL = "GitHub has no resolvable general comments, so it sits on the first changed file.";
export const FROM_DESCRIPTION = "From the description:";
/** One changed file as Submit reads it: its path and GitHub's change word. */
export type DiffFile = { path: string; change?: string };

/** The changed file a description image is (its link names the file's path), or null. The longest path wins. */
export function imageFile(src: string, files: readonly DiffFile[]): string | null {
  let s = src.split(/[?#]/)[0] ?? "";
  try { s = decodeURI(s); } catch { /* a bad escape stays as written */ }
  s = s.replace(/^\.\//, "");
  let best: string | null = null;
  for (const f of files) if (f.path && (s === f.path || s.endsWith(`/${f.path}`)) && (!best || f.path.length > best.length)) best = f.path;
  return best;
}
/**
 * The file a comment's thread sits on: an image that is a changed file sits on that file (`own`), anything else on the
 * first changed file in diff order that still exists (a removed file only when nothing else changed). Null: no files,
 * the review's body carries it as before.
 */
export function threadFile(c: Pick<ReviewComment, "image">, files: readonly DiffFile[]): { path: string; own: boolean } | null {
  if (!files.length) return null;
  const own = c.image ? imageFile(c.image.src, files) : null;
  if (own) return { path: own, own: true };
  return { path: (files.find(f => f.change !== "removed") ?? files[0]!).path, own: false };
}
/** A description comment's thread body: what it is about and why it sits on this file, the quote labelled, the words, the marker. */
export function threadBody(c: Pick<ReviewComment, "quote" | "image" | "body">, file: { own: boolean }, index?: number): string {
  if (c.image) {
    const lead = file.own ? "**On this image, as the PR description shows it.**" : `**On an image in the PR description, not on this file.** ${NO_GENERAL}`;
    return `${lead}\n\n${imageSection(c.image, c.body, index ?? c.image.index)}\n${DESCRIPTION_MARKER}`;
  }
  return `**On the PR description, not on this file.** ${NO_GENERAL}\n\n**${FROM_DESCRIPTION}**\n${quoteMarkdown(c.quote?.exact ?? "")}\n\n${c.body.trim()}\n${DESCRIPTION_MARKER}`;
}
/** What GitHub gets for one comment: a thread on a file or on lines of its diff, or an answer in the thread `reply`. */
export type OutThread = { path: string; body: string; line?: number; from?: number; side?: CodeLine["side"]; reply?: string };
/** Each comment with its thread, the description's in its order first. One on the description needs a changed file to sit on; without any the review's body carries it. */
export function outThreads<C extends Pick<ReviewComment, "quote" | "image" | "line" | "reply" | "body" | "at">>(comments: readonly C[], description: string, files: readonly DiffFile[]): { c: C; t: OutThread }[] {
  return inDescriptionOrder(comments, description).flatMap(c => {
    if (c.reply) return [{ c, t: { path: "", body: c.body.trim(), reply: c.reply } }];
    if (c.line) return [{ c, t: { path: c.line.path, body: c.body.trim(), line: c.line.line, ...(c.line.from && c.line.from < c.line.line ? { from: c.line.from } : {}), side: c.line.side } }];
    const f = threadFile(c, files);
    return f ? [{ c, t: { path: f.path, body: threadBody(c, f, c.image ? imageIn(description, c.image)?.index : undefined) } }] : [];
  });
}
/** A comment on a pending review on GitHub, as Submit reads it: `line` as it was written, `replyTo` the first comment of the thread it answers in. */
export type WaitingComment = { id: string; body: string; path: string; line: number | null; replyTo: string | null };
/** The comments with those marked `sent` on the pending review `id` by an older version, which kept no id of them there: the same words on the same file, each taken once. */
export function foundWaiting<C extends Pick<ReviewComment, "quote" | "image" | "line" | "reply" | "body" | "at" | "sent" | "sentId">>(comments: readonly C[], id: string, there: readonly WaitingComment[], description: string, files: readonly DiffFile[]): C[] {
  const words = (b: string) => b.replace(/\r\n?/g, "\n").trim(), left = there.filter(w => !comments.some(c => c.sent === id && c.sentId === w.id));
  const hit = new Map(outThreads(comments.filter(c => c.sent === id && !c.sentId), description, files).flatMap(({ c, t }) => {
    const i = left.findIndex(w => words(w.body) === words(t.body) && w.path === t.path && !w.replyTo);
    return i < 0 ? [] : [[c, left.splice(i, 1)[0]!.id] as const];
  }));
  return comments.map(c => hit.has(c) ? { ...c, sentId: hit.get(c)! } : c);
}

export type DescriptionThread = { quote?: string; image?: { index: number; src: string; alt: string; box?: Box }; words: string };
/** A thread Follow-up sent for the description, read back from its first comment; null for any other thread. */
export function descriptionThread(body: string): DescriptionThread | null {
  if (!body.includes(DESCRIPTION_MARKER)) return null;
  const rest = body.replace(DESCRIPTION_MARKER, "").trim().replace(/^\*\*On [^*\n]*\*\*[^\n]*\n+/, "");
  const img = readImage(rest);
  if (img) return { image: { ...img, index: img.image }, words: img.words };
  const m = new RegExp(`^\\*\\*${FROM_DESCRIPTION}\\*\\*\\n((?:>[^\\n]*(?:\\n|$))+)`).exec(rest);
  if (!m) return { words: rest };
  return { quote: m[1]!.split("\n").map(l => l.replace(/^> ?/, "")).join("\n").trim(), words: rest.slice(m[0].length).trim() };
}

/** Which description block a sent thread belongs under (-1: its text or image isn't in the description any more). */
export function blockOfThread(blocks: readonly { source: string; plain: string }[], t: DescriptionThread): number {
  if (t.image) return blockOfImage(blocks, t.image.src);
  return t.quote ? blockOfQuote(blocks, { exact: t.quote, prefix: "", suffix: "" }) : -1;
}

/** What Undo sends to put a deleted comment back: its quote with its context, or its image and box, and its words. */
export function restoreAct(c: Pick<ReviewComment, "quote" | "image" | "line" | "reply" | "body">): Pick<ReviewAct, "op" | "quote" | "image" | "box" | "line" | "reply" | "head" | "body"> {
  if (c.line) { const { head, ...line } = c.line; return { op: "add", line, head, body: c.body }; }
  if (c.reply) return { op: "add", reply: c.reply, body: c.body };
  return c.image ? { op: "add", image: c.image.index, ...(c.image.box ? { box: c.image.box } : {}), body: c.body } : { op: "add", quote: c.quote, body: c.body };
}
/** Where the composer keeps its words: per PR and per quote, so Esc keeps a draft and the same quote brings it back. */
export const composeKey = (key: string, q: Pick<Quote, "exact" | "prefix" | "suffix">) => `pr-review:${key}:compose:${fold(q.prefix)}|${fold(q.exact).slice(0, 200)}|${fold(q.suffix)}`;

// ---------- refusals and words ----------

export type ReviewFacts = {
  key: string; event: ReviewEvent; mine: boolean | undefined; open: boolean;
  /** The head the review is pinned to, and the PR's head now. */ pinned: string; head: string;
  comments: number; onGithub: number; summary: string;
  /** Any verdict only on the commit seen (a held review, sent while the developer already reads the next PR). */ exact?: boolean;
  /** The commit of the developer's unsent review on GitHub, which this one would go in. */ startedOn?: string | undefined; /** Part of this review is on that one already. */ half?: boolean;
};
export const APPROVED_ALREADY = "You already approved this commit.";
/** An add or an edit that isn't done, as the page knows them again (`a-comment-says-what-it-changes`). */
export const ALREADY = "These very words were sent or deleted already. Press again to add them once more.";
export const GONE = "That comment isn't in this review any more: it was sent or deleted.";
/** A comment sent by itself while a review of the developer's is open on GitHub, which takes no other one then. */
export const OPEN_THERE = "You have a review open on GitHub: finish it there, or press Send all to send both.";
export const NEW_COMMITS = "Commits were pushed since you looked, so your review wasn't sent.";
/** Why comments on code can't go with a review of `head`: GitHub would put one written on another commit on whatever is at that line now. */
export function oldCode(comments: readonly Pick<ReviewComment, "line">[], head: string): string | null {
  const n = comments.filter(c => c.line && c.line.head !== head).length;
  return n ? `${n === 1 ? "A comment is" : `${n} comments are`} on code from an older commit. Look at ${n === 1 ? "it" : "them"} again first.` : null;
}
/**
 * The comments as they stand with the PR's base as it is now. Another base, on the same commit, starts the diff from another
 * file: a deleted line counted before that is nowhere known, so its comment reads as one from another commit and waits to be placed.
 */
export const onBase = <T extends Pick<ReviewComment, "line">>(comments: readonly T[], base: string | undefined): T[] =>
  comments.map(c => base !== undefined && c.line?.side === "old" && c.line.base !== base ? { ...c, line: { ...c.line, head: `${c.line.head.slice(0, 64)}-` } } : c);
/** GitHub sets a review's commit when it is started, and submitting it takes no other one. */
export const STARTED_EARLIER = "You have an unsent review on GitHub from an older commit, so this one wasn't sent. Send or discard that one on GitHub first.";
/** Why a review can't be sent like this, in plain words; null when it can. */
export function reviewRefusal(f: ReviewFacts): string | null {
  const repo = parsePrKey(f.key)?.repo ?? "";
  const lab = forgeOf(repo) === "gitlab"; const one = changeNoun([repo]).one;
  if (!f.open) return `This ${one} isn't open any more.`;
  // GitLab decides Approve itself: it is sent, and a refusal shows GitLab's own words (invariant 409). Its approvals
  // read (`user_can_approve`) is no answer: gitlab.com says false for an author it then lets approve.
  if (f.event === "approve" && !lab && f.mine) return "You can't approve your own pull request.";
  if (f.mine && f.event === "request_changes") return `You can't request changes on your own ${one}.`;
  if (f.exact && f.pinned !== f.head) return NEW_COMMITS;
  if ((f.exact || f.half) && f.startedOn !== undefined && f.startedOn !== f.head) return STARTED_EARLIER;
  if (f.event !== "comment" && f.pinned && f.head && f.pinned !== f.head) return "Commits were pushed since you looked. Read them first, or send it as Comment.";
  // GitHub needs words for Comment and Request changes.
  if (f.event !== "approve" && !f.comments && !f.onGithub && !f.summary.trim()) return "Write a comment or a summary first.";
  return null;
}

/** The toast after a review went: "Approved #2210 with 2 comments". */
export function sentWords(key: string, event: ReviewEvent, comments: number): string {
  const ref = parsePrKey(key) ? refOf(parsePrKey(key)!.repo, parsePrKey(key)!.number) : key;
  const verb = event === "approve" ? `Approved ${ref}` : event === "request_changes" ? `Asked for changes on ${ref}` : `Commented on ${ref}`;
  return comments ? `${verb} with ${comments} ${comments === 1 ? "comment" : "comments"}` : verb;
}
export { submitLabel, unsentWhy } from "./pr-inbox";
/**
 * The line under the review box's comments for comments the developer started on the forge itself, which go with this
 * review: GitHub's pending review, or GitLab's draft notes on a host before 19.7, whose publish sends all of them.
 */
export const startedOn = (repo: string, n: number) => `and ${n} ${n === 1 ? "comment" : "comments"} you started on ${changeNoun([repo]).site}`;
/** What the review box starts on: Approve where the developer's review is asked, Comment on their own PR. */
export const startEvent = (o: { mine: boolean; review: boolean }): ReviewEvent => o.mine ? "comment" : o.review ? "approve" : "comment";

/** A draft as the pane and pr_detail see it: each comment says whether its quote is still in the description. */
export function reviewView(key: string, d: ReviewDraft | undefined, description: string | null, onGithub = 0): ReviewView {
  const text = description === null ? null : descriptionText(description);
  return {
    key, summary: d?.summary ?? "", head: d?.head ?? "", onGithub,
    comments: inDescriptionOrder(d?.comments ?? [], description ?? "").map(c => {
      if (text === null || c.line || c.reply) return { ...c, found: true };
      if (!c.image) return { ...c, found: !!c.quote && locateQuote(text, c.quote) >= 0 };
      // An image keeps its comment when it moves; its place follows it.
      const now = imageIn(description!, c.image);
      return { ...c, ...(now ? { image: { ...c.image, index: now.index } } : {}), found: !!now };
    }),
  };
}

/** pr_detail's `review`: the unsent comments and summary, bounded. */
export function reviewForAgent(v: ReviewView) {
  return {
    comments: v.comments.map(c => ({ id: c.id,
      ...(c.quote ? { quote: c.quote.exact.length > 300 ? `${c.quote.exact.slice(0, 300)}…` : c.quote.exact } : {}),
      ...(c.line ? { path: c.line.path, line: c.line.line, ...(c.line.from ? { from: c.line.from } : {}), side: c.line.side, commit: c.line.head } : {}), ...(c.reply ? { thread: c.reply } : {}),
      ...(c.image ? { image: c.image.index, alt: c.image.alt, ...(c.image.box ? { box: c.image.box, area: areaWords(c.image.box) } : { area: "the whole image" }) } : {}),
      body: c.body.length > 1500 ? `${c.body.slice(0, 1500)}…` : c.body, by: c.by,
      ...(c.alone ? { byItself: { state: c.alone.state, ...(c.alone.state === "held" ? { undoLeftMs: c.alone.left } : {}), ...(c.alone.why ? { why: c.alone.why } : {}) } } : {}),
      ...(c.found ? {} : { gone: c.image ? `This image (${c.image.alt}) isn't in the description anymore; it still sends with its image.` : "This text isn't in the description anymore; it still sends with its quote." }) })),
    summary: v.summary, onGithub: v.onGithub, ...(v.unread ? { onGithubKnown: false } : {}),
    ...(v.held ? { held: { state: v.held.state, event: v.held.event, ...(v.held.state === "held" ? { undoLeftMs: v.held.left } : {}), ...(v.held.why ? { why: v.held.why } : {}), ...(v.held.url ? { url: v.held.url } : {}) } } : {}),
  };
}
