/**
 * Invariant an-ask-carries-what-it-points-at: an item in Needs you carries what the developer needs, or a link that
 * opens it. This reads an ask's words for a pointer at something outside it ("the card above", "text in chat", "do
 * these renders look right?"). With nothing linked the call is refused with the way out; `links: []` says the words
 * mean something else (a question about how cards work is a fair question). Pure; the callers are ask_question,
 * needs_you and update_obligation's ask.
 */
export type ShownCard = { id: string; title: string; by?: string };
export type AskWords = { title?: string | null; question?: string | null; background?: string | null; big?: string | null; options?: readonly { label: string; consequence?: string | null }[] };

/** Words that nearly always mean a picture an agent made to be looked at. */
const PICTURE = "(?:renders?|mock-?ups?|mocks|screenshots?|screen ?shots?)";
/** Words for something shown that are just as often the product's own (a gift card, a Docker image, a landing page). */
const SHOWN = "(?:renders?|mock-?ups?|mocks?|screenshots?|screen ?shots?|cards?|images?|pictures?|photos?|diagrams?|charts?|previews?|videos?|recordings?)";
/** Something written that only the chat holds. */
const WRITTEN = "(?:texts?|drafts?|messages?|notes?|details|lists?|links?|steps|commands?|plans?|tables?|summary|wording|comparison|numbers|results|reasons|analysis|report|snippets?|values?|instructions)";
/** What an agent writes for the developer to send. Not beside "in chat": "should the bot post in chat?" is the product's. */
const SENT = `(?:${WRITTEN}|repl(?:y|ies)|e-?mails?|posts?|comments?|answers?)`;
/** "Should the bot post the summary in chat?": a question about what the product shows, before the thing it shows. */
const NOT_PRODUCT = "(?<!\\b(?:should|could|would|can|do|does|must|shall)\\b[^.?!\\n]*\\b(?:show|post|put|display|print|keep|hide|render|write)s?\\s+(?:[\\w'’-]+\\s+){0,3})";
const SOON = "(?:\\s+[\\w'’-]+){0,2}?\\s+";
const END = "(?=\\s*(?:$|[.,;:?!)\\]\"”\\n]|(?:is|are|and|or|but|to|as|look|looks|show|shows|work|works|before|then|if|today|tonight|tomorrow|now|please|first|by|for|with)\\b))";
const I_MADE = "(?:that\\s+)?(?:I|we)(?:['’]ve|\\s+have)?\\s+(?:just\\s+)?(?:showed|shown|sent|made|posted|shared|wrote|written|drafted|drew|put|pasted|attached|listed)\\b";

const re = (s: string, flags = "i") => new RegExp(s, flags);
/** Tried on every field. */
const ALWAYS = [
  // "the card above", "both mockups attached", "render below", "(page below)"
  re(`\\b(?:the |this |these |those |both |my )?(?:${SHOWN}|page|table)(?:\\s+(?:is|are|shown|right|just))?\\s+(?:above|below|attached)\\b(?!\\s+(?:the|a|an|to|\\d))`),
  re(`\\b(?:attached|above|below)\\s+${SHOWN}\\b`),
  // "the card I showed you", "the message I wrote"
  re(`\\b(?:the|this|that|these|those|my)(?:\\s+[\\w'’-]+){0,2}?\\s+(?:${SHOWN}|${SENT}|page)\\s+${I_MADE}(?!\\s+in\\s+(?:the|our|an?)\\s+(?:[\\w'’-]+\\s+)?(?:wiki|docs?|repo|repository|readme|codebase|database|tests?|settings|config|backlog)\\b)`),
  re("\\b(?:as|like|what)\\s+(?:I|we)\\s+(?:showed|sent|posted|shared|wrote|described|listed|said)\\s+(?:you\\s+)?(?:above|earlier|before|in\\b)"),
  // "text in chat", "(in chat)", "see the chat", "in my last message"
  re(`${NOT_PRODUCT}\\b${WRITTEN}(?:\\s+(?:is|are|it|goes|posted|written|pasted|ready|right))*\\s+(?:in|from)\\s+(?:the |this |our |my )?chat\\b${END}`),
  // "Paste the command from the chat into your terminal": an order to take it from there, at the start of a clause
  re(`(?:^|[.!?:;(]\\s*|\\n)(?:please\\s+)?(?:copy|paste|use|send|run|post|forward|take|add)\\s+(?:[\\w'’-]+\\s+){0,4}?${SENT}\\s+from\\s+(?:the |this |our |my )?chat\\b`),
  re("(?:^|[(\\[:;.]\\s*|\\s[-–—]\\s*)(?:it's |it is |they're |all )?(?:in|see) (?:the |this |our |my )?chat\\b(?=\\s*(?:$|[).;\\]]))"),
  re("\\b(?:see|read|check|copy it from|copied from|as written in|as posted in|written in|pasted in|posted in) (?:it in )?(?:the |this |our |my )chat\\b"),
  re("\\b(?:in|from|see) my (?:last|previous|earlier|latest) (?:message|reply|comment|answer)\\b|\\bmy (?:message|reply|comment) above\\b"),
  // "see attached", "is attached."
  re("\\bsee (?:the )?attach(?:ed|ments?)\\b|\\((?:see )?attached\\)|\\b(?:is|are) attached(?:\\s+(?:here|above|below))?\\s*(?=$|[.,;:?!)])"),
  // "do these renders look right?", "which mockup", "on the left render"
  re(`\\b(?:these|those|both|this|which(?:\\s+of\\s+(?:the|these|those))?)(?:\\s+(?:two|three|four|new|dark|light|\\d+))?\\s+${PICTURE}\\b(?!\\s+(?:test|tests|job|jobs|tool|script|path|loop|time|step|library|server))`),
  re(`\\b(?:in|on|from|per|match|matches|like)\\s+(?:the|my)${SOON.replace("{0,2}?", "{0,1}?")}(?:mock-?ups?|renders?)\\b(?!\\s+(?:test|tests|job|jobs|tool|script|path|loop|time|step|function|phase|pass|tree|queue|thread|cost))`),
  // "Look at the picture", "(see the diagram)": an order to look, at the start of a clause
  re(`(?:^|[.!?:;(]\\s*|\\n|\\s[-–—]\\s*)(?:please\\s+)?(?:see|look at|have a look at)\\s+(?:the|this|these|those|both|my)${SOON}?\\s*${SHOWN}\\b`),
];
/** Only in the ask's own words, never an option's: there "above" may mean the option before it. */
const ABOVE = [
  re("(?<!same )\\b(?:shown|listed|described|mentioned|explained|laid out|pictured|see|written|posted|drafted|outlined)\\s+(?:right |just )?above\\b(?!\\s+(?:the|a|an|\\d))"),
  re(`\\b(?:the|this|these|those|my)(?:\\s+[\\w'’-]+){0,2}?\\s+${SENT}\\s+(?:right |just )?above\\b${END}`),
];
/** A thing written below: a question's own background and options sit below it, so only with neither. */
const BELOW = re(`\\b(?:the|this|these|those|my)(?:\\s+[\\w'’-]+){0,2}?\\s+${SENT}\\s+(?:right |just )?below\\b${END}`);
/** Links, PRs or issues said to stand by the ask: "(links below)", "the PRs I listed below", "linked below". */
const LINKS_BY = [
  re(`${NOT_PRODUCT}\\b(?:links?|urls?|PRs?|MRs?|(?:pull|merge) requests?|issues?|tickets?)\\s+(?:${I_MADE}\\s+|(?:is|are|linked|listed|shown|given|attached|posted|pasted|mentioned)\\s+){0,2}(?:right |just )?(?:below|above)\\b${END}`),
  re(`${NOT_PRODUCT}\\b(?:linked|links?)\\s+(?:right |just )?(?:below|above)\\b${END}`),
];
/** The same for anything else said to stand below: "Paste this below", "listed below", "(text below)", "see below". */
const BELOW_TOO = [
  re(`\\b(?:listed|described|written|quoted|mentioned|given|pasted|copied|drafted|outlined|posted|shown|explained)\\s+(?:right |just )?below\\b${END}`),
  re(`(?:^|[.!?:;(,]\\s*|\\n|\\b(?:and|then|please)\\s+)(?:copy|paste|send|post|forward|run|use|read|check|review|approve|answer|do|see|sign)\\s+(?:(?:this|these|that|those|it|them|what's|what is)\\s+)?(?:right |just )?below\\b${END}`),
  re(`(?:^|[(\\[:;,]\\s*|\\s[-–—]\\s*)(?:see\\s+)?${SENT}\\s+(?:is\\s+|are\\s+)?below\\b${END}`),
  re("\\((?:see )?below\\)"),
];
const SAYS_LINKS = /\b(?:links?|linked|urls?|PRs?|MRs?|requests?|issues?|tickets?)\b/i;
/** Whether the words an ask points with (`pointsOutside`) are links, PRs or issues, which found links answer. */
export const pointsAtLinks = (said: string | null) => !!said && LINKS_BY.some(r => r.test(said)) && SAYS_LINKS.test(said);
/** Read only where the workspace shows a card: without one, "this card" can only be the product's. */
const WITH_CARDS = [
  re("\\b(?:on|in|from|per) (?:this|that|my|the shown) card\\b"),
  re("\\bthe card (?:shows|lists|compares|says)\\b|\\bthe (?:options|variants|versions|designs|layouts) (?:on|in) the card\\b"),
  re(`\\b(?:the|that) card (?:earlier|before|from (?:earlier|before|yesterday|today))\\b`),
  re("\\b(?:the|look at the|from the) (?:screenshots?|pictures?|images?)\\s*(?=$|[?.!,;)])"),
  // "happy with the renders?", "do the new screenshots look right?"
  re("\\bthe (?:new |latest |updated |final |two |three |four )?(?:renders|mock-?ups|screenshots|screen ?shots)\\s*(?=$|[?.!,;)]|(?:look|ok|okay|good|right|fine|ready|match)\\b)"),
  // "Pick a favicon from the card", never "remove the badge from the card"
  re("(?:^|[.!?:;(]\\s*|\\n)(?:please\\s+)?(?:pick|choose|select|use|take|copy|paste|send|approve)\\s+[^.?!\\n]{1,60}?\\bfrom the card\\b"),
];

/** Pointing words an ask's own text answers (an-ask-carries-its-text): they name something written ("the draft below"), or only a place it can stand ("paste this below"). Never a card, a picture, a page or links. */
const WRITTEN_THING = re(`\\b${SENT}\\b`), OTHER_THING = re(`\\b(?:${SHOWN}|page|attached|attachments?|my (?:last|previous|earlier|latest))\\b`);
const PLACE = re("\\b(?:above|below)\\b"), SHOWN_THERE = re("^(?:as|like|what)\\b|\\b(?:shown|pictured|explained|described|mentioned)\\b");
const meansText = (said: string) => !SAYS_LINKS.test(said) && !OTHER_THING.test(said) && (WRITTEN_THING.test(said) || PLACE.test(said) && !SHOWN_THERE.test(said));

/** The words that point at something outside the ask, or null. */
export function pointsOutside(ask: AskWords, cardsShown = false, /** Its links are there to open, so "links below" is true. */ linked = false, /** It carries a text to send, which answers the words that can mean it. */ text = false): string | null {
  const carried = text;
  const own = [ask.title, ask.question, ask.background, ask.big].filter((t): t is string => !!t?.trim());
  const options = (ask.options ?? []).flatMap(o => [o.label, o.consequence ?? ""]).filter(Boolean);
  const hit = (texts: readonly string[], rules: readonly RegExp[], ok: (text: string, at: number) => boolean = () => true) => {
    for (const text of texts) {
      // A page the words link themselves (URLs in an ask are clickable) is what they point at.
      if (/https?:\/\/\S/i.test(text)) continue;
      for (const rule of rules) for (const m of carried ? text.matchAll(new RegExp(rule, "gi")) : [rule.exec(text)]) {
        if (!m || !ok(text, m.index)) continue;
        const said = m[0].replace(/^[\s(\[:;.!?\u2013\u2014-]+/, "").replace(/\s+/g, " ").trim();
        if (!carried || !meansText(said)) return said;
      }
    }
    return null;
  };
  // What the item itself holds after the words ("paste this below:" and the lines) is right there.
  const nothingAfter = (text: string, at: number) => !/\n\s*\S|\b(?:below|above)\s*:\s*\S/i.test(text.slice(at));
  // "Should the page show links below?": what the product draws, not what stands by the ask.
  const product = (text: string) => /\b(?:should|could|would|can|do|does|must|shall)\b[^.?!\n]*\b(?:show|display|hide|render|print)s?\b[^.?!\n]*\bbelow\b/i.test(text);
  const isLinks = (text: string, at: number) => linked && /^\W*(?:[\w'\u2019-]+\s+){0,4}?links?\b/i.test(text.slice(at));
  const page = own.some(t => /https?:\/\/\S/i.test(t));
  return (linked || page ? null : hit(own, LINKS_BY, (text, at) => nothingAfter(text, at) && !(options.length && !/\blink/i.test(text.slice(at)))))
    ?? hit([...own, ...options], ALWAYS)
    // "The list above" under a list in the same text points at itself.
    ?? hit(own, ABOVE, (text, at) => !/\n/.test(text.slice(0, at).trim()) && !isLinks(text, at))
    ?? (!ask.background?.trim() && !options.length ? hit(own, [BELOW, ...BELOW_TOO], (text, at) => nothingAfter(text, at) && !product(text) && !isLinks(text, at)) : null)
    ?? (cardsShown ? hit([...own, ...options], WITH_CARDS) : null);
}

/** The shown cards an ask names itself, by id or whole title: what it points at, with nothing to guess. */
export function namedCards(ask: AskWords, cards: readonly ShownCard[]): ShownCard[] {
  const said = [ask.title, ask.question, ask.background, ...(ask.options ?? []).flatMap(o => [o.label, o.consequence])].filter(Boolean).join("\n").toLowerCase();
  const has = (name: string) => {
    const n = name.trim().toLowerCase();
    if (n.length < 4) return false;
    for (let i = said.indexOf(n); i >= 0; i = said.indexOf(n, i + 1)) if (!/[\p{L}\p{N}-]/u.test(said[i - 1] ?? " ") && !/[\p{L}\p{N}-]/u.test(said[i + n.length] ?? " ")) return true;
    return false;
  };
  return cards.filter(c => has(c.title) || (/[-_\d]/.test(c.id) && has(c.id)));
}

/** The refusal: what the words point at, and each way out, ready to pass. */
export function pointsOutsideError(said: string, cards: readonly ShownCard[], agentId: string | null, canShow = true, /** What the ask names with no link anywhere. */ missing: readonly string[] = []): string {
  const own = [...cards.filter(c => c.by === agentId), ...cards.filter(c => c.by !== agentId)];
  const first = own[0];
  if (pointsAtLinks(said)) return [
    `Not asked yet: "${said}" points at links this item doesn't carry, and the developer answers it in Needs you, without your chat.`,
    `${missing.length ? `Nothing here says where ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"}` : "Neither the task's evidence nor the ask holds one"}. Add ${missing.length === 1 ? "it" : "them"}: links:[${(missing.length ? missing : ["what it is"]).slice(0, 3).map(m => `{label:"${m.replace(/"/g, "'")}", url:"https://…"}`).join(", ")}]${missing.length > 3 ? ", and the rest the same way" : ""}. The URLs in the task's evidence work too.`,
    "If the words mean something else, send the same call with links:[].",
  ].join(" ");
  return [
    `Not asked yet: "${said}" points at something this item doesn't carry, and the developer answers it in Needs you, without your chat.`,
    canShow && first ? `Link the card: links:[{label:"${first.title.replace(/"/g, "'")}", card:"${first.id}"}]. Shown now: ${own.map(c => `${c.id} "${c.title}"${c.by === agentId ? "" : " (another agent's)"}`).join(", ")}.` : null,
    canShow ? `${first ? "Something else, or a" : "A"} picture or anything long: show_card it, then link that card; a file or page: links:[{label, path}] or [{label, url}]; short words: write them into the ask.`
      : "Write it into the ask, or link the page: links:[{label, url}].",
    "A text they send or paste goes in text, whole: its card has Copy.",
    "If the words mean something else, send the same call with links:[].",
  ].filter(Boolean).join(" ");
}

/** Marks the refusal, so a caller that teaches with an example call leaves it as it is. */
export const pointsRefusal = (error: unknown) => !!(error as { pointsOutside?: boolean } | null)?.pointsOutside;

/**
 * The links an ask goes out with. Given (even `[]`): as they are. Words that point nowhere: none. Words that name a
 * shown card: that card, linked for the agent. Else what the ask it replaces linked (`kept`), or a refusal.
 */
export function linksFor<L extends { card?: string; label?: string }>(ask: AskWords, given: readonly L[] | undefined, at: { cards: readonly ShownCard[]; agentId: string | null; kept?: readonly L[]; canShow?: boolean; /** The links Follow-up found itself (an-ask-shows-its-links): the caller adds them, and here they answer "links below". */ found?: { any: boolean; missing: readonly string[] }; /** The ask's own text to send (an-ask-carries-its-text): what "the draft below" means. */ text?: string | null }): (L | { card: string; label?: string })[] {
  if (given) return [...given];
  const look = (text: boolean) => pointsOutside(ask, at.cards.length > 0, !!at.found?.any && !at.found.missing.length, text);
  const kept = (at.kept ?? []).filter(l => !l.card || at.cards.some(c => c.id === l.card));
  const said = look(!!at.text);
  if (!said) return at.text && look(false) ? kept : [];
  const named = namedCards(ask, at.cards).slice(0, 4);
  if (named.length) return named.map(c => ({ card: c.id }));
  if (kept.length) return kept;
  throw Object.assign(new Error(pointsOutsideError(said, at.cards, at.agentId, at.canShow ?? true, at.found?.missing)), { pointsOutside: true as const });
}

/** What an agent's own open ask says: the brief on its row, or the needs_you it called this turn (no brief yet). */
export type OpenAsk = { ask: string; links?: readonly { card?: string }[] };

/**
 * The agent's open ask. While its turn runs, a needs_you it called this turn is the ask (the brief is only made when the
 * turn ends, and the call replaces the older one); otherwise the brief still open on its row.
 */
export function openAskOf(brief: (OpenAsk & { state: string }) | null, call: { turnId: string | null; at: number; call: OpenAsk & { kind: string } } | null, turn: { turnId: string | null; at: number } | null): OpenAsk | null {
  if (call && turn && (turn.turnId ? call.turnId === turn.turnId : call.at >= turn.at)) return call.call.kind === "done" ? null : call.call;
  return brief?.state === "open" ? brief : null;
}

/** Why an agent can't take this card away now, or null: an open question, or the main agent's open ask, links it. */
export function cardHeld(id: string, questions: readonly { id: string; answer?: unknown; closed?: unknown; links?: readonly { card?: string }[] }[], ask: OpenAsk | null): string | null {
  const asking = questions.filter(q => !q.answer && !q.closed && q.links?.some(l => l.card === id)).map(q => q.id);
  if (asking.length) return `${asking.join(", ")} still ask${asking.length === 1 ? "s" : ""} the developer about this card. Withdraw ${asking.length === 1 ? "it" : "them"} first (withdraw_question), or leave the card until it's answered.`;
  if (ask?.links?.some(l => l.card === id)) return `The open ask in Needs you ("${ask.ask}") links this card, so it stays until the developer is done with it.`;
  return null;
}
