import { revealBar, type DockNode } from "./dock";

/**
 * a-chip-starts-what-it-says (invariant 1472): a chip that would open its card uses the one the Assistant's chat already
 * shows, when that chat is in sight. An open question's card in a chat carries its draft's key (`askCard`); the pick is
 * in the shared draft, so it shows there by itself.
 */
export const askCard = (key: string) => ({ dataSet: { primaryForm: "1", ask: key } }) as object;
/** That card's Send or Start it. */
export const ASK_SEND = "follow-up-ask-send";

type El = DockNode & { parentElement: El | null; scrollHeight: number; clientHeight: number; getBoundingClientRect(): { left: number; top: number; right: number; bottom: number }; contains(n: unknown): boolean;
  querySelector(q: string): (DockNode & { getAttribute(name: string): string | null; focus(o?: object): void }) | null };
type Page = { querySelectorAll(q: string): Iterable<El>; elementFromPoint(x: number, y: number): unknown; defaultView: { innerWidth: number; innerHeight: number; getComputedStyle(n: El): { overflowY: string } } | null };

/** The list the card scrolls in, or the card itself: what has to be in sight. */
function listOf(card: El, view: NonNullable<Page["defaultView"]>): El {
  for (let n = card.parentElement; n; n = n.parentElement) if (n.scrollHeight > n.clientHeight && /auto|scroll/.test(view.getComputedStyle(n).overflowY)) return n;
  return card;
}
/** Drawn and on top at one of its points: a hidden tab, a covered chat or one off the screen isn't. */
function inSight(el: El, doc: Page, view: NonNullable<Page["defaultView"]>): boolean {
  const r = el.getBoundingClientRect(), left = Math.max(0, r.left), top = Math.max(0, r.top), w = Math.min(view.innerWidth, r.right) - left, h = Math.min(view.innerHeight, r.bottom) - top;
  return w > 0 && h > 0 && [[.5, .5], [.5, .25], [.5, .75], [.2, .5], [.8, .5]].some(([x, y]) => el.contains(doc.elementFromPoint(left + w * x!, top + h * y!)));
}
/** Scrolls to that question's card in the open chat and puts the focus on its Start it. False when none is in sight: the caller opens the card. */
export function showAsk(key: string, doc = (globalThis as { document?: unknown }).document as Page | undefined): boolean {
  const view = doc?.defaultView;
  if (!doc?.querySelectorAll || !view) return false;
  const card = [...doc.querySelectorAll("[data-ask]")].find(n => n.dataset?.ask === key && inSight(listOf(n, view), doc, view));
  if (!card) return false;
  revealBar(card);
  // The pick is drawn a moment later; until then the button is disabled and takes no focus.
  const focus = (tries: number) => {
    const send = card.querySelector(`[data-testid="${ASK_SEND}"]`);
    if (send && send.getAttribute("aria-disabled") !== "true") { send.scrollIntoView?.({ block: "nearest", inline: "nearest" }); send.focus({ preventScroll: true }); }
    else if (tries) setTimeout(() => focus(tries - 1), 30);
  };
  setTimeout(() => focus(20), 0);
  return true;
}
