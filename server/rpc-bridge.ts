import type { Actor } from "../shared/actor";
import { outsideCode } from "../shared/approvals";
import { PR_WRITES } from "./pr-steps-gate";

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

/**
 * Null clears one part (docs/rpcs-and-tools.md#a-change-keeps-what-it-does-not-name): the saved parts an agent's call can
 * clear with null although the contract, which is the app's too, refuses it. Each can be missing, and missing means
 * something no value says. Every other optional field has its reason in tests/a-change-keeps-what-it-does-not-name.test.ts.
 */
export const CLEARS: Readonly<Record<string, readonly string[]>> = {
  "follow.set-dispatch-actions": ["provider", "model", "mode", "thinking"].map(k => `change.action.agent.${k}`),
  "follow.set-pr-workflow": ["deploy.buildShaEnv", ...["check", "needsYou", "fast", "every"].map(k => `mergeQueue.${k}`)],
  "follow.set-agent-setting": ["entry.provider"],
};
type Fields = Record<string, any>;
const put = (at: Fields, [key, ...rest]: string[], value: unknown): Fields => ({ ...at, [key!]: rest.length ? put(at[key!], rest, value) : value });
/** A tool call without those nulls, for a contract to check, and what puts them back for the dry run and the save, which clear the parts (server/saved-parts.ts). */
export function withoutNulls(method: string, input: unknown): { input: unknown; back: (parsed: unknown) => unknown } {
  const nulls = (CLEARS[method] ?? []).map(p => p.split(".")).filter(p => p.reduce<unknown>((v, k) => v && typeof v === "object" ? (v as Fields)[k] : undefined, input) === null);
  const all = (to: unknown, value: unknown) => nulls.reduce((v, p) => put(v, p, value), to as Fields);
  return { input: all(input, undefined), back: parsed => all(parsed, null) };
}

export function rpcBridge(handlers: ReadonlyMap<string, Handler>, context: () => Record<string, unknown>) {
  const parse = async (h: Handler, method: string, given: unknown) => { const { input, back } = withoutNulls(method, given); return back(await h.input.parseAsync(input)); };
  const callAs = async (method: string, input: unknown, actor: Actor | undefined, approved: boolean, step = false) => {
    const h = handlers.get(method); if (!h) throw new Error(`Unknown Follow-up method ${method}.`);
    const parsed = await (actor ? parse(h, method, input) : h.input.parseAsync(input));
    if (actor?.kind === "agent" && !approved) {
      const outside = outsideCode(method, parsed);
      if (outside) throw new Error(`${outside.what} ${outside.why ?? "installs or starts outside code"} (${outside.from}), so it needs the developer's approval in Needs you.`);
    }
    // a-pr-step-needs-permission: the backstop for every path that doesn't come through the gate.
    if (actor?.kind === "agent" && PR_WRITES.has(method) && !step) throw new Error("A step on a pull request runs only through its own Follow-up tool, which asks the developer first.");
    return h.run(parsed, { ...context(), ...(actor ? { actor, parts: true } : {}) } as never);
  };
  return {
    /** A tool's call, checked before its dry run. */
    async validate(method: string, input: unknown) { const h = handlers.get(method); if (!h) throw new Error(`Unknown Follow-up method ${method}.`); return parse(h, method, input); },
    call: (method: string, input: unknown, actor?: Actor) => callAs(method, input, actor, false),
    /** A step on a pull request that passed the gate (server/pr-steps-gate.ts), the only way an agent's call gets to `PR_WRITES`. */
    callStep: (method: string, input: unknown, actor?: Actor) => callAs(method, input, actor, false, true),
    /** Only for the developer's Approve of an agent's request. */
    callApproved: (method: string, input: unknown, actor: Actor) => callAs(method, input, actor, true),
  };
}
