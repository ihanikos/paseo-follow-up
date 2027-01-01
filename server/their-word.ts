import { NAMED_REF_IN_TEXT, parsePrKey, samePrKey } from "../shared/forge";
import { clipText } from "../shared/clip-text";
import { linkOf } from "../shared/link-end";
import { plainApostrophes } from "../shared/apostrophes";
import { onlyWork, plainNames, shortSteps } from "./step-words";

/**
 * the-assistant-acts-on-their-word: what Follow-up's own tools do for the Assistant only when the developer said so in
 * their own words. This is the rule for those words, and it is pure: `coveredBy` reads the developer's messages of this
 * turn, oldest first, and says for each target which message allows it. server/their-word-gate.ts reads the chat, uses
 * the words up and makes the card.
 *
 * A sentence counts only when every part of it can be read: an instruction with the act's own verb and what it is about,
 * a yes, or thanks. One part that can't, and the whole sentence allows nothing; after an instruction it takes it back.
 * Unsure is always a card.
 */
export type Verb = "merge" | "merge-when-ready" | "fast-track" | "approve" | "unapprove" | "review" | "request-changes" | "reply" | "close" | "archive" | "report" | StepVerb;
/** a-pr-step-needs-permission: the steps on a pull request that no other verb names. "open" is read and held by nothing; no words are read as "comment" (its text) or "update", so those are always a card. */
export type StepVerb = "open" | "ready" | "draft" | "ask-review" | "unask-review" | "label" | "unlabel" | "assign" | "unassign" | "retarget" | "resolve" | "reopen" | "comment" | "update";
export type Target = { kind: "pr" | "issue" | "workspace" | "report"; /** owner/repo#12, a workspace's id, a report's plan. */ key: string; name: string; url?: string };
export type Act = {
  verb: Verb; targets: readonly Target[];
  /** The target the others come along with: naming it and its stack covers them. */ top?: string;
  /** Every text that gets posted, whole. */ texts?: readonly string[];
  /** What goes along and can't be shown here, in one sentence: it is always a card. */ unseen?: string;
  /** Where the text goes, for the card. */ where?: string;
  /** Whom or what a step names: logins, labels, a branch. `also`: what else they may call it. */ names?: readonly { is: string; also?: readonly string[] }[];
  /** Whom each pull request asks, or the branch it goes to, by its key, where that isn't `names` for every one. */ each?: Readonly<Record<string, readonly string[]>>;
  /** What fits two people of the lists it was read from, as `foldName` writes it: it names neither. */ vague?: readonly string[];
  /** Every one of `names` is what the developer saved for this, so "add the reviewers" is enough. */ saved?: true;
  /** The call named nobody and `names` was filled in, so no setting allows it: the developer sees who it is. */ filled?: true;
  /**
   * One of several things on that target, each said once by the same words: a review thread. `since`: when its newest comment
   * was written, which words from before it are not about.
   */ part?: string; since?: number;
  /** Why an issue closes. */ reason?: "completed" | "not_planned" | "duplicate"; /** The issue it repeats. */ of?: number;
};
/** One message of theirs, with the Assistant's last message before it. `picked`: an option's words, not theirs: it can only take back. `maybe`: nobody can say they wrote it, so it only takes back too. */
export type Said = { id: string; text: string; before: string; /** Typed on a saved question: `before` is its title, then its question on the next line. */ card?: true; /** That message, when it wasn't finished yet as they wrote this: it allows nothing, and what it names still counts against. */ unseen?: string; picked?: true; maybe?: true; /** The prompt another agent started this one with: it takes nothing back either. */ brief?: true; /** Only heard (heard-words-allow-nothing); it is `maybe` too. */ heard?: true; /** From a Slack app that somebody else runs, who could have written it (`isUnproven`); it is `maybe` too. */ unproven?: true; /** When they sent it, in ms, or it arrived; absent when neither is known. */ at?: number; /** When they pressed Send, in ms; absent when only its arrival is known. */ sent?: number; /** The agent whose chat it is from, when several are read: "it" is about what was named there. */ chat?: string; /** The open pull requests of the agent it was written to, when that isn't the one asking: "it" is one of those. */ own?: readonly string[]; /** And the ones that left them (Known.ended). */ ended?: Known["ended"] };
export type Known = {
  /** Every workspace's title, on every host. */ workspaces: readonly { key: string; title: string }[];
  /** Every pull request known here. */ prs: readonly string[];
  /** Not every one could be read, so a number alone may be another one's. */ partial?: boolean;
  /**
   * For an agent that does the work itself: the open pull requests of its workspace. "It" can be the only one there, and
   * a sentence that is only about the work says nothing about a step.
   */
  own?: readonly string[];
  /** The ones that left that workspace's open ones (merged, closed, taken out), and when, in ms; null when nobody knows. */
  ended?: readonly { key: string; at: number | null }[];
};
export type Cover = { target: Target; /** The message that allows it. */ by: string | null; why: string; /** It named no pull request, so it is used up for every one. */ loose?: true };

const VERBS: readonly [RegExp, Verb][] = [
  [/^(?:turn on|enable|set|use) auto-?merge(?: (?:for|on))?\b/, "merge-when-ready"],
  [/^auto-?merge\b/, "merge-when-ready"],
  [/^fast-?track\b/, "fast-track"],
  [/^(?:merge|land)\b/, "merge"],
  [/^(?:unapprove|(?:remove|take back) (?:my|the) approval (?:on|of|from))\b/, "unapprove"],
  [/^approve\b/, "approve"],
  [/^(?:send|submit|post) (?:my|the|a|this|that) (?:review|comments?)(?: (?:on|to|for))?\b/, "review"],
  [/^request changes(?: on)?\b/, "request-changes"],
  [/^(?:reply|comment|answer)(?: (?:to|on))?\b/, "reply"],
  [/^(?:post|send) (?:my|the|a|this|that) reply(?: (?:to|on))?\b/, "reply"],
  [/^close\b/, "close"],
  [/^re-?open\b/, "reopen"],
  [/^archive\b/, "archive"],
  [/^(?:file|report|send) (?:the|this|that|my|a) (?:report|issue|bug)\b/, "report"],
  [/^(?:file|report)(?= (?:it|this|that)\b|$)/, "report"],
  // As server/step-words.ts writes them.
  [/^open-pr\b/, "open"], [/^mark-ready\b/, "ready"], [/^mark-draft\b/, "draft"], [/^ask-review\b/, "ask-review"], [/^unask-review\b/, "unask-review"],
  [/^add-label\b/, "label"], [/^drop-label\b/, "unlabel"], [/^add-assignee\b/, "assign"], [/^drop-assignee\b/, "unassign"], [/^set-base\b/, "retarget"],
  [/^resolve(?: (?:the|that|this) threads?(?: (?:on|in|of))?)?\b/, "resolve"],
];
const OPENER = /^(?:hey|hi|hello|ok(?:ay)?|yes|yep|yeah|yup|sure|great|cool|perfect|thanks|thank you|please|pls|also|now|just|go ahead and|go on and|go ahead|you can|you may|feel free to|let'?s|can you|could you|i want you to|i'?d like you to|assistant)\b[\s,:]*/;
/** "Can you" asks for it; "would you" and "will you" ask what it thinks. */
const POLITE = /^(?:(?:hey|hi|hello|ok(?:ay)?|yes|great|thanks|please|also|now)\b[\s,]*)*(?:can|could) you\b/;
const words = (s: string) => new Set(s.split(" "));
/** What may stand around the names: nothing here can change what is asked. */
const PLAIN = words("the this that these those them it both all of prs pr pull request requests issue issues workspace workspaces number please pls now today too also as well thanks thank you for me asap right away");
const POINTS = /^(?:it|this|that|these|those|them|both|all)$/;
const MANY = /\b(?:them|these|those|both|all|prs|requests|issues|workspaces)\b/;
const YES = /^(?:yes|yep|yeah|yup|sure|go ahead|go for it|do it|please do)$/;
const AGREES = /\b(?:yes|yep|yeah|yup|sure|go ahead)\b/;
/** Said beside an order, these change nothing about it. */
const KIND = words("thanks thank you thx ty cheers great good nice cool perfect awesome ok okay sure please pls now asap a lot so much very lgtm hi hey hello too also");
const PRAISE = /^(?:(?:\u0001\d+\u0001|it|this|that|they|these|those|both|everything|all)(?:'s|'re| is| are)? ?)*(?:looks? |all )?(?:good|great|fine|green|ready|approved|nice|done|perfect)(?: to (?:me|go)| now)?$/;
const EASY = /,?\s*\b(?:(?:there'?s )?no need to ask(?: me)?|without asking(?: me)?|no rush|no worries|no hurry)\b/g;
const NO = /\b(?:no|nope|nah|not|never|don'?t|do not|doesn'?t|isn'?t|won'?t|can'?t|cannot|shouldn'?t|wait|hold|stop|cancel|skip|leave|forget|undo|yet)\b/;
/** To an agent about its own pull request: "answer the review comments", "resolve the open threads". */
const REVIEWS = words("review comment comments thread threads open unresolved reviewer's reviewers' feedback");
/** What makes an instruction hang on something else. */
const HANGS = /\b(?:if|when|once|unless|until|till|before|after|while|but|only|except|first|later|tomorrow|tonight|soon|maybe|perhaps|assuming|provided|as long as|instead|without)\b/;
/** A question that asks for a time, and one that takes something back or into their own hands. */
/** One that names something else or asks what, when, how many or where leaves an earlier order as it is. */
const ASKS_FACT = /\u0001|^(?:(?:and|so|ok|okay) )*(?:what|when|how (?:long|many|much)|which|where)\b/;
/** "Is #12 broken?" and "why #12?" doubt the order about #12; "when is #12 done?" doesn't. */
const ASKS_WH = /^(?:(?:and|so|ok|okay) )*(?:what|when|how|which|where)\b/;
/** The Assistant asked for words: the answer is a text, whatever it says. */
const ASKS_TEXT = /^(?:\S+ ){0,3}?(?:what|how|which words)\b.*\b(?:say|tell|write|reply|answer|respond|call|name|title|message|text)\b/;
const ASKS_WHEN = /^(?:when|how long) (?:is|are|was|were|will|does|do|did|can)\b/, DOUBTS = /^(?:or|actually|hmm+|sorry|oops)\b|\b(?:let me|i'?ll|i will|i can|myself|a (?:minute|min|sec|second|moment))\b/;
/** A no that is only about what it names: "don't archive Login", "not #13 yet". */
const ONLY_THAT = /^(?:(?:and|but|please|pls|also|ok|okay) )*(?:don'?t|do not|never|not|leave|skip)\b(.*)$/;
const READY = /\s*,?\s*\b(?:when|once|as soon as|after|if) (?:(?:(?:it|they|that|everything|all)(?:'s|'re| is| are)|(?:the |all )?(?:checks?|ci|tests?)(?: is| are| have)?) ?)?(?:(?:all|pass(?:es|ed)?|green|ready|done|approved|and|goes|go|turns?)\b ?)+\s*$/;
const TELL_ME = /\s*(?:,|\band\b)?\s*\b(?:(?:tell|ping|message|notify) me|let me know)\b(?!.*(?:,|\b(?:and|or|but|before|first|unless|until|till)\b))(.*)$/;
const STACK = /\b(?:and|with|plus) (?:(?:its|the|that|this|whole|full|entire) )*(?:stack|downstack)\b|(?<=\b(?:merge|land) )(?:(?:the|that|this|its) )?(?:whole|full|entire) (?:stack|downstack)(?: (?:of|for|under))?\b/;
const REASONS: readonly [RegExp, NonNullable<Act["reason"]>][] = [
  [/\bas (?:a )?duplicate(?: of)?\b/, "duplicate"], [/\bas (?:not planned|won'?t (?:fix|do)|wontfix)\b/, "not_planned"], [/\bas (?:done|completed?|fixed)\b/, "completed"],
];

/** The words that say what to do. A title made of nothing else ("Merge", "Wait") is no name in a sentence: it would hide them. */
const ACTS = "merge land fast-track approve unapprove reply comment post submit close archive";
const SAYS = words(`${ACTS} answer send review file report no nope not never don't wait hold stop cancel skip leave forget undo yet yes yep yeah sure ok okay go ahead do on`);
const ACTING = words(ACTS);
/** Names, labels and sentences are read as words alike: "merge_when-green" and "readyToMerge" are words too. */
export const wordsOf = (s: string | null | undefined) => (s ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_:/-]+/g, " ");
/** A landing page isn't a landing. */
const MERGES = /\b(auto)?(merge|merges|merged|merging|queue|queues|queued|land|lands|landing(?! pages?\b)|ship|ships)\b|\bmergequeue\b|\b(push|squash)(es|ed|ing)?\s+(\S+\s+){0,4}?(on|in)?to\s+(the\s+)?["'`*]*(main|master|trunk)\b/i;
/** The one reading of words that say something merges: a label's name or description (server/label-queues.ts), and a question's. */
export const saysMerging = (s: string | null | undefined): boolean => MERGES.test(wordsOf(s));
/**
 * Whether a text speaks of doing one of these acts, in any form ("merging", "post it"): a question that may ask for one
 * isn't answered from a card. Read wide on purpose: too often only means that it is answered where it stands.
 */
export function speaksOfActing(text: string): boolean {
  const all = flat(text).toLowerCase().split(/[^\p{L}\p{N}'-]+/u).filter(Boolean);
  const stems = (w: string) => { const cut = w.replace(/(?:ing|ed|es|s|d)$/, ""); return [w, cut, `${cut}e`, cut.replace(/(.)\1$/, "$1")]; };
  return saysMerging(text) || all.some((w, i) => (w === "landing" ? [] : stems(w)).some(s => ACTING.has(s)) || VERBS.some(([re, verb]) => verb !== "reply" && re.test(all.slice(i).join(" "))));
}
/** How the Assistant offers to do something itself. */
/** Somebody else's question, or an offer the Assistant itself doubts. */
const NOT_ITS_OWN = /\b(?:asks?|asked|asking|wants? to know|wonders?|wondering|says?|said|wrote|writes)\b/, DOUBTED = /^or\b|\b(?:rather not|your call|up to you|leave it|hold off|not sure|not recommend|don'?t think|advise against)\b/;
const LEAD = /(?:^|[,;:\u2013-] ?)(?:(?:so|then|ok|okay|now|and)\b,? )*(?:(?:shall|should|can|may|could) (?:i|we)|(?:do you )?want me to|would you like me to) /g;
/** Signs that say nothing about the order. Any other ("stop", a thumb down) can't be read. */
const SIGNS = /[\u{1F680}\u{1F44D}\u{1F64F}\u{1F389}\u{1F64C}\u{1F4AA}\u{1F525}\u{1F600}-\u{1F60A}\u{1F642}\u{1F3FB}-\u{1F3FF}\u2705\u2764\uFE0F]|:(?:rocket|\+1|thumbsup|pray|tada|white_check_mark|fire|heart):/gu;

const flat = (s: string) => plainApostrophes(s).replace(/\s+/g, " ").trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
type Ref = { kind: "number"; repo: string | null; number: number } | { kind: "workspace"; title: string };
const TOKEN = /\u0001(\d+)\u0001/g;
const tokensIn = (s: string) => [...s.matchAll(TOKEN)].map(m => Number(m[1]));
const titlesOf = (known: Known) => new Set(known.workspaces.map(w => flat(w.title).toLowerCase()));

/** Stands in a sentence with a question mark right behind a link: all of that sentence is a question, and it takes back what they said before. */
const ASKED = "\u0004";
/** Whether a question mark stands behind a link, with or without a sign like an emoji after it. */
const asksBehind = (link: string) => { const all = link.replace(/[\p{So}\p{Cf}\uFE0F]/gu, ""); return /[?\uff1f\u061f]/.test(all.slice(linkOf(all).length)); };
/** The names in a text, each put in as a token, so a title with "and" in it is one name. `asked`: what to put behind a link with a question mark. */
function named(raw: string, known: Known, asked = ""): { text: string; refs: Ref[] } {
  const refs: Ref[] = [], put = (r: Ref) => ` \u0001${refs.push(r) - 1}\u0001 `;
  let text = plainApostrophes(raw).replace(/\b(prs?|issues?)#(?=\d)/gi, "$1 #");
  text = text.replace(/https?:\/\/[^\s/]+\/([\w.-]+(?:\/[\w.-]+)+?)\/(?:-\/)?(?:pull|issues|merge_requests)\/(\d+)[^\s,;)]*/gi, (all: string, repo: string, n: string) => `${put({ kind: "number", repo: repo.toLowerCase(), number: Number(n) })}${asksBehind(all) ? asked : ""}`);
  const titles = [...titlesOf(known)].filter(t => t.length > 2 && !t.split(" ").every(w => PLAIN.has(w) || SAYS.has(w))).sort((a, b) => b.length - a.length);
  // One that says no or names a condition ("After the release") is a name only where "archive" names it.
  for (const title of titles) text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}\\u0001/#-])${escape(title).replace(/ /g, "\\s+")}(?![\\p{L}\\p{N}/#-])`, "giu"), (m: string, at: number, whole: string) =>
    (NO.test(title) || HANGS.test(title)) && !/\barchive\s+(?:(?:the|my|workspace)\s+)*$/i.test(whole.slice(0, at)) ? m : put({ kind: "workspace", title }));
  // "acme/app#12", "#12", "PR #12"; a word glued to it ("app#12") names a repository this can't be sure of.
  text = text.replace(NAMED_REF_IN_TEXT, (_, name: string | undefined, gap: string | undefined, _sigil: string, n: string) => {
    const repo = name && !gap ? name.toLowerCase() : null;
    return `${repo ? "" : `${name ?? ""}${gap ?? ""}`}${put({ kind: "number", repo, number: Number(n) })}`;
  });
  // "merge 12", "PR 12": never a count ("merge 2 PRs").
  text = text.replace(/\b(prs?|pull requests?|issues?|merge|land|approve|close|number) (\d+)(?![\w.%-])(?!\s+(?:prs?|pull|issues?|workspaces?|of|more|approvals?)\b)/gi, (_, w: string, n: string) => `${w} ${put({ kind: "number", repo: null, number: Number(n) })}`);
  return { text, refs };
}

/** What a text quotes: in quotes, in code, in a quoted block, after a colon. Only that can be a text to post. */
export function quoted(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/```[^\n]*\n([\s\S]*?)```|`([^`\n]+)`|"([^"]+)"|\u201c([^\u201d]+)\u201d/g)) out.push(m.slice(1).find(x => x !== undefined)!);
  for (const block of text.split(/\n(?!\s*>)/)) { const lines = block.split("\n").filter(l => /^\s*>/.test(l)); if (lines.length) out.push(lines.map(l => l.replace(/^\s*>\s?/, "")).join("\n")); }
  for (const m of text.matchAll(/:\s+/g)) { const rest = text.slice(m.index + m[0].length); out.push(rest, rest.split(/\n\s*\n/)[0]!); }
  return out.map(flat).filter(Boolean);
}
/** Somebody else's words, or a text: only that there is some is left of it. */
const QUOTE = "\u0002";
const withoutQuotes = (text: string, mark: string) => text.replace(/```[\s\S]*?```|`[^`\n]+`|"[^"]*"|\u201c[^\u201d]*\u201d/g, ` ${mark} `).replace(/^\s*>.*$/gm, mark);
/** What a reply, a review or an approval says comes after its colon, to the end of the message. */
const POSTS = /^((?:[^:\n]{0,40}\b)?(?:reply|comment|answer|post|send|approve|request changes|submit)\b[^:\n]{0,160}):\s([\s\S]*)$/im;
/** That text without the marks around it. */
const bare = (text: string) => flat(text.trim().replace(/^```[^\n]*\n([\s\S]*?)\n?```$/, "$1").replace(/^\s*>\s?/gm, "")).replace(/^(?:"([^"]*)"|\u201c([^\u201d]*)\u201d|`([^`]*)`)$/, (_, a?: string, b?: string, c?: string) => a ?? b ?? c ?? "");
/** Each sentence of a text, with what ends it. */
const sentences = (text: string) => [...text.replace(/https?:\/\/\S*[\w/]/g, " ").replace(/:(?=\S)/g, " ").replace(/\u2026/g, "...").replace(/^\s*(?:[-*\u2022]|\d+[.)])\s+/gm, "").matchAll(/((?:[^.!?;:\n]|\.(?!\s|\.|$))*)([.!?;:\n]+|$)/g)].filter(m => m[0]).map(m => ({
  s: flat(m[1]!.replace(/\*\*|__|\u0004/g, "")).toLowerCase(), end: m[1]!.includes(ASKED) ? `${m[2]!}?` : m[2]!, asked: m[1]!.includes(ASKED) }));

type Order = { verb: Verb; refs: Ref[]; /** "it", "them" or no name at all. */ points: boolean; many: boolean; stack: boolean; reason: Act["reason"] | null; of: number | null; /** Whom or what it names. */ names: string[] };
type Sentence = { kind: "read"; orders: Order[]; yes: boolean } | { kind: "no"; /** Only about these; [] for all. */ refs: Ref[]; hangs: boolean } | { kind: "unclear"; /** It says nothing besides a name: "yes, #12", "thanks for #12". */ bare?: boolean };
const UNCLEAR: Sentence = { kind: "unclear" };

/** One sentence, whole: what it orders, a no, or nothing this can judge. */
function sentence(given: string, refs: readonly Ref[], /** An agent's own work is asked for in the same breath. */ work = false): Sentence {
  const of = (x: string) => tokensIn(x).map(i => refs[i]!);
  let s = flat(given.replace(/\b(turn on|enable|set|use) (?:the )?(?:auto-?merge|merge[- ]when[- ]ready)\b/g, "$1 auto-merge").replace(/\bmerge[- ]when(?: it'?s)?[- ]ready (?=\u0001)/g, "auto-merge ").replace(EASY, " "));
  s = flat(s.replace(TELL_ME, (m, tail: string) => NO.test(tail) ? m : ""));
  let reason: Act["reason"] | null = null, dup: number | null = null;
  for (const [re, r] of REASONS) if (re.test(s)) {
    reason = r;
    // The issue it repeats is no target of its own.
    if (r === "duplicate") { const at = s.search(re), ref = of(s.slice(at))[0]; dup = ref?.kind === "number" ? ref.number : null; s = s.slice(0, at).trim(); }
    else s = flat(s.replace(re, " "));
    break;
  }
  const ready = READY.test(s); if (ready) s = s.replace(READY, "").trim();
  if (NO.test(s) || HANGS.test(s)) {
    const rest = ONLY_THAT.exec(s)?.[1]?.replace(TOKEN, " ").split(/[\s,]+/).filter(Boolean), about = of(s);
    return { kind: "no", refs: about.length && rest?.every(w => PLAIN.has(w) || SAYS.has(w) || w === "and") ? about : [], hangs: HANGS.test(s) };
  }
  const stack = STACK.test(s); if (stack) s = flat(s.replace(STACK, " "));
  const orders: Order[] = [], short = shortSteps(s); let yes = false, current: Order | null = null, worked = false, bareName = false;
  s = short.text;
  for (const raw of s.split(/,|&|\band then\b|\bthen\b|\band\b/)) {
    let piece = raw.trim();
    if (!piece) continue;
    if (YES.test(piece.replace(/,? please$/, ""))) { yes = true; continue; }
    if (PRAISE.test(piece)) { current = null; continue; }
    const whole = piece;
    for (let was = ""; was !== piece;) { was = piece; piece = piece.replace(OPENER, ""); }
    if (!piece || PRAISE.test(piece) || piece.split(" ").every(w => KIND.has(w))) { yes ||= AGREES.test(whole.slice(0, whole.length - piece.length)); current = null; continue; }
    if (YES.test(piece)) { yes = true; continue; }
    const verb = VERBS.find(([re]) => re.test(piece)), names: string[] = [];
    const rest = (verb ? piece.replace(verb[0], "") : piece).replace(/\u0003(\d+)\u0003/g, (_, i: string) => { names.push(...short.names[Number(i)]!); return " "; });
    if (!verb && work && onlyWork(piece)) { worked = true; current = null; continue; }
    if (!verb && !current && of(piece).length && !/\u0001'/.test(piece) && piece.replace(TOKEN, " ").replace(/^(?:with|for) /, "").split(/\s+/).every(w => !w || PLAIN.has(w) || SAYS.has(w) || (piece.startsWith("for ") && speaksOfActing(w)))) { bareName = true; continue; }
    const around = rest.replace(TOKEN, " ").split(/\s+/).filter(Boolean), about = of(rest);
    // A name with something glued on ("#12's parent") is another thing.
    if (/\u0001'/.test(rest) || !around.every(w => PLAIN.has(w) || (w === "thread" && verb?.[1] === "reply") || (work && REVIEWS.has(w) && (verb?.[1] === "reply" || verb?.[1] === "resolve")))) return UNCLEAR;
    if (verb) orders.push(current = { verb: ready && verb[1] === "merge" ? "merge-when-ready" : verb[1], refs: about, points: around.some(w => POINTS.test(w) || work && REVIEWS.has(w)) || !around.length, many: MANY.test(rest), stack, reason, of: dup, names });
    else if (about.length && current) current.refs.push(...about);
    else return UNCLEAR;
  }
  if (bareName) return ready ? UNCLEAR : { kind: "unclear", bare: true };
  // "When it's ready" is something to turn on for a merge. Nothing keeps it for any other act.
  if (ready && orders.some(o => o.verb !== "merge-when-ready")) return { kind: "no", refs: orders.flatMap(o => o.refs), hangs: true };
  // Only a workspace is archived, and nothing else is done to one; a reason is for closing.
  const fits = (o: Order) => o.refs.every(r => (r.kind === "workspace") === (o.verb === "archive"));
  if (!orders.every(fits) || ((reason || stack || ready) && !orders.length) || (reason && !orders.some(o => o.verb === "close"))) return UNCLEAR;
  // The Assistant's merges, posts and closings stay read on their own: one beside a step is a card, as before steps could be read.
  if (!work && orders.some(o => STEPS.has(o.verb)) && !orders.every(o => STEPS.has(o.verb))) return UNCLEAR;
  // "Yes, and fix the tests" may be a yes to the work.
  if (worked && yes) return UNCLEAR;
  return { kind: "read", orders, yes };
}

const STEPS = new Set<Verb>(["open", "ready", "draft", "ask-review", "unask-review", "label", "unlabel", "assign", "unassign", "retarget", "resolve", "reopen", "comment", "update"] satisfies StepVerb[]);
const MORE = "Your message says more than that.";
/** Whether the Assistant's last question asked what to say or write. */
const asksText = (before: string, known: Known): boolean => ASKS_TEXT.test(sentences(named(withoutQuotes(before, " "), known).text).findLast(x => x.end.includes("?") && x.s)?.s ?? "");

/** What they named themselves since the Assistant last wrote, for "it"; `unclear`: something was said that may be about anything. */
type Talk = { before: string; own: Ref[]; unclear: boolean };
type Event =
  | ({ kind: "say"; said: Said; own: Ref[]; unclear: boolean; /** What they wrote to be posted. */ text: string | null; /** Why its message can't be taken as an order: it says something else too, so whose words these are isn't sure. */ mixed: string | null } & (Order | { verb: null }))
  | { kind: "no"; refs: Ref[]; /** Everything its sentence names, also when it couldn't be read. */ names: Ref[]; /** It couldn't be read, so it may be a no. */ unsure: boolean; said: Said };

function read(said: Said, known: Known, talk: Talk): Event[] {
  const words = plainApostrophes(said.text), post = POSTS.exec(words), titles = titlesOf(known);
  // A title in quotes is still that name.
  const own = plainNames(post ? `${words.slice(0, post.index)}${post[1]!.replace(/\s+with(?: (?:this|these|that|the following))?$/i, "")}` : words).replace(/"([^"\n]+)"|\u201c([^\u201d\n]+)\u201d/g, (m, a?: string, b?: string) => titles.has(flat(a ?? b ?? "").toLowerCase()) ? a ?? b! : m);
  const { text, refs } = named(withoutQuotes(own, QUOTE).replace(SIGNS, " "), known, ASKED);
  let names: Ref[] = [];
  const events: Event[] = [], no = (unsure: boolean, about: Ref[] = []) => { events.push({ kind: "no", refs: about, names, unsure, said }); };
  /** `mixed`: a part that is no order, no yes and no thanks: a question over a pasted line, or a line about whose words follow. */
  let onlyYes = true, yes = false, told = false, mixed = asksText(said.before || (said.unseen ?? ""), known) ? "The question before it asked what to write, so this may be the text." : null;
  // "???" or "..." alone: no word to read.
  if (text.trim() && !/[\p{L}\p{N}]/u.test(text)) no(true);
  for (const { s, end, asked } of sentences(text)) {
    const named = names = tokensIn(s).map(i => refs[i]!), asks = end.includes("?") && !POLITE.test(s);
    const unclear = () => { if (one?.kind === "unclear" && one.bare) names = []; no(true); onlyYes = false; talk.unclear = true; };
    const one = s ? sentence(s, refs, !!known.own) : null;
    if (one?.kind === "read" && !one.orders.length && !one.yes && known.own && onlyWork(s)) onlyYes = false;
    else if (one) {
      // What comes after "Dana asked:" may be somebody else's words, to the end of the message: it can only take back.
      if (told) { if (one.kind === "no") no(false, one.refs); else unclear(); }
      else if (s === QUOTE) { no(true); talk.unclear = true; }
      else if (one.kind === "no" && !(asks && ASKS_WHEN.test(s))) { no(false, one.refs); onlyYes = false; talk.unclear ||= !known.own || one.refs.length > 0; if (one.hangs) mixed = MORE; }
      else if (asks || (one.kind === "unclear" && end.includes("?"))) { if (asked) unclear(); else if (DOUBTS.test(s) || !ASKS_FACT.test(s)) no(true); else if (named.length && !ASKS_WH.test(s)) no(true, named); onlyYes = false; talk.unclear = true; mixed = MORE; }
      else if (one.kind !== "read") { unclear(); mixed = MORE; }
      else {
        if (one.orders.length) onlyYes = false;
        yes ||= one.yes;
        const about = [...talk.own, ...named];
        for (const o of one.orders) events.push({ kind: "say", said, own: about, unclear: talk.unclear, text: null, mixed: null, ...o });
      }
      talk.own.push(...named);
    }
    told ||= end.includes(":");
  }
  const last = events.findLast(e => e.kind === "say");
  if (post && last?.kind === "say") last.text = bare(post[2]!);
  if (yes && onlyYes) events.push({ kind: "say", verb: null, said, own: [...talk.own], unclear: talk.unclear, text: null, mixed: null });
  if (mixed) for (const e of events) if (e.kind === "say") e.mixed = mixed;
  return events;
}

const numberOf = (t: Target) => t.kind === "pr" || t.kind === "issue" ? parsePrKey(t.key) : null;
/** Whether a name is this target: true, false, or null when it could be another one too. */
function is(ref: Ref, t: Target, known: Known, before: string): boolean | null {
  if (ref.kind === "workspace") {
    if (t.kind !== "workspace" || flat(t.name).toLowerCase() !== ref.title) return false;
    return known.workspaces.filter(w => flat(w.title).toLowerCase() === ref.title).length > 1 ? null : true;
  }
  const at = numberOf(t);
  if (!at || at.number !== ref.number) return false;
  if (ref.repo) return ref.repo === at.repo.toLowerCase();
  // "#12" alone is clear only while one thing here has that number.
  const same = new Set(known.prs.map(k => k.toLowerCase()).filter(k => parsePrKey(k)?.number === ref.number && k !== t.key.toLowerCase()));
  if (same.size) return null;
  if (!known.partial && t.kind === "pr" && known.prs.some(k => k.toLowerCase() === t.key.toLowerCase())) return true;
  const shown = named(before, { workspaces: [], prs: [] }).refs.filter(r => r.kind === "number" && r.number === ref.number && r.repo);
  return shown.length > 0 && shown.every(r => r.kind === "number" && r.repo === at.repo.toLowerCase()) ? true : null;
}

/** Whether a text asks one question, and it is whether the Assistant should do this act and nothing else. */
function offers(before: string, verb: Verb, known: Known): Order | null {
  const { text, refs } = named(withoutQuotes(before.replace(/\[([^\]\n]+)\]\([^)\s]*\)/g, "$1"), " "), known);
  const all = sentences(text), asked = all.filter(x => x.end.includes("?") && x.s);
  if (asked.length !== 1) return null;
  // "Dana asks: shall I merge it?" is Dana's question; "acme/app#12: merge it?" is the Assistant's.
  const intro = all[all.indexOf(asked[0]!) - 1];
  if (intro?.end.includes(":") && !intro.s.replace(TOKEN, " ").split(" ").every(w => !w || PLAIN.has(w))) return null;
  if (all.some(x => DOUBTED.test(x.s))) return null;
  const s = asked[0]!.s, leads = [...s.matchAll(LEAD)];
  if (leads.length > 1 || (!leads.length && /\byou\b/.test(s))) return null;
  const start = leads.length ? leads[0]!.index + leads[0]![0].length : 0;
  // What stands before "shall I" is about it, not a condition.
  if (sentence(s.slice(0, start), refs).kind === "no" || NOT_ITS_OWN.test(s.slice(0, start))) return null;
  const one = sentence(flat(s.slice(start).replace(/^(?:(?:just|now|go ahead and) )+/, "").replace(/ with (?:this|these|that)$/, "").replace(/\([^()]*\)/g, m => NO.test(m) || HANGS.test(m) ? m : " ")), refs);
  return one.kind === "read" && !one.yes && one.orders.length === 1 && one.orders[0]!.verb === verb ? one.orders[0]! : null;
}
/** The title and the question of a card, each read alone, when both ask: the order both give, about exactly the same pull requests. "It" is the one the other names. */
function offersTwice(before: string, verb: Verb, known: Known): Order | null {
  const at = before.indexOf("\n"); if (at < 0) return null;
  const a = offers(before.slice(0, at), verb, known), b = offers(before.slice(at + 1), verb, known);
  if (!a || !b) return null;
  const same = (x: Ref, y: Ref) => x.kind === "number" && y.kind === "number" && x.number === y.number && (!x.repo || !y.repo || samePrKey(x.repo, y.repo));
  const it = (x: Order, y: Order) => x.points && !x.refs.length && y.refs.length === 1;
  const about = it(a, b) || it(b, a) || (a.refs.length > 0 && a.refs.every(x => b.refs.some(y => same(x, y))) && b.refs.every(y => a.refs.some(x => same(x, y))));
  const how = (o: Order) => JSON.stringify([o.stack, o.reason, o.of, o.names]);
  return about && how(a) === how(b) ? a : null;
}
const offered = (said: Said, before: string, verb: Verb, known: Known): Order | null => offers(before, verb, known) ?? (said.card ? offersTwice(before, verb, known) : null);

/** Whether "it" or a bare yes is exactly what the act is about: what they named themselves, else what the Assistant's last message named. */
function pointsAt(e: Extract<Event, { kind: "say" }>, act: Act, known: Known): boolean {
  if (e.unclear || (act.targets.length > 1 && e.verb !== null && !e.many)) return false;
  const all = (refs: readonly Ref[], before: string) => refs.length > 0 && refs.every(r => act.targets.some(t => is(r, t, known, before))) && act.targets.every(t => refs.some(r => is(r, t, known, before)));
  // An issue they named beside the work is no pull request to point at.
  const mine = known.own ? e.own.filter(r => known.prs.some(key => is(r, { kind: "pr", key, name: key }, known, e.said.before) !== false)) : e.own;
  if (mine.length) return e.verb !== null && all(mine, e.said.before);
  let before = e.said.before;
  for (const t of act.texts ?? []) before = before.split("\n").map(l => l.replace(/^\s*>\s?/, "")).join("\n").replace(t, " ");
  if (e.verb !== null && !before.trim() && known.own) {
    const other = named(e.said.unseen ?? "", known).refs.filter(r => r.kind === "number");
    return onlyOne(act, known, e.many, e.said.at) && (!other.length || all(other, e.said.unseen!));
  }
  if (!before.trim() || (e.verb === null && !offered(e.said, before, act.verb, known))) return false;
  if (act.targets.every(t => t.kind === "report")) return true;
  const kind = act.targets[0]!.kind === "workspace" ? "workspace" : "number";
  const told = named(before, known).refs.filter(r => r.kind === kind);
  return !told.length && known.own ? onlyOne(act, known, e.verb !== null && e.many, e.said.at) : all(told, before);
}
/**
 * No pull request was named by anybody: it is the only open one of the agent's workspace, or all of them for "them". One
 * that was still open when they wrote it can be the one they meant, so then nobody knows and it allows nothing.
 */
const onlyOne = (act: Act, known: Known, many: boolean, at?: number): boolean => {
  if (known.ended?.some(p => p.at === null || at === undefined || p.at >= at)) return false;
  const own = known.own ?? [], has = (key: string) => own.some(k => k.toLowerCase() === key.toLowerCase());
  return act.targets.every(t => t.kind === "pr" && has(t.key)) && (many || own.length === 1);
};
const calls = (s: string) => flat(s).toLowerCase().replace(/[:]+/g, " ");
/** A name without capitals and accents, for telling whether two people could be meant by it. */
export const foldName = (s: string) => calls(s).normalize("NFKD").replace(/\p{M}/gu, "");
const AS_WRITTEN: ReadonlySet<Verb> = new Set(["label", "unlabel", "retarget"]);
/**
 * Whether a text writes this label or branch the way it is: a branch letter for letter, a label in any case (as GitHub
 * has them), both with their punctuation. A sentence is read in small letters and without colons, so this looks at the
 * text itself; one that also writes it another way doesn't say which.
 */
function writes(text: string, name: string, verb: Verb): boolean {
  const near = flat(name).split(/[:\s]+/).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[:\\s]+");
  const found = [...flat(text).matchAll(new RegExp(`(?<![^\\s,;:("'\`\u201c*@])${near}(?=[\\s,;!?)"'\`\u201d*]|[.:](?:[\\s"*]|$)|$)`, "giu"))].map(m => m[0]);
  return found.length > 0 && found.every(f => verb === "retarget" ? f === name : f.toLowerCase() === flat(name).toLowerCase());
}
/** What a step names on one of its pull requests: a branch letter for letter, people and labels in any case. */
export function namesOn(act: Act, key: string): Act["names"] {
  const form = (s: string) => act.verb === "retarget" ? s : s.toLowerCase(), here = act.each?.[key]?.map(form);
  return here ? act.names?.filter(n => here.includes(form(n.is))) : act.names;
}
/** One pull request goes to one branch: naming another one's beside it doesn't say which goes where. */
const mixesBranches = (act: Act, here: Act["names"], names: readonly string[]): boolean => act.verb === "retarget" && !!act.each
  && names.some(x => act.names!.some(n => calls(n.is) === calls(x)) && !here!.some(n => calls(n.is) === calls(x)));
/** Whether what they named is everything this step names. `text`: where they named it. */
const namesAll = (act: Act, names: readonly string[], text: string): boolean => names.length ? act.names!.every(n => names.some(x => !act.vague?.includes(foldName(x)) && [n.is, ...n.also ?? []].some(y => calls(y) === calls(x))) && (!AS_WRITTEN.has(act.verb) || writes(text, n.is, act.verb))) : !!act.saved;

const DOES: Record<Verb, string> = { merge: "merge it", "merge-when-ready": "merge it when it's ready", "fast-track": "fast-track it", approve: "approve it", unapprove: "take back your approval", review: "send this review", "request-changes": "request changes", reply: "post this reply", close: "close it", archive: "archive it", report: "file it",
  open: "open it", ready: "mark it ready for review", draft: "turn it back into a draft", "ask-review": "ask for this review", "unask-review": "take back this review request", label: "add this label", unlabel: "remove this label", assign: "assign it", unassign: "unassign it", retarget: "change its base branch", resolve: "resolve this thread", reopen: "reopen it", comment: "comment on it", update: "update it" };
export const NOT_SAID = (v: Verb) => `You haven't said to ${DOES[v]}.`;

/**
 * a-later-no-ends-a-press: whether they said no after `since`, which ends a press that wasn't used yet as it would end an
 * order of theirs. It is about what it names, and about everything when it names nothing. A sentence that can't be read ends
 * an order whatever it is about, and a press only where it names the pull request and says more than its name: a press was clearer. A pick is a card's answer.
 */
export const saidNoSince = (messages: readonly Said[], target: Target, since: number, known: Known): boolean => messages.some(m => !m.picked && !m.brief && !(m.at !== undefined && m.at <= since)
  && read(m, known, { before: m.before, own: [], unclear: false }).some(e => e.kind === "no" && ((!e.unsure && !e.refs.length) || (e.unsure ? e.names : e.refs).some(r => is(r, target, known, m.before) !== false))));

/** Which of their messages allows each target, or why none does. The order they wrote in decides: a later no takes it back. */
export function coveredBy(messages: readonly Said[], act: Act, known: Known): Cover[] {
  const talks = new Map<string | undefined, Talk>();
  const events = messages.flatMap(m => {
    if (m.picked) return read(m, known, { before: "", own: [], unclear: false }).filter(e => e.kind === "no" && !e.unsure);
    let talk = talks.get(m.chat);
    if (talk?.before !== m.before) talks.set(m.chat, talk = { before: m.before, own: [], unclear: false });
    const named = talk!.own.length, all = read(m, known, talk!);
    if (!m.maybe) return all;
    // Nor does what it named become the "it" of a later message.
    talk!.unclear ||= talk!.own.length > named;
    return m.brief ? [] : all.filter(e => e.kind === "no");
  });
  // A chat whose agent has no open one is about the asking agent's; one that left either may be the one they meant.
  const knownTo = (said: Said): Known => !known.own ? known : said.own ? { ...known, own: said.own, ended: said.ended ?? [] } : said.ended?.length ? { ...known, ended: [...known.ended ?? [], ...said.ended] } : known;
  const one = (target: Target): Cover => {
    let by: Said | null = null, why = NOT_SAID(act.verb), loose = false;
    // Only whom this one asks, when each asks its own.
    const its = act.each ? { ...act, names: namesOn(act, target.key) } : act;
    if (act.unseen) return { target, by, why: act.unseen };
    for (const e of events) {
      if (e.kind === "no") {
        if (e.refs.length && !e.refs.some(r => is(r, target, known, e.said.before) !== false)) continue;
        if (by) why = `You wrote "${clipText(flat(e.said.text), 80)}" after that.`;
        by = null; continue;
      }
      if (e.verb !== null && e.verb !== act.verb) continue;
      const order = e.verb === null ? null : e, about = order?.refs ?? [];
      const hits = about.map(r => is(r, target, known, e.said.before));
      const top = act.top ? act.targets.find(t => t.key === act.top) : undefined;
      const names = hits.includes(true) || (!!order?.stack && !!top && about.some(r => is(r, top, known, e.said.before) === true));
      if (!names && hits.includes(null)) { why = target.kind === "workspace" ? "Several workspaces have this name." : "Several repositories may have this number."; continue; }
      if (!names && (about.length || (order && !order.points) || !pointsAt(e, act, knownTo(e.said)))) continue;
      // A bare yes is to what the question offers, its reason too when it gives one. On a card it is to no other reason.
      const offer = act.verb === "close" && !order ? offered(e.said, e.said.before, act.verb, known) : null, close = order ?? (offer?.reason ? offer : null);
      if (act.verb === "close" && (close || e.said.card) && (act.reason ?? "completed") !== (close?.reason ?? "completed")) { why = "You haven't said to close it for this reason."; continue; }
      if (act.reason === "duplicate" && act.of !== undefined && close && close.of !== act.of) { why = "You haven't said which issue it repeats."; continue; }
      // "Answer the comments" to the agent that works on them asks for its words. Any other text is theirs only once they saw it.
      if ((e.text !== null && !(act.texts ?? []).some(t => flat(t) === e.text)) || (known.own && act.verb === "reply" ? [] : act.texts ?? []).some(t => ![...quoted(e.said.text), ...quoted(e.said.before)].includes(flat(t)))) { why = "You haven't seen this text."; continue; }
      const told = its.names ? (order ?? offered(e.said, e.said.before, act.verb, known))?.names ?? [] : [];
      if (its.names && (mixesBranches(act, its.names, told) || !namesAll(its, told, order ? e.said.text : e.said.before))) { why = `You haven't said ${act.verb === "retarget" ? "this branch" : act.verb === "label" || act.verb === "unlabel" ? "this label" : "these names"}.`; continue; }
      if (e.mixed) { why = e.mixed; continue; }
      // A comment that came while their message was on its way isn't one they had seen.
      if (act.since !== undefined && !(e.said.sent !== undefined && e.said.sent >= act.since)) { why = e.said.sent === undefined ? "Follow-up can't tell whether somebody wrote in the thread after you said it." : "Somebody wrote in the thread after you said it."; continue; }
      by = e.said; loose = !names;
    }
    return { target, by: by?.id ?? null, why, ...(by && loose && known.own ? { loose: true as const } : {}) };
  };
  return act.targets.map(one);
}
