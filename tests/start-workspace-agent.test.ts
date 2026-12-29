import { tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveAgentPick, type Catalog } from "../shared/agent-settings";
import { Overseer, type OverseerPaseo } from "../server/overseer";
import type { State } from "../shared/model";
import type { Ledger, Sources } from "../server/inbox-classifier";
import { chatRows, typedId } from "./support/typed";

// Invariant 369: start_workspace takes the new agent's provider, model and thinking, as Dispatch's Agent chip does,
// through the same dispatch and the same one check against Paseo's catalog; an unknown pick is a blocker in the dry run.

const level = (id: string, label: string, isDefault = false) => ({ id, label, isDefault });
const CATALOG: Catalog = {
  error: null, fetchedAt: "2026-11-30T08:00:00.000Z",
  providers: [
    { id: "claude", label: "Claude", available: true, reason: null, modes: [], defaultMode: null, models: [
      { id: "claude-quill-3", label: "Quill 3", isDefault: true, thinking: [level("low", "Low"), level("high", "High", true)] },
      { id: "claude-ember-2", label: "Ember 2", isDefault: false, thinking: [] },
    ] },
    { id: "codex", label: "Codex", available: true, reason: null, modes: [], defaultMode: null, models: [
      { id: "lumen-9-pro", label: "Lumen 9 Pro", isDefault: true, thinking: [level("medium", "Medium", true), level("xhigh", "Extra high")] },
    ] },
    { id: "acp-demo", label: "Demo", available: false, reason: "Not installed", modes: [], defaultMode: null, models: [] },
  ],
};

test("a pick by labels comes back as ids", () => {
  assert.deepEqual(resolveAgentPick({ provider: "Codex", model: "Lumen 9 Pro", thinking: "extra high" }, CATALOG), { pick: { provider: "codex", model: "lumen-9-pro", thinking: "xhigh" }, refusal: null });
  assert.deepEqual(resolveAgentPick({ model: "quill-3" }, CATALOG).pick, { provider: "claude", model: "claude-quill-3" }, "a model alone finds its one provider");
  assert.deepEqual(resolveAgentPick({ model: "codex/lumen-9-pro" }, CATALOG).pick, { provider: "codex", model: "lumen-9-pro" });
  assert.deepEqual(resolveAgentPick({ provider: "claude", thinking: "Low" }, CATALOG).pick, { provider: "claude", thinking: "low" }, "thinking on the default model");
});

test("a pick that can't run here says why and names what can", () => {
  assert.match(resolveAgentPick({ provider: "nimbus" }, CATALOG).refusal!, /No agent provider "nimbus".*Claude \(claude\), Codex \(codex\)/);
  assert.match(resolveAgentPick({ provider: "claude", model: "quill-9" }, CATALOG).refusal!, /Claude has no model "quill-9"\. Models: Quill 3 \(claude-quill-3\)/);
  assert.match(resolveAgentPick({ provider: "claude", model: "Ember 2", thinking: "high" }, CATALOG).refusal!, /Ember 2 has no thinking levels/);
  assert.match(resolveAgentPick({ provider: "codex", thinking: "ultra" }, CATALOG).refusal!, /no thinking level "ultra"\. Levels: Medium \(medium\), Extra high \(xhigh\)/);
  assert.match(resolveAgentPick({ provider: "demo" }, CATALOG).refusal!, /Demo isn't available here: Not installed/);
  assert.match(resolveAgentPick({ model: "nothing-like-it" }, CATALOG).refusal!, /No model "nothing-like-it"/);
});

test("unknown is not off: no catalog passes the pick through", () => {
  for (const c of [null, undefined, { providers: [], error: "Couldn't read Paseo's providers: timeout", fetchedAt: null }]) {
    assert.deepEqual(resolveAgentPick({ provider: "codex", model: "lumen-9-pro", thinking: "xhigh" }, c), { pick: { provider: "codex", model: "lumen-9-pro", thinking: "xhigh" }, refusal: null });
  }
});

async function overseerWith(t: { after(fn: () => unknown): void }) {
  const dir = await tempDir(t, "start-agent-");
  const ledger: Ledger = [];
  const sources: Sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false };
  const created: Record<string, unknown>[] = [];
  let n = 0;
  const agents: Record<string, { workspaceId: string }> = {};
  const tail = [{ type: "user_message", messageId: typedId(), text: "Start a new workspace for the export retry on Lumen 9 Pro, extra high." }];
  const paseo = {
    workspaces: {
      async create() { const id = `w${++n}`; return { id, agents: { async create(o: Record<string, unknown>) { created.push(o); const aid = `a${n}`; agents[aid] = { workspaceId: id }; return { id: aid }; } } }; },
      ref: () => ({ refresh: async () => ({ archivedAt: null }) }),
    },
    agents: { ref: (id: string) => ({
      refresh: async () => agents[id] ? { agent: { id, workspaceId: agents[id].workspaceId, status: "idle", archivedAt: null, title: "Assistant", activeTurn: null } } : null,
      send: async () => undefined,
      timeline: { refetch: async () => ({ entries: chatRows(tail, Date.parse("2026-11-30T09:00:00.000Z")) }) },
    }) },
    projects: { list: async () => ({ entries: [{ projectId: "p", projectName: "acme-app" }] }) },
  } as unknown as OverseerPaseo;
  const inbox = { async list() { return { rows: [] }; }, async brief() { return null; }, async noteDelivery() {} };
  const overseer = new Overseer({ directory: dir, store: { snapshot: async () => ({ version: 1, workspaces: [] }) as unknown as State }, inbox, priorities: { read: async () => [] },
    enabled: async () => true, provider: "demo/claude", now: () => Date.parse("2026-11-30T09:00:00.000Z"), tight: async () => false, workspaces: async () => [], sources,
    catalog: async () => CATALOG } as never);
  await overseer.start(paseo);
  created.length = 0;
  const ov = (await overseer.state()).agentId!;
  const act = (args: Record<string, unknown>) => overseer.act(paseo, ov, "start_workspace", { project: "acme-app", asked: tail[0]!.text, ...args }) as Promise<{ planId: string | null; blockers: string[]; plan: { agent?: string } }>;
  return { overseer, act, created };
}

test("start_workspace hands the pick to New's dispatch, and confirm sends the same", async t => {
  const f = await overseerWith(t);
  const calls: Record<string, unknown>[] = [];
  f.overseer.dispatcher = {
    preview: async input => { calls.push(input); return { blockers: [], hash: "h7", title: "Export retry", branch: "export-retry", base: { name: "main" }, where: { projectName: "acme-app", projectId: "p" }, instructions: "Retry the export.", agent: "codex lumen-9-pro" }; },
    dispatch: async input => { calls.push(input); return { dispatchId: "d7", record: { title: "Export retry", branch: "export-retry", projectName: "acme-app" } }; },
    projects: async () => [{ id: "p", name: "acme-app" }],
  };
  const plan = await f.act({ task: "the export retry", provider: "codex", model: "Lumen 9 Pro", thinking: "extra high" });
  assert.ok(plan.planId, plan.blockers.join(" "));
  assert.equal(plan.plan.agent, "codex lumen-9-pro", "the dry run names the agent");
  assert.deepEqual(calls[0].agent, { provider: "codex", model: "Lumen 9 Pro", thinking: "extra high" }, "Dispatch checks and resolves it, as for its own Agent chip");
  await f.overseer.act({} as never, (await f.overseer.state()).agentId!, "start_workspace", { confirm: true, planId: plan.planId });
  const started = calls.at(-1)!;
  assert.deepEqual(started.agent, calls[0].agent);
  assert.equal(started.expectHash, "h7");
  const none = await f.act({ task: "the export retry" });
  assert.ok(none.planId);
  assert.equal(calls.at(-1)!.agent, undefined, "no pick: New's default agent");
});

test("without New's dispatch the pick is checked and starts the agent it names", async t => {
  const f = await overseerWith(t);
  const bad = await f.act({ task: "the export retry", provider: "codex", model: "lumen-12" });
  assert.equal(bad.planId, null);
  assert.match(bad.blockers.join(" "), /Codex has no model "lumen-12"/);
  const plan = await f.act({ task: "the export retry", provider: "Codex", model: "Lumen 9 Pro", thinking: "Extra high" });
  assert.ok(plan.planId, plan.blockers.join(" "));
  await f.overseer.act({ workspaces: { create: async () => ({ id: "wx", agents: { create: async (o: Record<string, unknown>) => { f.created.push(o); return { id: "ax" }; } } }) } } as never, (await f.overseer.state()).agentId!, "start_workspace", { confirm: true, planId: plan.planId });
  assert.deepEqual((f.created.at(-1)!.config as Record<string, unknown>), { provider: "codex/lumen-9-pro", thinkingOptionId: "xhigh" });
});

test("the tool lists take the pick", () => {
  const mcp = readFileSync(join(import.meta.dirname, "..", "server", "mcp.mjs"), "utf8");
  const start = mcp.split("\n").find(l => l.includes('["start_workspace", "Start a workspace with an agent'))!; // the Assistant's
  for (const k of ["provider: string", "model: string", "thinking: string"]) assert.ok(start.includes(k), k);
  const dispatch = mcp.split("\n").find(l => l.includes('["dispatch", "Start work like New'))!;
  assert.match(dispatch, /agent: dispatchAgent\b/);
  assert.match(mcp, /const dispatchAgent = \{ type: "object"/);
});

// A partial pick keeps the configured rest (CodeRabbit on #689): the pick is laid over the configured agent before
// it's checked, and only a change of provider starts from what the pick says.
const BASE = { provider: "claude", model: "claude-quill-3", mode: "plan", thinking: "high" };
test("a partial pick keeps the configured rest", () => {
  assert.deepEqual(resolveAgentPick({ thinking: "Low" }, CATALOG, BASE), { pick: { ...BASE, thinking: "low" }, refusal: null }, "thinking only: the configured provider and model");
  assert.deepEqual(resolveAgentPick({ model: "quill-3" }, CATALOG, BASE).pick, BASE, "a model of the configured provider keeps its mode and thinking");
  assert.deepEqual(resolveAgentPick({ model: "Ember 2" }, CATALOG, BASE).pick, { provider: "claude", model: "claude-ember-2", mode: "plan" }, "an inherited thinking the new model lacks is dropped, not refused");
  assert.deepEqual(resolveAgentPick({ model: "Lumen 9 Pro" }, CATALOG, BASE).pick, { provider: "codex", model: "lumen-9-pro" }, "a model of another provider starts from the pick");
  assert.deepEqual(resolveAgentPick({ provider: "Codex" }, CATALOG, BASE).pick, { provider: "codex" });
  assert.deepEqual(resolveAgentPick({ provider: "claude", thinking: "low" }, CATALOG, BASE).pick, { ...BASE, thinking: "low" }, "the same provider named again is no change of provider");
  assert.match(resolveAgentPick({ thinking: "ultra" }, CATALOG, BASE).refusal!, /Quill 3 has no thinking level "ultra"/, "the pick's own thinking is still checked");
  // Unknown is not off: no catalog still lays the pick over the configured agent.
  assert.deepEqual(resolveAgentPick({ thinking: "low" }, null, BASE).pick, { ...BASE, thinking: "low" });
  assert.deepEqual(resolveAgentPick({ model: "claude-ember-2" }, null, BASE).pick, { ...BASE, model: "claude-ember-2" });
});
