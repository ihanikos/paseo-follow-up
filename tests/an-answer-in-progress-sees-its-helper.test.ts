import { testStore, rm, tempDir, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { queueEngine } from "./support/queue";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { SessionGuard } from "../server/session-guard";
import { Engine, type Gateway } from "../server/engine";
import { Store } from "../server/store";
import type { Snapshot } from "../shared/model";
import { IN_PROGRESS_MAX_MS } from "../shared/send-decision";
import { clock, pr, snapshot, workspace } from "./fixtures";

/**
 * an-answer-in-progress-sees-its-helper (issue #1668): an agent answered `in_progress` because a helper inside its own
 * session was on the review, and the same message came back while that helper still worked. Paseo counts such a helper
 * neither as background work nor as an agent; Follow-up has to ask for it, and asked only while a message was unanswered.
 */
const PR = "acme/app#12", OTHER = "acme/app#14";
const review = (...at: string[]): Snapshot => snapshot({ threads: at.map((updatedAt, i) => ({ id: `t${i + 1}`, updatedAt })) });
const T1 = "2026-01-01T09:00:00Z";

/** The real observer on a stand-in Paseo, under the real engine. */
async function fixture(t: any) {
  let now = clock; t.mock.method(Date, "now", () => now);
  const main = { id: "main-agent", status: "idle", activeTurn: null, workspaceId: "workspace", provider: "claude", cwd: "/fixture", createdAt: "2026-01-01T00:00:00Z", labels: {}, lastUserMessageAt: "2026-01-01T09:59:00Z", pendingPermissions: [] as unknown[], backgroundWork: { count: 0 } };
  const paseo = { helper: false, answers: true, asked: 0 };
  const client = {
    fetchAgents: async () => ({ entries: [{ agent: structuredClone(main) }], pageInfo: { hasMore: false, nextCursor: null } }),
    fetchWorkspaces: async () => ({ entries: [{ id: "workspace", name: "acme app", projectId: "project" }], pageInfo: { hasMore: false, nextCursor: null } }),
    listProjects: async () => ({ projects: [{ projectId: "project", projectKey: "remote:github.com/acme/app", projectKind: "git" }] }),
    fetchAgent: async () => ({ agent: structuredClone(main) as unknown as Agent }),
    listProviderSubagents: async () => { paseo.asked++; return paseo.answers ? { subagents: paseo.helper ? [{ status: "running" }] : [] } : { subagents: [], error: "not now" }; },
  } as unknown as Daemon;
  const real = new PaseoGateway((async work => work(client)) as typeof withDaemon, new SessionGuard(await tempDir(t, "follow-helper-guard-"), () => now), async () => false);
  const root = fileTempDir("follow-helper-"); t.after(() => rm(root, { recursive: true, force: true }));
  const github = new Map([[PR, review(T1)], [OTHER, snapshot()]]);
  const store = testStore(Store, root);
  await store.mutate(s => { s.workspaces.push(workspace({ enable_auto_sends: true, prs: [pr({ key: PR, repo: "acme/app", number: 12, snapshot: review(T1) }), pr({ key: OTHER, repo: "acme/app", number: 14, snapshot: snapshot() })] })); });
  const sends: string[] = [];
  const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "recovery", contextPath: "/fixture/recovery.json" }), observe: (w, fresh) => real.observe(w, fresh), tickStarted: () => real.tickStarted(),
    send: async (_w, b) => { sends.push(b.tasks.map(t => t.key).join(" ")); }, label: async () => {}, arrived: async () => null, recoveryRuntime: async () => ({ busy: false, reason: null }) };
  const engine = new Engine(store, { observe: async (prs: { key: string }[]) => new Map(prs.map(p => [p.key, { snapshot: { ...github.get(p.key)!, observedAt: new Date(now).toISOString() }, error: null }])) } as never, gateway, () => now);
  await queueEngine(engine, gateway, root);
  const get = async () => (await store.snapshot()).workspaces[0]!;
  const minutes = async (n: number) => { for (let i = 0; i < n; i++) { now += 61_000; real.directory.markDirty(); await engine.tick(); } };
  /** The review goes out, and the agent answers that its helper is on it. */
  const answer = async () => { const b = (await get()).batches.find(b => b.state === "sent")!; assert.ok(b, "a message went out"); await engine.acknowledge("main-agent", b.id, "in_progress", "A helper is on it."); };
  return { main, paseo, github, sends, get, minutes, answer };
}
const begin = async (t: any) => { const f = await fixture(t); await f.minutes(2); f.paseo.helper = true; await f.answer(); assert.equal(f.sends.length, 1); return f; };

test("while its helper works nothing comes back; when the helper ends without a fix, the items go again", async t => {
  const f = await begin(t);
  await f.minutes(60);
  assert.equal(f.sends.length, 1, "an hour of the helper at work sends nothing again");
  f.paseo.helper = false; await f.minutes(4);
  assert.equal(f.sends.length, 2, "GitHub still shows the threads: they go again now, not after two hours");
});

test("other background work that ends says nothing about the helper", async t => {
  const f = await begin(t);
  f.main.backgroundWork = { count: 1 }; await f.minutes(3);
  f.main.backgroundWork = { count: 0 }; await f.minutes(30);
  assert.equal(f.sends.length, 1);
});

test("another message sent and answered meanwhile says nothing about the helper", async t => {
  const f = await begin(t);
  f.github.set(OTHER, snapshot({ conflict: true })); await f.minutes(3);
  assert.deepEqual(f.sends.slice(1), [`conflict:${OTHER}`]);
  await f.answer(); await f.minutes(30);
  assert.equal(f.sends.length, 2, "neither message comes back");
});

test("a prompt, or a Paseo that doesn't answer, isn't the helper's end", async t => {
  const f = await begin(t); await f.minutes(2);
  f.main.pendingPermissions = [{ id: "p1" }]; await f.minutes(5);
  f.main.pendingPermissions = []; await f.minutes(5);
  f.paseo.answers = false; await f.minutes(5);
  assert.ok(!(await f.get()).batches.some(b => b.state === "pending"), "nor waits to go");
  f.paseo.answers = true; await f.minutes(10);
  assert.equal(f.sends.length, 1);
});

test("a new thread goes at once, with the helper still at work", async t => {
  const f = await begin(t); await f.minutes(5);
  const w = await f.get();
  assert.deepEqual([w.backgroundBusy, w.mainBusy ?? null], [true, null], "the helper keeps the workspace busy, not the main agent");
  f.github.set(PR, review(T1, "2026-01-01T10:05:00Z")); await f.minutes(2);
  assert.equal(f.sends.length, 2);
});

for (const seen of [true, false]) test(`helpers that can't be read hold only what was answered, ${seen ? "after" : "before"} one was seen`, async t => {
  const f = await begin(t);
  if (seen) await f.minutes(3);
  f.paseo.answers = false; await f.minutes(30);
  const w = await f.get();
  assert.equal(f.sends.length, 1, "can't tell isn't ended"); assert.equal(w.runtimeReason, null, "nor a reason to hold the workspace");
  assert.equal(!!w.batches[0]!.workSeen, seen, "nor work that was seen");
  f.github.set(OTHER, snapshot({ conflict: true })); await f.minutes(2);
  assert.deepEqual(f.sends.slice(1), [`conflict:${OTHER}`], "another item goes at once");
});

test("a new thread goes at once when the helpers can't be read", async t => {
  const f = await begin(t); await f.minutes(3); f.paseo.answers = false; await f.minutes(3);
  f.github.set(PR, review(T1, "2026-01-01T10:05:00Z")); await f.minutes(2);
  assert.equal(f.sends.length, 2);
});

test("a helper that never ends holds the items for IN_PROGRESS_MAX_MS at most", async t => {
  const f = await begin(t);
  await f.minutes(Math.ceil(IN_PROGRESS_MAX_MS / 61_000) + 3);
  assert.equal(f.sends.length, 2);
});

test("Paseo is asked about helpers only while an answer in progress holds something", async t => {
  const f = await fixture(t); await f.minutes(2);
  await f.answer(); f.paseo.helper = true; f.paseo.asked = 0; await f.minutes(10);
  assert.equal(f.paseo.asked, 10, "one request for its one idle agent on each pass");
  f.paseo.helper = false; f.github.set(PR, snapshot()); await f.minutes(2);
  const asked = f.paseo.asked;
  await f.minutes(20);
  assert.equal(f.paseo.asked, asked, "its work is over: no request on any later pass");
});
