import test from "node:test";
import assert from "node:assert/strict";
import { AGENT_TOOLS, READ_ONLY_TOOLS } from "../server/agent-actions";
import { BATCH_VERB, DECISION_CLOSES, FREE, HELD, HELD_ELSEWHERE, REVIEW_SENDS, type ActContext } from "../server/held-acts";
import { BATCH_ACTIONS } from "../shared/pr-inbox";
import { REVIEW_OPS } from "../shared/pr-review";
import { DECISIONS } from "../shared/issue-triage";

// the-assistant-acts-on-their-word: every tool is on the list, and each held call becomes the act it would do. Invented data only.

test("a new tool, batch action, review step or decision is put on the list once", () => {
  const held = [...Object.keys(HELD), ...HELD_ELSEWHERE], all = [...held, ...FREE, ...READ_ONLY_TOOLS];
  assert.deepEqual(AGENT_TOOLS.filter(t => !all.includes(t)), [], "put it in HELD (server/held-acts.ts) when it merges, posts, closes or archives something for the developer, else in FREE");
  assert.deepEqual(all.filter((t, i) => all.indexOf(t) !== i), [], "on the list once");
  assert.deepEqual(all.filter(t => !(AGENT_TOOLS as readonly string[]).includes(t)), [], "a tool that is gone");
  assert.deepEqual(Object.keys(BATCH_VERB).sort(), [...BATCH_ACTIONS].sort());
  assert.deepEqual(Object.keys(REVIEW_SENDS).sort(), [...REVIEW_OPS].sort());
  assert.deepEqual(Object.keys(DECISION_CLOSES).sort(), [...DECISIONS].sort());
});

const at = (answers: Record<string, unknown> = {}): ActContext => ({
  call: async method => { if (!(method in answers)) throw new Error(`unexpected ${method}`); return answers[method]; },
  workspace: async id => ({ title: `Title of ${id}`, url: null }),
});
const actOf = async (tool: keyof typeof HELD, args: unknown, answers?: Record<string, unknown>) => (await HELD[tool]!(args, at(answers))).act;

test("a merge names every pull request that goes along", async () => {
  const plan = { "follow.pr-batch-plan": { runs: [{ key: "acme/app#12" }, { key: "acme/app#13" }] } };
  const act = await actOf("pr_batch", { action: "merge", keys: ["acme/app#13"] }, plan);
  assert.deepEqual([act!.verb, act!.targets.map(t => t.key), act!.top], ["merge", ["acme/app#12", "acme/app#13"], "acme/app#13"]);
  assert.equal((await actOf("pr_batch", { action: "auto_merge", keys: ["acme/app#13"] }, plan))!.verb, "merge-when-ready");
  assert.deepEqual((await HELD.pr_batch!({ action: "merge", keys: ["acme/app#13"] }, at(plan))).input, { action: "merge", keys: ["acme/app#13"], only: ["acme/app#12", "acme/app#13"] }, "and no other joins after the check");
  assert.equal(await actOf("pr_batch", { action: "ready", keys: ["acme/app#13"] }), null);
});

test("a label counts as a merge only where the repository merges on it", async () => {
  const answers = { "follow.pr-batch-plan": { runs: [{ key: "acme/app#12" }] }, "follow.pr-workflow": { repos: [{ repo: "acme/app", queue: { label: "land-it", fast: "land-first" }, queueSetting: null }, { repo: "acme/site", queue: null, queueSetting: { label: "ship" } }] } };
  const verb = async (label: string, key = "acme/app#12") => (await actOf("pr_batch", { action: "add_labels", keys: [key], reviewers: [label] }, answers))?.verb ?? null;
  assert.equal(await verb("Land-It"), "merge");
  assert.equal(await verb("land-first"), "fast-track");
  assert.equal(await verb("docs"), null);
  assert.equal(await verb("ship"), null, "another repository's label");
  assert.equal(await verb("ship", "acme/site#7"), "merge");
});

test("a review carries every text it posts, and archiving every finished one names the ones ready now", async () => {
  const review = await actOf("pr_review", { key: "acme/app#12", op: "submit", event: "approve" }, { "follow.pr-review-plan": { refused: null, event: "approve", body: "Nice.", threads: [{ path: "a.ts", body: "Rename this." }] } });
  assert.deepEqual([review!.verb, review!.texts], ["approve", ["Nice.", "Rename this."]]);
  assert.equal(await actOf("pr_review", { key: "acme/app#12", op: "add", body: "Rename this." }), null);
  const archive = await HELD.archive_finished!({}, at({ "follow.finish-status": { workspaces: [{ workspaceId: "w1", readyToArchive: true }, { workspaceId: "w2", readyToArchive: false }] } }));
  assert.deepEqual([archive.act!.targets.map(t => [t.key, t.name]), archive.input], [[["w1", "Title of w1"]], { workspaceIds: ["w1"] }]);
  assert.equal(await actOf("dispatch_undo", { dispatchId: "d1" }, { "follow.dispatch-records": { records: [{ id: "d1", state: "queued", workspaceId: null }] } }), null);
  assert.equal((await actOf("dispatch_undo", { dispatchId: "d1" }, { "follow.dispatch-records": { records: [{ id: "d1", state: "created", workspaceId: "w1" }] } }))!.targets[0]!.key, "w1");
  assert.equal(await actOf("decide_issue", { repo: "acme/app", number: 34, decision: "completed", undo: true }), null);
  assert.equal((await actOf("decide_issue", { repo: "acme/app", number: 34, decision: "duplicate", duplicateOf: 30 }))!.of, 30);
});

test("a review's kind is in the act, and comments that wait on GitHub are told", async () => {
  const plan = (more: object) => ({ "follow.pr-review-plan": { refused: null, body: "", threads: [], onGithub: 0, ...more } });
  const verb = async (event: string) => (await actOf("pr_review", { key: "acme/app#12", op: "submit", event }, plan({ event, body: "Rename this." })))!.verb;
  assert.deepEqual([await verb("comment"), await verb("request_changes"), await verb("approve")], ["review", "request-changes", "approve"]);
  assert.match((await actOf("pr_review", { key: "acme/app#12", op: "submit", event: "comment" }, plan({ event: "comment", onGithub: 3 })))!.unseen!, /3 comments/);
  assert.equal((await actOf("pr_review", { key: "acme/app#12", op: "submit", event: "approve" }, plan({ event: "approve" })))!.unseen, undefined);
  assert.equal((await actOf("pr_reply", { key: "acme/app#12", thread: "T9", body: "Fixed." }, { "follow.pr-thread-plan": { where: "src/app.ts, line 4", refused: null } }))!.where, "src/app.ts, line 4");
});
