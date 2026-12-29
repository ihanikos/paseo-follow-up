import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { Platform } from "react-native";
import { useIntersecting } from "./off-screen-hold";
import { SidebarHold, type SidebarPage } from "../shared/sidebar-hold";

// The browser's side of shared/sidebar-hold.ts: Paseo's button, this device's storage, and the page's hook.
type El = { getAttribute(n: string): string | null; getClientRects(): ArrayLike<unknown>; click(): void };
type Observer = { observe(n: unknown, o: object): void; disconnect(): void };
type Web = {
  document?: { body: unknown; querySelectorAll(q: string): ArrayLike<El> }; innerWidth: number; localStorage?: Storage; location?: { pathname: string };
  MutationObserver?: new (f: () => void) => Observer;
  addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void;
};
const web = globalThis as unknown as Web;
// One value for the whole page, the same whichever host's copy writes it: whether Follow-up closed the sidebar.
const keptKey = "follow-up:prs-sidebar-closed";
/** Paseo's own breakpoint: below it the sidebar is a drawer. */
const WIDE = 768;
const LOOK_MS = 100;

const inBrowser: SidebarPage = {
  button() {
    const all = Array.from(web.document?.querySelectorAll('[data-testid="menu-button"][aria-expanded]') ?? []);
    const el = all.find(b => b.getClientRects().length > 0);
    return el ? { open: el.getAttribute("aria-expanded") === "true", press: () => el.click() } : null;
  },
  wide: () => web.innerWidth >= WIDE,
  watch(changed) {
    // At most one look per LOOK_MS, whatever the page streams meanwhile.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = () => { timer ??= setTimeout(() => { timer = null; changed(); }, LOOK_MS); };
    const seen = web.MutationObserver ? new web.MutationObserver(look) : null;
    seen?.observe(web.document!.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-expanded"] });
    web.addEventListener("resize", look);
    return () => { if (timer) clearTimeout(timer); seen?.disconnect(); web.removeEventListener("resize", look); };
  },
  soon: run => void setTimeout(run, 0),
  kept: {
    get: () => { try { return web.localStorage?.getItem(keptKey) === "1"; } catch { return false; } },
    set: on => { try { if (on) web.localStorage?.setItem(keptKey, "1"); else web.localStorage?.removeItem(keptKey); } catch { /* this page's memory holds it */ } },
  },
};

/** One per page, not per module: every host's copy of Follow-up draws this page, and one may hand it to another. */
const PAGE_KEY = Symbol.for("paseo-follow-up.prs-sidebar");
const hold = (): SidebarHold => (globalThis as unknown as Record<symbol, SidebarHold | undefined>)[PAGE_KEY] ??= new SidebarHold(inBrowser);
const usable = () => Platform.OS === "web" && !!web.document;

/** At start: a page load that lands elsewhere opens the sidebar a load before it left closed. On the page itself, the page decides. */
export function restorePaseoSidebar(prsScreen: string): void {
  if (usable() && !web.location?.pathname.endsWith(`/${prsScreen}`)) hold().restore();
}

/**
 * Closes Paseo's sidebar while `box` is on screen and `hide` is true. `hide` null: the choice isn't read yet, so nothing is
 * decided. A page kept mounted behind another screen isn't on screen, so it counts as left.
 */
export function useSidebarHidden(box: RefObject<unknown>, hide: boolean | null): void {
  const seen = useIntersecting(box);
  const effect = Platform.OS === "web" ? useLayoutEffect : useEffect;
  // Before the first paint, so the page is never drawn beside a sidebar that is about to go.
  effect(() => {
    if (hide === null || !usable()) return;
    const drawn = seen === null ? ((box.current as El | null)?.getClientRects?.().length ?? 0) > 0 : seen;
    if (!drawn) return;
    if (!hide) { hold().restore(); return; }
    return hold().enter();
  }, [hide, seen !== false]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * Whether Paseo's sidebar is closed beside the page now, whoever closed it. `hiding`: the page is closing it as it opens,
 * so its first frame already counts it as closed and nothing in the header moves.
 */
export function useSidebarClosed(can: boolean, hiding: boolean): boolean {
  const [closed, setClosed] = useState<boolean | null>(null);
  useEffect(() => {
    if (!can || !usable()) return;
    const look = () => { const b = inBrowser.wide() ? inBrowser.button() : null; setClosed(b ? !b.open : false); };
    const first = setTimeout(look, LOOK_MS), stop = inBrowser.watch(look);
    return () => { clearTimeout(first); stop(); };
  }, [can]);
  return can && (closed ?? hiding);
}
