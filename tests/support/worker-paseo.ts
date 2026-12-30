/**
 * Paseo's API as the worker's own connection has it, which is where every RPC handler reads it
 * (`an-rpc-s-client-ends-with-it`): `paseo` answers there, and any other daemon call fails as an unreachable Paseo does.
 * `calls`: daemon calls it does answer (the agent list, say).
 * Call it before the worker makes its first call; pass the result to `t.after`.
 */
export function serveWorkerPaseo(paseo: object, calls: Record<string, () => Promise<unknown>> = {}): () => void {
  const daemon: Record<string, unknown> = { connectionState: { status: "connected" }, async connect() {}, async close() {}, getLastServerInfoMessage: () => ({ version: "0.22.4", features: {} }) , ...calls };
  class DaemonClient {
    constructor() {
      return new Proxy(daemon, { get: (of, key) => key === "then" || typeof key === "symbol" ? undefined : key in of ? of[key] : () => Promise.reject(new Error(`can't connect to Paseo: this test serves no ${key}`)) }) as never;
    }
  }
  const g = globalThis as { require?: NodeJS.Require }, load = g.require!;
  g.require = Object.assign((name: string) => name === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : name === "@getpaseo/client" ? { createPaseoApi: () => paseo } : load(name), load);
  return () => { g.require = load; };
}
