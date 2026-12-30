/**
 * One Needs-you item per ask (invariant one-needs-you-item-per-ask). The shared rule every surface and the needs_you
 * tool read, so no surface can join two asks into one card or one line:
 *
 *  - A card shows only its own fields. A question card draws the question (title, options, background, links); the
 *    needs_you call that pointed at it adds nothing to it. Follow-up's own PR brief that folds into its Send or
 *    reviewers row is the same ask as that row, so it may ride on it (`carriesBriefWords`); an agent's never does.
 *  - One ask per needs_you. An ask that strings several things together ("Pick the format; add the two app scopes")
 *    is refused with the fix (`joinedAsks`, `joinedAskError`): ask one thing there, and make every other thing the
 *    developer must do its own task (update_obligation status=blocked need=action), which has its own card and Done.
 *  - A list of asks is a list of items: a surface that shows several asks draws each as its own row with its own
 *    move, never their titles joined into one line.
 */

/** Words that start a second ask after a comma ("…, then add the scopes"). */
const THEN = /,?\s+(?:and\s+)?then\s+/i;
/** A part that is the agent's own next step, not something for the developer: "I'll …", "I will …", "we'll …", "next I …". */
const OWN_STEP = /^(?:and\s+|then\s+|next\s+|after that\s+)*(?:i|we)(?:['\u2019](?:ll|m going to)|\s+will|\s+then|\s+can then)\b(?!\s+(?:need|want|ask|have|get|wait (?:for|on))\s+(?:you|your|the developer)\b)/i;
/** "1) … 2) …", "(1) … (2) …", "1. … 2. …" with at least two numbered parts. */
const NUMBERED = /(?:^|\s)\(?([1-9])[.)]\s+/g;

const words = (s: string) => s.trim().split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length;

/**
 * The separate asks one needs_you `ask` line holds, in order. One part means one ask. Split on a top-level ";", on
 * " + ", on "…, then …", and on a numbered list; a part needs two words to count, so "Q3; see notes" stays a pointer.
 * A done line ("Nothing needed. …") reports, it doesn't ask, so it is never split.
 */
export function joinedAsks(ask: string, kind?: string): string[] {
  const text = ask.trim();
  if (!text || kind === "done") return text ? [text] : [];
  const numbered = [...text.matchAll(NUMBERED)];
  let parts: string[];
  if (numbered.length >= 2 && numbered[0][1] === "1" && numbered[1][1] === "2") {
    parts = text.split(NUMBERED).filter((p, i) => i % 2 === 0).map(p => p.trim()).filter(Boolean);
    // The words before "1)" introduce the list ("Two things: 1) … 2) …"); they aren't an ask of their own.
    if (numbered[0].index! > 0) parts = parts.slice(1);
  } else {
    parts = text.split(/\s*;\s*|\s+\+\s+/).flatMap(p => p.split(THEN));
  }
  // The agent's own next step ("I'll send the sign-in next", "then I'll start it") tells the developer what comes, it
  // asks nothing of them: never a second ask (one-request-one-item; refusing it once made an agent file its ask anew).
  const asks = parts.map(p => p.trim().replace(/[.,]+$/, "")).filter(Boolean).filter(p => !OWN_STEP.test(p));
  return asks.length > 1 && asks.every(p => words(p) >= 2) ? asks : [text];
}

/** The refusal needs_you gives a joined ask: which asks it saw, and how to give each its own item. */
export function joinedAskError(asks: readonly string[]): string {
  const [first, ...rest] = asks;
  return `One ask per needs_you: this line holds ${asks.length} (${asks.map(a => JSON.stringify(a)).join(", ")}), and Needs you would show them as one card. `
    + `Put one in ask (${JSON.stringify(first)}). Make ${rest.length === 1 ? "the other" : "each other one"} its own item: a decision is an open question (ask_question, then questions=["Q…"]), `
    + "and anything the developer must do is a task (update_obligation status=blocked need=action), which gets its own card and Done.";
}

/** The refusal for `context` beside `questions`: a question card shows only that question. */
export const QUESTIONS_CONTEXT_ERROR = "questions show each question's own card, and a question card shows only that question, never this call's context. "
  + "Leave context out (the question already says what the developer needs to decide). Anything else the developer must do is its own task (update_obligation status=blocked need=action).";

/**
 * The refusal for url or path links beside `questions` alone (ask-links-reach-the-card): each question shows its own
 * card with its own links, so a link on this call would be on no card the developer sees.
 */
export const QUESTIONS_LINKS_ERROR = "questions show each question's own card with that question's own links, so links on this call would show nowhere. "
  + "Put the link on the question: ask_question with links and replaces=[\"Q…\"] (or link a card: links:[{card:id}]), then questions=[\"Q…\"]. A pr link may stay.";

/** What needs_you says when it folded the call into cards it found itself and the links or the text the agent gave aren't shown: a task's card takes them through its task. Null when nothing is missing: a repeat's text already on its card. */
export function foldedLinksNote(shown: readonly { id: string; taskId?: string | null; via?: string | null; text?: string }[], given: { links?: boolean; text?: string } = { links: true }): string | null {
  const without = given.text ? shown.filter(q => q.text !== given.text) : [], cards = given.links ? shown : without;
  if (!cards.length) return null;
  const names = [given.links && "links", without.length && "text"].filter(Boolean).join(" and "), args = [given.links && "links=[…]", without.length && "text=\"…\""].filter(Boolean).join(" ");
  const them = names === "text" ? "it" : "them";
  const how = cards.map(q => q.via === "task" && q.taskId ? `on ${q.id} with update_obligation id="${q.taskId}" status=blocked ${args}` : `on ${q.id} with ask_question ${names} and replaces=["${q.id}"]`);
  return `Shown as the question's own card, which shows only that question's ${names}: your ${names} ${names === "text" ? "isn't" : "aren't"} on it. Put ${them} ${how.join(", or ")}.`;
}

/** What needs_you kind=done says of the agent's older card that still asks (an-ask-can-be-taken-back). `doubt`: why Follow-up didn't close it by itself. */
export const standingCardNote = (ask: string, doubt: string | null): string => `Your earlier ask is still open in Needs you: "${ask}".${doubt ? ` Follow-up can't tell whether it is settled: ${doubt}` : ""} If it is done or no longer matters, call withdraw_question with id "card" and the reason; if they answered it in chat, record_answer with id "card". Else it stays.`;
/** What needs_you says when it folded the call into question cards it found itself (a pointer, a task card) and its context isn't shown. */
export const FOLDED_CONTEXT_NOTE = "Shown as the question's own card, which shows only that question: your context isn't on it. "
  + "If the context names something else the developer must do, make that its own task (update_obligation status=blocked need=action).";

/**
 * Whether a row a brief folded into may carry that brief's ask and context: only Follow-up's own brief about the same
 * PR (its reviewers or PR-event brief on the reviewers or Send row). An agent's needs_you never rides on another item's
 * card, and nothing rides on a question card.
 */
export function carriesBriefWords(item: { kind: string }, brief: { source?: string | null } | null | undefined): boolean {
  return !!brief && brief.source === "followup" && item.kind !== "question";
}

// ---------- one request, one item across sources (invariant one-request-one-item) ----------

/** Words an item's title uses for what to do, never for what it is about: "Sign in to", "failed", "again". */
const ACTION_WORDS = new Set("sign signin log login logged into the for and with your you from again failed needed needs need required requires approve allow trust connect reconnect finish open set setup please now this that card chat link server mcp access agent agents tools waiting wait pending authorize authorise auth".split(" "));
const wordSet = (s: string) => new Set(s.toLowerCase().replace(/[\u2019']/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean));
/** What an item names (a server, a service): its title's words left after the action words. "Sign in to Skyhost" names "skyhost". */
export const itemNames = (title: string): string[] => [...wordSet(title)].filter(w => w.length >= 3 && !ACTION_WORDS.has(w));

type CardShape = { id: string; via?: string | null; taskId?: string | null; askedBy: string | null; question: string; title: string; answer?: unknown; closed?: unknown };
/**
 * The blocked task card another plugin's item is about, or null (one-request-one-item). Deterministic and conservative:
 * the item names an agent; the card is an open card of a blocked task (`via: "task"`) that agent asked or whose task it
 * made; every word the item's title names (`itemNames`, e.g. the server "Skyhost") is in the card's ask (its question; the
 * task's title is too broad to count). Exactly one
 * such card, else none: two candidates are never a guess, and an item that names nothing but its action never matches.
 * The item then is that card: one Needs-you item with the card's id, Done and age, carrying the plugin's button.
 */
export function alertCard<Q extends CardShape>(alert: { agentId?: string | null; title: string }, questions: readonly Q[], tasks: readonly { id: string; createdBy?: string | null }[]): Q | null {
  if (!alert.agentId) return null;
  const names = itemNames(alert.title);
  if (!names.length) return null;
  const hits = questions.filter(q => {
    if (q.via !== "task" || !q.taskId || q.answer || q.closed) return false;
    if (q.askedBy !== alert.agentId && tasks.find(t => t.id === q.taskId)?.createdBy !== alert.agentId) return false;
    const theirs = wordSet(q.question);
    return names.every(n => theirs.has(n));
  });
  return hits.length === 1 ? hits[0] : null;
}
