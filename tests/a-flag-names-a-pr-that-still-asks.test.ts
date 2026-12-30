import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { endedCardKinds, standingFlag, type ReasonEntry } from "../shared/inbox";
import { emptyReviewerConfig, setReviewerConfig } from "../shared/reviewers";
import { factFlagViolations } from "../shared/status-invariants";
import { pr, snapshot, workspace } from "./fixtures";

/**
 * a-flag-names-a-pr-that-still-asks (2026-12-30): "Add reviewers" stayed on a PR hours after it had its reviewers. Follow-up
 * asked only whether any PR of the agent still needs reviewers, and two others did. Two more flags stayed after their PR
 * merged: another agent had taken the PR over, and nothing looks at an agent with no PR left.
 */
const T0 = "2026-12-30T09:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const agentInfo = (id: string): AgentInfo => ({ id, workspaceId: "w1", parentAgentId: null, title: id, status: "idle", archivedAt: null, updatedAt: null, lastUserMessageAt: null, requiresAttention: false, attentionReason: null });
const directory: Directory = { agent: async (id: string) => agentInfo(id), tail: async () => [] } as unknown as Directory;
const none = { prompt: async () => null, lastUserMessageAt: async () => null } as never;

const people = (requested: string[]) => ({ author: "alice", requested, teams: [], reviewed: [], complete: true });
const needs = (n: number, o: Record<string, unknown> = {}) => pr({ key: `example/app#${n}`, number: n, ...o, snapshot: snapshot({ reviewers: people([]), ...o.snapshot as object }) } as never);
const has = (n: number) => needs(n, { snapshot: { reviewers: people(["bob", "carol"]) } });
const follow = (prs: unknown[], o: Record<string, unknown> = {}) => ({ version: 1 as const, workspaces: [workspace({ id: "w1", mainAgentId: "a1", prs: prs as never, ...o })] });

async function inbox(t: { after(fn: () => unknown): void }) {
  setReviewerConfig({ ...emptyReviewerConfig(), defaults: [{ login: "bob", name: null }] });
  t.after(() => setReviewerConfig(emptyReviewerConfig()));
  const box = testStore(Inbox, await tempDir(t, "follow-flag-names-"), { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, sources: none, guard: async () => null, now: () => Date.parse(at(1)) });
  await box.store.mutate(s => { s.importedAt = at(0); s.primedAt = at(0); s.notifiedAt = at(0); });
  return box;
}
const reasons = async (box: Inbox, id = "a1") => (await box.store.snapshot()).entries[id]?.needs?.reasons.map(r => `${r.reason}: ${r.detail}`) ?? [];

test("an answered PR's Add reviewers moves to the PR that still asks, then goes with the last one", async t => {
  const box = await inbox(t);
  await box.observeFollowUp(follow([needs(1), needs(2)]) as never);
  assert.deepEqual(await reasons(box), ["reviewers: #2"], "one flag, for the newest ask");
  await box.observeFollowUp(follow([needs(1), has(2)]) as never);
  assert.deepEqual(await reasons(box), ["reviewers: #1"], "#2 has its reviewers; #1 still asks");
  const row = (await box.store.snapshot()).entries.a1!;
  assert.equal(row.needs!.reasons[0]!.prKey, "example/app#1");
  assert.deepEqual(factFlagViolations([row], follow([needs(1), has(2)]).workspaces), []);
  await box.observeFollowUp(follow([has(1), has(2)]) as never);
  assert.deepEqual(await reasons(box), []);
  await box.observeFollowUp(follow([has(1), needs(2)]) as never);
  assert.deepEqual(await reasons(box), ["reviewers: #2"], "reviewers removed again: it asks again");
});

test("a PR the developer was done with doesn't come back when another one is answered", async t => {
  const box = await inbox(t);
  await box.observeFollowUp(follow([needs(1)]) as never);
  await box.store.mutate(s => { s.entries.a1!.needs = null; });
  await box.observeFollowUp(follow([needs(1), needs(2)]) as never);
  assert.deepEqual(await reasons(box), ["reviewers: #2"]);
  await box.observeFollowUp(follow([needs(1), has(2)]) as never);
  assert.deepEqual(await reasons(box), []);
});

test("a flag stored before it kept its PRs moves to one that asks: no ask is lost", async t => {
  const box = await inbox(t);
  await box.observeFollowUp(follow([needs(1), needs(2)]) as never);
  await box.store.mutate(s => { for (const r of s.entries.a1!.needs!.reasons) delete r.keys; });
  await box.observeFollowUp(follow([needs(1), has(2)]) as never);
  assert.deepEqual(await reasons(box), ["reviewers: #1"]);
});

test("red checks name the PR that is still red", async t => {
  const box = await inbox(t);
  const red = (n: number) => pr({ key: `example/app#${n}`, number: n, snapshot: snapshot({ failedChecks: ["lint"], head: `h${n}` }) } as never);
  const green = (n: number) => pr({ key: `example/app#${n}`, number: n, snapshot: snapshot({ head: `h${n}` }) } as never);
  setReviewerConfig(emptyReviewerConfig());
  await box.observeFollowUp(follow([red(1), red(2)]) as never);
  assert.deepEqual(await reasons(box), ["ci: #2 lint"]);
  await box.observeFollowUp(follow([red(1), green(2)]) as never);
  assert.deepEqual(await reasons(box), ["ci: #1 lint"]);
  await box.observeFollowUp(follow([green(1), green(2)]) as never);
  assert.deepEqual(await reasons(box), []);
});

test("an agent whose PR another agent took over keeps no flag for it", async t => {
  const box = await inbox(t);
  await box.observeFollowUp(follow([needs(1, { registeredAgentId: "a2" })]) as never);
  assert.deepEqual(await reasons(box, "a2"), ["reviewers: #1"]);
  await box.observeFollowUp(follow([needs(1)]) as never);
  assert.deepEqual([await reasons(box, "a2"), await reasons(box)], [[], ["reviewers: #1"]], "the ask went with the PR");
});

test("a PR that couldn't be read, or an archived workspace, withdraws nothing", async t => {
  const box = await inbox(t);
  await box.observeFollowUp(follow([needs(1)]) as never);
  await box.observeFollowUp(follow([pr({ key: "example/app#1", number: 1, snapshot: null, error: "GitHub didn't answer" } as never)]) as never);
  assert.deepEqual(await reasons(box), ["reviewers: #1"]);
  await box.observeFollowUp(follow([needs(1)], { archived: true }) as never);
  assert.deepEqual(await reasons(box), ["reviewers: #1"]);
});

test("Follow-up's own card ends with its PR's fact, whatever the agent's other PRs show", () => {
  const still = [{ reason: "reviewers" as const, key: "example/app#1:reviewers", detail: "#1", prKey: "example/app#1" }];
  const card = (prKey: string) => ({ kind: "reviewers" as const, factsPr: null, moves: [{ kind: "add_reviewers", prKey }] }) as never;
  assert.ok(endedCardKinds(card("example/app#2"), ["reviewers"], still).includes("reviewers"));
  assert.ok(!endedCardKinds(card("example/app#1"), ["reviewers"], still).includes("reviewers"));
  const flag: ReasonEntry = { reason: "reviewers", at: T0, detail: "#1", dedupeKey: "reviewers", prKey: "example/app#1", keys: ["example/app#1:reviewers"] };
  assert.equal(standingFlag(flag, still), flag, "a quiet pass changes nothing");
});

test("the invariant catches a flag that names an answered PR", t => {
  setReviewerConfig({ ...emptyReviewerConfig(), defaults: [{ login: "bob", name: null }] });
  t.after(() => setReviewerConfig(emptyReviewerConfig()));
  const row = { agentId: "a1", needs: { since: T0, reasons: [{ reason: "reviewers" as const, at: T0, detail: "#2", dedupeKey: "reviewers", prKey: "example/app#2" }] } };
  assert.deepEqual(factFlagViolations([row], follow([needs(1), has(2)]).workspaces).map(v => v.id), ["a-flag-names-a-pr-that-still-asks"]);
});
