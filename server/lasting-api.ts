import { apiOver, withDaemon, type Daemon } from "./daemon";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

/**
 * Paseo's API for the RPC handlers and for all work outside them (`an-rpc-s-client-ends-with-it`): timers, dispatches,
 * the message lines, a pressed card, the jobs, and whatever an RPC starts and leaves running.
 *
 * Paseo 0.23 gives every RPC a client of its own and closes it when the handler returns, or after 30 seconds while the
 * handler still runs; before, all handlers shared one that stayed open. So no handler is given that one: `handle` in
 * index.server.ts passes this API as `paseo`, over the worker's own connection. That is there from the worker's start,
 * on every Paseo, before any hook or RPC came in, and no RPC can close it. It gives nobody more than they had: a
 * Follow-up RPC names no `permissions`, so Paseo lets only an owner call one.
 *
 * Every call takes the connection anew, so an agent or workspace from here stays usable when the connection is replaced
 * or dropped in between. Only what Follow-up needs is here, by name: a member that is missing is a type error, not a
 * surprise at runtime. Chat rows (`timeline.append`) are not: Paseo takes them only from a plugin (server/plugin-call.ts).
 */
type Options = Record<string, unknown>;
type HostAgent = ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>;
export type LastingAgent = {
  readonly id: string;
  refresh(): ReturnType<HostAgent["refresh"]>;
  send(text: string, options?: Options): Promise<void>;
  archive(): Promise<unknown>;
  respondToPermission(options: Parameters<HostAgent["respondToPermission"]>[0]): Promise<void>;
  waitForFinish(timeoutMs?: number): Promise<{ status: "idle" | "error" | "permission" | "timeout"; lastMessage: string | null; error: string | null }>;
  timeline: { refetch(options: Options): Promise<{ entries: { seqStart: number; item: unknown }[] }> };
};
export type LastingWorkspace = {
  readonly id: string;
  refresh(): Promise<{ name: string; title?: string | null; pinnedAt?: string | null; archivedAt?: string | null; archivingAt?: string | null } | null>;
  archive(): Promise<unknown>;
  setPinned(pinned: boolean): Promise<{ pinnedAt: string | null }>;
  agents: { create(options: Options): Promise<LastingAgent> };
};
export type LastingApi = {
  agents: { ref(id: string): LastingAgent };
  workspaces: { create(options: Options): Promise<LastingWorkspace>; ref(id: string): LastingWorkspace; archive(id: string): Promise<unknown> };
  projects: { list(): Promise<unknown> };
  /** Run on the card (`run-on-the-card`). Paseo before 0.21 has none: a call says so. */
  terminals: {
    create(options: { workspaceId: string; name: string; command: string; args: string[]; size: { rows: number; cols: number } }): Promise<{ id: string }>;
    ref(id: string): { write(data: string): Promise<unknown>; kill(): Promise<void>; capture?(options: { start: number }): Promise<{ lines?: readonly string[] }> };
  };
  /** `patches`: whether this Paseo takes a config change from a plugin (0.18.2 and later). */
  config: { patches(): Promise<boolean>; patch(change: Record<string, unknown>): Promise<{ config?: unknown }> };
  providers: { listModels(provider: string): Promise<unknown>; snapshot(): Promise<unknown>; waitForReady(options: { timeoutMs?: number }): Promise<unknown> };
};
export const CANT_RUN = "This computer can't run commands from a card. Use Open in terminal.";
type Connect = <T>(work: (client: Daemon) => Promise<T>) => Promise<T>;

const unsent = new WeakSet<object>();
/** Whether a call failed before it had a connection: Paseo never heard of it. Any other failure leaves that open. */
export const neverSent = (error: unknown): boolean => typeof error === "object" && error !== null && unsent.has(error);

export function lastingApi(connect: Connect = withDaemon, over: (client: Daemon) => object = apiOver): LastingApi {
  const apis = new WeakMap<object, LastingApi>();
  const run = async <T>(work: (api: LastingApi) => Promise<T>): Promise<T> => {
    let connected = false;
    try {
      return await connect(async client => {
        connected = true;
        let api = apis.get(client);
        if (!api) apis.set(client, api = over(client) as LastingApi);
        return work(api);
      });
    } catch (error) {
      if (!connected && typeof error === "object" && error !== null) unsent.add(error);
      throw error;
    }
  };
  const agent = (id: string): LastingAgent => ({
    id,
    refresh: () => run(api => api.agents.ref(id).refresh()),
    send: (text, options) => run(api => api.agents.ref(id).send(text, options)),
    archive: () => run(api => api.agents.ref(id).archive()),
    respondToPermission: options => run(api => api.agents.ref(id).respondToPermission(options)),
    waitForFinish: timeoutMs => run(api => api.agents.ref(id).waitForFinish(timeoutMs)),
    timeline: { refetch: options => run(api => api.agents.ref(id).timeline.refetch(options)) },
  });
  const workspace = (id: string): LastingWorkspace => ({
    id,
    refresh: () => run(api => api.workspaces.ref(id).refresh()),
    archive: () => run(api => api.workspaces.ref(id).archive()),
    setPinned: pinned => run(async api => {
      const ref = api.workspaces.ref(id);
      if (typeof ref.setPinned !== "function") throw new Error("This Paseo can't pin workspaces.");
      return ref.setPinned(pinned);
    }),
    agents: { create: async options => agent((await run(api => api.workspaces.ref(id).agents.create(options))).id) },
  });
  const terminals = <T>(work: (terminals: LastingApi["terminals"]) => Promise<T>) => run(async api => { if (!api.terminals) throw new Error(CANT_RUN); return work(api.terminals); });
  return {
    agents: { ref: agent },
    workspaces: {
      create: async options => workspace((await run(api => api.workspaces.create(options))).id),
      ref: workspace,
      archive: id => run(async api => {
        if (typeof api.workspaces.archive !== "function") throw new Error("This Paseo can't archive from a plugin; archive from Paseo's sidebar.");
        return api.workspaces.archive(id);
      }),
    },
    projects: { list: () => run(api => api.projects.list()) },
    terminals: {
      create: async options => ({ id: (await terminals(t => t.create(options))).id }),
      ref: id => ({ write: data => terminals(async t => t.ref(id).write(data)), kill: () => terminals(t => t.ref(id).kill()), capture: options => terminals(async t => await t.ref(id).capture?.(options) ?? {}) }),
    },
    config: {
      patches: () => run(async api => typeof api.config?.patch === "function"),
      patch: change => run(api => api.config.patch(change)),
    },
    providers: {
      listModels: provider => run(api => api.providers.listModels(provider)),
      snapshot: () => run(api => api.providers.snapshot()),
      waitForReady: options => run(api => api.providers.waitForReady(options)),
    },
  };
}
