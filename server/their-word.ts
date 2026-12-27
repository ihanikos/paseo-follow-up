import { NAMED_REF_IN_TEXT, parsePrKey } from "../shared/forge";
import { clipText } from "../shared/clip-text";

/**
 * the-assistant-acts-on-their-word: what Follow-up's own tools do for the Assistant only when the developer said so in
 * their own words. This is the rule for those words, and it is pure: `coveredBy` reads the developer's messages of this
 * turn, oldest first, and says for each target which message allows it. server/their-word-gate.ts reads the chat, uses
 * the words up and makes the card.
 *
 * A clause counts only when it is an instruction and nothing else: the act's own verb, then what it is about. Any word
 * outside that is something this can't judge, and unsure is always a card.
 */
export type Verb = "merge" | "merge-when-ready" | "fast-track" | "approve" | "unapprove" | "review" | "reply" | "close" | "archive" | "report";
export type Target = { kind: "pr" | "issue" | "workspace" | "report"; /** owner/repo#12, a workspace's id, a report's plan. */ key: string; name: string; url?: string };
export type Act = {
  verb: Verb; targets: readonly Target[];
  /** The target the others come along with: naming it and its stack covers them. */ top?: string;
  /** Every text that gets posted, whole. */ texts?: readonly string[];
  /** Why an issue closes. */ reason?: "completed" | "not_planned" | "duplicate"; /** The issue it repeats. */ of?: number;
};
/** One message of theirs, with the Assistant's last message before it. `picked`: an option's words, not theirs: it can only take back. */
export type Said = { id: string; text: string; before: string; picked?: true };
export type Known = {
  /** Every workspace's title, on every host. */ workspaces: readonly { key: string; title: string }[];
  /** Every pull request known here. */ prs: readonly string[];
};
export type Cover = { target: Target; /** The message that allows it. */ by: string | null; why: string };

const VERBS: readonly [RegExp, Verb][] = [
  [/^(?:turn on|enable|set) (?:auto-?merge|merge[- ]when[- ]ready)(?: (?:for|on))?\b/, "merge-when-ready"],
  [/^auto-?merge\b/, "merge-when-ready"],
  [/^fast-?track\b/, "fast-track"],
  [/^(?:merge|land)\b/, "merge"],
  [/^(?:unapprove|(?:remove|take back) (?:my|the) approval (?:on|of|from))\b/, "unapprove"],
  [/^approve\b/, "approve"],
  [/^(?:send|submit|post) (?:my|the|a|this|that) (?:review|comments?)(?: (?:on|to|for))?\b/, "review"],
  [/^request changes(?: on)?\b/, "review"],
  [/^(?:reply|comment|answer)(?: (?:to|on))?\b/, "reply"],
  [/^(?:post|send) (?:my|the|a|this|that) reply(?: (?:to|on))?\b/, "reply"],
  [/^close\b/, "close"],
  [/^archive\b/, "archive"],
  [/^(?:file|report|send) (?:the|this|that|my|a) (?:report|issue|bug)\b/, "report"],
  [/^(?:file|report)(?= (?:it|this|that)\b|$)/, "report"],
];
/** The verbs an earlier message of the Assistant offered, wherever they stand in it. */
const OFFERS: readonly [RegExp, Verb][] = [
  [/\b(?:auto-?merge|merge[- ]when[- ]ready)\b/g, "merge-when-ready"], [/\bfast-?track/g, "fast-track"], [/\bmerg(?:e|ing)\b|\bland(?:ing)?\b/g, "merge"],
  [/\bunapprove|\btake back (?:my|your|the) approval/g, "unapprove"], [/\bapprov(?:e|ing)\b/g, "approve"], [/\breview\b|\brequest(?:ing)? changes\b/g, "review"],
  [/\brepl(?:y|ying)\b|\bcomment(?:ing)?\b/g, "reply"], [/\bclos(?:e|ing)\b/g, "close"], [/\barchiv(?:e|ing)\b/g, "archive"], [/\breport\b|\bfil(?:e|ing)\b/g, "report"],
];
const OPENER = /^(?:ok(?:ay)?|yes|yep|yeah|yup|sure|great|cool|perfect|thanks|thank you|please|pls|also|now|just|go ahead and|go on and|go ahead|you can|you may|feel free to|let'?s|can you|could you|would you|will you|i want you to|i'?d like you to|assistant)\b[\s,:]*/;
const POLITE = /^(?:(?:ok(?:ay)?|yes|great|thanks|please|also|now)\b[\s,]*)*(?:can|could|would|will) you\b/;
/** What may stand around the names: nothing here can change what is asked. */
const PLAIN = new Set("the this that these those them it both all of prs pr pull request requests issue issues workspace workspaces thread threads number please pls now today too also as well thanks thank you for me asap right away".split(" "));
const POINTS = /^(?:it|this|that|these|those|them|both|all)$/;
const MANY = /\b(?:them|these|those|both|all|prs|requests|issues|workspaces)\b/;
const YES = /^(?:yes|yep|yeah|yup|sure|go ahead|go for it|do it|please do)$/;
const NO = /\b(?:no|nope|nah|not|never|don'?t|do not|doesn'?t|isn'?t|won'?t|can'?t|cannot|shouldn'?t|wait|hold|stop|cancel|skip|leave|forget|undo|yet)\b/;
/** What makes an instruction hang on something else. */
const HANGS = /\b(?:if|when|once|unless|until|till|before|after|while|but|only|except|first|later|tomorrow|tonight|soon|maybe|perhaps|assuming|provided|as long as|instead|without)\b/;
const READY = /\s*,?\s*\b(?:when|once|as soon as|after|if) (?:(?:(?:it|they|that|everything|all)(?:'s|'re| is| are)|(?:the |all )?(?:checks?|ci|tests?)(?: is| are| have)?) ?)?(?:(?:all|pass(?:es|ed)?|green|ready|done|approved|and|goes|go|turns?)\b ?)+\s*$/;
const TELL_ME = /\s*(?:,|\band\b)?\s*\b(?:tell|let|ping|message|notify) me\b.*$/;
const STACK = /\b(?:and |with )?(?:(?:its|the|that|this|whole|full|entire) )*(?:stack|downstack)\b/;
const REASONS: readonly [RegExp, NonNullable<Act["reason"]>][] = [
  [/\bas (?:a )?duplicate(?: of)?\b/, "duplicate"], [/\bas (?:not planned|won'?t (?:fix|do)|wontfix)\b/, "not_planned"], [/\bas (?:done|completed?|fixed)\b/, "completed"],
];

/** The words that say what to do. A title made of nothing else ("Merge", "Wait") is no name in a sentence: it would hide them. */
const SAYS = new Set("merge land fast-track approve unapprove reply comment answer post send submit review close archive file report no nope not never don't wait hold stop cancel skip leave forget undo yet yes yep yeah sure ok okay go ahead do on".split(" "));
/** How the Assistant offers to do something itself: a yes answers that, never a question about something else. */
const OFFERED = /(?:^|[,;:] )(?:(?:so|then|ok|okay|now|and)\b,? )*(?:(?:shall|should|can|may|could) (?:i|we) |(?:do you )?want me to |would you like me to )?(?:go ahead and |now )?/g;

const flat = (s: string) => s.replace(/\u2019/g, "'").replace(/\s+/g, " ").trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
type Ref = { kind: "number"; repo: string | null; number: number } | { kind: "workspace"; title: string };
const TOKEN = /\u0001(\d+)\u0001/g;
const tokensIn = (s: string) => [...s.matchAll(TOKEN)].map(m => Number(m[1]));

/** The names in a text, each put in as a token, so a title with "and" in it is one name. */
function named(raw: string, known: Known): { text: string; refs: Ref[] } {
  const refs: Ref[] = [], put = (r: Ref) => ` \u0001${refs.push(r) - 1}\u0001 `;
  let text = raw.replace(/\u2019/g, "'").replace(/\b(prs?|issues?)#(?=\d)/gi, "$1 #");
  text = text.replace(/https?:\/\/[^\s/]+\/([\w.-]+(?:\/[\w.-]+)+?)\/(?:-\/)?(?:pull|issues|merge_requests)\/(\d+)[^\s,;)]*/gi, (_, repo: string, n: string) => put({ kind: "number", repo: repo.toLowerCase(), number: Number(n) }));
  const titles = [...new Set(known.workspaces.map(w => flat(w.title).toLowerCase()))].filter(t => t.length > 2 && !t.split(" ").every(w => PLAIN.has(w) || SAYS.has(w))).sort((a, b) => b.length - a.length);
  for (const title of titles) text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}\\u0001-])${escape(title).replace(/ /g, "\\s+")}(?![\\p{L}\\p{N}-])`, "giu"), () => put({ kind: "workspace", title }));
  // "acme/app#12", "#12", "PR #12"; a word glued to it ("app#12") names a repository this can't be sure of.
  text = text.replace(NAMED_REF_IN_TEXT, (_, name: string | undefined, gap: string | undefined, _sigil: string, n: string) => {
    const repo = name && !gap ? name.toLowerCase() : null;
    return `${repo ? "" : `${name ?? ""}${gap ?? ""}`}${put({ kind: "number", repo, number: Number(n) })}`;
  });
  // "merge 12", "PR 12": never a count ("merge 2 PRs").
  text = text.replace(/\b(prs?|pull requests?|issues?|merge|land|approve|close) (\d+)(?![\w.%-])(?!\s+(?:prs?|pull|issues?|workspaces?|of|more|approvals?)\b)/gi, (_, w: string, n: string) => `${w} ${put({ kind: "number", repo: null, number: Number(n) })}`);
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
const withoutQuotes = (text: string) => text.replace(/```[\s\S]*?```|`[^`\n]+`|"[^"]*"|\u201c[^\u201d]*\u201d/g, " ").replace(/^\s*>.*$/gm, " ");
/** A reply's words come after its colon, and say nothing about what to do. */
const POSTS = /^((?:[^:\n]{0,40}\b)?(?:reply|comment|answer|post|send|approve|request changes|submit)\b[^:\n]{0,160}):\s[\s\S]*$/i;

type Event =
  | { kind: "say"; verb: Verb | null; refs: Ref[]; points: boolean; many: boolean; stack: boolean; reason: Act["reason"] | null; of: number | null; said: Said }
  | { kind: "no"; refs: Ref[]; said: Said };

function read(said: Said, known: Known): Event[] {
  const cut = withoutQuotes(said.text.replace(POSTS, "$1"));
  const { text, refs } = named(cut, known);
  const events: Event[] = [], of = (s: string) => tokensIn(s).map(i => refs[i]!);
  let onlyYes = true, yes = false, told = false, next = false;
  for (const m of text.replace(/https?:\/\/\S*[\w/]/g, " ").replace(/:(?=\S)/g, " ").matchAll(/([^.!?;:\n]|\.(?!\s|$))+([.!?;:\n]*)/g)) {
    let s = flat(m[0].replace(/[.!?;:\n]+$/, "").replace(/^\s*[-*\u2022]\s+/, "").replace(/\*\*|__/g, "")).toLowerCase();
    // What comes after "Dana asked:" may be somebody else's words, to the end of the message: it can only take back.
    told ||= next; next = m[2]!.includes(":");
    if (!s) continue;
    const asks = m[2]!.includes("?") && !POLITE.test(s);
    s = s.replace(TELL_ME, "").trim();
    if (!s) continue;
    let reason: Act["reason"] | null = null, dup: number | null = null;
    for (const [re, r] of REASONS) if (re.test(s)) {
      reason = r;
      // The issue it repeats is no target of its own.
      if (r === "duplicate") { const at = s.search(re), after = tokensIn(s.slice(at)); const ref = refs[after[0] ?? -1]; dup = ref?.kind === "number" ? ref.number : null; s = s.slice(0, at).trim(); }
      else s = flat(s.replace(re, " "));
      break;
    }
    const ready = READY.test(s); if (ready) s = s.replace(READY, "").trim();
    if (NO.test(s) || (HANGS.test(s) && !asks)) { events.push({ kind: "no", refs: of(s), said }); onlyYes = false; continue; }
    if (asks || told) { onlyYes = false; continue; }
    const stack = STACK.test(s); if (stack) s = flat(s.replace(STACK, " "));
    let current: Extract<Event, { kind: "say" }> | null = null;
    for (const raw of s.split(/,|&|\band then\b|\bthen\b|\band\b/)) {
      let piece = raw.trim();
      if (!piece) continue;
      if (YES.test(piece.replace(/,? please$/, ""))) { yes = true; continue; }
      for (let was = ""; was !== piece;) { was = piece; piece = piece.replace(OPENER, ""); }
      if (!piece) continue;
      if (YES.test(piece)) { yes = true; continue; }
      const verb = VERBS.find(([re]) => re.test(piece)), rest = verb ? piece.replace(verb[0], "") : piece;
      const words = rest.replace(TOKEN, " ").split(/\s+/).filter(Boolean);
      // A name with something glued on ("#12's parent") is another thing.
      const plain = words.every(w => PLAIN.has(w)) && !/\u0001'/.test(rest);
      if (!plain) { current = null; onlyYes = false; continue; }
      if (verb) {
        onlyYes = false;
        current = { kind: "say", verb: ready && verb[1] === "merge" ? "merge-when-ready" : verb[1], refs: of(rest), points: words.some(w => POINTS.test(w)) || !words.length, many: MANY.test(rest), stack, reason, of: dup, said };
        events.push(current);
      } else if (tokensIn(rest).length) { onlyYes = false; if (current) current.refs.push(...of(rest)); }
    }
  }
  if (yes && onlyYes) events.push({ kind: "say", verb: null, refs: [], points: true, many: true, stack: false, reason: null, of: null, said });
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
  if (t.kind === "pr" && known.prs.some(k => k.toLowerCase() === t.key.toLowerCase())) return true;
  const shown = named(before, { workspaces: [], prs: [] }).refs.filter(r => r.kind === "number" && r.number === ref.number && r.repo);
  return shown.length > 0 && shown.every(r => r.kind === "number" && r.repo === at.repo.toLowerCase()) ? true : null;
}

/** Whether a text asks one question, and it is whether the Assistant should do this act and no other. */
function offers(text: string, verb: Verb): boolean {
  const asked = [...withoutQuotes(text).replace(/https?:\/\/\S+/g, " ").matchAll(/(?:[^.!?\n]|\.(?!\s|$))+(\?)?/g)].filter(m => m[1]);
  if (asked.length !== 1) return false;
  let s = flat(asked[0]![0].replace(/\?$/, "")).toLowerCase();
  const ready = READY.test(s); if (ready) s = s.replace(READY, "").trim();
  if (NO.test(s) || HANGS.test(s)) return false;
  let left = s; const every = new Set<Verb>();
  for (const [re, v] of OFFERS) left = left.replace(re, () => { every.add(v); return " "; });
  if (every.size > 1) return false;
  return [...s.matchAll(OFFERED)].some(m => { const v = VERBS.find(([re]) => re.test(s.slice(m.index + m[0].length)))?.[1]; return !!v && (ready && v === "merge" ? "merge-when-ready" : v) === verb; });
}

/** Whether the Assistant's last message named exactly what the act is about, and for a bare yes the act itself. */
function pointsAt(e: Extract<Event, { kind: "say" }>, act: Act, known: Known): boolean {
  let before = e.said.before;
  for (const t of act.texts ?? []) before = before.split("\n").map(l => l.replace(/^\s*>\s?/, "")).join("\n").replace(t, " ");
  if (!before.trim() || (act.targets.length > 1 && !e.many)) return false;
  if (e.verb === null && !offers(before, act.verb)) return false;
  if (act.targets.every(t => t.kind === "report")) return true;
  const kind = act.targets[0]!.kind === "workspace" ? "workspace" : "number";
  const refs = named(before, known).refs.filter(r => r.kind === kind);
  return refs.length > 0 && refs.every(r => act.targets.some(t => is(r, t, known, before))) && act.targets.every(t => refs.some(r => is(r, t, known, before)));
}

const DOES: Record<Verb, string> = { merge: "merge it", "merge-when-ready": "merge it when it's ready", "fast-track": "fast-track it", approve: "approve it", unapprove: "take back your approval", review: "send this review", reply: "post this reply", close: "close it", archive: "archive it", report: "file it" };
export const NOT_SAID = (v: Verb) => `You haven't said to ${DOES[v]}.`;

/** Which of their messages allows each target, or why none does. The order they wrote in decides: a later no takes it back. */
export function coveredBy(messages: readonly Said[], act: Act, known: Known): Cover[] {
  const events = messages.flatMap(m => read(m, known).filter(e => !m.picked || e.kind === "no"));
  const one = (target: Target): Cover => {
    let by: Said | null = null, why = NOT_SAID(act.verb);
    for (const e of events) {
      if (e.kind === "no") {
        if (e.refs.length && !e.refs.some(r => is(r, target, known, e.said.before) !== false)) continue;
        if (by) why = `You wrote "${clipText(flat(e.said.text), 80)}" after that.`;
        by = null; continue;
      }
      if (e.verb !== null && e.verb !== act.verb) continue;
      const hits = e.refs.map(r => is(r, target, known, e.said.before));
      const top = act.top ? act.targets.find(t => t.key === act.top) : undefined;
      const names = hits.includes(true) || (e.stack && !!top && e.refs.some(r => is(r, top, known, e.said.before) === true));
      if (!names && hits.includes(null)) { why = target.kind === "workspace" ? "Several workspaces have this name." : "Several repositories may have this number."; continue; }
      if (!names && (e.refs.length || !e.points || !pointsAt(e, act, known))) continue;
      if (act.verb === "close" && (act.reason ?? "completed") !== (e.verb === null ? act.reason ?? "completed" : e.reason ?? "completed")) { why = "You haven't said to close it for this reason."; continue; }
      if (act.reason === "duplicate" && act.of !== undefined && e.verb !== null && e.of !== act.of) { why = "You haven't said which issue it repeats."; continue; }
      if ((act.texts ?? []).some(t => ![...quoted(e.said.text), ...quoted(e.said.before)].includes(flat(t)))) { why = "You haven't seen this text."; continue; }
      by = e.said;
    }
    return { target, by: by?.id ?? null, why };
  };
  return act.targets.map(one);
}
