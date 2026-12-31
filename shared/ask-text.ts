/**
 * Invariant an-ask-carries-its-text: a text the developer has to send or paste (a note, a reply, a form's answer) goes on
 * the ask as `text`, whole, line breaks included, and its card draws it with Copy. Not a place for background: that is
 * `context` or `background`. Longer than TEXT_MAX is a shown card's job, which the refusal says.
 */
export const TEXT_MAX = 3000;

/**
 * The text as it is kept: line ends normalised and the whole blank lines around it dropped, nothing else (its last line
 * keeps its spaces and tabs). Undefined: none given; "": cleared. Read once from each end, never with a pattern that
 * tries a run of spaces again from each of its characters: an agent's text has no limit until it is measured here.
 */
export function checkedText(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const first = text.search(/\S/);
  if (first < 0) return "";
  const from = Math.max(text.lastIndexOf("\n", first), text.lastIndexOf("\r", first)) + 1;
  const last = text.trimEnd().length, rest = text.slice(last).search(/[\r\n]/);
  const kept = text.slice(from, rest < 0 ? undefined : last + rest).replace(/\r\n?/g, "\n");
  if (kept.length > TEXT_MAX) throw new Error(`text holds up to ${TEXT_MAX} characters, and this is ${kept.length}. Put it on a card (show_card, a text block) and link that: links:[{label, card}].`);
  return kept;
}

/**
 * An ask that names its text as something to send or paste: "send Dana the note", "paste these answers into the form",
 * "the reply below". Not what the command prints: "paste the code back", "paste the answer back". In doubt it is one to
 * send: a Copy too many costs nothing, a missing one does.
 */
const NAMES_IT = /\b(?:send|paste|post|forward|submit|reply|copy)\b(?:\s+[\w'\u2019-]+){0,6}?\s+(?:(?:this|these|those)(?!\s+(?:code|link|url|command|address)(?:e?s)?\b)|(?:text|note|message|comment|draft|e-?mail|announcement)s?|repl(?:y|ies)|summar(?:y|ies)|answers?(?!\s+(?:back|here)\b))\b|\b(?:(?:text|note|message|comment|draft|e-?mail|announcement|answer)s?|repl(?:y|ies)|summar(?:y|ies))\b[^.?!\n]{0,30}\bbelow\b/i;
/** a-text-beside-a-command-explains-it: on a card with a command, a text its ask doesn't name is why to run it. */
export const explains = (item: { command?: string | null }, ...words: (string | null | undefined)[]): boolean => !!item.command && !words.some(w => !!w && NAMES_IT.test(w));
/** What the agent hears then, in the reply to its call. */
export const EXPLAINS_NOTE = 'Your text stands above the command as its explanation, without Copy. If the developer should send or paste it, call again with an ask that says it in English ("paste this", "send Dana the note below"), or ask for the text by itself, without the command.';
