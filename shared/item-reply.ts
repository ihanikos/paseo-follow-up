import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import type { Alert } from "./alerts";
import type { NeedItem } from "./attention";
import { isArchiveReview } from "./archive-review";
import { ASSISTANT_KEY } from "./assistant-key";
import type { Workspace } from "./model";
import { clipText } from "./clip-text";
import { isSecretRowKey, SECRET_SOURCE } from "./secret-requests";
import { groupNeeds } from "./needs-group";
import { allQuestions } from "./outside-run";
import { sameRef } from "./linear-queue";

/**
 * A Reply on anything put in front of the developer (everything-in-needs-you-takes-a-reply, docs/needs-you.md#reply-to-anything):
 * every kind of Needs-you row and every card an agent shows. The words go to the agent that can answer, with the item's
 * title, kind and id, through the message queue; the item stays as it is and says "You replied".
 *
 * A reply settles an item only where words are its answer, and those have their own path, never this one:
 * - a stored question (Something else, Reply instead) and an agent's end-of-turn card (follow.brief-action `reply`);
 * - a permission ask: the agent is blocked until Allow or Deny, so its Reply is "Deny and reply": the denial, then the
 *   words as a message here (`permission`), since only some providers pass a denial's own words on to the agent.
 * Everything else needs its own action (a value, a merge, an approval), which words can't stand in for.
 *
 * Pure: `replyRecipient` is the one place that says who gets the words; the worker sends (server/item-reply.ts).
 */

/** Who a row's words go to. `answer`: the row has its own Reply that settles it, so it never gets this one. */
type Route = "answer" | "main" | "named" | "run" | "asker";
/**
 * Every kind of Needs-you row. The Record is the guard: a new kind doesn't compile until it says who answers.
 * `what`: the kind in the message's words.
 */
export const REPLY_ROUTES: Record<NeedItem["kind"], { to: Route; what: string }> = {
  question: { to: "answer", what: "question" },
  hold: { to: "main", what: "follow-up is paused" },
  retry: { to: "main", what: "a message that didn't finish" },
  capped: { to: "main", what: "a repair that keeps failing" },
  person: { to: "main", what: "waiting on someone else" },
  finish: { to: "main", what: "the finish check" },
  send: { to: "main", what: "work waiting to be sent" },
  stuck: { to: "run", what: "a stuck item" },
  alert: { to: "named", what: "a request" },
  answer: { to: "asker", what: "an answer that may not have arrived" },
  check: { to: "main", what: "a PR action to check" },
  message: { to: "main", what: "a message that didn't go out" },
  merge: { to: "main", what: "a PR ready to merge" },
  reviewers: { to: "main", what: "a PR without reviewers" },
  group: { to: "main", what: "PRs without reviewers" },
};
/** Whether this row draws the shared Reply; false only where the row's own Reply answers it. */
export const takesReply = (kind: NeedItem["kind"]) => REPLY_ROUTES[kind].to !== "answer";

/** As long as a reply box takes in practice: the boxes beside a card send through here too. */
export const REPLY_MAX = 8000;
export const replyTargetSchema = lazySchema(() => { const id = z.string().min(1).max(400); return z.union([
  /** A workspace's Needs-you row, by its key. */
  z.strictObject({ workspaceId: id, key: id }),
  /** A Home row with no workspace, `<source>/<key>`. */
  z.strictObject({ alert: id }),
  /** A "Nobody's on it" row: an issue with no workspace, by its `issueRef`. */
  z.strictObject({ issue: id }),
  /** One task of the Still needed? row. */
  z.strictObject({ workspaceId: id, task: id }),
  /** A card an agent shows (show_card). */
  z.strictObject({ workspaceId: id, card: id }),
  /** A permission ask just denied: what it wanted to do, and its request (many asks share one title). The developer's only. */
  z.strictObject({ agentId: id, permission: z.string().trim().min(1).max(400), request: id.optional() }),
]); });
export type ReplyTarget = z.infer<typeof replyTargetSchema>;
/** Whether images can go with a Reply (follow.image-support): asked about the item, so the worker checks the agent a send would reach. */
export const replyImageTargetSchema = lazySchema(() => z.strictObject({ kind: z.literal("reply"), about: replyTargetSchema }));
export type ReplyImageTarget = z.infer<typeof replyImageTargetSchema>;

/** What a "Nobody's on it" row is called everywhere (its Reply, mark, draft and Remove): its `ref`, which names its organization, else its key. */
export const issueRef = (n: { key: string; ref?: string }): string => n.ref ?? n.key;
/** What the same row was called before: by its bare key (an older version or app), or with no organization while nothing linked it. */
export const oldIssueRefs = (n: { key: string; ref?: string }): string[] => [n.key, `/${n.key.toUpperCase()}`].filter(x => x !== issueRef(n));
/** Whether no other row shown has its key: only then can what was kept under an old name be about it alone. */
export const onlyOfKey = (n: { key: string }, rows: readonly { key: string }[]): boolean => rows.filter(x => x.key.toUpperCase() === n.key.toUpperCase()).length === 1;
/** One key per item, for its mark and its draft. */
export const replyKey = (t: ReplyTarget): string =>
  "alert" in t ? t.alert : "issue" in t ? `issue:${t.issue}` : "permission" in t ? `permission:${t.request ?? t.permission}` : "key" in t ? t.key : "task" in t ? `task:${t.task}` : `card:${t.card}`;
/** Drafts under this prefix stay in memory (client/question-draft.ts): a row with a secret field may get a key typed in its Reply. */
export const MEMORY_DRAFT = "secret-reply:";
const REPLY_DRAFT = "reply:";
export const replyDraftKey = (t: ReplyTarget, secret = false) =>
  `${secret ? MEMORY_DRAFT : REPLY_DRAFT}${"workspaceId" in t ? t.workspaceId : "agentId" in t ? t.agentId : "home"}:${replyKey(t)}`;
/** The most words a draft keeps, when it is a Reply's: the field's own limit, so nothing typed is cut. */
export const replyDraftMax = (key: string) => key.startsWith(REPLY_DRAFT) || key.startsWith(MEMORY_DRAFT) ? REPLY_MAX : undefined;

/** The developer's replies a workspace remembers, newest kept: when, and the title it was about (a key's next item is a new one). */
export const REPLIES_KEPT = 50;
export const repliesSchema = lazySchema(() => z.record(z.string(), z.object({ at: z.string(), title: z.string().max(400) })));
export type Replies = z.infer<typeof repliesSchema>;
export function withReply(held: Replies | undefined, key: string, title: string, at: string): Replies {
  const rest = Object.entries(held ?? {}).filter(([k]) => k !== key).sort((a, b) => a[1].at.localeCompare(b[1].at)).slice(-(REPLIES_KEPT - 1));
  return Object.fromEntries([...rest, [key, { at, title: clipText(title, 400) }]]);
}
/** When the developer replied to this item, or null. */
export const repliedAt = (held: Replies | undefined, key: string, title: string): string | null => {
  const r = held?.[key];
  return r && r.title === clipText(title, 400) ? r.at : null;
};

export type ReplyWorld = {
  /** Every record that holds asks: the followed workspaces and the Assistant's own (questionHolders). */
  workspaces: readonly Workspace[];
  /** The Home rows as shown (approvals, still needed, other plugins', the sources invite). */
  home: readonly Alert[];
  /** The "Nobody's on it" rows as shown. */
  issues: readonly { key: string; ref?: string; title: string; reasons: readonly { line: string; source: string }[] }[];
  /** The rows of a workspace or of the Assistant's record, dismissed ones left out (shared/attention.ts liveNeedItems). */
  items: (w: Workspace) => readonly NeedItem[];
  /** The Assistant's agent, when it runs. */
  assistant: string | null;
  /** The agent exists and isn't archived, so it can take a message. */
  alive: (agentId: string) => boolean;
  /** A card by id, whole workspace's cards and the Assistant's own (`assistant`). */
  card: (workspaceId: string, id: string) => { title: string; by: string } | null;
};
export type ReplyTo = {
  agentId: string; workspaceId: string | null;
  title: string; what: string;
  /** What the item says, for one the agent didn't write. */ says: string | null;
  /** The secret this row's field takes (`name`: what it's called): the words are checked for a key first. */ secret: { name: string | null } | null;
};
const GONE = "This item already left Needs you, so nothing was sent. The list is up to date now.";
const NOBODY = "No agent is behind this item and the Assistant is off, so nobody would read a reply.";

/** The Assistant answers a Home row that names no agent of its own (or one that is gone). */
const homeAgent = (a: Pick<Alert, "agentId">, x: Pick<ReplyWorld, "assistant" | "alive">) => a.agentId && x.alive(a.agentId) ? a.agentId : x.assistant;
/** Whether a Home row can be answered: what draws its Reply. */
export const homeReplies = (a: Pick<Alert, "agentId" | "tasks">, x: Pick<ReplyWorld, "assistant" | "alive">): boolean => !!a.tasks || !!homeAgent(a, x);

const alertWhat = (a: { source: string; key: string }) => a.source !== SECRET_SOURCE ? `a request from the ${a.source} plugin`
  : isSecretRowKey(a.key) ? "your secret request" : a.key.startsWith("approval/") ? "your request to install or start something" : isArchiveReview(a) ? "the weekly archive review; archive_review shows it" : "a suggestion from Follow-up";

/** Who gets the words about `target`, and what they're told it is about; `{ refusal }` when it is gone or nobody can answer. */
export function replyRecipient(target: ReplyTarget, x: ReplyWorld): ReplyTo | { refusal: string } {
  if ("alert" in target) {
    const a = x.home.find(a => `${a.source}/${a.key}` === target.alert);
    if (!a) return { refusal: GONE };
    if (a.tasks) return { refusal: "Reply to one of its tasks." };
    const agentId = homeAgent(a, x);
    if (!agentId) return { refusal: NOBODY };
    return { agentId, workspaceId: null, title: a.title, what: alertWhat(a), says: a.detail, secret: a.action?.field?.secret ? { name: a.action.field.label } : null };
  }
  if ("issue" in target) {
    // A bare key (an agent's) means a row only while no other organization's row has it.
    const keyed = x.issues.filter(i => sameRef(i.key, target.issue));
    const i = x.issues.find(i => sameRef(issueRef(i), target.issue)) ?? (keyed.length === 1 ? keyed[0] : undefined);
    if (!i) return { refusal: GONE };
    if (!x.assistant) return { refusal: NOBODY };
    return { agentId: x.assistant, workspaceId: null, title: i.title, what: `issue ${i.key}, which nobody is working on`, says: i.reasons.map(r => `${r.line} (${r.source})`).join("; "), secret: null };
  }
  if ("permission" in target) return x.alive(target.agentId)
    ? { agentId: target.agentId, workspaceId: null, title: target.permission, what: "a permission you asked for, which I denied", says: null, secret: null }
    : { refusal: "That agent is gone, so nothing was sent." };
  // The Assistant's own cards live beside the workspaces (docs/assistant-cards.md).
  if ("card" in target && target.workspaceId === "assistant") {
    const card = x.card(target.workspaceId, target.card);
    return !card ? { refusal: "This card is no longer shown." } : !x.assistant ? { refusal: NOBODY }
      : { agentId: x.assistant, workspaceId: null, title: card.title, what: "your card", says: null, secret: null };
  }
  const w = x.workspaces.find(w => w.id === target.workspaceId && w.enable_tracking && !w.archived);
  if (!w) return { refusal: GONE };
  // The Assistant's record (its own asks, invariant 1153) is answered by the Assistant that runs now, not the one that made it.
  const main = w.id === ASSISTANT_KEY ? x.assistant : w.mainAgentId;
  if (!main) return { refusal: NOBODY };
  const first = (...ids: (string | null | undefined)[]) => ids.find((i): i is string => !!i && x.alive(i)) ?? main;
  if ("card" in target) {
    const card = x.card(w.id, target.card);
    if (!card) return { refusal: "This card is no longer shown." };
    const agentId = first(card.by);
    return { agentId, workspaceId: w.id, title: card.title, what: agentId === card.by ? "your card" : "a card in this workspace", says: null, secret: null };
  }
  if ("task" in target) {
    const o = w.obligations.find(o => o.id === target.task);
    return o ? { agentId: first(), workspaceId: w.id, title: o.title, what: "an old task: is it still needed", says: null, secret: null } : { refusal: GONE };
  }
  const live = x.items(w);
  const item = live.find(i => i.key === target.key) ?? groupNeeds(live).find(i => i.key === target.key);
  if (!item) return { refusal: GONE };
  const route = REPLY_ROUTES[item.kind];
  if (route.to === "answer") return { refusal: `${item.title} is a question: answer it with Something else and your words.` };
  const agentId = item.kind === "alert" ? first(item.agentId)
    : item.kind === "stuck" ? first(w.outsideRun?.agentId)
    : item.kind === "answer" ? first(allQuestions(w).find(q => q.id === item.questionId)?.askedBy)
    : first();
  return { agentId, workspaceId: w.id, title: item.title, what: item.kind === "alert" ? alertWhat({ source: item.source, key: item.alertKey }) : route.what,
    says: item.detail || null, secret: item.kind === "alert" && item.field?.secret ? { name: item.field.label } : null };
}

/**
 * The message the agent reads: what the words are about, by title, kind and id, so "why do you need this?" is clear
 * without a lookup, and that the item still waits, then the words as typed.
 */
export function replyMessage(target: ReplyTarget, to: Pick<ReplyTo, "title" | "what" | "says">, words: string): string {
  const title = clipText(to.title.replace(/\s+/g, " ").trim(), 160);
  if ("permission" in target) return `Denied: "${title}".\n${words.trim()}`;
  const own = "card" in target || to.what.startsWith("your ");
  const says = !own && to.says ? `It says: ${clipText(to.says.replace(/\s+/g, " ").trim(), 240)}\n` : "";
  const open = "card" in target ? "" : " It's still open.";
  return `Reply about "${title}" (${to.what}; ${"alert" in target ? `alert:${target.alert}` : replyKey(target)}).${open}\n${says}${words.trim()}`;
}

/** Why a reply holding a key isn't sent. Never quotes it. */
export const KEY_IN_REPLY = "That looks like the secret itself. A reply goes into the agent's chat, so it wasn't sent. Put the value in the row's own field instead.";
