// Paseo's own chat composer on every version the scenes run: a <textarea placeholder> up to Paseo 0.22, a contenteditable
// editor ([data-prompt-editor], aria-placeholder) from 0.23. Both sit in message-input-root, which keeps Follow-up's own
// fields ("Message the agent about this") out. .click(), .fill() and .press() work on both; inputValue() throws on an
// editor, so read with readComposer. A scene that finds no composer fails: a locator's own wait times out, and
// composerSettled and composerHolds throw.
export const COMPOSER = '[data-testid="message-input-root"] :is(textarea, [data-prompt-editor])';
/** The same, only while it shows a chat's placeholder ("Message the agent, tag @files, ...", "Message, @files" on a phone). */
const CHAT_COMPOSER = '[data-testid="message-input-root"] :is(textarea[placeholder^="Message"], [data-prompt-editor][aria-placeholder^="Message"])';

/** The composer on screen: the last one, as Paseo keeps the chats before it mounted. */
export const composer = page => page.locator(COMPOSER).filter({ visible: true }).last();
/** Every composer on screen that is an agent chat's, for a scene that waits for "the chat is showing". */
export const chatComposer = page => page.locator(CHAT_COMPOSER).filter({ visible: true });

/** The draft as Paseo holds it: lines joined by \n, and an editor's pill as its source text, not its short label. */
export const readComposer = locator => locator.evaluate(el => {
  if (el.tagName === "TEXTAREA") return el.value;
  const text = n => n.nodeType === 3 ? n.data : n.dataset?.tokenSource ?? [...n.childNodes].map(text).join("");
  return [...el.children].map(text).join("\n");
});

/** Waits until the composer on screen holds these words. */
export async function composerHolds(page, words, { timeout = 15_000 } = {}) {
  await composer(page).waitFor({ timeout });
  let held = "";
  for (const until = Date.now() + timeout; Date.now() < until; await page.waitForTimeout(100)) if ((held = await readComposer(composer(page))).includes(words)) return;
  throw new Error(`Paseo's composer never held "${words}" (it has ${held.length} characters)`);
}

/**
 * Paseo focuses an agent's composer on open and retries until it holds focus or 1.5 s pass by Date.now(); the scenes pin
 * the clock, so those 1.5 s never pass and the composer takes focus back from any field a scene clicks first (a note's
 * caret "lost on refresh" was this). A scene that opens a chat lets the composer take its focus first.
 */
export async function composerSettled(page) {
  for (let i = 0; i < 30; i++) {
    if (await page.evaluate(sel => !!document.activeElement?.matches(sel), CHAT_COMPOSER).catch(() => false)) return;
    await page.waitForTimeout(100);
  }
  // Focus can rightly be elsewhere by now; a chat with no composer at all is a find that broke.
  if (!await composer(page).count()) throw new Error("the chat is open and Paseo's composer wasn't found (scripts/composer.mjs)");
}
