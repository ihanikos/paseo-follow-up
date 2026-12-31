import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { endedCardKinds, reduce, standingFlag, type ReasonEntry } from "../shared/inbox";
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
const directory: Directory = { agent: async (id: string) => agentInfo(id), tail: async () => [], clearAttention: async () => {} } as unknown as Directory;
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

const done = (box: Inbox) => box.store.mutate(s => { s.entries.a1 = reduce(s.entries.a1!, { type: "sign_off" }, at(2)); });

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
  await done(box);
  await box.observeFollowUp(follow([needs(1), needs(2)]) as never);
  assert.deepEqual(await reasons(box), ["reviewers: #2"]);
  await box.observeFollowUp(follow([needs(1), has(2)]) as never);
  assert.deepEqual(await reasons(box), []);
});

test("a flag stored before it kept its PRs moves to one that asks: no ask is lost", async t => {
  const box = await inbox(t);
  await box.observeFollowUp(follow([needs(1), needs(2)]) as never);
  await box.store.mutate(s => { for (const r of s.entries.a1!.needs!.reasons) delete r.key; });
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

// Checks, threads and a conflict pause and pass between agents the same way.
const thread = (id: string) => ({ id, updatedAt: "2026-12-30T08:30:00Z" });
const FACTS = {
  checks: { on: (head: string) => ({ failedChecks: ["lint"], head }), says: (n: number) => `ci: #${n} lint` },
  threads: { on: (head: string) => ({ threads: [thread(`t-${head}`)], head }), says: (n: number) => `review: 1 review thread to fix on #${n}` },
  conflict: { on: (head: string) => ({ conflict: true, head }), says: (n: number) => `review: Merge conflict to fix on #${n}` },
};
const own = (n: number, o: object = {}, by = "a1") => pr({ key: `example/app#${n}`, number: n, registeredAgentId: by, snapshot: snapshot({ head: `h${n}`, ...o }) } as never);
const spaces = (...w: [unknown, boolean?][]) => ({ version: 1 as const, workspaces: w.map(([p, auto], i) => workspace({ id: `w${i + 1}`, mainAgentId: `m${i + 1}`, enable_auto_sends: !!auto, prs: [p] as never })) });
for (const [name, { on, says }] of Object.entries(FACTS)) {
  test(`${name}: a PR its agent is on for a while stays with the flag, also under a new key`, async t => {
    for (const later of ["h2", "h2-pushed"]) {
      const box = await inbox(t); setReviewerConfig(emptyReviewerConfig());
      const step = async (...w: [unknown, boolean?][]) => { await box.observeFollowUp(spaces(...w) as never); return reasons(box); };
      assert.deepEqual(await step([own(1, on("h1"))], [own(2, on("h2"))]), [says(2)]);
      assert.deepEqual(await step([own(1, on("h1"))], [own(2, on(later)), true]), [says(1)], "never names one the agent is on");
      assert.deepEqual(await step([own(1, on("h1"))], [own(2, on(later))]), [says(1)]);
      assert.deepEqual(await step([own(1)], [own(2, on(later))]), [says(2)], "#2 still holds");
      assert.deepEqual(await step([own(1)], [own(2)]), []);
    }
  });
  test(`${name}: one that began while its agent was on it joins the flag, whichever came first`, async t => {
    for (const first of [[[own(1, on("h1"))], [own(2), true]], [[own(1)], [own(2, on("h2")), true]]] as [unknown, boolean?][][]) {
      const box = await inbox(t); setReviewerConfig(emptyReviewerConfig());
      const step = async (...w: [unknown, boolean?][]) => { await box.observeFollowUp(spaces(...w) as never); return reasons(box); };
      await step(...first);
      assert.deepEqual(await step([own(1, on("h1"))], [own(2, on("h2")), true]), [says(1)]);
      const before = (await box.store.snapshot()).entries.a1;
      await step([own(1, on("h1"))], [own(2, on("h2")), true]);
      assert.equal((await box.store.snapshot()).entries.a1, before, "a quiet pass writes nothing");
      assert.deepEqual(await step([own(1)], [own(2, on("h2"))]), [says(2)]);
    }
  });
  test(`${name}: a PR another agent took over flags again when it comes back`, async t => {
    for (const other of [[], [[own(3, on("h3"))]]] as [unknown, boolean?][][]) {
      const box = await inbox(t); setReviewerConfig(emptyReviewerConfig());
      const step = async (by: string) => { await box.observeFollowUp(spaces(...other, [own(1, on("h1"), by)]) as never); return [await reasons(box), await reasons(box, "a2")]; };
      const rest = other.length ? [says(3)] : [];
      assert.deepEqual(await step("a1"), [[says(1)], []]);
      assert.deepEqual(await step("a2"), [rest, [says(1)]]);
      assert.deepEqual(await step("a1"), [[says(1)], []]);
      await done(box);
      await step("a2");
      assert.deepEqual((await step("a1"))[0], [], "one the developer was done with stays gone");
    }
  });
}

test("a fact told without a flag still keeps one: its repair stopped before, or it ended and came back", async t => {
  const conflict = FACTS.conflict.on;
  for (const [first, second] of [[[own(1, conflict("h1"))], true], [[own(1, conflict("h1"))], false]] as [[unknown], boolean][]) {
    const box = await inbox(t); setReviewerConfig(emptyReviewerConfig());
    const step = async (...w: [unknown, boolean?][]) => { await box.observeFollowUp(spaces(...w) as never); return reasons(box); };
    await step([first[0], second], [own(2)]);
    await step([own(1), second], [own(2)]);
    assert.deepEqual(await step(first, [own(2)]), [], "told before: no event of its own");
    assert.deepEqual(await step(first, [own(2, conflict("h2"))]), ["review: Merge conflict to fix on #2"]);
    assert.deepEqual(await step(first, [own(2)]), ["review: Merge conflict to fix on #1"]);
  }
});

test("Undo of Done brings back what the flag may move to", async t => {
  const box = await inbox(t);
  await box.observeFollowUp(follow([needs(1), needs(2)]) as never);
  await done(box);
  await box.store.mutate(s => { s.entries.a1 = reduce(s.entries.a1!, { type: "undo" }, at(2)); });
  await box.observeFollowUp(follow([needs(1), has(2)]) as never);
  assert.deepEqual(await reasons(box), ["reviewers: #1"]);
});

test("done with a PR lasts until its fact ends", async t => {
  const box = await inbox(t);
  await box.observeFollowUp(follow([needs(1), has(2)]) as never);
  await done(box);
  await box.observeFollowUp(follow([has(1), has(2)]) as never);
  assert.ok(!Object.values((await box.store.snapshot()).entries.a1!.notified ?? {}).some(k => Object.keys(k).some(x => x.endsWith(":done"))));
});

for (const [name, away] of [["taken over by another agent", { by: "a2", follow: true }], ["on a workspace not followed for a while", { by: "a1", follow: false }]] as const)
  for (const [kind, { on, says }] of Object.entries(FACTS)) test(`${kind}: a PR the developer was done with stays gone after it was ${name}`, async t => {
    const box = await inbox(t); setReviewerConfig(emptyReviewerConfig());
    const step = async (gone: boolean, second: object) => {
      const at1 = gone ? away : { by: "a1", follow: true };
      await box.observeFollowUp({ version: 1, workspaces: [
        workspace({ id: "w1", mainAgentId: "m1", enable_tracking: at1.follow, prs: [own(1, on("h1"), at1.by)] as never }),
        workspace({ id: "w2", mainAgentId: "m2", prs: [own(2, second)] as never }),
      ] } as never);
      return reasons(box);
    };
    await step(false, {}); await done(box);
    assert.deepEqual(await step(false, on("h2")), [says(2)]);
    assert.deepEqual(await step(true, on("h2")), [says(2)]);
    const before = (await box.store.snapshot()).entries.a1;
    await step(true, on("h2"));
    assert.equal((await box.store.snapshot()).entries.a1, before, "a quiet pass writes nothing while it is away");
    assert.deepEqual(await step(true, {}), []);
    assert.deepEqual(await step(false, {}), [], "back with the same head: still done with");
  });

/** Passes over one agent's PRs; `taken`: another agent has that one now. */
async function asks(t: { after(fn: () => unknown): void }) {
  const box = await inbox(t);
  return { box, step: async (...prs: object[]) => { await box.observeFollowUp(follow(prs) as never); return reasons(box); } };
}
const taken = (n: number, o: object = {}) => ({ ...needs(n), ...o, registeredAgentId: "a2" });
for (const [order, between] of [["while it is away", [taken(1), needs(2), has(3)]], ["before it goes", [needs(1), needs(2), has(3)]]] as const)
  test(`reviewers: a PR the developer was done with stays gone after another agent had it, another ask ended ${order}`, async t => {
    const { box, step } = await asks(t);
    await step(needs(1), has(2), has(3)); await done(box);
    assert.deepEqual(await step(needs(1), needs(2), needs(3)), ["reviewers: #3"]);
    assert.deepEqual(await step(...between), ["reviewers: #2"]);
    assert.deepEqual(await step(taken(1), needs(2), has(3)), ["reviewers: #2"]);
    assert.deepEqual(await step(taken(1), has(2), has(3)), []);
    assert.deepEqual(await step(needs(1), has(2), has(3)), [], "back and unchanged: still done with");
    await step(has(1), has(2), has(3));
    assert.deepEqual(await step(needs(1), has(2), has(3)), ["reviewers: #1"], "its reviewers were removed: a new ask");
  });

test("reviewers removed again after Done and an answer are a new ask", async t => {
  const { box, step } = await asks(t);
  await step(needs(1)); await done(box);
  assert.deepEqual(await step(needs(1)), []); assert.deepEqual(await step(has(1)), []);
  assert.deepEqual(await step(needs(1)), ["reviewers: #1"]);
});

test("a PR the developer was done with that comes back changed is flagged", async t => {
  const { box, step } = await asks(t);
  await step(needs(1), has(2), has(3)); await done(box);
  await step(needs(1), needs(2), needs(3)); await step(taken(1), needs(2), has(3)); await step(taken(1), has(2), has(3));
  const red = needs(1, { snapshot: { failedChecks: ["lint"], head: "h1-new" } });
  assert.deepEqual(await step(red, has(2), has(3)), ["ci: #1 lint"], "red checks are news, the same missing reviewers are not");
  assert.deepEqual(await step(has(1), has(2), has(3)), []);
  assert.deepEqual(await step(needs(1), has(2), has(3)), ["reviewers: #1"]);
});
for (const [kind, { on, says }] of Object.entries(FACTS)) test(`${kind}: a PR the developer was done with is flagged when it comes back with a new one`, async t => {
  const { box, step } = await asks(t); setReviewerConfig(emptyReviewerConfig());
  await step(own(1, on("h1")), own(2)); await done(box);
  assert.deepEqual(await step(own(1, on("h1")), own(2, on("h2"))), [says(2)]);
  await step(own(1, on("h1"), "a2"), own(2, on("h2")));
  assert.deepEqual(await step(own(1, on("h1"), "a2"), own(2)), []);
  assert.deepEqual(await step(own(1, on("h1-new")), own(2)), [says(1)]);
});

test("Undo of Done on several agents at once brings back what each flag may move to", async t => {
  const box = await inbox(t);
  const step = async (second: object) => { await box.observeFollowUp({ version: 1, workspaces: [
    workspace({ id: "w1", mainAgentId: "a1", prs: [needs(1), second] as never }), workspace({ id: "w2", mainAgentId: "a2", prs: [needs(3)] as never }),
  ] } as never); };
  await step(needs(2));
  assert.deepEqual([await reasons(box), await reasons(box, "a2")], [["reviewers: #2"], ["reviewers: #3"]]);
  await box.act({ action: "sign_off", agentIds: ["a1", "a2"] });
  await step(needs(2));
  assert.deepEqual([await reasons(box), await reasons(box, "a2")], [[], []]);
  await box.act({ action: "batch_undo" });
  assert.deepEqual([await reasons(box), await reasons(box, "a2")], [["reviewers: #2"], ["reviewers: #3"]]);
  await step(has(2));
  assert.deepEqual([await reasons(box), await reasons(box, "a2")], [["reviewers: #1"], ["reviewers: #3"]], "#1 still asks: its reminder isn't lost");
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
  const flag: ReasonEntry = { reason: "reviewers", at: T0, detail: "#1", dedupeKey: "reviewers", prKey: "example/app#1", key: "example/app#1:reviewers" };
  assert.equal(standingFlag(flag, still), flag, "a quiet pass changes nothing");
});

test("the invariant catches a flag that names an answered PR", t => {
  setReviewerConfig({ ...emptyReviewerConfig(), defaults: [{ login: "bob", name: null }] });
  t.after(() => setReviewerConfig(emptyReviewerConfig()));
  const row = { agentId: "a1", needs: { since: T0, reasons: [{ reason: "reviewers" as const, at: T0, detail: "#2", dedupeKey: "reviewers", prKey: "example/app#2" }] } };
  assert.deepEqual(factFlagViolations([row], follow([needs(1), has(2)]).workspaces).map(v => v.id), ["a-flag-names-a-pr-that-still-asks"]);
});
