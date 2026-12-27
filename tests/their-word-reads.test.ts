import test from "node:test";
import assert from "node:assert/strict";
import { AgentActions, type AgentActionDeps, type AgentTool } from "../server/agent-actions";
import { PrReviews } from "../server/pr-review";
import type { ReviewAct } from "../shared/pr-review";
import type { Actor } from "../shared/actor";
import { checkedApi } from "./support/checked-graphql";
import { tempDir, trackPersistence } from "./support/store-temp-dir";

// the-assistant-acts-on-their-word: what was read right before a call never lets it run unheld. Invented data only.
const ME = "assistant-1", KEY = "acme/app#12";

/** The tools with a gate that lets nothing through, over these buttons. */
function tools(call: (method: string, input: any, actor?: Actor) => Promise<unknown>) {
  const asked: string[] = [];
  const actions = new AgentActions({
    store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { noteAction: async () => undefined }, engine: {}, prActions: {},
    rpc: { call, validate: async (_m: string, input: unknown) => input },
    theirWord: { applies: async (c: string) => c === ME, run: async (_c: string, act: { verb: string }) => { asked.push(act.verb); return { ran: false }; }, workspace: async (id: string) => ({ title: id, url: null }) },
  } as unknown as AgentActionDeps);
  return { asked, dry: async (tool: AgentTool, args: object) => (await actions.run(ME, tool, args) as { planId: string }).planId, confirm: async (tool: AgentTool, args: object, planId: string) => await actions.run(ME, tool, { ...args, confirm: true, planId }) as { ran?: boolean; why?: string } };
}

test("a review isn't sent or kept to be sent because one read of GitHub failed", async t => {
  for (const op of ["submit", "hold"] as const) {
    const dir = await tempDir(t, "their-word-reads-"), sent: string[] = [];
    let down = false;
    const api = checkedApi({ graphql: async (_repo: string, query: string) => {
      if (query.includes("addPullRequestReview(")) { sent.push(query); return { data: { addPullRequestReview: { pullRequestReview: { id: "R1", url: "https://github.com/acme/app/pull/12#r1", state: "APPROVED" } } } }; }
      if (down) { down = false; throw new Error("GitHub didn't answer."); }
      return { data: { repository: { pullRequest: { id: "PR12", state: "OPEN", headRefOid: "abc1234", viewerDidAuthor: false, body: "Shows refunds.", reviews: { nodes: [] } } } } };
    } });
    const reviews = trackPersistence(dir, new PrReviews({ dir, now: () => 0, graphql: api.graphql }));
    const f = tools(async (method, input: ReviewAct, actor) => method === "follow.pr-review-plan" ? reviews.plan(input, actor!) : reviews.act(input, actor!));
    const args = { key: KEY, op, event: "approve", head: "abc1234" };
    const planId = await f.dry("pr_review", args);
    down = true;
    const out = await f.confirm("pr_review", args, planId);
    assert.deepEqual([out.ran, out.why], [false, "GitHub didn't answer."], op);
    assert.deepEqual([sent.length, await reviews.held.get(KEY) ?? null, f.asked], [0, null, []], op);
    // And once GitHub answers, it waits for their word.
    assert.equal((await f.confirm("pr_review", args, await f.dry("pr_review", args))).ran, false);
    assert.deepEqual([sent.length, await reviews.held.get(KEY) ?? null, f.asked], [0, null, ["approve"]], op);
    reviews.held.stop();
  }
});

test("a workspace that becomes ready after the check isn't archived", async () => {
  const archived: unknown[] = [];
  const f = tools(async (method, input) => { if (method === "follow.archive-finished") archived.push(input); return { workspaces: [{ workspaceId: "w1", readyToArchive: false }] }; });
  const out = await f.confirm("archive_finished", {}, await f.dry("archive_finished", {}));
  assert.deepEqual([out.ran, archived], [false, []]);
});

test("a start that was still waiting is only cancelled", async () => {
  const undone: unknown[] = [];
  const f = tools(async (method, input) => { if (method === "follow.dispatch-undo") { undone.push(input); return {}; } return { records: [{ id: "d1", state: "queued", workspaceId: null }] }; });
  await f.confirm("dispatch_undo", {}, await f.dry("dispatch_undo", { dispatchId: "d1" }));
  assert.deepEqual([undone, f.asked], [[{ dispatchId: "d1", queued: true }], []]);
});
