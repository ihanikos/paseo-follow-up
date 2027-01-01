import { useEffect, useReducer } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { SectionClaim } from "../shared/sidebar-hosts";

/**
 * a-copy-is-placed-on-proof (invariant 356): which host each copy of Follow-up on the page is on, for every place that
 * asks (`assignHostSections`). A copy that marks its list `proven` lists only what its own host told it. An older one
 * also lists rows kept from another host, so its list proves nothing: its own connection is asked once for its
 * workspaces, which can only be its own host's. Until that answers it is on no host, unless a surface was told its host,
 * so nothing is sent through it by guess. With one host nobody is asked.
 */
export type Placeable = { workspaceIds(): readonly string[]; knownHost(): string | null; proven?: boolean };
type Lists = Pick<PluginClientContext["paseo"], "workspaces">;
type Asked = { ids: readonly string[]; /** Once Paseo named one of `ids`: stays, a copy never changes host. */ host: string | null; busy: boolean; tries: number };

const asked = new WeakMap<object, Asked>();
const listeners = new Set<() => void>();
const ASK_LIMIT = 50;
export const ASK_AGAIN_MS = 2_000, ASK_AGAIN_MAX_MS = 60_000;

/** Asks until it named a workspace; again after a failure or an empty host, ever less often, and only while drawn. */
function ask(paseo: Lists): void {
  const a = asked.get(paseo) ?? { ids: [], host: null, busy: false, tries: 0 };
  asked.set(paseo, a);
  if (a.busy || a.ids.length) return;
  a.busy = true;
  const own = async () => {
    const page = await paseo.workspaces.list({ page: { limit: ASK_LIMIT } });
    return page.entries.map(w => (w as { id: string }).id);
  };
  void own().catch(() => []).then(ids => {
    a.ids = ids;
    if (ids.length) { a.busy = false; for (const l of [...listeners]) l(); return; }
    setTimeout(() => { a.busy = false; if (listeners.size) ask(paseo); }, Math.min(ASK_AGAIN_MAX_MS, ASK_AGAIN_MS * 2 ** a.tries++));
  });
}

/** `paseoOf`: a copy's own Paseo client. One without it (before the fleet contract) can't act either: its list stands. */
export function useCopyClaims<C extends Placeable>(copies: ReadonlyMap<string, C>, refs: readonly { hostId: string; id: string }[], several: boolean, paseoOf: (copy: C) => Lists | undefined): SectionClaim[] {
  const [, again] = useReducer((n: number) => n + 1, 0);
  const askable = (c: C) => { const p = several && !c.proven ? paseoOf(c) : undefined; return typeof p?.workspaces?.list === "function" ? p : null; };
  useEffect(() => { listeners.add(again); return () => { listeners.delete(again); }; }, []);
  useEffect(() => { for (const c of copies.values()) { const p = askable(c); if (p) ask(p); } });
  return [...copies].map(([key, c]) => {
    const p = askable(c);
    if (!p) return { key, workspaceIds: c.workspaceIds(), knownHost: c.knownHost() };
    const a = asked.get(p);
    if (a && !a.host && a.ids.length) a.host = refs.find(r => a.ids.includes(r.id))?.hostId ?? null;
    return { key, workspaceIds: a?.ids ?? [], knownHost: a?.host ?? c.knownHost() };
  });
}
