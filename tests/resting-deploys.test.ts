import test from "node:test";
import assert from "node:assert/strict";
import { Engine, type Gateway } from "../server/engine";
import { Store } from "../server/store";
import { Github } from "../server/github";
import { Deployments } from "../server/deployments";
import { RestingDeploys, RESTING_DEPLOY_MS, RESTING_DEPLOY_OTHERS } from "../server/resting-deploys";
import { taskSchedule } from "../shared/task-trigger";
import { sendDecision } from "../shared/send-decision";
import type { Deployment, Pr, Workspace } from "../shared/model";
import { rm, fileTempDir, testStore } from "./support/store-temp-dir";
import { queueEngine } from "./support/queue";
import { checkedApi } from "./support/checked-graphql";
import { pr, snapshot, workspace } from "./fixtures";

/** Invariant 438.3 (`a-resting-workspace-still-learns-its-deploy`). */
const START = Date.parse("2026-02-10T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const MERGE = "a".repeat(40);
const deployment = (patch: Partial<Deployment> = {}): Deployment => ({ state: "unknown", environment: "production", commits: [], evidence: "Could not verify serving production revisions.", observedAt: iso(START - 4 * 86_400_000), ...patch });
const merged = (n = 1, patch: Record<string, unknown> = {}): Pr => pr({ key: `example/app#${n}`, number: n, snapshot: snapshot({ state: "MERGED", mergedAt: "2026-02-06T10:00:00Z", closedAt: "2026-02-06T10:00:00Z", mergeCommit: MERGE, deployment: deployment(), ...patch }) });
const task = (patch: Record<string, unknown> = {}) => ({ id: "task-1", revision: 1, title: "Look at the queue after the release", status: "waiting", afterPrs: ["example/app#1"], dependencyStage: "deployed", enable_follow_up: true, trigger: { event: "deploy", delayDays: 0 }, evidence: "", updatedAt: iso(START - 5 * 86_400_000), ...patch }) as Workspace["obligations"][number];
const resting = (patch: Partial<Workspace> = {}) => workspace({ dormant: true, enable_auto_sends: true, prs: [merged()], obligations: [task()], ...patch } as Partial<Workspace>);

async function fixture(t: any, ...workspaces: Workspace[]) {
  const root = fileTempDir("follow-resting-deploys-");
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = testStore(Store, root); await store.mutate(s => { s.workspaces.push(...workspaces); });
  let now = START, answer: Partial<Deployment> = { state: "deployed" }, checked = true;
  const deploys: string[][] = [], github: string[] = [], agents: string[] = [], sends: string[] = [];
  const deployments = {
    configured: () => checked,
    observe: async (prs: Pr[]) => { if (prs.length) deploys.push(prs.map(p => p.key)); return new Map(checked ? prs.map(p => [p.key, deployment({ ...answer, observedAt: iso(now) })]) : []); },
  };
  const api = checkedApi({ graphql: async () => { github.push("graphql"); return {}; }, rest: async () => { github.push("rest"); return {}; } });
  const reader = new Github(undefined, undefined, deployments as unknown as Deployments, api as never, () => now);
  const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "r", contextPath: "/r.json" }), observe: async w => { agents.push(w.id); return { busy: false, reason: null, archived: false }; }, send: async (_w, _b, text) => { sends.push(text); }, label: async () => {} };
  const engine = new Engine(store, reader, gateway, () => now);
  await queueEngine(engine, gateway, root);
  return { engine, store, deploys, github, agents, sends, now: () => now, advance: (ms: number) => { now += ms; }, answer: (a: Partial<Deployment>) => { answer = a; }, checked: (v: boolean) => { checked = v; },
    get: async (i = 0) => (await store.snapshot()).workspaces[i]! };
}

test("a deploy read once as unknown is read again after its workspace went to rest, and the task comes due", async t => {
  const f = await fixture(t, resting());
  await f.engine.tick();
  const w = await f.get();
  assert.equal(w.prs[0]!.snapshot!.deployment!.state, "deployed");
  assert.equal(w.prs[0]!.deploymentAnchor?.mergeCommit, MERGE, "seen deployed for good");
  assert.equal(taskSchedule(w.obligations[0]!, w as never, f.now()).ready, true);
  assert.deepEqual(w.batches.map(b => [b.state, b.tasks.map(x => x.kind)]), [["pending", ["obligation"]]], "it waits for the developer's Send");
  assert.equal(sendDecision(w, f.now()).canSendNow, true);
  f.advance(RESTING_DEPLOY_MS + 1); await f.engine.tick(); f.advance(61_000); await f.engine.tick();
  assert.deepEqual([f.agents, f.sends, f.github], [[], [], []], "no agent is observed or woken, and GitHub isn't read");
  assert.equal(f.deploys.length, 1, "a PR seen deployed isn't read again");
});

test("the check that was broken, or missing, when the PR merged is asked again once it works", async t => {
  const f = await fixture(t, resting());
  f.answer({ state: "unknown", failing: "no Cloud Run service for site" }); await f.engine.tick();
  assert.equal((await f.get()).prs[0]!.snapshot!.deployment!.failing, "no Cloud Run service for site", "the reason shows on the task");
  f.checked(false); f.advance(RESTING_DEPLOY_MS + 1); await f.engine.tick();
  assert.equal(f.deploys.length, 1, "no deploy check: nothing to read");
  f.checked(true); f.answer({ state: "pending" }); f.advance(RESTING_DEPLOY_MS + 1); await f.engine.tick();
  assert.equal((await f.get()).batches.length, 0, "not deployed yet: nothing is due");
  f.answer({ state: "deployed" }); f.advance(RESTING_DEPLOY_MS + 1); await f.engine.tick();
  assert.equal((await f.get()).batches.length, 1);
});

test("an unchanged answer writes nothing, and a tick inside the pause reads nothing", async t => {
  const f = await fixture(t, resting());
  f.answer({ state: "pending" }); await f.engine.tick();
  const before = await f.get();
  await f.engine.tick(); assert.equal(f.deploys.length, 1);
  f.advance(RESTING_DEPLOY_MS + 1); await f.engine.tick();
  assert.equal(f.deploys.length, 2);
  assert.equal(await f.get(), before, "the same workspace object: not written");
});

test("a deploy no task waits for is recorded and queues nothing", async t => {
  const f = await fixture(t, resting({ obligations: [] }));
  await f.engine.tick();
  const w = await f.get();
  assert.ok(w.prs[0]!.deploymentAnchor); assert.deepEqual(w.batches, []);
});

test("archived and unfollowed workspaces stay unread", async t => {
  const f = await fixture(t, resting({ id: "gone", archived: true }), resting({ id: "off", enable_tracking: false }));
  await f.engine.tick();
  assert.deepEqual(f.deploys, []);
});

test("PRs a task waits for are read every time; the rest take turns", () => {
  const prs = Array.from({ length: RESTING_DEPLOY_OTHERS * 2 + 1 }, (_, i) => merged(i + 1));
  const plan = new RestingDeploys(); const w = resting({ prs });
  const a = plan.due([w], () => true, START).map(p => p.number);
  assert.equal(plan.due([w], () => true, START + 1_000).length, 0, "paused");
  const b = plan.due([w], () => true, START + RESTING_DEPLOY_MS).map(p => p.number);
  assert.equal(a.length, RESTING_DEPLOY_OTHERS + 1); assert.ok(a.includes(1) && b.includes(1));
  assert.equal(new Set([...a, ...b]).size, prs.length, "two rounds reach every PR");
});
