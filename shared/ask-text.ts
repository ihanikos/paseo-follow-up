/**
 * Invariant an-ask-carries-its-text: a text the developer has to send or paste (a note, a reply, a form's answer) goes on
 * the ask as `text`, whole, line breaks included, and its card draws it with Copy. Not a place for background: that is
 * `context` or `background`. Longer than TEXT_MAX is a shown card's job, which the refusal says.
 */
export const TEXT_MAX = 3000;

/** The text as it is kept: line ends normalised and the blank lines around it dropped, nothing else. Undefined: none given; "": cleared. */
export function checkedText(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const kept = text.replace(/\r\n?/g, "\n").replace(/^(?:[ \t]*\n)+|\s+$/g, "");
  if (kept.length > TEXT_MAX) throw new Error(`text holds up to ${TEXT_MAX} characters, and this is ${kept.length}. Put it on a card (show_card, a text block) and link that: links:[{label, card}].`);
  return kept;
}
