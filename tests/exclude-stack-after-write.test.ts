// exclude_stack, 2026-12-21 report (shapes only, everything here invented): a task waiting only on two PRs of a stack
// was waived, then exclude_stack {stack, prs} refused because of it; retried with obligationIds, it wrote the exclusion
// and then answered "Cannot read properties of undefined (reading 'name')": the receipt looked the record up again by
// the stack's slug while the write had named it after the PR keys. Three bugs, one test each, plus the class guard over
// every workspace tool's receipt.
import test from "node:test";
import assert from "node:assert/strict";
import { excludeStack, excludeStackAnswer } from "../server/exclusions";
import { Store } from "../server/store";
import { tempDir, testStore } from "./support/store-temp-dir";
import { registerPr } from "../server/register-pr";
import { compact, tools } from "../server/mcp.mjs";
import * as contracts from "../shared/contracts";
import { INVARIANTS } from "../shared/status-invariants";
import { sample } from "./support/sample-input";
import { workspace, pr } from "./fixtures";

const task = (id: string, status: string, afterPrs: string[]) => ({ id, title: `Task ${id}`, status, afterPrs, evidence: "", enable_follow_up: true, revision: 1 });
function stackOfThree() {
  const a = pr({ key: "acme/web#11", repo: "acme/web", number: 11, stack: "acme-stack" });
  const b = pr({ key: "acme/web#12", repo: "acme/web", number: 12, stack: "acme-stack", parent: a.key });
  const c = pr({ key: "acme/web#13", repo: "acme/web", number: 13, stack: "acme-stack" });
  return { a, b, c };
}

test("a finished task never blocks exclude_stack: it goes with the PRs it waited on, or loses their refs", () => {
  const { a, b, c } = stackOfThree();
  const w = workspace({ prs: [a, b, c], obligations: [task("rollout", "waived", [a.key, b.key]), task("old-check", "done", [a.key, c.key])] as never });
  const record = excludeStack(w, "acme-stack", "Registered by mistake", [], "2026-01-01T10:00:00Z", [a.key, b.key]);
  assert.deepEqual(w.prs.map(p => p.key), [c.key]);
  assert.deepEqual(record.obligations.map(o => o.id), ["rollout"], "the waived task goes to the audit with its PRs");
  assert.deepEqual(w.obligations.map(o => [o.id, o.afterPrs]), [["old-check", [c.key]]]);
  // A whole stack too: a finished task that also waited outside it no longer refuses the call.
  const other = pr({ key: "acme/api#5", repo: "acme/api", number: 5, stack: "api-work" });
  const whole = workspace({ prs: [a, other], obligations: [task("shipped", "done", [a.key, other.key])] as never });
  excludeStack(whole, "acme-stack", "Not this workspace's", [], "now");
  assert.deepEqual(whole.obligations[0].afterPrs, [other.key]);
  // An open task still refuses, and a refusal changes nothing.
  const open = workspace({ prs: [a, b, c], obligations: [task("live", "waiting", [a.key, b.key])] as never });
  assert.throws(() => excludeStack(open, "acme-stack", "Wrong", [], "now", [a.key, b.key]), /waits only on/);
  const mixedOpen = workspace({ prs: [a, other], obligations: [task("live", "working", [a.key, other.key])] as never });
  assert.throws(() => excludeStack(mixedOpen, "acme-stack", "Wrong", [], "now"), /outside this stack/);
  assert.deepEqual(mixedOpen.obligations[0].afterPrs, [a.key, other.key]);
});

test("the stored exclusion is named after the stack given; the stack's other PRs stay registrable", () => {
  const { a, b, c } = stackOfThree();
  const w = workspace({ prs: [a, b, c] });
  const record = excludeStack(w, "acme-stack", "Wrong slug", [], "now", [a.key, b.key]);
  assert.equal(record.name, "acme-stack");
  assert.equal(w.excludedStacks[0].name, "acme-stack");
  assert.equal(w.excludedStacks[0].prsOnly, true);
  registerPr(w, "main-agent", { repo: "acme/web", number: 14, stack: "acme-stack" });
  assert.throws(() => registerPr(w, "main-agent", { repo: "acme/web", number: 11, stack: "acme-stack" }), /excluded/);
  // Asked again: the same record answers, nothing is added.
  assert.equal(excludeStack(w, "acme-stack", "Again", [], "later", [a.key, b.key]), record);
  assert.equal(w.excludedStacks.length, 1);
  // A whole-stack exclusion still blocks the slug.
  const whole = workspace({ prs: [pr({ key: "acme/web#20", repo: "acme/web", number: 20, stack: "other-stack" })] });
  excludeStack(whole, "other-stack", "Outside", [], "now");
  assert.throws(() => registerPr(whole, "main-agent", { repo: "acme/web", number: 21, stack: "other-stack" }), /excluded/);
});

test("exclude_stack's receipt comes from its own write, never a lookup of what the write moved", () => {
  const { a, b, c } = stackOfThree();
  const w = workspace({ prs: [a, b, c], obligations: [task("rollout", "waived", [a.key, b.key])] as never });
  const excluded = excludeStack(w, "acme-stack", "Wrong slug", ["rollout"], "now", [a.key, b.key]);
  const sent = compact("exclude_stack", { stack: "acme-stack", reason: "Wrong slug", prs: [a.key, b.key], obligationIds: ["rollout"] }, { ...w, excluded }) as any;
  assert.deepEqual(sent.excludedStack, { name: "acme-stack", reason: "Wrong slug", prs: [a.key, b.key], obligations: ["rollout"] });
  // A record named some other way (an exclusion stored before 2.10) is never looked up by name.
  const legacy = { ...excluded, name: `${a.key}, ${b.key}` };
  assert.doesNotThrow(() => compact("exclude_stack", { stack: "acme-stack", reason: "x" }, { ...w, excludedStacks: [legacy], excluded: legacy }));
});

// 2027-01-01: the record left the write as a part of the store's draft. Paseo sends an answer as it is (structured clone), a
// draft can't be cloned, and the failed send ended the whole worker, which Paseo doesn't start again.
test("exclude_stack's answer can be sent: a whole stack, some of its PRs, and the same call again", async t => {
  const { a, b, c } = stackOfThree(), store = testStore(Store, await tempDir(t, "follow-exclude-answer-"));
  const other = pr({ key: "acme/api#5", repo: "acme/api", number: 5, stack: "api-work" });
  await store.mutate(s => { s.workspaces.push(workspace({ prs: [a, b, c, other], obligations: [task("rollout", "waived", [a.key, b.key])] as never })); });
  const exclude = async (stack: string, prs?: string[]) => structuredClone(await excludeStackAnswer(store, s => s.workspaces[0]!, stack, "Wrong slug", [], "2026-01-01T10:00:00Z", prs));
  for (const _ of ["first", "again"]) {
    const some = await exclude("acme-stack", [a.key, b.key]);
    assert.deepEqual([some.excluded.prs.map(p => p.key), some.excluded.obligations.map(o => o.id), some.prs.map(p => p.key)], [[a.key, b.key], ["rollout"], [c.key, other.key]]);
  }
  for (const _ of ["first", "again"]) {
    const whole = await exclude("api-work");
    assert.deepEqual([whole.excluded.name, whole.excluded.prs.map(p => p.key), whole.prs.map(p => p.key), whole.excludedStacks.length], ["api-work", [other.key], [c.key], 2]);
  }
});

// The class: a receipt never throws when the item the call named is not in the reply (the write moved it).
test("every workspace tool's receipt answers when the item it names is gone from the reply", () => {
  const RPCS = new Map((Object.values(contracts) as any[]).filter(c => c && typeof c.name === "string" && "output" in c).map(c => [c.name, c]));
  let checked = 0;
  for (const [name, , rpc] of tools as unknown as [string, string, string][]) {
    const c = RPCS.get(rpc) as any;
    const out = sample(c?.output) as any;
    if (!out || !Array.isArray(out.prs)) continue;
    const emptied = { ...out, prs: [], obligations: [], batches: [], questions: [], excludedStacks: [], excluded: undefined };
    const input = sample(c.input) as Record<string, unknown>;
    assert.doesNotThrow(() => compact(name, input ?? {}, emptied), `${name}: its receipt throws when its item is gone`);
    checked++;
  }
  assert.ok(checked >= 5, `checked ${checked} workspace tools`);
});

test("status invariant: no task waits on an excluded PR", () => {
  const inv = INVARIANTS.find(i => i.id === "no-task-waits-on-an-excluded-pr")!;
  assert.ok(inv);
  const { a, b, c } = stackOfThree();
  const w = workspace({ prs: [a, b, c], obligations: [task("old-check", "done", [a.key, c.key])] as never });
  excludeStack(w, "acme-stack", "Wrong", [], "now", [a.key, b.key]);
  assert.equal(inv.check(w, Date.now()), null);
  w.obligations[0].afterPrs.push(a.key);
  assert.match(inv.check(w, Date.now()) ?? "", /old-check/);
});

// CodeRabbit on the 2.10 train: a retry of [A,B] after A was taken out on its own returned A's record (the first one
// holding any asked key), with A's reason, instead of the record the [A,B] call wrote.
test("an identical exclude_stack retry answers with the record that call wrote", () => {
  const a = pr({ key: "acme/web#31", repo: "acme/web", number: 31, stack: "acme-stack" });
  const b = pr({ key: "acme/web#32", repo: "acme/web", number: 32, stack: "acme-stack" });
  const keep = pr({ key: "acme/web#33", repo: "acme/web", number: 33, stack: "acme-stack" });
  const w = workspace({ prs: [a, b, keep] });
  const first = excludeStack(w, "acme-stack", "A alone", [], "t1", [a.key]);
  const second = excludeStack(w, "acme-stack", "A and B", [], "t2", [a.key, b.key]);
  assert.deepEqual(second.prs.map(p => p.key), [b.key]);
  const retry = excludeStack(w, "acme-stack", "A and B", [], "t3", [a.key, b.key]);
  assert.equal(retry, second, "the retry answers with the [A,B] call's record");
  assert.equal(w.excludedStacks.length, 2, "and writes nothing");
  assert.equal(excludeStack(w, "acme-stack", "A alone", [], "t4", [a.key]), first);
});
