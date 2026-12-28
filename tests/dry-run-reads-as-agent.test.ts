// a-dry-run-reads-as-the-asking-agent (AGENTS.md invariant 345): a planned tool's dry run reads its before as the asking agent; a refused read is no before.
import test from "node:test";
import assert from "node:assert/strict";
import { AgentActions, type AgentActionDeps } from "../server/agent-actions";
import { RPC_TOOLS } from "../server/agent-parity";
import { exampleArgs } from "../server/mcp.mjs";
import type { Actor } from "../shared/actor";
import type { State } from "../shared/model";

/**
 * A planned tool's dry run shows `before`: what its read RPC answers now. That read is made as the agent asking for the
 * plan, the same caller its confirm runs as, so a read that answers per caller (a refusal, a scope) shows in the dry run
 * what the confirm would meet. Before, the before read went out with no actor, so it read as the developer.
 */
const AGENT = "agent-dry-7";

function fixture(refuse?: string) {
  const reads: { method: string; actor?: Actor }[] = [];
  const deps = {
    store: { snapshot: async () => ({ version: 1, workspaces: [] }) as unknown as State, mutate: async <T>(fn: (s: State) => T) => fn({ version: 1, workspaces: [] } as unknown as State) },
    prActions: {} as AgentActionDeps["prActions"], engine: {} as AgentActionDeps["engine"],
    inbox: { list: async () => ({ enabled: true, rows: [] }), act: async () => ({ results: [] }), noteAction: async () => undefined },
    rpc: {
      async validate(_method: string, input: unknown) { return input; },
      async call(method: string, _input: unknown, actor?: Actor) {
        reads.push({ method, actor });
        if (method === refuse && actor?.kind === "agent") throw new Error("Not for agents.");
        return { read: method, requests: [], cards: [] }; // empty lists for the reader views that page them
      },
    },
  } as AgentActionDeps;
  return { agent: new AgentActions(deps), reads };
}

const planned = RPC_TOOLS.filter(t => t.kind === "planned" && t.before);
/** A valid call of the tool (its schema's placeholder, as its errors teach it). */
/** Fields a tool's guard needs beyond its schema's required ones. */
const GUARDED: Record<string, Record<string, unknown>> = { report_send: { kind: "bug", text: "The panel stays empty." }, install_update: { version: "9.9.9" } };
const args = (name: string) => ({ ...(exampleArgs(name) ?? {}), ...GUARDED[name] }) as Record<string, unknown>;

test("every planned tool's dry run reads its before as the asking agent, and an allowed agent still sees it", async () => {
  assert.ok(planned.length > 20, `planned tools with a before read: ${planned.length}`);
  for (const t of planned) {
    const f = fixture();
    const plan = await f.agent.run(AGENT, t.name as never, args(t.name)) as { before?: unknown };
    const read = f.reads.find(r => r.method === t.before!.rpc);
    assert.ok(read, `${t.name} reads ${t.before!.rpc}`);
    assert.equal(read!.actor?.kind, "agent", `${t.name}: ${t.before!.rpc} is read as the agent`);
    assert.equal(read!.actor?.kind === "agent" ? read!.actor.agentId : undefined, AGENT, `${t.name}: as the agent that asked`);
    assert.notEqual(plan.before, null, `${t.name}: an allowed agent's dry run still shows what is there now`);
    assert.notEqual(plan.before, undefined, `${t.name}: before is present`);
  }
});

test("a read that refuses the agent leaves the dry run without a before", async () => {
  const t = planned[0]!;
  const f = fixture(t.before!.rpc);
  const plan = await f.agent.run(AGENT, t.name as never, args(t.name)) as { before?: unknown };
  assert.equal(plan.before, null, `${t.name}: the agent's refused read shows no before`);
});
