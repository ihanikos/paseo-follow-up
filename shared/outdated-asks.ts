import { forgeOf, NAMED_REF_IN_TEXT, parsePrKey, prKeyOf, prOfUrl, prRef } from "./forge";
import { compareQuestions, normWords } from "./questions";
import { otherScript } from "./words";

/**
 * Whether an open ask is outdated (docs/needs-you.md "No outdated asks"). Pure: it reads facts and says what it found;
 * it closes nothing. An ask closes only on a fact that settles all of it. When in doubt it stays, since a lost ask costs
 * more than an old row, so words are read by what they may be, never by what they mustn't hold.
 */
export type PrFact = { state: "OPEN" | "MERGED" | "CLOSED"; /** The forge's own time, never Follow-up's. */ endedAt: string | null; openedAt: string | null; /** Its title there: an ask that quotes it asks for nothing more. */ title?: string | null; /** Closed when it was last read, which wasn't now: it can be open again. */ stale?: true };
export type OpenAsk = {
  /** `<workspaceId>/<question id>` or the brief's, for the row that says why. */
  id: string;
  /** `news`: it only reports what happened (a turn that ended, a merge). */
  kind: "news" | "question" | "action" | "review" | "decision";
  title: string;
  /** Everything else the developer reads on it: the question, its background, what each option leads to. */
  body: readonly string[];
  options: readonly string[];
  /** PR keys and URLs. */
  links: readonly string[];
  askedAt: string;
  /** Its agent runs or idles in Paseo, so its next turn can say whether it still needs this. */
  agentLoaded: boolean;
  /** Marked important, or about something that runs right now: it keeps its own row, however old. */
  held: "important" | "running" | null;
  /** Every repository its workspace works in: a bare "#12" means one only when there is one. */
  repos: readonly string[];
  archived: boolean;
  /** Its task was dropped as not needed. Never for one marked done: that may leave its question standing. */
  taskDropped: boolean;
  /** Follow-up's own card for an agent's step (a-pr-step-needs-permission): the pull requests its press is about, and no others it mentions. */
  step?: readonly string[];
};
export type AnsweredAsk = { id: string; /** As the reason names it: "Q3 in Parcel tracker". */ name?: string; title: string; body: readonly string[]; options: readonly string[]; links: readonly string[]; answeredAt: string; byDeveloper: boolean };
/** `prs` by lower-case key; one that isn't there wasn't read. `quietDays`: Still needed?'s setting, null for Never. */
export type AskFacts = { now: number; prs: ReadonlyMap<string, PrFact>; answered: readonly AnsweredAsk[]; quietDays: number | null };
export type AskRule = "news" | "archived" | "task-dropped" | "pr-merged" | "pr-closed" | "pr-ended" | "answered-elsewhere" | "alike-elsewhere" | "repo-unsure" | "pr-unread" | "pr-open" | "pr-doubt" | "no-fact";
/** `doubt`: something it names is over, but not certainly the whole ask. */
export type AskVerdict = { verdict: "close" | "still-needed" | "keep"; rule: AskRule; reason: string; doubt: boolean };

const TOKEN = "\u00a7";
/** A hyphenated word that is no repository's name ("re-check #83"), as shared/change-refs.ts reads it. */
const HYPHENED = /^(?:re|pre|post|un|non|co|auto|force|squash|fast|cherry)-|-(?:up|off|in|out|on|back|merge|check)$/i;

/** The PRs a text names, and the text with each as one token. */
function readRefs(text: string, repos: readonly string[]): { text: string; keys: string[]; bare: { text: string; sigil: string; number: string }[]; unsure: string[] } {
  const keys: string[] = [], bare: { text: string; sigil: string; number: string }[] = [], unsure: string[] = [];
  const known = (name: string) => { const n = name.toLowerCase(); const hits = repos.filter(r => r.toLowerCase() === n || r.toLowerCase().endsWith(`/${n}`)); return hits.length === 1 ? hits[0]! : null; };
  const plain = text.replace(/https?:\/\/[^\s<>)\]]+/gi, url => {
    const pr = prOfUrl(url.replace(/[.,;:!?'"]+$/, "")); if (!pr) return " (link) ";
    keys.push(prKeyOf(pr.repo, pr.number).toLowerCase()); return ` ${TOKEN} `;
  });
  const out = plain.replace(new RegExp(NAMED_REF_IN_TEXT.source, "g"), (whole: string, name: string | undefined, gap: string | undefined, sigil: string, number: string) => {
    const attached = !!name && gap === undefined;
    const repo = name ? known(name) ?? (name.includes("/") && attached ? name : null) : null;
    if (repo) { if ((forgeOf(repo) === "gitlab") === (sigil === "!")) keys.push(prKeyOf(repo, number).toLowerCase()); else unsure.push(whole); return ` ${TOKEN} `; }
    // "other-repo #83" may name a repository nothing here knows, so its number says nothing.
    if (attached || (name && /[-_/]/.test(name) && !HYPHENED.test(name))) { unsure.push(whole); return ` ${TOKEN} `; }
    bare.push({ text: `${sigil}${number}`, sigil, number });
    return `${name ? `${name}${gap}` : ""}${TOKEN}`;
  });
  return { text: out, keys, bare, unsure };
}

/** Every PR an ask names, by lower-case key, and the references whose repository isn't certain. */
export function namedPrs(a: Pick<OpenAsk, "title" | "body" | "options" | "links" | "repos" | "step">): { keys: string[]; unsure: string[] } {
  if (a.step) return { keys: a.step.map(k => k.toLowerCase()), unsure: [] };
  const read = readRefs([a.title, ...a.body, ...a.options].join("\n"), a.repos);
  const keys = [...read.keys, ...linkedPrs(a.links)], unsure = [...read.unsure];
  // Naming one other repository is enough for a bare number to mean that one.
  const repos = new Set([...a.repos.map(r => r.toLowerCase()), ...keys.map(k => parsePrKey(k)?.repo ?? k)]);
  for (const b of read.bare) {
    const said = keys.filter(k => parsePrKey(k)?.number === Number(b.number));
    if (new Set(said).size === 1) continue;
    const only = repos.size === 1 ? [...repos][0]! : null;
    if (only && (forgeOf(only) === "gitlab") === (b.sigil === "!")) keys.push(prKeyOf(only, b.number)); else unsure.push(b.text);
  }
  return { keys: [...new Set(keys)], unsure: [...new Set(unsure)] };
}
const linkedPrs = (links: readonly string[]) => links.flatMap(l => { const p = parsePrKey(l) ?? prOfUrl(l); return p ? [prKeyOf(p.repo, p.number).toLowerCase()] : []; });

const VERB = "(?:re-?)?(?:squash(?:\\s*(?:and|&|-)\\s*|\\s+)merge|merge|approve|review|land|sign off(?: on)?)";
const FILL = "(?:the|this|these|those|both|all|open|two|three|prs?|mrs?|pull requests?|merge requests?|stack|stacked)";
const PRS = `(?:${FILL}\\s+)*${TOKEN}(?:\\s*(?:,\\s*and|,|and|&|\\+)\\s*(?:${FILL}\\s+)*${TOKEN})*`;
const VERBS = `${VERB}(?:\\s*(?:,\\s*(?:and|then)|,|and|then|&)\\s*${VERB})*`;
const THEM = "(?:it|them|this|(?:the|this|these) (?:prs?|mrs?|pull requests?|stack))";
const DONE = "(?:approved|merged|reviewed|landed)";
/** A word of the purpose; "and" may join a second thing to it. */
const WHY = "(?!(?:and\\b|&))[^;:.,()\\s]+";
/** What may follow: when, a purpose, a title after ":" or in parentheses, a remark. `asksMore` then refuses any second thing in it. */
const TAIL = `(?:\\s+(?:now|today|please|on github))?(?:\\s+to (?:fix|unblock) ${WHY}(?:\\s+${WHY})*)?(?:\\s*(?:[:;.]\\s*[^\\n]+|\\([^()\\n]+\\)))?\\s*[.!?]*$`;
/** What a second thing to do begins or joins with. */
const TODO = "then|after|afterwards|once|before|until|unless|when|while|also|plus|next|or|if|whether|which|what|please|needs?|should|must|want|deploy|release|publish|ship|run|rerun|rotate|tell|ask|say|send|reply|decide|pick|choose|confirm|verify|check|test|try|watch|make sure|let me|update|create|add|remove|delete|revert|enable|disable|turn|set|move|close|open|start|stop|write|read";
/** People, or a role: "dana", "dana, lee or rin", "one of dana or lee", "a code owner". */
const NAME = `(?!(?:${TODO}|to|for|from|on|of|and|a|an|the|${VERB})\\b)@?[\\p{L}][\\p{L}\\p{N}_.'\u2019-]{0,39}`;
const WHO = `(?:(?:either|both|one|any)\\s+(?:of\\s+)?|(?:a|an|the|another)\\s+)?${NAME}(?:\\s+${NAME})?(?:\\s*(?:,\\s*(?:or|and)\\s+|,\\s*|\\s(?:or|and)\\s+)${NAME}(?:\\s+${NAME})?){0,7}`;
const OK = "(?:(?:a|an|one|two|another|the|the last)\\s+)?(?:(?:second|first|third|new|approving|last)\\s+)?(?:approvals?|reviews?|sign-offs?)";
/**
 * Whoever is surely a person: a login, a name written as one, or a role. One can also get or have an access, a token or a
 * seat "to approve #12", and those aren't settled by the merge.
 */
const THING = "access|permission|right|token|key|secret|password|credential|login|account|seat|license|licence|time|approval|link|invite|budget|help".split("|").map(w => `[${w[0]}${w[0]!.toUpperCase()}]${w.slice(1)}`).join("|");
const CALLED = `(?!(?:${THING})s?\\b)\\p{Lu}\\p{Ll}[\\p{L}'\u2019-]{0,38}`;
const PERSON = `(?:@[\\p{L}\\p{N}][\\p{L}\\p{N}_.-]{0,38}|${CALLED}(?:\\s+${CALLED})?|(?:(?:an?|the|another|one)\\s+)?(?:code owner|owner|reviewer|maintainer|teammate|colleague)|some(?:body|one)|any(?:body|one)|someone else)`;
const PEOPLE = `(?:(?:either|both|one|any)\\s+(?:of\\s+)?)?${PERSON}(?:\\s*(?:,\\s*(?:or|and)\\s+|,\\s*|\\s(?:or|and)\\s+)${PERSON}){0,7}`;
/** To get it from somebody: no more than the approval itself. */
const FROM_THEM = [
  `^(?:please\\s+)?(?:ask|remind|nudge|ping)\\s+${WHO}\\s+(?:to\\s+)?(?=${VERB}\\b)`,
  `^(?:please\\s+)?(?:get|ask(?:\\s+${WHO})?\\s+for)\\s+${OK}(?:\\s+from\\s+${WHO})?\\s+(?:on|for|of)\\s+(?=(?:${FILL}\\s+)*${TOKEN})`,
].map(x => new RegExp(x, "iu"));
/** The same of one it gets or has do it. Upper and lower case count here. */
FROM_THEM.push(new RegExp(`^(?:[Pp]lease\\s+)?(?:[Gg]et\\s+${PEOPLE}\\s+to|[Hh]ave\\s+${PEOPLE}(?:\\s+to)?)\\s+(?=${VERB}\\b)`, "u"));
/** An ask's first line is short; a longer one is no shape of these. */
const LINE_MAX = 600;
/** "#12 is green;", before what it asks. */
const GREEN = new RegExp(`^${PRS}\\s+(?:is|are)\\s+(?:green|ready|approved)\\s*[:;,.]\\s*`, "i");
/**
 * The whole ask is to merge, approve or review PRs: "Merge #12", "Get #12 approved, then merge it", "#12 is green;
 * approve and merge", "Get dana or lee to approve #12" (read as "approve #12"). What isn't one of these shapes may ask for more.
 */
const ONLY_PRS = [
  `^(?:please\\s+|(?:can|could|would) you\\s+(?:please\\s+)?)?${VERBS}\\s+(?:${PRS}|${THEM})${TAIL}`,
  `^(?:please\\s+)?get\\s+${PRS}\\s+${DONE}(?:\\s*(?:,\\s*(?:and|then)|,|and|then|&)\\s*(?:${DONE}|${VERBS}\\s+${THEM}))*${TAIL}`,
  `${GREEN.source}(?:please\\s+)?${VERBS}(?:\\s+${THEM})?${TAIL}`,
].map(x => new RegExp(x, "i"));
/** Any of these beside it may be a second thing to do, or one that waits for the merge. English only, so a purpose in another script is never read as nothing more (`otherScript`). */
const MORE = new RegExp(`\\?|\\b(?:${TODO})\\b`, "i");
/** Answers a merge settles, whichever was meant. */
const SETTLED_OPTION = /^(?:yes|no|(?:merge|approve|review)(?:d)?(?: it| them| now)?|not (?:yet|now)|wait|hold|later|skip|done)$/i;

/**
 * Words that only say how these PRs get approved and merged, and in what order. Everything beside the ask must be made of
 * these alone: what a sentence with any other word asks for isn't known ("Paste the key here", "Review the contract").
 */
const ABOUT_THEM = new Set(`${TOKEN} pr prs mr mrs it its it's they they're them this that these those both each all one two three first second third the either a an is are be been was were isn't aren't
  need needs needed require requires still only just more another approval approvals approve approves approved approving review reviews reviewed reviewer reviewers people merge merges merged merging land lands landed
  can can't cannot could to from of on for by with and or so in goes top stacked before after until once when then now green ready checks ci rebased head`.split(/\s+/));
/** One more PR than the ask names: "it needs another PR", "merge the other one too". */
const ONE_MORE = /\b(?:an?|another|more|new|one|two|three|first|second|third)\s+(?:prs?|mrs?|ones?)\b|\b(?:another|more|needs? (?:one|two|three))$/i;
/** "an approval from dana or lee". */
const FROM = /\b(?:approvals?|reviews?)\s+from\s+(.+)$/i;
/** "Reply here when it's done", with nothing to bring along: over with the PRs. */
const REPORT = /^(?:please\s+)?(?:reply|say so|tell me|let me know|ping me)(?:\s+here)?(?:\s+(?:when|once)\s+(?:you(?:'ve| have)|it(?:'s| is| has)|they(?:'re| are| have)|both(?: are| have)?|that(?:'s| is))\s+(?:been\s+)?(?:done|asked|approved|merged|reviewed|landed|in))?$/i;
const wordsIn = (x: string) => x.toLowerCase().split(/[\s,()]+/).filter(Boolean);
const TO = new Set(["to", "can", "can't", "cannot", "could"]), DOES = new Set(["approve", "review", "merge", "land"]);
/** Before "review" or "merge" these make it a thing or say who does it: "a review", "before merge", "they merge". */
const NO_ORDER = new Set("a an the this that its another more one two three first second third approving need needs needed require requires required for of by with after before until they people reviewers".split(" "));
const ITS_DO = new RegExp(`^${VERBS}\\s+(?:${PRS}|${THEM})(?:\\s+(?:first|now))?$`, "i");
/** What is reviewed or approved isn't the PRs: their checks, "the first two", "one of them". */
const OTHER_OBJECT = /\b(?:approve|review|merge|land)\s+(?:(?:the|this|these|those|that|all|both|each|another|more|an?)\s+)+(?:checks|ci|head|top|first|second|third|one|two|three|reviews?|approvals?|reviewers?|people)\b|\b(?:approve|review|merge|land)\s+(?:checks|ci|head|one|two|three|reviews|approvals)\b|\b(?:reviews?|approvals?)\s+(?:of|on|for|to)\s+(?:the\s+)?(?:checks|ci|head)\b|\b(?:checks|ci|head)\s+(?:(?:still|only|just)\s+)*(?:needs?|requires?)\b/;
const WORK = /\b(?:review|approv|need|requir|checks|ci\b|green)/;
/** A sentence of ABOUT_THEM's words that asks all the same: to do something to anything but the PRs, or once they are in. */
function orders(line: string): boolean {
  const s = line.toLowerCase(), all = s.replace(/,/g, " , ").split(/\s+/).filter(Boolean);
  if (OTHER_OBJECT.test(s)) return true;
  if (s.split(/\bthen\b/).slice(1).some(x => WORK.test(x)) || /\bafter$/.test(s) && WORK.test(s)) return true;
  const after = /\b(?:after|once|when)\s+([^,]*)/.exec(s);
  if (after && (after[1]!.trim() === TOKEN || /merg|land|that|this|\bin\b/.test(after[1]!)) && WORK.test(s.replace(after[0], ""))) return true;
  let may = false;
  return all.some((w, i) => {
    if (w === ",") may = false; else if (TO.has(w)) may = true;
    const was = all[i - 1] ?? "";
    if (!DOES.has(w) || TO.has(was) || NO_ORDER.has(was) || (was === "and" || was === "or") && may) return false;
    return !ITS_DO.test(all.slice(i).join(" ").replace(/ , /g, ", "));
  });
}
/** Whether something beside the ask may be a second thing to do, sentence by sentence. `asked`: the words of whom it asks. */
const asksMore = (text: string, asked: ReadonlySet<string>) => text.replace(/\u2019/g, "'").split(/[!;:\n]+|\.(?=\s|$)/).some(raw => {
  const line = raw.replace(/\s+/g, " ").trim();
  if (!line || REPORT.test(line)) return false;
  if (line.length > LINE_MAX || ONE_MORE.test(line)) return true;
  const from = FROM.exec(line)?.[1], whose = !!from && wordsIn(from).every(w => asked.has(w) || w === "or" || w === "and");
  return wordsIn((whose ? line.slice(0, -from!.length) : line).replace(/\bcode owners?\b/gi, "reviewer")).some(w => !ABOUT_THEM.has(w)) || orders(whose ? line.slice(0, -from!.length) : line);
});
/** A text without the PRs' own titles, where one stands by itself: in parentheses, after a colon, as its own sentence. */
function withoutTitles(text: string, titles: readonly string[]): string {
  let out = text;
  for (const t of titles) {
    const own = normWords(t), bare = own.replace(/^[a-z]+(?:\([^()]*\))?!?:\s*/i, "");
    for (const x of [own, bare]) if (x) out = out.replace(new RegExp(`(^|[(:;.\\n]\\s*)${x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s*(?:$|[).;\\n]))`, "gi"), "$1");
  }
  return out;
}

/** Whether the ask is nothing but "merge, approve or review these PRs", whose own titles are `titles`. */
function onlyAboutPrs(a: OpenAsk, titles: readonly string[]): boolean {
  const plain = (text: string) => withoutTitles(readRefs(text, a.repos).text, titles);
  const whole = plain(a.title).replace(/\(\s*\)|[:;]\s*$/g, "").replace(/\s+/g, " ").trim(); if (whole.length > LINE_MAX) return false;
  const asked = new Set(FROM_THEM.flatMap(x => wordsIn(x.exec(whole)?.[0] ?? "")));
  const title = FROM_THEM.reduce((t, x, i) => t.replace(x, i === 1 ? "approve " : ""), whole);
  // "then" between its own verbs, a closing "?" and a "please" are part of the shape.
  const said = title.replace(/\?+$/, "").replace(/\bplease\b/gi, "").replace(new RegExp(`\\bthen(?=\\s+${VERB}\\b)`, "gi"), "");
  // What stands behind the shape, after a stop or in parentheses, is read like the words beside it.
  const [, line = "", rest = ""] = /^([^:;.(]*)(.*)$/.exec(said.replace(GREEN, "")) ?? [];
  if (!ONLY_PRS.some(shape => shape.test(title)) || MORE.test(line) || otherScript(line) || asksMore(rest.replace(/[()]/g, "\n"), asked)) return false;
  if (a.links.length !== linkedPrs(a.links).length) return false;
  return !a.body.some(b => normWords(b) !== normWords(a.title) && asksMore(plain(b).replace(/[()]/g, "\n"), asked)) && a.options.every(o => SETTLED_OPTION.test(normWords(o)));
}

function judgePrs(a: OpenAsk, f: AskFacts): AskVerdict | null {
  const { keys, unsure } = namedPrs(a);
  const keep = (rule: AskRule, reason: string, doubt = false): AskVerdict => ({ verdict: "keep", rule, reason, doubt });
  if (unsure.length) return keep("repo-unsure", `It isn't certain which repository ${unsure.join(", ")} is in.`);
  if (!keys.length) return null;
  const read = keys.map(key => ({ ref: prRef(key), fact: f.prs.get(key) }));
  const refs = (of: typeof read) => of.map(p => p.ref).join(", ");
  const unread = read.filter(p => !p.fact); if (unread.length) return keep("pr-unread", `${refs(unread)} isn't read.`);
  const open = read.filter(p => p.fact!.state === "OPEN"); if (open.length) return keep("pr-open", `${refs(open)} is open.`);
  const again = read.filter(p => p.fact!.stale), unsureStill = () => keep("pr-unread", `${refs(again)} was closed when it was last read, and has to be read again.`);
  if (a.step) {
    if (again.length) return unsureStill();
    // Its card promises this. One asked for after that knew it: reopening it, or a last comment.
    const after = read.every(p => Date.parse(p.fact!.endedAt ?? "") > Date.parse(a.askedAt)), how = (s: PrFact["state"]) => refs(read.filter(p => p.fact!.state === s));
    if (!after) return keep("pr-doubt", `${refs(read)} was over before this was asked, as far as its times say.`, true);
    return { verdict: "close", rule: "pr-ended", reason: [how("MERGED") && `${how("MERGED")} merged.`, how("CLOSED") && `${how("CLOSED")} was closed.`].filter(Boolean).join(" "), doubt: false };
  }
  const closed = read.filter(p => p.fact!.state === "CLOSED"), landed = read.filter(p => p.fact!.state === "MERGED");
  const over = [landed.length ? `${refs(landed)} merged` : "", closed.length ? `${refs(closed)} closed without merging` : ""].filter(Boolean).join(" and ");
  const asked = Date.parse(a.askedAt), time = (t: string | null) => Date.parse(t ?? "");
  if (read.some(p => time(p.fact!.openedAt) > asked)) return keep("pr-doubt", `${refs(read)} was opened after the ask, so the number may mean something else.`, true);
  if (!onlyAboutPrs(a, read.flatMap(p => p.fact!.title ?? []))) return keep("pr-doubt", `${over}, but it may ask for more than that.`, true);
  // An ask made after that knew about it.
  if (!read.every(p => Number.isFinite(time(p.fact!.endedAt))) || !read.some(p => time(p.fact!.endedAt) > asked)) return keep("pr-doubt", `${refs(read)} wasn't over after the ask, as far as its times say.`, true);
  if (again.length) return unsureStill();
  return { verdict: "close", rule: closed.length ? "pr-closed" : "pr-merged", reason: `${over}.`, doubt: false };
}

const words = (list: readonly string[]) => list.map(normWords).filter(Boolean).join("\n");
/** What an ask names whole, the same thing in every workspace: never a bare number. */
const absolute = (a: Pick<OpenAsk, "title" | "body" | "options" | "links">) => new Set([...readRefs([a.title, ...a.body, ...a.options].join("\n"), []).keys, ...linkedPrs(a.links)]);

function judgeElsewhere(a: OpenAsk, f: AskFacts): AskVerdict | null {
  const named = absolute(a); if (!named.size) return null;
  const shape = (x: Pick<OpenAsk, "title" | "body" | "options">) => ({ title: x.title, question: x.body.join("\n"), options: x.options.map(label => ({ label })) });
  let alike: string | null = null;
  for (const b of f.answered) {
    if (b.id === a.id || !b.byDeveloper || !(Date.parse(b.answeredAt) > Date.parse(a.askedAt))) continue;
    const theirs = absolute(b);
    if (theirs.size !== named.size || [...named].some(k => !theirs.has(k))) continue;
    if (words([a.title]) === words([b.title]) && words(a.body) === words(b.body) && words(a.options) === words(b.options))
      return { verdict: "close", rule: "answered-elsewhere", reason: `The same question was answered as ${b.name ?? b.id}.`, doubt: false };
    if (!alike && compareQuestions(shape(a), shape(b)) === "same") alike = b.name ?? b.id;
  }
  return alike ? { verdict: "still-needed", rule: "alike-elsewhere", reason: `A question like it was answered as ${alike}.`, doubt: true } : null;
}

const DAY = 86_400_000;
export function judgeAsk(a: OpenAsk, f: AskFacts): AskVerdict {
  const close = (rule: AskRule, reason: string): AskVerdict => ({ verdict: "close", rule, reason, doubt: false });
  if (a.archived) return close("archived", "Its workspace is archived.");
  if (a.kind === "news") return close("news", "It reports what happened and asks for nothing.");
  if (a.taskDropped) return close("task-dropped", "Its task was dropped as not needed.");
  const prs = judgePrs(a, f); if (prs?.verdict === "close") return prs;
  const elsewhere = judgeElsewhere(a, f); if (elsewhere && (elsewhere.verdict === "close" || !a.held)) return elsewhere;
  const stays: AskVerdict = prs ?? { verdict: "keep", rule: "no-fact", reason: "Nothing Follow-up can read settles it.", doubt: false };
  // Facts can't tell. A loaded agent hears about it in its next turn; one that isn't never will, so the developer is asked once.
  const age = f.now - Date.parse(a.askedAt);
  return !a.held && !a.agentLoaded && f.quietDays !== null && age >= f.quietDays * DAY ? { ...stays, verdict: "still-needed" } : stays;
}
