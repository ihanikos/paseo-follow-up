/** Signs that belong to the sentence when they stand at a link's end, but for those a link itself ends with. */
const BEHIND = /[\p{P}<>|`^]/u, ITS_OWN = /[/&%#@_-]/, OPENS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };
/**
 * The link at the start of `raw`, which runs to where the reader stopped (mostly a space): without the punctuation,
 * quotes and brackets behind it. A closing bracket that the link itself opened stays in it.
 */
export function linkOf(raw: string): string {
  const many: Record<string, number> = {};
  for (const c of raw) if (/[()[\]{}]/.test(c)) many[c] = (many[c] ?? 0) + 1;
  let end = raw.length;
  for (; end; end--) {
    const c = raw[end - 1]!, open = OPENS[c];
    if (!BEHIND.test(c) || ITS_OWN.test(c) || open && (many[open] ?? 0) >= many[c]!) break;
    if (many[c]) many[c]!--;
  }
  return raw.slice(0, end);
}
