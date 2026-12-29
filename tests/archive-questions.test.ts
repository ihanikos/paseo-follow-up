import test from "node:test";
import assert from "node:assert/strict";
import { AgentActions, type AgentActionDeps } from "../server/agent-actions";
import { RPC_TOOLS } from "../server/agent-parity";
import { actionTools } from "../server/mcp.mjs";
import { archiveAllConfirm } from "../shared/finish";
import { archiveConfirm } from "../shared/row-menu";

test("archive-questions-name-what-is-lost: no archive question promises everything back when a folder is deleted", () => {
  const asks = { one: archiveAllConfirm(1), six: archiveAllConfirm(6) } as Record<string, string>;
  for (const ownedWorktree of [true, null]) for (const dirty of [true, false, null]) for (const diff of [null, { additions: 2, deletions: 0 }]) for (const ahead of [null, 2]) for (const running of [true, false])
    asks[JSON.stringify({ ownedWorktree, dirty, diff, ahead, running })] = archiveConfirm("Billing retries", { kind: "worktree", ownedWorktree, dirty, diff, ahead, running });
  for (const [of, ask] of Object.entries(asks)) {
    assert.match(ask, /Paseo deletes/, of);
    assert.match(ask, /files that are only in (that folder|those folders)/, `${of}: names the files nothing else has`);
    assert.match(ask, /^Paseo can restore .* later, without those (files|changes and files that are only in that folder)\.$/m, `${of}: and never promises them back`);
    assert.equal(ask.match(/restore/g)!.length, 1, of);
  }
  assert.match(asks.one!, /^Archive 1 finished workspace\?\nIts agents stop/);
  assert.doesNotMatch(asks.one!, /\b([Tt]heir|they|them|folders|branches)\b/, "one workspace is spoken of as one");
  // Where the folder stays, everything does.
  assert.match(archiveConfirm("Billing retries", { kind: "directory", ownedWorktree: null, dirty: true, diff: null, ahead: null, running: false }), /Its folder stays, and Paseo can restore it later\.$/);
});

test("archive-questions-name-what-is-lost: archive_finished's dry run gives an agent Archive N's own words, for the workspaces it names", async () => {
  // More rows than a dry run shows whole: the words come all the same.
  const row = (n: number, readyToArchive = true) => ({ workspaceId: `w${n}`, title: `Billing retries, part ${n} of the example app`, finished: readyToArchive, done: false, readyToArchive, line: readyToArchive ? "Finished" : "2 changed files" });
  let workspaces = [...Array.from({ length: 40 }, (_, i) => row(i + 1)), row(41, false)];
  const actions = new AgentActions({ store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { noteAction: async () => undefined }, engine: {}, prActions: {},
    rpc: { call: async () => ({ toArchive: workspaces.filter(w => w.readyToArchive).length, confirm: "", workspaces }), validate: async (_m: string, input: unknown) => input } } as unknown as AgentActionDeps);
  const asks = async (args: object) => (await actions.run("agent-1", "archive_finished", args) as { question?: string }).question;
  assert.equal(await asks({}), archiveAllConfirm(40));
  assert.equal(await asks({ workspaceIds: ["w1", "w41"] }), archiveAllConfirm(1), "one that isn't ready isn't archived, so it isn't counted");
  workspaces = [row(41, false)];
  assert.equal(await asks({}), undefined, "nothing to archive, nothing to ask");
  assert.match(actionTools.find(t => t[0] === "archive_finished")![1], /files that are only in it are gone for good/);
});

test("archive-questions-name-what-is-lost: a dry run whose question can't be counted still shows what is there now, and still says what is lost", async () => {
  const plan = async (answer: () => unknown) => {
    const actions = new AgentActions({ store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { noteAction: async () => undefined }, engine: {}, prActions: {},
      rpc: { call: async () => answer(), validate: async (_m: string, input: unknown) => input } } as unknown as AgentActionDeps);
    return await actions.run("agent-1", "archive_finished", {}) as { planId?: string; before: unknown; question?: string };
  };
  const odd = await plan(() => ({ toArchive: 3 })), failed = await plan(() => { throw new Error("Paseo didn't answer"); });
  assert.deepEqual(odd.before, { toArchive: 3, ready: [], stays: [] }, "a question that can't be made takes nothing else away");
  assert.equal(failed.before, null);
  for (const out of [odd, failed]) {
    assert.ok(out.planId);
    assert.match(out.question!, /^Archive the finished workspaces\? Follow-up couldn't read which ones are ready\.\n/);
    assert.deepEqual(out.question!.split("\n").slice(1), archiveAllConfirm(6).split("\n").slice(1), "the same warning as Archive N");
  }
});

test("a tool whose question fails says so in the dry run, and keeps its before", async t => {
  const tool = RPC_TOOLS.find(r => r.name === "archive_finished")!, asks = tool.asks;
  t.after(() => { tool.asks = asks; });
  tool.asks = () => { throw new Error("no such list"); };
  const actions = new AgentActions({ store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { noteAction: async () => undefined }, engine: {}, prActions: {},
    rpc: { call: async () => ({ toArchive: 0, workspaces: [] }), validate: async (_m: string, input: unknown) => input } } as unknown as AgentActionDeps);
  const out = await actions.run("agent-1", "archive_finished", {}) as { before: unknown; question?: string };
  assert.deepEqual(out.before, { toArchive: 0, ready: [], stays: [] });
  assert.match(out.question!, /couldn't work out what this change loses/i);
});
