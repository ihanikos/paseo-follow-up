import test from "node:test";
import assert from "node:assert/strict";
import { DispatchService, DispatchStore, type DispatchDeps } from "../server/dispatch";
import { RECORDS_MAX } from "../shared/dispatch";
import { tempDir, testStore } from "./support/store-temp-dir";
import { noneThere } from "./support/keyed-paseo";

// a-press-runs-its-plan, the start itself: an id starts once whatever asks for it, and it sends the words it was given.
// Invented data only.

const NOW = Date.parse("2026-11-23T09:00:00.000Z");
async function setup(t: { after(fn: () => unknown): void }, more: Partial<DispatchDeps> = {}) {
  const dir = await tempDir(t, "one-start-");
  const made: string[] = [];
  let up = true;
  const deps = {
    store: testStore(DispatchStore, dir), linear: { list: async () => ({ status: "ok", issues: [], at: NOW, more: false }), get: async () => null, search: async () => ({ status: "ok", issues: [], at: NOW, more: false }) },
    projects: async () => [{ id: "p", name: "acme-app", repo: "acme/app", worktree: true, path: "/work/app" }], learned: async () => ({}), existing: async () => null, defaultBase: async () => "main",
    agent: async () => ({ config: { provider: "claude" }, label: "Claude" }), multiplicity: async () => true, now: () => NOW,
    ...more,
    paseo: async () => up ? { agents: noneThere.agents, workspaces: { ref: noneThere.workspaces.ref, create: async () => ({ id: `w${made.length + 1}`, agents: { create: async (a: { prompt: string }) => { made.push(a.prompt); return { id: "a" }; } } }), archive: async () => undefined } } : null,
  } as unknown as DispatchDeps;
  const service = new DispatchService(deps);
  t.after(() => service.stop());
  return { service, made, down: () => { up = false; } };
}
const plan = { id: "plan-1", source: "ACME-12", projectId: "p", instructions: "Exactly these words." };

test("the same id asked for twice at once, and again later, starts once and sends the words it holds", async t => {
  const f = await setup(t);
  const both = await Promise.all([f.service.dispatch(plan), f.service.dispatch(plan)]);
  await f.service.settle();
  assert.deepEqual(both.map(b => b.dispatchId), ["plan-1", "plan-1"]);
  assert.equal((await f.service.dispatch(plan)).record.state, "created");
  await f.service.settle();
  assert.deepEqual(f.made, ["Exactly these words."]);
});

test("a start still on its way keeps its record however many come after it", async t => {
  const f = await setup(t);
  f.down();
  await f.service.dispatch(plan);
  for (let i = 0; i < RECORDS_MAX + 2; i++) { const { dispatchId } = await f.service.dispatch({ source: `Work ${i}`, projectId: "p" }); await f.service.settle(); await f.service.cancel(dispatchId); }
  assert.equal((await f.service.record("plan-1"))?.state, "queued");
  assert.equal(await f.service.reachable(), false);
});

test("once it is recorded, old pictures that can't be removed don't make a start look refused", async t => {
  const image = { id: "picture-one", mimeType: "image/png", bytes: 4, name: "a.png" };
  const f = await setup(t, { images: { save: async () => [image], read: async () => [], remove: async (images: readonly unknown[]) => { if (images.length) throw new Error("disk full"); } } as never });
  for (let i = 0; i < RECORDS_MAX; i++) { const { dispatchId } = await f.service.dispatch({ source: `Work ${i}`, projectId: "p" }); await f.service.settle(); if (!i) await (f.service as unknown as { d: DispatchDeps }).d.store.mutate(file => { file.records[dispatchId]!.images = [image] as never; file.records[dispatchId]!.at = new Date(NOW - 60_000).toISOString(); }); }
  const { dispatchId } = await f.service.dispatch(plan); await f.service.settle();
  assert.equal((await f.service.record(dispatchId))?.state, "created");
});
