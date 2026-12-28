import type { Actor } from "../shared/actor";
import { outsideCode } from "../shared/approvals";

type Handler = { input: { parseAsync(input: unknown): Promise<unknown> }; run: (input: unknown, context: never) => unknown };

/**
 * Developer RPCs as agent tools (server/agent-parity.ts): the same handler the button's RPC runs, with the acting agent
 * riding along (shared/actor.ts; without one a call is the app's, the developer's).
 *
 * Invariant 310: an agent never reaches a handler that installs or starts outside code (`OUTSIDE_CODE`) on its own
 * say-so. `call` refuses it; only `callApproved`, which the developer's Approve runs (server/approvals.ts), lets it
 * through. The agent tool's confirm already files a request instead, so this is the backstop for every other path.
 */
/** Whether a call came through a tool, an agent's or a card's: it names what changes, where the app sends the whole record (server/saved-parts.ts). */
export const namesParts = (context: unknown): boolean => (context as { parts?: unknown } | null)?.parts === true;

export function rpcBridge(handlers: ReadonlyMap<string, Handler>, context: () => Record<string, unknown>) {
  const callAs = async (method: string, input: unknown, actor: Actor | undefined, approved: boolean) => {
    const h = handlers.get(method); if (!h) throw new Error(`Unknown Follow-up method ${method}.`);
    const parsed = await h.input.parseAsync(input);
    if (actor?.kind === "agent" && !approved) {
      const outside = outsideCode(method, parsed);
      if (outside) throw new Error(`${outside.what} ${outside.why ?? "installs or starts outside code"} (${outside.from}), so it needs the developer's approval in Needs you.`);
    }
    return h.run(parsed, { ...context(), ...(actor ? { actor, parts: true } : {}) } as never);
  };
  return {
    async validate(method: string, input: unknown) { const h = handlers.get(method); if (!h) throw new Error(`Unknown Follow-up method ${method}.`); return h.input.parseAsync(input); },
    call: (method: string, input: unknown, actor?: Actor) => callAs(method, input, actor, false),
    /** Only for the developer's Approve of an agent's request. */
    callApproved: (method: string, input: unknown, actor: Actor) => callAs(method, input, actor, true),
  };
}
