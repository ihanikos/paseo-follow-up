import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Store, agentWrite, developerWrite } from "../server/store";
import { workspace } from "./fixtures";

// Invariant an-agent-write-never-waits-on-a-tick. 2026-12-23 (Tom: "make everything snappy and not laggy"): an agent's
// task update made during an engine tick was held with the tick's own writes, so the task list on screen stood still
// until the tick ended or MAX_HOLD_MS (10 s) later.
const turn = () => new Promise(r => setImmediate(r));
const deferred = () => { let open!: () => void; const p = new Promise<void>(r => { open = r; }); return { p, open }; };

async function seeded(t: Parameters<typeof tempDir>[0]) {
  const store = testStore(Store, await tempDir(t, "follow-agent-lane-"), 20, 60_000);
  await store.mutate(s => { s.workspaces.push(workspace()); });
  return store;
}

test("an-agent-write-never-waits-on-a-tick: it reaches onChanged before the tick ends, and before its reply", async t => {
  const store = await seeded(t);
  const order: string[] = [];
  store.onChanged = async s => { await turn(); order.push(s.workspaces[0].goal ?? ""); };
  const tick = deferred(); const inTick = deferred();
  const running = store.batch(async () => { await store.mutateWorkspace("workspace", w => { w.goal = "tick"; }); inTick.open(); await tick.p; });
  await inTick.p;
  await agentWrite(() => store.mutateWorkspace("workspace", w => { w.goal = "agent"; })); order.push("reply");
  assert.deepEqual(order, ["agent", "reply"], "the agent's change went out while the tick still ran, then its reply");
  tick.open(); await running;
  await store.close(1000);
});

test("an-agent-write-never-waits-on-a-tick: a tick an agent's call starts still commits once", async t => {
  const store = await seeded(t);
  let calls = 0;
  store.onChanged = async () => { calls++; };
  await agentWrite(() => store.batch(async () => {
    for (const g of ["a", "b", "c"]) await store.mutateWorkspace("workspace", w => { w.goal = g; });
    assert.equal(calls, 0, "a tick's writes stay held until it ends");
  }));
  assert.equal(calls, 1, "and commit once");
  await store.close(1000);
});

test("an-agent-write-never-waits-on-a-tick: inside a click, the click's early reply stays", { timeout: 10_000 }, async t => {
  const store = await seeded(t);
  const fanOut = deferred();
  store.onChanged = () => fanOut.p;
  // The fan-out is held for the whole check: a reply that waited on it would never come (the test's timeout).
  assert.equal(await developerWrite(() => agentWrite(() => store.mutate(s => { s.workspaces[0].goal = "click"; return "ok"; }))), "ok");
  fanOut.open();
  await store.close(1000);
});

test("an-agent-write-never-waits-on-a-tick: both ways an agent's call reaches a handler take the lane", () => {
  const source = readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  const agentCalls = source.split("\n").filter(line => /withGithub\(\{ priority: "agent" \}/.test(line));
  assert.ok(agentCalls.length >= 2, "the bridge's RPCs and the native tools");
  for (const line of agentCalls) assert.match(line, /agentWrite\(\(\) => withGithub/, line.trim());
  assert.match(source, /agentWrite\(\(\) => shellGuard\.check\(/, "and so does a shell command's check, which can make a card");
});

test("an-agent-write-never-waits-on-a-tick: only whole writes are seen mid-tick, and neither side loses the other's change", async t => {
  const store = await seeded(t);
  const seen: string[] = [];
  store.onChanged = async s => { const w = s.workspaces[0]; seen.push(`${w.goal}/${w.mainAgentTitle}/${w.runtimeReason}`); };
  const midWrite = deferred(); const inWrite = deferred(); const agentAsked = deferred();
  const running = store.batch(async () => {
    // One write of the tick that awaits halfway: the agent's call arrives while it is half done.
    const first = store.mutateWorkspace("workspace", async w => { w.goal = "tick 1"; inWrite.open(); await midWrite.p; w.mainAgentTitle = "tick 1"; });
    await agentAsked.p; await first;
    await store.mutateWorkspace("workspace", w => { w.goal = "tick 2"; });
  });
  await inWrite.p;
  const agent = agentWrite(() => store.mutateWorkspace("workspace", w => { w.runtimeReason = "agent"; }));
  agentAsked.open(); await turn();
  assert.deepEqual(seen, [], "nothing goes out while the tick's write is half done");
  midWrite.open(); await agent;
  assert.equal(seen[0], "tick 1/tick 1/agent", "the agent's commit shows the tick's finished write whole");
  await running;
  const w = (await store.read()).workspaces[0];
  assert.deepEqual([w.goal, w.mainAgentTitle, w.runtimeReason], ["tick 2", "tick 1", "agent"], "both sides' changes are kept");
  await store.close(1000);
});

test("an-agent-write-never-waits-on-a-tick: many agent writes in a tick still share the file's writes", async t => {
  // A save window far longer than the test, so the count never depends on the machine: close() writes the one pending save.
  const store = testStore(Store, await tempDir(t, "follow-agent-lane-writes-"), 60_000, 60_000);
  await store.mutate(s => { s.workspaces.push(workspace()); });
  let calls = 0;
  store.onChanged = async () => { calls++; };
  await store.batch(async () => {
    await store.mutateWorkspace("workspace", w => { w.goal = "tick"; });
    for (let i = 0; i < 30; i++) await agentWrite(() => store.mutateWorkspace("workspace", w => { w.goal = `agent ${i}`; }));
  });
  assert.equal(calls, 31, "each agent write tells the surfaces once, the tick once");
  assert.equal(store.writes, 0, "none of them wrote state.json on its own");
  await store.close(5000);
  assert.equal(store.writes, 1, "one save holds them all");
});
