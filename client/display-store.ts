// The Display store: the host's Display values as this client last read them, live, and the Display document's
// followers. contributeDisplay (client/display.tsx) feeds it; i18n, features, the inbox and the sidebar rows read it
// without importing the Display settings screen (invariant 357).
import { useSyncExternalStore } from "react";
import { displayPreferences, newViewOn, prBesideOn } from "../shared/display";
import { featureOn } from "../shared/features.mjs";

export type Display = import("zod").infer<typeof displayPreferences.schema>;
const listeners = new Set<(values: Display) => void>();
export function subscribeDisplay(listener: (values: Display) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** The last Display values this client read (null until the first read): for choices made on a click, like where to open a workspace. */
let latest: Display | null = null;
listeners.add(values => { latest = values; });
export const displayValues = (): Display | null => latest;
/** Hands Display values to every follower (the settings screen's read, the feed, tests). */
export function publishDisplay(values: Display) { for (const listener of listeners) listener(values); }
/**
 * Display enable_cards as this client last read it, live: false only once a read said off (unknown is on, invariant 7).
 * Every place that draws an agent's card, or a link to one, asks this, so off draws none (docs/cards.md).
 */
/** The workspace view as the index and reader (invariant 220): only while Display enable_workspace_view_beta is on. */
export function useNewView(): boolean {
  return useSyncExternalStore(subscribeDisplay, () => newViewOn(latest), () => false);
}
/** One PR opens beside the view that named it (`a-pr-opens-beside-its-context`): the developer's choice, with the Pull requests feature on. */
export const prsBesideNow = (): boolean => prBesideOn(latest) && featureOn("prs", latest);
export function usePrsBeside(): boolean { return useSyncExternalStore(subscribeDisplay, prsBesideNow, () => false); }
export function useCardsOn(): boolean {
  return useSyncExternalStore(subscribeDisplay, () => latest?.enable_cards !== false, () => true);
}
/**
 * Display enable_summaries, live (off-means-fully-off): false only once a read said off. Off, no surface asks the worker
 * for a Summary, draws one or offers Rewrite.
 */
export function useSummariesOn(): boolean {
  return useSyncExternalStore(subscribeDisplay, () => latest?.enable_summaries !== false, () => true);
}
/**
 * Display enable_chat_cards as this client last read it (off-means-fully-off): false only once a read said off. Every
 * timeline transformer and renderer Follow-up adds to a chat asks this, so off leaves Paseo's own rows.
 */
export const chatCardsOn = (): boolean => latest?.enable_chat_cards !== false;
export function useChatCardsOn(): boolean {
  return useSyncExternalStore(subscribeDisplay, chatCardsOn, () => true);
}
/**
 * The Display document as it arrives (the feed's push or a read), for Home's order (client/home-view.ts): one
 * follow.display-feed per client, the Display store's (invariant 142). A late follower gets the last document at once.
 */
export type DisplayDoc = { status: string; values?: unknown };
let latestDoc: DisplayDoc | null = null;
const docFollowers = new Set<(doc: DisplayDoc) => void>();
export function followDisplayDoc(follower: (doc: DisplayDoc) => void) { docFollowers.add(follower); if (latestDoc) follower(latestDoc); return () => { docFollowers.delete(follower); }; }
/** A ready Display document from the feed or a read: kept as the latest and handed to every follower. */
export function publishDisplayDoc(doc: DisplayDoc) { latestDoc = doc; for (const follower of docFollowers) follower(doc); }
export const displayDoc = (): DisplayDoc | null => latestDoc;
/** The Display store's owner went away (contributeDisplay's dispose): a later follower waits for a new document. */
export function forgetDisplayDoc() { latestDoc = null; }
