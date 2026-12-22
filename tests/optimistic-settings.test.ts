import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { MutationObserver } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { settingMutation } from "../client/setting-mutation";
import { applyFollowChange, autoSendWrites, mergeFollowWrites, oneChangePerWorkspace } from "../shared/onboarding";
import { RPC_TOOLS } from "../server/agent-parity";
import { setFollowSettingsRpc } from "../shared/contracts";

/**
 * a-click-draws-in-its-frame (invariant 1143), settings (2026-12-21 click-timing audit, task ead72c6f): a Settings switch
 * flipped only after the round trip (330 ms at 300 ms RTT) and was disabled meanwhile; "Change N followed" sent N writes.
 */
type View = { on: boolean; n: number };
const key = ["t", "setting"];
type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
const deferred = <T>(): Deferred<T> => { let resolve!: (v: T) => void, reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

function harness() {
  const cache = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  cache.setQueryData<View>(key, { on: false, n: 0 });
  const said: string[] = []; const writes: { input: boolean; d: Deferred<View> }[] = [];
  let reads = 0;
  cache.setQueryDefaults(key, { queryFn: async () => { reads++; return { on: false, n: 99 }; } });
  // Each call builds its own options, as a remounted hook does: the ordering lives with the cache and key, not the hook.
  const options = () => settingMutation<View, boolean, View>(cache, t => said.push(t), {
    queryKey: key, write: input => { const d = deferred<View>(); writes.push({ input, d }); return d.promise; }, apply: (v, on) => ({ ...v, on }),
  });
  const mutate = (on: boolean) => new MutationObserver(cache, options()).mutate(on).catch(() => undefined);
  return { cache, said, writes, mutate, view: () => cache.getQueryData<View>(key)!, reads: () => reads };
}
const tick = () => new Promise(r => setImmediate(r));

test("a-click-draws-in-its-frame: a setting shows its new value before the write answers", async () => {
  const h = harness();
  const done = h.mutate(true); await tick();
  assert.equal(h.view().on, true, "flipped before the reply");
  h.writes[0]!.d.resolve({ on: true, n: 1 }); await done;
  assert.deepEqual(h.view(), { on: true, n: 1 }, "the reply becomes the copy");
});

test("a-click-draws-in-its-frame: a quick second flip is never undone by the first's reply", async () => {
  const h = harness();
  const a = h.mutate(true); await tick();
  const b = h.mutate(false); await tick();
  assert.equal(h.view().on, false);
  h.writes[0]!.d.resolve({ on: true, n: 1 }); await a;
  assert.equal(h.view().on, false, "the first reply lands while the second is out: the copy keeps the second");
  h.writes[1]!.d.resolve({ on: false, n: 2 }); await b;
  assert.deepEqual(h.view(), { on: false, n: 2 });
});

test("a-click-draws-in-its-frame: replies in reverse order never leave the older value, and the overlap reads the server again", async () => {
  const h = harness();
  const a = h.mutate(true); await tick();
  const b = h.mutate(false); await tick();
  h.writes[1]!.d.resolve({ on: false, n: 2 }); await b;
  assert.deepEqual(h.view(), { on: false, n: 2 }, "the newest write's reply is the copy");
  assert.notEqual(h.cache.getQueryState(key)?.isInvalidated, true, "no read while a write is still out");
  h.writes[0]!.d.resolve({ on: true, n: 1 }); await a; await tick();
  assert.equal(h.view().on, false, "the older reply, landing last, never overwrites the newer choice");
  assert.equal(h.cache.getQueryState(key)?.isInvalidated, true, "once nothing is out, the overlap reads the server's copy");
});

test("a-click-draws-in-its-frame: a refusal during another write waits for it before reading the server again", async () => {
  const h = harness();
  const a = h.mutate(true); await tick();
  const b = h.mutate(false); await tick();
  h.writes[0]!.d.reject(new Error("Not allowed")); await a; await tick();
  assert.deepEqual(h.said, ["Not allowed"]);
  assert.notEqual(h.cache.getQueryState(key)?.isInvalidated, true, "a read now could land before the other write commits");
  h.writes[1]!.d.resolve({ on: false, n: 2 }); await b; await tick();
  assert.equal(h.cache.getQueryState(key)?.isInvalidated, true, "it reads once the other write is in");
});

test("a-click-draws-in-its-frame: a refusal says why and reads the server's copy again", async () => {
  const h = harness();
  const a = h.mutate(true); await tick();
  h.writes[0]!.d.reject(new Error("Not allowed")); await a; await tick();
  assert.deepEqual(h.said, ["Not allowed"]);
  assert.equal(h.cache.getQueryState(key)?.isInvalidated, true, "the copy is marked stale, so the next read (or an observer's refetch) lands on the server's value");
});

test("a-click-draws-in-its-frame: Following's change applies to the copy, and Change N followed is one write", () => {
  const data: { enable_follow_every: boolean; enable_auto_sends_default: boolean; maxAutoSends?: number; workspaces: { id: string; title: string; enable_tracking: boolean; enable_auto_sends: boolean; optedOut: boolean }[] } = { enable_follow_every: true, enable_auto_sends_default: false, workspaces: [
    { id: "w1", title: "A", enable_tracking: true, enable_auto_sends: false, optedOut: false },
    { id: "w2", title: "B", enable_tracking: true, enable_auto_sends: false, optedOut: false },
    { id: "w3", title: "C", enable_tracking: false, enable_auto_sends: false, optedOut: true },
  ] };
  const one = mergeFollowWrites(autoSendWrites(true, data.workspaces));
  assert.deepEqual(one, { enable_auto_sends_default: true, workspaces: [{ workspaceId: "w1", enable_auto_sends: true }, { workspaceId: "w2", enable_auto_sends: true }] });
  assert.ok(setFollowSettingsRpc.input.safeParse(one).success, "the worker takes it as one call");
  const next = applyFollowChange(data, one);
  assert.equal(next.enable_auto_sends_default, true);
  assert.deepEqual(next.workspaces.map(w => w.enable_auto_sends), [true, true, false]);
  const stopped = applyFollowChange(data, { workspace: { workspaceId: "w1", follow: false } });
  assert.deepEqual(stopped.workspaces[0], { ...data.workspaces[0], enable_tracking: false, optedOut: true });
  assert.equal(applyFollowChange(data, { maxAutoSends: 4 }).maxAutoSends, 4);
});

test("a-click-draws-in-its-frame: the settings switches it covers are never disabled while a write is out", async () => {
  for (const [file, uses] of [["client/settings.tsx", 3], ["client/updates.tsx", 2], ["client/agents.tsx", 1], ["client/onboarding.tsx", 2],
    ["client/compass-settings.tsx", 1], ["client/morning-brief-settings.tsx", 3], ["client/shipping.tsx", 2]] as const) {
    const src = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    assert.equal([...src.matchAll(/useOptimisticSetting\(/g)].length >= uses, true, `${file} writes its settings through useOptimisticSetting`);
    for (const name of ["change", "save", "updateMode", "windows"]) assert.doesNotMatch(src, new RegExp(`(?:Settings(?:Switch|Select)|SwitchRow|ChoiceRow|<Switch)[^\\n]*disabled=\\{(?:!updatable \\|\\| )?${name}\\.isPending\\}`), `${file}: a setting control waits on ${name}.isPending`);
  }
});

test("a-click-draws-in-its-frame: set-follow-settings reads one final choice per workspace", () => {
  assert.deepEqual(oneChangePerWorkspace([{ workspaceId: "w1", follow: true }, { workspaceId: "w2", enable_auto_sends: true }, { workspaceId: "w1", follow: false, enable_auto_sends: true }]),
    [{ workspaceId: "w1", follow: false, enable_auto_sends: true }, { workspaceId: "w2", enable_auto_sends: true }], "w1's later follow: false wins, so no activation follows it again");
  const source = readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.match(source, /const changes = oneChangePerWorkspace\(/, "the handler writes and activates from that one list");
});

test("a-click-draws-in-its-frame: an agent's set_follow_settings takes the workspaces batch it advertises", () => {
  const tool = RPC_TOOLS.find(t => t.name === "set_follow_settings")!;
  const batch = { workspaces: [{ workspaceId: "w1", follow: true }, { workspaceId: "w2", enable_auto_sends: false }] };
  assert.equal(tool.input.safeParse(batch).success, true, "the action's own validator accepts it");
  assert.equal(tool.input.safeParse({ workspaces: [{ workspaceId: "w1", extra: 1 }] }).success, false, "and stays strict");
});

test("a-click-draws-in-its-frame: a read that lands while a change is out never puts the old value back", async () => {
  const cache = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  const reads: Deferred<View>[] = [];
  const { QueryObserver } = await import("@tanstack/react-query");
  const observer = new QueryObserver<View>(cache, { queryKey: key, queryFn: () => { const d = deferred<View>(); reads.push(d); return d.promise; } });
  const off = observer.subscribe(() => {});
  reads[0]!.resolve({ on: false, n: 0 }); await tick(); await tick();
  const writes: Deferred<View>[] = [];
  const options = settingMutation<View, boolean, View>(cache, () => {}, { queryKey: key, write: () => { const d = deferred<View>(); writes.push(d); return d.promise; }, apply: (v, on) => ({ ...v, on }) });
  const done = new MutationObserver(cache, options).mutate(true).catch(() => undefined); await tick();
  // A poll starts after the click and answers with what the server held before the write.
  const poll = observer.refetch(); await tick();
  reads.at(-1)!.resolve({ on: false, n: 7 }); await poll; await tick();
  assert.equal(cache.getQueryData<View>(key)!.on, true, "the pending choice stays on top of the read");
  assert.equal(cache.getQueryData<View>(key)!.n, 7, "and the read's other news is kept");
  writes[0]!.resolve({ on: true, n: 8 }); await done; await tick();
  assert.deepEqual(cache.getQueryData<View>(key), { on: true, n: 8 }, "the reply is the copy");
  off();
});

test("a-click-draws-in-its-frame: an Auto-send change drops the migration's parking in the copy, as the server does", () => {
  const data = { workspaces: [{ id: "w1", enable_auto_sends: false, parked: true, enable_tracking: true, optedOut: false }] } as never;
  const next = applyFollowChange(data, { workspace: { workspaceId: "w1", enable_auto_sends: true } }) as unknown as { workspaces: { parked?: boolean; enable_auto_sends: boolean }[] };
  assert.equal(next.workspaces[0]!.enable_auto_sends, true);
  assert.equal(next.workspaces[0]!.parked, false, "the resting hint goes with the click");
});
