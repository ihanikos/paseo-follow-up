import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AgentActions, type AgentActionDeps, type AgentTool } from "../server/agent-actions";
import type { MergeLabels } from "../server/held-acts";
import { LabelQueues } from "../server/label-queues";
import { PrReviews } from "../server/pr-review";
import type { ReviewAct } from "../shared/pr-review";
import type { Actor } from "../shared/actor";
import { checkedApi } from "./support/checked-graphql";
import { tempDir, trackPersistence } from "./support/store-temp-dir";

// the-assistant-acts-on-their-word: what was read right before a call never lets it run unheld. Invented data only.
const ME = "assistant-1", KEY = "acme/app#12";

/** The tools with a gate that lets nothing through, over these buttons. */
function tools(call: (method: string, input: any, actor?: Actor) => Promise<unknown>, labels: (repo: string) => Promise<MergeLabels | null> = async () => null) {
  const asked: string[] = [];
  const actions = new AgentActions({
    store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { noteAction: async () => undefined }, engine: {}, prActions: {},
    rpc: { call, validate: async (_m: string, input: unknown) => input },
    theirWord: { applies: async (c: string) => c === ME, run: async (_c: string, act: { verb: string }) => { asked.push(act.verb); return { ran: false }; }, workspace: async (id: string) => ({ title: id, url: null }), mergeLabels: labels },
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

test("a label is only put on where it is known whether it merges", async t => {
  const label = (name: string) => ({ __typename: "LabeledEvent", label: { name }, actor: { __typename: "User" } });
  /** A repository where an app merges, by whichever label its landed pull requests carried. */
  const repository = (carried: string[]) => ({
    defaultBranchRef: { name: "main", rules: { nodes: [{ type: "UPDATE", repositoryRuleset: { enforcement: "ACTIVE", bypassActors: { nodes: [{ actor: { __typename: "App", slug: "acme-queue" }, bypassMode: "ALWAYS" }] } } }] } },
    labels: { nodes: [...new Set(["docs", ...carried])].map(name => ({ name, description: "" })) }, open: { nodes: [] },
    landed: { nodes: Array.from({ length: 12 }, (_, i) => ({ number: i + 1, mergedAt: new Date(Date.UTC(2026, 10, i + 1)).toISOString(), headRefName: `b${i + 1}`, baseRefName: "main", mergedBy: { __typename: "Bot", login: "acme-queue" }, labelled: { nodes: carried.map(label) },
      commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "acme-queue", checkSuite: { app: { slug: "acme-queue" } } }] } } } }] } })) },
  });
  const add = async (name: string, answer: () => unknown) => {
    const dir = await tempDir(t, "their-word-labels-"), ran: unknown[] = [];
    const queues = trackPersistence(dir, new LabelQueues(dir, checkedApi({ graphql: async () => ({ data: { repository: answer() } }) }) as never));
    const f = tools(async (method, input) => { if (method === "follow.pr-batch") ran.push(input); return { runs: [{ key: KEY }], refused: [] }; }, repo => queues.mergeLabels(repo));
    const args = { action: "add_labels", keys: [KEY], labels: [name] };
    const out = await f.confirm("pr_batch", args, await f.dry("pr_batch", args));
    return { ran: ran.length, asked: f.asked, why: out.why };
  };
  assert.deepEqual(await add("land-it", () => repository(["land-it"])), { ran: 0, asked: ["merge"], why: undefined }, "nobody read this repository before: it is read now");
  assert.deepEqual(await add("docs", () => repository(["land-it"])), { ran: 1, asked: [], why: undefined });
  const away = await add("land-it", () => { throw new Error("GitHub didn't answer."); });
  assert.deepEqual([away.ran, away.asked], [0, []]); assert.match(away.why!, /couldn't read just now whether a label merges in acme\/app/);
  // Nothing keeps people off main there, so no queue is found: a label that says it merges is held all the same.
  const open = { ...repository([]), defaultBranchRef: { name: "main", rules: { nodes: [] } }, labels: { nodes: [{ name: "autoland", description: "Merges the pull request once its checks pass" }, { name: "docs", description: "" }] } };
  assert.deepEqual(await add("autoland", () => open), { ran: 0, asked: ["merge"], why: undefined });
  assert.deepEqual(await add("docs", () => open), { ran: 1, asked: [], why: undefined });
  // The queue's own label is known there: another one that says it merges is held too, however many do.
  const more = (labels: { name: string; description: string }[]) => { const r = repository(["land-it"]); return { ...r, labels: { nodes: [...r.labels.nodes, ...labels] } }; };
  const two = more([{ name: "go", description: "Pushes it to main once the checks pass" }, { name: "landing page", description: "" }]);
  assert.deepEqual(await add("go", () => two), { ran: 0, asked: ["merge"], why: undefined });
  assert.deepEqual(await add("docs", () => two), { ran: 1, asked: [], why: undefined });
  const many = more(["a", "b", "c", "d", "e", "f", "g"].map(x => ({ name: `automerge-${x}`, description: "" })));
  assert.deepEqual(await add("automerge-g", () => many), { ran: 0, asked: ["merge"], why: undefined }, "past the few that Settings lists");
  // What its description says besides doesn't hide that it merges; a name that says it stops one does.
  for (const [name, description] of [["automerge", "Merges when checks pass. Don't use on drafts"], ["automerge", "Merges the PR; blocked by conflicts"], ["merge-now", "Needs no approval"]] as const)
    assert.deepEqual(await add(name, () => more([{ name, description }])), { ran: 0, asked: ["merge"], why: undefined }, description);
  assert.deepEqual(await add("do-not-merge", () => more([{ name: "do-not-merge", description: "Stops the queue" }])), { ran: 1, asked: [], why: undefined });
  const unsure = await add("docs", () => repository(["land-it", "reviewed"]));
  assert.deepEqual([unsure.ran, unsure.asked], [0, []]); assert.match(unsure.why!, /isn't sure which label/);
});

test("an old answer about a repository's labels isn't trusted when GitHub doesn't answer now", async t => {
  const dir = await tempDir(t, "their-word-labels-"); let now = Date.UTC(2026, 10, 20), down = false;
  const queues = trackPersistence(dir, new LabelQueues(dir, checkedApi({ graphql: async () => { if (down) throw new Error("GitHub didn't answer."); return { data: { repository: { defaultBranchRef: { name: "main", rules: { nodes: [] } }, labels: { nodes: [] }, landed: { nodes: [] }, open: { nodes: [] } } } }; } }) as never, () => now));
  assert.deepEqual(await queues.mergeLabels("acme/app"), { merge: [], fast: [], unsure: false });
  now += 3 * 86_400_000; down = true;
  assert.equal(await queues.mergeLabels("acme/app"), null);
});

test("an answer kept from before the labels' words were read, or read by the older rule, is read anew once it is loaded, and rests when GitHub doesn't answer", async t => { for (const old of [{}, { says: [] }]) {
  const dir = await tempDir(t, "their-word-kept-"); let down = true; const at = Date.UTC(2026, 10, 20);
  await writeFile(join(dir, "label-queues.json"), JSON.stringify({ version: 1, repos: { "acme/app": { at, queue: null, likely: [], ...old } } }));
  const queues = trackPersistence(dir, new LabelQueues(dir, checkedApi({ graphql: async () => { if (down) throw new Error("GitHub didn't answer."); return { data: { repository: { defaultBranchRef: { name: "main", rules: { nodes: [] } }, labels: { nodes: [{ name: "ship-it", description: "Merges the PR" }] }, landed: { nodes: [] }, open: { nodes: [] } } } }; } }) as never, () => now));
  let now = at + 1_000;
  assert.equal(await queues.mergeLabels("acme/app"), null); assert.equal(queues.reads, 1, "the first ask reads, though nothing was loaded yet");
  assert.equal(await queues.mergeLabels("acme/app"), null); assert.equal(queues.reads, 1, "it rests");
  down = false; now += 3_600_000;
  assert.deepEqual((await queues.mergeLabels("acme/app"))!.merge, ["ship-it"]); assert.equal(queues.reads, 2);
  // An older copy reads the whole file or none of it, and took five names at most.
  await queues.flush(); assert.equal(JSON.parse(await readFile(join(dir, "label-queues.json"), "utf8")).repos["acme/app"].says, undefined);
} });
