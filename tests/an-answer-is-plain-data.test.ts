import test from "node:test";
import assert from "node:assert/strict";
import { types } from "node:util";
import { leaving, leavingFrom } from "../server/held-plans";
import { excludeStack } from "../server/exclusions";
import { Store } from "../server/store";
import { testStore, tempDir } from "./support/store-temp-dir";
import { pr, workspace } from "./fixtures";

/**
 * an-answer-is-plain-data: Paseo (0.21 on) sends what a call answers, or a feed pushes, to its own process as it is, by
 * structured clone. A part of the store's draft carried out of a `mutate` callback is a Proxy, which can't be cloned: the
 * send threw outside every handler, the worker died, and Paseo doesn't start a plugin again (exclude_stack, 2027-01-01).
 */
async function draftPart(t: any) {
  const store = testStore(Store, await tempDir(t, "follow-plain-"));
  await store.mutate(s => { s.workspaces.push(workspace({ prs: [pr({ key: "acme/app#1", repo: "acme/app", number: 1, stack: "one" }), pr({ key: "acme/app#2", repo: "acme/app", number: 2, stack: "two" })] })); });
  let excluded!: ReturnType<typeof excludeStack>;
  const result = await store.mutate(s => { const w = s.workspaces[0]!; excluded = excludeStack(w, "one", "Wrong slug", [], "2026-01-01T10:00:00Z"); return w; });
  return { store, result, excluded };
}

test("an answer that carries a part of the store's draft leaves as plain data, with the same words", async t => {
  const { result, excluded } = await draftPart(t);
  assert.throws(() => structuredClone(excluded), /could not be cloned/, "the record alone can't be sent");
  const sent = structuredClone(leaving({ ...result, excluded }));
  assert.deepEqual([sent.excluded.name, sent.excluded.reason, sent.excluded.prs.map(p => p.key)], ["one", "Wrong slug", ["acme/app#1"]]);
  assert.deepEqual(sent.prs.map(p => p.key), ["acme/app#2"]);
});

test("a draft part at any depth, in a list, or as the whole answer", async t => {
  const { excluded } = await draftPart(t), part = excluded.prs[0]!;
  assert.ok(types.isProxy(part));
  for (const answer of [part, [part], { rows: [{ pr: part }] }, { a: { b: { c: [[part]] } } }]) assert.deepEqual(structuredClone(leaving(answer)), JSON.parse(JSON.stringify(answer)));
});

test("an ordinary answer is handed on as the same object, never copied", async t => {
  const { store } = await draftPart(t), answer = { workspaces: (await store.snapshot()).workspaces, at: null, n: 1 };
  assert.ok(leaving(answer) === answer);
});

test("a question in the answer loses its acts and its draft parts alike", async t => {
  const { excluded } = await draftPart(t);
  const sent = structuredClone(leaving({ q: { id: "Q1", options: [{ letter: "A" }], acts: [], links: [excluded.prs[0]] } })) as any;
  assert.equal(sent.q.acts, undefined); assert.equal(sent.q.links[0].key, "acme/app#1");
});

/** What the worker logged while `run` ran. */
async function logged<T>(t: any, run: () => Promise<T> | T): Promise<{ out: T; lines: string[] }> {
  const lines: string[] = [], mock = t.mock.method(console, "warn", (...a: unknown[]) => { lines.push(a.join(" ")); });
  try { return { out: await run(), lines }; } finally { mock.mock.restore(); }
}

test("the log names the call once, with nothing of what it held; an ordinary answer logs nothing", async t => {
  const { excluded } = await draftPart(t);
  const bad = await logged(t, () => leavingFrom("follow.example", { a: excluded, b: [excluded.prs[0]] }));
  assert.equal(bad.lines.length, 1); assert.match(bad.lines[0]!, /follow\.example/); assert.doesNotMatch(bad.lines[0]!, /acme|Wrong slug/);
  assert.deepEqual((await logged(t, () => leavingFrom("follow.example", { a: 1 }))).lines, []);
});
