// a-word-is-a-word-in-any-script (#1641): the one way to split people's text into words. A split on [^a-z0-9] finds
// none in Hebrew, Korean or Russian, so whatever compared them lost or mixed them up.
// Chinese, Japanese and Thai put no spaces between words: a clause is one word there, so it matches only when equal.

/** Small letters first: some have one character for a letter with its mark where the capital has two ("ǰ"). */
const composed = (text: string) => text.toLowerCase().normalize("NFC");
/** Lower-cased words. One starts with a letter or number: marks belong to it (Hindi's vowel signs), never to an emoji. */
export const wordsIn = (text: string): string[] => composed(text).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
/** The text as its words with single spaces, "#" kept ("#12"): the same for any case, spacing and punctuation. */
export const plainWords = (text: string): string => (composed(text).match(/[\p{L}\p{N}#][\p{L}\p{M}\p{N}#]*/gu) ?? []).join(" ");
/** Long enough to say something: `min` letters, or two in Chinese, Japanese and Korean, whose words are shorter. */
export const longEnough = (word: string, min = 3): boolean => word.length >= (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(word) ? 2 : min);
/** Whether what is left of a text still says something, unlike "KEY=": two Latin words, or any in another script. */
export const saysMore = (text: string): boolean => /[a-z]{2,}\s+\S|(?![a-z])\p{L}[\p{L}\p{M}]/iu.test(text);
/** Whether a letter of another script than Latin is in it: beside a list of English words, what it says isn't known. */
export const otherScript = (text: string): boolean => /(?!\p{Script=Latin})\p{L}/u.test(text);
/**
 * The words to find a name by, without `stop`. A Latin name or number written against another script ("API認証") counts
 * as that name alone, never also as the whole word: "API" finds it, and it is one hit. Any other word stays whole.
 */
export const nameWords = (text: string, stop: ReadonlySet<string>): string[] => {
  const kept = (words: string[] | null) => (words ?? []).filter(w => longEnough(w) && !stop.has(w));
  return wordsIn(text).flatMap(w => { const names = otherScript(w) ? kept(w.match(/[\p{Script=Latin}0-9][\p{Script=Latin}\p{M}0-9]*/gu)) : []; return names.length ? names : kept([w]); });
};
