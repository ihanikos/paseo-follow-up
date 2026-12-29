import test from "node:test";
import assert from "node:assert/strict";
import { copyOnAccess, deepFreeze, peek } from "../server/cow";
import { compactHeap } from "../server/memory";

// Invariant reading-a-draft-leaves-nothing-behind. 2026-12-29: every view of a saved part was an entry in one WeakMap
// for the whole worker. V8 drops a WeakMap's dead entries but keeps its table at the largest size it ever had, so a
// worker on a large install held a 16 or 32 MB table for a few thousand entries, for as long as it ran.

const COLLECTIONS = { items: { kind: "record" } } as const;
const GROUPS = 3e2, PARTS = 1e3;
const saved = () => deepFreeze({ items: Object.fromEntries(Array.from({ length: GROUPS }, (_, g) => [`group-${g}`, { parts: Array.from({ length: PARTS }, (_, p) => ({ p })) }])) });

/** Reads every part through one draft, so every view is alive at once, then lets the draft go. */
function readAll(state: ReturnType<typeof saved>): number {
  const { draft, finish } = copyOnAccess(state, COLLECTIONS);
  let sum = 0;
  for (const id of Object.keys(draft.items)) { const parts = draft.items[id]!.parts; for (let i = 0; i < PARTS; i++) sum += parts[i]!.p; }
  assert.equal(finish().changed, false);
  return sum;
}
const heapMb = () => { assert.ok(compactHeap()); return process.memoryUsage().heapUsed / 2 ** 20; };

test("reading a large draft leaves no table behind once the draft is gone", () => {
  const state = saved();
  readAll(deepFreeze({ items: { "group-0": { parts: Array.from({ length: PARTS }, (_, p) => ({ p })) } } })); // compiled before the first reading
  const before = heapMb();
  assert.equal(readAll(state), GROUPS * PARTS * (PARTS - 1) / 2);
  const left = heapMb() - before;
  assert.ok(left < 2, `${left.toFixed(1)} MB left after ${GROUPS * PARTS} views were dropped`);
  assert.equal(Object.keys(state.items).length, GROUPS);
});

test("what a view stands for never shows on the view, and nothing that only inherits from one counts as a view", () => {
  const state = deepFreeze({ items: { a: { part: { n: 1 } } as { part: { n: number }; extra?: unknown } } });
  const { draft, finish } = copyOnAccess(state, COLLECTIONS);
  const part = draft.items.a!.part;
  assert.equal(peek(part), state.items.a!.part);
  assert.deepEqual(Reflect.ownKeys(part), ["n"]);
  assert.equal(JSON.stringify(part), '{"n":1}');
  const child = Object.create(part) as { n: number };
  assert.equal(peek(child), child, "an object that inherits from a view is its own value");
  // A view stored back is saved as plain data.
  draft.items.a!.extra = { part };
  const { next } = finish();
  assert.deepEqual(structuredClone(next.items.a), { part: { n: 1 }, extra: { part: { n: 1 } } });
});
