import { useEffect, useState, useSyncExternalStore } from "react";
import { OWN_VERSION } from "../shared/own-version";
import type { HomeModel } from "../shared/home";
import { KEPT_SIDEBAR_MAX_WAIT_MS, keptModel, keptSidebar, keptSidebarSchema, sidebarModel } from "../shared/kept-sidebar";
import { recallLastKnown, registerLastKnown } from "./last-known";
import type { HomeSources } from "./home-data";

/**
 * a-phone-open-draws-the-last-sidebar (invariant 873): the sidebar view draws the rows it drew last time (shared/
 * kept-sidebar.ts) until the stores behind its live model have each heard from the worker, then swaps to the live
 * model in one render. The record is one more last-known store ("sidebar"), kept with the others when the client stops,
 * the page hides or the app goes to the background, and keyed by this copy's version.
 */
const NAME = "sidebar";
/** The newest model the view built from live data (never a kept one): what the next open draws. */
let built: HomeModel | null = null;

/** Registers the sidebar's record; call once per client (index.client.tsx), stop with the returned function. */
export function registerKeptSidebar(): () => void {
  return registerLastKnown(NAME, () => (built ? keptSidebar(built, OWN_VERSION) : null));
}
/** Tests: forget the built model (a new client). */
export function resetKeptSidebar(): void { built = null; }
/** The view drew `model` from live data. */
export function noteBuiltSidebar(model: HomeModel): void { built = model; }

/** Whether every store behind the live sidebar model has had the worker's (or Paseo's) first answer. */
export function storesFilled(sources: HomeSources): boolean {
  const s = sources as unknown as { live: { heard?: () => boolean }; inbox: { heard?: () => boolean }; paseo: { listed?: () => boolean } };
  // A merged fleet's sources (two hosts) don't carry these: they count as filled, as before this cache.
  return (s.live.heard?.() ?? true) && (s.inbox.heard?.() ?? true) && (s.paseo.listed?.() ?? true);
}

const subscribeAll = (sources: HomeSources) => (l: () => void) => {
  const offs = [sources.live.subscribe(l), sources.inbox.subscribe(l), sources.paseo.subscribe(l)];
  return () => { for (const off of offs) off(); };
};

/**
 * The model the sidebar draws, and whether it is the kept one. `liveModel` is the view's own (resorted) model; it is
 * noted for the next open once the stores are filled.
 */
export function useSidebarModel(sources: HomeSources, liveModel: HomeModel): { model: HomeModel; kept: boolean } {
  const [subscribe] = useState(() => subscribeAll(sources));
  const filled = useSyncExternalStore(subscribe, () => storesFilled(sources), () => storesFilled(sources));
  const [waitedOut, setWaitedOut] = useState(false);
  // Read in the first render where it can be (web: localStorage, so the first frame draws it); where it can't yet (the
  // phone's device document still loading), the effect waits for it (`late`). The wait is set up in the effect and
  // dropped in its cleanup, so an effect that runs again on the same state (a held view shown again, invariant 949)
  // waits again instead of keeping a cancelled wait. Dropped silently when it fails the check, is another version's,
  // or the stores filled first.
  const [kept, setKept] = useState<HomeModel | null>(() => storesFilled(sources) ? null : keptModel(recallLastKnown(NAME, keptSidebarSchema(OWN_VERSION)).value));
  useEffect(() => {
    let live = true;
    const r = storesFilled(sources) ? null : recallLastKnown(NAME, keptSidebarSchema(OWN_VERSION), v => { if (live) { const m = keptModel(v); if (m) setKept(m); } }, () => { if (live) setKept(null); });
    if (r?.value) { const m = keptModel(r.value); if (m) setKept(prev => prev ?? m); }
    const timer = setTimeout(() => setWaitedOut(true), KEPT_SIDEBAR_MAX_WAIT_MS);
    return () => { live = false; r?.cancel(); clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (filled) noteBuiltSidebar(liveModel); }, [filled, liveModel]);
  return sidebarModel({ built: liveModel, kept, filled, waitedOut });
}
