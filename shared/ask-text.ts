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
