import type { DispatchPaseo } from "../../server/dispatch";

/** Lookups of a Paseo that has nothing a start asked for. */
export const noneThere: { workspaces: Pick<DispatchPaseo["workspaces"], "ref">; agents: DispatchPaseo["agents"] } = {
  workspaces: { ref: id => ({ id, refresh: async () => null, agents: { create: async () => { throw new Error("no such workspace"); } } }) },
  agents: { ref: () => ({ refresh: async () => null, send: async () => undefined, timeline: { refetch: async () => ({ entries: [] }) } }) },
};

type Options = Record<string, unknown> & { onEvent?: (e: { phase: string }) => void };
/**
 * Paseo's creates as its creation service runs them (packages/server/src/server/creation, 0.8 and later): the caller
 * picks the ids, a key is worked once, and a second ask with the same key hears the first one's outcome, whichever
 * connection it comes from. `lose`: the work is done and the answer isn't heard.
 */
export function keyedPaseo() {
  const f = {
    workspaces: new Map<string, { archivedAt: string | null }>(), agents: new Map<string, { workspaceId: string; prompt: string; lastUserMessageAt: string | null }>(),
    asks: [] as string[], sent: [] as string[], receipts: new Map<string, { id?: string; error?: string }>(),
    /** What the next ask of a kind meets: `lost` after the work, `before` it was sent, `refused` by Paseo. */
    next: { workspace: null, agent: null } as Record<"workspace" | "agent", { how: "lost" | "before" | "refused"; error: Error } | null>,
    /** Lookups fail. */
    blind: false,
    paseo: null as unknown as DispatchPaseo,
  };
  const once = (kind: "workspace" | "agent", o: Options, work: () => string) => {
    const meets = f.next[kind]; f.next[kind] = null;
    if (meets?.how === "before") throw meets.error;
    f.asks.push(kind);
    const key = `${kind} ${o.idempotencyKey}`;
    let done = f.receipts.get(key);
    if (!done) f.receipts.set(key, done = meets?.how === "refused" ? { error: meets.error.message } : { id: work() });
    if (meets?.how === "lost") throw meets.error;
    if (done.error) { o.onEvent?.({ phase: "failed" }); throw new Error(done.error); }
    return done.id!;
  };
  const agentsOf = (workspaceId: string) => ({ create: async (o: Record<string, unknown>) => ({ id: once("agent", o, () => { f.agents.set(o.agentId as string, { workspaceId, prompt: o.prompt as string, lastUserMessageAt: "2026-12-28T10:00:00.000Z" }); return o.agentId as string; }) }) });
  const seen = <T>(v: T | undefined): T | null => { if (f.blind) throw new Error("Timed out waiting for Paseo"); return v ?? null; };
  f.paseo = {
    workspaces: {
      create: async o => { const id = once("workspace", o, () => { f.workspaces.set(o.workspaceId as string, { archivedAt: null }); return o.workspaceId as string; }); return { id, agents: agentsOf(id) }; },
      archive: async id => { f.workspaces.get(id)!.archivedAt = "2026-12-28T10:05:00.000Z"; },
      ref: id => ({ id, refresh: async () => seen(f.workspaces.get(id)), agents: agentsOf(id) }),
    },
    agents: { ref: id => ({ refresh: async () => { const agent = seen(f.agents.get(id)); return agent && { agent }; }, send: async text => { f.sent.push(text); }, timeline: { refetch: async () => ({ entries: [] }) } }) },
  };
  return f;
}
