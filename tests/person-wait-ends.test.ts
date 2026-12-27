import { testStore, rm, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import { queueEngine } from "./support/queue";
import assert from "node:assert/strict";
import { Engine, type Runtime, type Gateway } from "../server/engine";
import { Store } from "../server/store";
import type { Pr, Snapshot, Workspace } from "../shared/model";
import { liveNeedItems } from "../shared/attention";
import { violations } from "../shared/status-invariants";
import { PARKED_LOOK_MS, parkedOutside, prsNamed } from "../shared/person-wait";
import { clock, workspace, pr, snapshot } from "./fixtures";

// a-person-wait-ends-with-its-pr (2026-12-24): an agent answered two red checks "only a person can move it" and named the
// PR that had to be approved first. That PR merged, the checks stayed red, and nobody told the agent: the hold ended only
// when GitHub's own condition changed.

const RED = "acme/app#31", GATE = "acme/app#44", ELSEWHERE = "acme/schema#7";
const red = (patch: Partial<Snapshot> = {}) => snapshot({ failedChecks: ["build"], ...patch });
const tracked = (key: string, s: Snapshot): Pr => { const [repo, n] = key.split("#"); return pr({ key, repo, number: Number(n), stack: key, snapshot: s }); };

async function fixture(t: any, prs: Pr[], elsewhere: Record<string, Snapshot | null> = {}) {
  const root = fileTempDir("follow-wait-");
  const store = testStore(Store, root); await store.mutate(s => { s.workspaces.push(workspace({ enable_auto_sends: true, prs })); });
  t.after(() => rm(root, { recursive: true, force: true }));
  let now = clock; const runtime: Runtime = { busy: false, reason: null, archived: false, backgroundBusy: false, mainBusy: null };
  const github = new Map<string, Snapshot | null>([...prs.map(p => [p.key, p.snapshot!] as const), ...Object.entries(elsewhere)]);
  const sends: string[] = [], read: string[][] = [];
  const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "recovery", contextPath: "/fixture/recovery.json" }), observe: async () => ({ ...runtime }),
    send: async (_w, _b, text) => { sends.push(text); }, label: async () => {}, arrived: async () => null, recoveryRuntime: async () => ({ busy: false, reason: null }) };
  const observer = { observe: async (asked: Pr[]) => { read.push(asked.map(p => p.key)); return new Map(asked.map(p => { const s = github.get(p.key); return [p.key, s ? { snapshot: { ...s, observedAt: new Date(now).toISOString() }, error: null } : { snapshot: null, error: "GitHub didn't answer" }] as const; })); } };
  const engine = new Engine(store, observer as never, gateway, () => now);
  await queueEngine(engine, gateway, root);
  const f = {
    engine, sends, read, runtime, now: () => now, iso: () => new Date(now).toISOString(),
    get: async (): Promise<Workspace> => (await store.snapshot()).workspaces[0]!,
    set: (key: string, s: Snapshot | null) => github.set(key, s),
    /** Passes `ms`, then ticks past the settle minute, so whatever may go out has gone. */
    async pass(ms = 0) { now += ms; await engine.tick(); now += 61_000; await engine.tick(); now += 1_000; const w = await f.get(); assert.deepEqual(violations(w, now), []); return w; },
    async answer(outcome: "blocked" | "completed" | "in_progress", result: string, humanOnly?: boolean, waitingOn?: string) {
      const sent = (await f.get()).batches.findLast(b => b.state === "sent")!;
      assert.ok(sent, "a message is out"); now += 1_000;
      await engine.acknowledge("main-agent", sent.id, outcome, result, undefined, humanOnly, waitingOn); now += 1_000;
      return sent.id;
    },
    merge: (key: string, state: "MERGED" | "CLOSED" = "MERGED") => { github.set(key, { ...github.get(key)!, state, mergedAt: state === "MERGED" ? new Date(now).toISOString() : null, closedAt: new Date(now).toISOString() }); },
  };
  return f;
}
const waits = (w: Workspace, now: number) => liveNeedItems(w, now).filter(i => i.kind === "person").length;

for (const state of ["MERGED", "CLOSED"] as const)
  test(`a-person-wait-ends-with-its-pr: the PR it waited for ${state === "MERGED" ? "merges" : "closes"}, so the red check goes out again once and says why`, async t => {
    const f = await fixture(t, [tracked(RED, red()), tracked(GATE, snapshot())]);
    await f.pass(); assert.equal(f.sends.length, 1);
    await f.answer("blocked", "Nothing left for me.", true, "Noor approving #44");
    let w = await f.pass(60_000);
    assert.equal(f.sends.length, 1, "held while #44 is open"); assert.equal(waits(w, f.now()), 1);
    f.merge(GATE, state); w = await f.pass(60_000);
    assert.equal(f.sends.length, 2, "the item came back");
    assert.match(f.sends[1]!, new RegExp(`build\\. You left this to a person \\("Noor approving #44"\\); #44 ${state === "MERGED" ? "merged" : "closed"} since, so check it again`));
    assert.equal(waits(w, f.now()), 0, "and left Needs you");
    // The agent says the same again: #44 finished before this message went, so it ends nothing a second time.
    await f.answer("blocked", "Still nothing for me.", true, "Noor approving #44");
    for (let i = 0; i < 3; i++) await f.pass(PARKED_LOOK_MS);
    assert.equal(f.sends.length, 2, "never nagged, not by the look after some hours either");
  });

test("a-person-wait-ends-with-its-pr: a PR that merged between the message and the answer counts", async t => {
  const f = await fixture(t, [tracked(RED, red()), tracked(GATE, snapshot())]);
  await f.pass(); f.merge(GATE);
  await f.answer("blocked", "Nothing left for me.", true, "Noor approving #44");
  await f.pass(60_000);
  assert.equal(f.sends.length, 2, "the agent wrote it without knowing");
});

test("a-person-wait-ends-with-its-pr: a PR no workspace tracks is read with the pass, by link or owner/repo#N", async t => {
  for (const named of [`approval of https://github.com/acme/schema/pull/7.`, "Noor merging acme/schema#7"]) {
    const f = await fixture(t, [tracked(RED, red())], { [ELSEWHERE]: snapshot() });
    await f.pass(); assert.ok(f.read.flat().every(k => k === RED), "nothing extra is read before an answer names it");
    await f.answer("blocked", "Nothing left for me.", true, named);
    await f.pass(60_000); assert.ok(f.read.at(-1)!.includes(ELSEWHERE)); assert.equal(f.sends.length, 1);
    f.merge(ELSEWHERE); await f.pass(60_000);
    assert.equal(f.sends.length, 2); assert.match(f.sends[1]!, /acme\/schema#7 merged since/);
    await f.answer("completed", "Rerun is green soon."); await f.pass();
    assert.ok(!f.read.at(-1)!.includes(ELSEWHERE), "and no longer once nothing waits for it");
  }
});

test("a-person-wait-ends-with-its-pr: an in_progress answer from an agent that went idle doesn't hold it back", async t => {
  const f = await fixture(t, [tracked(RED, snapshot({ conflict: true })), tracked(GATE, snapshot())]);
  await f.pass(); await f.answer("in_progress", "Did my side.", undefined, "Noor picks the migration number in #44");
  for (let i = 0; i < 3; i++) await f.pass(60_000);
  assert.equal(f.sends.length, 1, "nothing changed yet");
  f.merge(GATE); await f.pass(60_000);
  assert.equal(f.sends.length, 2); assert.match(f.sends[1]!, /#44 merged since/);
});

test("a-person-wait-ends-with-its-pr: a part left to a person ends the same way, whatever the outcome was", async t => {
  for (const outcome of ["completed", "blocked", "in_progress"] as const) {
    const f = await fixture(t, [tracked(RED, snapshot({ conflict: true })), tracked(GATE, snapshot())]);
    await f.pass(); f.runtime.backgroundBusy = outcome === "in_progress";
    await f.answer(outcome, "Did my side.", undefined, "Noor picks the migration number in #44");
    if (outcome === "blocked") { await f.pass(60_000); assert.equal(f.sends.length, 1); }
    f.merge(GATE); f.runtime.backgroundBusy = false; const w = await f.pass(60_000);
    assert.match(f.sends.at(-1)!, /You left this to a person \("Noor picks the migration number in #44"\); #44 merged since/, outcome);
    assert.doesNotMatch(f.sends.at(-1)!, /Leave this part/);
    assert.deepEqual(liveNeedItems(w, f.now()).map(i => i.kind).filter(k => k === "person" || k === "retry"), [], `${outcome}: nothing of the old answer stays in Needs you`);
  }
});

test("a-person-wait-ends-with-its-pr: work still in progress is not interrupted; the item goes when it ends", async t => {
  const f = await fixture(t, [tracked(RED, red()), tracked(GATE, snapshot())]);
  await f.pass(); f.runtime.backgroundBusy = true;
  await f.answer("in_progress", "My subagent is on it.", undefined, "Noor approving #44");
  f.merge(GATE); await f.pass(60_000); assert.equal(f.sends.length, 1);
  f.runtime.backgroundBusy = false; await f.pass(60_000); assert.equal(f.sends.length, 2);
});

test("a-person-wait-ends-with-its-pr: an item sent as often as it may still goes once more when its wait ends", async t => {
  const f = await fixture(t, [tracked(RED, red()), tracked(GATE, snapshot())]);
  await f.pass(); await f.answer("completed", "Pushed a fix."); await f.pass(60_000); assert.equal(f.sends.length, 2);
  await f.answer("blocked", "Nothing left for me.", true, "Noor approving #44"); await f.pass(60_000); assert.equal(f.sends.length, 2);
  f.merge(GATE); await f.pass(60_000); assert.equal(f.sends.length, 3);
  await f.answer("completed", "Reran it."); const w = await f.pass(60_000);
  assert.equal(f.sends.length, 3, "one more, not a new round"); assert.equal(w.heldTasks?.[0]?.held, "capped");
});

test("a-person-wait-ends-with-its-pr: a red check held with no PR named gets one look again after some hours, then waits", async t => {
  const f = await fixture(t, [tracked(RED, red())]);
  await f.pass(); await f.answer("blocked", "Noor has to grant access to the runner.", true);
  await f.pass(PARKED_LOOK_MS - 600_000); assert.equal(f.sends.length, 1);
  await f.pass(600_000); assert.equal(f.sends.length, 2);
  assert.match(f.sends[1]!, /You left this to a person \("Noor has to grant access to the runner\."\); the check is still red after 4 hours, so check it again/);
  await f.answer("blocked", "Still no access.", true);
  let w = await f.get();
  for (let i = 0; i < 4; i++) w = await f.pass(PARKED_LOOK_MS);
  assert.equal(f.sends.length, 2, "one look per red check, never a loop"); assert.equal(waits(w, f.now()), 1);
});

test("a-person-wait-ends-with-its-pr: no look again while the named PR is open, or for a review only its reviewer can move", async t => {
  const named = await fixture(t, [tracked(RED, red()), tracked(GATE, snapshot())]);
  await named.pass(); await named.answer("blocked", "Nothing left for me.", true, "Noor approving #44");
  await named.pass(PARKED_LOOK_MS * 2); assert.equal(named.sends.length, 1);
  const review = await fixture(t, [tracked(RED, snapshot({ reviewDecision: "CHANGES_REQUESTED" }))]);
  await review.pass(); await review.answer("blocked", "Noor has to review again.", true);
  await review.pass(PARKED_LOOK_MS * 2); assert.equal(review.sends.length, 1);
});

test("a-person-wait-ends-with-its-pr: which PRs an answer names", () => {
  const prs = [tracked(RED, snapshot()), tracked(GATE, snapshot()), tracked("acme/web#44", snapshot()), tracked("acme/web#50", snapshot())];
  const names = (text: string) => prsNamed(text, prs, "acme/app");
  assert.deepEqual(names("Noor approving #44"), [GATE], "this task's repository first");
  assert.deepEqual(names("#50 has to land"), ["acme/web#50"]);
  assert.deepEqual(names("web#44 or acme/schema#7"), ["acme/web#44", ELSEWHERE]);
  assert.deepEqual(names("see https://github.com/Acme/App/pull/44/files, then ask"), [GATE]);
  assert.deepEqual(names("https://github.com/acme/app/issues/9 and #999 and step 3"), [], "an issue, or a number this workspace doesn't track, is no PR");
  assert.deepEqual(parkedOutside(workspace({ prs })), []);
});
