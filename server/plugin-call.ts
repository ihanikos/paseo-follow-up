import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { lazySchema } from "../shared/lazy-schema";

/**
 * Work only a plugin's own client may do, from outside a handler: a row in an agent's chat (`timeline.append`), which
 * Paseo refuses from any other connection, the worker's own included.
 *
 * Paseo hands that client to handlers alone and, from 0.23, closes it when the RPC returns (`an-rpc-s-client-ends-with-it`).
 * So the work waits here, Follow-up calls its own RPC, and `serve`, inside that handler, does it. The same on every
 * Paseo. Taken from Smart Session, which met the same thing (server/host-api.ts there, 2026-12-28).
 */
type Waiting<P> = { run(paseo: P): Promise<void>; fail(error: Error): void };
export function pluginCall<P>(callSelf: () => Promise<unknown>) {
  const waiting = new Set<Waiting<P>>();
  return {
    /** Does `work` inside a call to our own RPC; rejects as `work` does, or when the call never reached the handler. */
    run<T>(work: (paseo: P) => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const entry: Waiting<P> = { run: paseo => Promise.resolve().then(() => work(paseo)).then(resolve, reject), fail: reject };
        waiting.add(entry);
        callSelf().then(() => new Error("Follow-up's own call didn't come through."), error => error instanceof Error ? error : new Error(String(error)))
          .then(error => { if (waiting.delete(entry)) entry.fail(error); });
      });
    },
    /** The RPC's handler: does what waits, and returns only once it is done. */
    async serve(paseo: P): Promise<{ done: number }> {
      const now = [...waiting];
      waiting.clear();
      await Promise.all(now.map(entry => entry.run(paseo)));
      return { done: now.length };
    },
  };
}

/** Follow-up calls this one itself; the app and agents never do. It carries nothing: the work waits in the worker. */
export const pluginCallRpc = defineRpc({ name: "follow.plugin-call", input: lazySchema(() => z.object({})), output: lazySchema(() => z.object({ done: z.number() })) });
