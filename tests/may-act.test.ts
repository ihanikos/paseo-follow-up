import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mayAct } from "../server/may-act";
import { ROLE_TOOLS } from "../server/mcp.mjs";
import { AGENT_TOOLS } from "../server/agent-actions";
import { RECOVERY_LABEL } from "../shared/legacy";
import { workspace } from "./fixtures";

// a-caller-is-the-assistant-that-runs-now (invariant 1246). 2026-12-22: a contributor's role listed request_secrets, report_issue and agent_tree, and
// follow.agent-act refused all three: it had its own rule, make_main_agent only. Both now read the role's one list.

const state = { workspaces: [workspace({ id: "ws-acme", mainAgentId: "agent-main", contributorAgentIds: ["agent-helper"] } as never)] };
const agents: Record<string, { id: string; workspaceId: string; labels: Record<string, string>; parentAgentId?: string | null; archivedAt?: null }> = {
  "agent-main": { id: "agent-main", workspaceId: "ws-acme", labels: {} },
  "agent-helper": { id: "agent-helper", workspaceId: "ws-acme", labels: {} },
  "agent-child": { id: "agent-child", workspaceId: "ws-acme", labels: { "paseo.parent-agent-id": "agent-helper" }, parentAgentId: "agent-helper" },
  "agent-recovery": { id: "agent-recovery", workspaceId: "ws-acme", labels: { [RECOVERY_LABEL]: "1" } },
};
const act = (id: string, tool: string) => mayAct(tool, agents[id] as never, state, async x => agents[x] as never);

test("a contributor runs exactly the actions its role lists", async () => {
  const listed = ROLE_TOOLS.contributor.actions as string[];
  for (const tool of ["make_main_agent", "report_issue", "agent_tree", "request_secrets"]) assert.ok(listed.includes(tool), tool);
  for (const tool of AGENT_TOOLS) {
    if (listed.includes(tool)) await act("agent-helper", tool);
    else await assert.rejects(act("agent-helper", tool), /Contributor sessions can't act/, tool);
  }
});

test("the main agent runs them all; a subagent and a recovery session run none", async () => {
  for (const tool of AGENT_TOOLS) {
    await act("agent-main", tool);
    await assert.rejects(act("agent-child", tool), /for root agents/, tool);
    await assert.rejects(act("agent-recovery", tool), /Recovery sessions can't act/, tool);
  }
});

test("follow.agent-act asks this rule and keeps no list of its own", () => {
  const source = readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  const at = source.indexOf("handle(rpc.agentActRpc,");
  const handler = source.slice(at, source.indexOf("agentActions.run(", at));
  assert.match(handler, /await mayAct\(tool, agent, /);
  assert.ok(!/make_main_agent/.test(handler));
});
