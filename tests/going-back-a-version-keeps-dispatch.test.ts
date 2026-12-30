import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { DispatchService, DispatchStore } from "../server/dispatch";
import { dispatchAdapter } from "../server/settings-sync";
import { AS_IS, BUILTIN_ACTIONS, dispatchActionSchema, dispatchFileSchema, dispatchRecordSchema, effectiveActions, type DispatchAction, type DispatchFile } from "../shared/dispatch";
import { fieldKey } from "../shared/settings-sync";
import { noneThere } from "./support/keyed-paseo";
import { tempDir, testStore } from "./support/store-temp-dir";

// an-action-is-data: a Follow-up from before Send as is reads the file and the synced list this one
// writes. One it can't read is an empty file there, and its next write overwrites it. Invented data only.

/** The file as 2.12.0-beta.11 knows it: six built-in actions, no `asIs`. */
const OLD_IDS = ["pr", "plan", "investigate", "open", "checkout", "task"] as const;
const oldActions = z.array(z.strictObject({ ...dispatchActionSchema.shape, builtin: z.enum(OLD_IDS).optional() })).max(40).nullable();
const { asIs: _asIs, ...shape } = dispatchFileSchema.shape;
const oldFile = z.object({ ...shape, actions: oldActions, records: z.record(z.string().max(80), dispatchRecordSchema) });

const RULES = { ACME: "web" }, BASES = { web: "develop" }, NOW = Date.parse("2026-12-20T10:00:00.000Z");
async function setup(t: TestContext) {
  const directory = await tempDir(t, "going-back-"), store = testStore(DispatchStore, directory), none = async () => ({ status: "ok" as const, issues: [], at: NOW, more: false });
  const service = new DispatchService({
    store, linear: { list: none, get: async () => null, search: none },
    projects: async () => [{ id: "web", name: "web", repo: "example/app", worktree: true, path: "/work/web" }],
    learned: async () => ({}), existing: async () => null, defaultBase: async () => "main", multiplicity: async () => true,
    agent: async () => ({ config: { provider: "claude" }, label: "Claude" }), now: () => NOW,
    paseo: async () => ({ workspaces: { create: async () => ({ id: "ws-1", agents: { create: async () => ({ id: "ag-1" }) } }), archive: async () => undefined, ref: noneThere.workspaces.ref }, agents: noneThere.agents }),
  });
  t.after(() => service.stop());
  await store.mutate(f => { f.rules = { ...RULES }; f.bases = { ...BASES }; f.noTeam = "ask"; });
  await service.dispatch({ source: "Export invoices as CSV", actionId: AS_IS, projectId: "web" }); await service.settle();
  const adapter = dispatchAdapter(store as never, () => null), key = (f: string) => fieldKey("dispatch", f);
  /** What the older one makes of the file and of the synced list, now. */
  const back = async () => {
    const file = oldFile.parse(JSON.parse(await readFile(join(directory, "dispatch.json"), "utf8")));
    assert.deepEqual([file.rules, file.bases, file.noTeam], [RULES, BASES, "ask"]);
    assert.deepEqual(Object.values(file.records).map(r => [r.actionId, r.state]), [[AS_IS, "created"]], "the start is still there");
    const synced = await adapter.read(); oldActions.parse(synced[key("actions")] ?? null); assert.deepEqual(synced[key("actions")] ?? null, file.actions);
    return { file, asIs: synced[key("asIs")] as DispatchFile["asIs"] };
  };
  const ids = async () => (await service.actions()).actions.map(a => a.id);
  return { service, store, adapter, key, back, ids };
}
const SIX = [...OLD_IDS];

test("Send as is moved, hidden, changed and reset: an older Follow-up reads the file and the synced list each time", async t => {
  const f = await setup(t);
  assert.deepEqual([(await f.back()).file.actions, (await f.back()).asIs], [null, undefined], "nothing changed, nothing kept");
  await f.service.setActions({ op: "move", id: AS_IS, to: 0 });
  assert.deepEqual(await f.ids(), [AS_IS, ...SIX]); assert.deepEqual([(await f.back()).file.actions, (await f.back()).asIs?.at], [null, 0], "the others are still as shipped");
  await f.service.setActions({ op: "hide", id: AS_IS, hidden: true });
  assert.deepEqual([(await f.back()).asIs?.at, (await f.back()).asIs?.action.hidden], [0, true]); assert.equal((await f.service.actions()).edited, true);
  await f.service.setActions({ op: "reset", id: AS_IS });
  assert.equal((await f.back()).asIs, undefined); assert.deepEqual(await f.ids(), [...SIX, AS_IS]); assert.equal((await f.service.actions()).edited, false);
  // Another action hidden, moved past it, and one of their own.
  await f.service.setActions({ op: "hide", id: "plan", hidden: true });
  assert.deepEqual([(await f.back()).file.actions?.map(a => a.id), (await f.back()).asIs], [SIX, undefined]);
  await f.service.setActions({ op: "move", id: "investigate", to: 6 });
  assert.deepEqual(await f.ids(), ["pr", "plan", "open", "checkout", "task", AS_IS, "investigate"]); await f.back();
  const { builtin: _b, ...pr } = BUILTIN_ACTIONS[0]!;
  await f.service.setActions({ op: "upsert", action: { ...pr, id: "mine", name: "Mine" } }); assert.equal((await f.ids()).at(-1), "mine"); await f.back();
  await f.service.setActions({ op: "reset-all" });
  assert.deepEqual([(await f.back()).file.actions, (await f.back()).asIs], [null, undefined]); assert.deepEqual(await f.ids(), [...SIX, AS_IS]);
});

test("a list from an older host leaves Send as is where it stands, and hidden when it was", async t => {
  const f = await setup(t), theirs = [BUILTIN_ACTIONS[1]!, BUILTIN_ACTIONS[0]!, ...BUILTIN_ACTIONS.slice(2, 6)] as DispatchAction[];
  await f.service.setActions({ op: "move", id: AS_IS, to: 1 }); await f.service.setActions({ op: "hide", id: AS_IS, hidden: true });
  const kept = (await f.back()).asIs;
  for (const list of [theirs, theirs.slice(0, 3), null]) {
    await f.adapter.write({ [f.key("actions")]: list });
    const now = (await f.service.actions()).actions; assert.equal(now.findIndex(a => a.id === AS_IS), 1); assert.equal(now[1]!.hidden, true);
    assert.deepEqual((await f.back()).asIs, kept);
  }
  // Its own field is the only one that changes it, and clearing that puts it back as shipped.
  await f.adapter.write({ [f.key("asIs")]: null }); assert.deepEqual(await f.ids(), [...SIX, AS_IS]); await f.back();
  await f.adapter.write({ [f.key("asIs")]: kept }); assert.deepEqual((await f.back()).asIs, kept);
});

test("a state of Send as is this version can't read costs that state, never the file", () => {
  const file = { version: 1, actions: null, rules: RULES, bases: BASES, noTeam: "ask", lastProjectId: null, records: {} };
  const read = dispatchFileSchema.parse({ ...file, asIs: { at: 0, action: { id: AS_IS, builtin: "from-a-later-version" } } });
  assert.deepEqual([read.asIs, read.rules], [undefined, RULES]); assert.equal(effectiveActions(read.actions, read.asIs).at(-1)!.id, AS_IS);
});
