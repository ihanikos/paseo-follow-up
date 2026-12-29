import { useEffect } from "react";
import { oneShotActs, oneShotToken, remember } from "../shared/one-shot";
import { tabStorage } from "../shared/page-storage";

/**
 * one-shot-route-requests-act-once (invariant 452, shared/one-shot.ts): the page's record of the one-shot route
 * requests already taken. It lives on the page, not in this module: every host's copy of Follow-up is its own module
 * (Paseo evaluates each host's bundle apart), and Paseo's host picker hands one copy's route to another. It is kept in
 * sessionStorage too, so a reload that restores the route doesn't act again; unreadable storage keeps the page's copy.
 */
export type OneShotKind = "new" | "ask" | "next" | "setup";

const PAGE_KEY = Symbol.for("paseo-follow-up.one-shot");
type Page = Record<string, string[]>;
const page = (): Page => {
  const g = globalThis as Record<symbol, Page | undefined>;
  return (g[PAGE_KEY] ??= {});
};
const storeKey = (kind: OneShotKind) => `follow-up:one-shot:${kind}`;

function taken(kind: OneShotKind): string[] {
  const mine = page()[kind] ?? [];
  let kept: string[] = [];
  try { const raw = tabStorage()?.getItem(storeKey(kind)); const parsed: unknown = raw ? JSON.parse(raw) : []; if (Array.isArray(parsed)) kept = parsed.filter((t): t is string => typeof t === "string"); } catch { /* the page's copy */ }
  return [...new Set([...kept, ...mine])];
}

/** Takes the request: true the first time this page sees `token` for `kind` (and it isn't stale), false after. */
export function takeOneShot(kind: OneShotKind, token: string | null | undefined, now: number = Date.now()): boolean {
  const list = taken(kind);
  if (!oneShotActs(token, new Set(list), now)) return false;
  const next = remember(list, token!);
  page()[kind] = next;
  try { tabStorage()?.setItem(storeKey(kind), JSON.stringify(next)); } catch { /* the page's copy holds it */ }
  return true;
}

/** Runs `act` once per token: on the mount that first sees it, never on a later mount with the same route. */
export function useOneShot(kind: OneShotKind, token: string | null | undefined, act: () => void, ready = true): void {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (ready && token && takeOneShot(kind, token)) act(); }, [kind, token, ready]);
}

/** A new token for a one-shot request this copy puts in a route. */
export const newOneShot = (): string => oneShotToken();

/** Test seam: forget every taken token. */
export function resetOneShots(): void {
  const p = page(); for (const k of Object.keys(p)) delete p[k];
  try { for (const k of ["new", "ask", "next", "setup"] as const) tabStorage()?.removeItem(storeKey(k)); } catch { /* nothing kept */ }
}
