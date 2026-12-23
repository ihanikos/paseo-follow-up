import test from "node:test";
import assert from "node:assert/strict";
import { HomeFeed } from "../server/feeds";
import { homeFeed, homeValueSchema } from "../shared/contracts";
import { applyHomePart, homePart, homeSent, type HomePart } from "../shared/home-parts";
import { bundleStores, fakeHost, settle } from "./client-stores";

/**
 * home-feed-sends-what-moved. 2026-12-23, a big install (hundreds of workspaces and of More context asks): every small change
 * to Home's data resent the whole value, about 370 KB, and the app parsed and drew all of it again, several times a
 * minute while the developer scrolled. Now a change sends the fields and the rows that moved.
 */
/** One ask read, or one field changed, with ASKS asks held: what the app receives. */
export const HOME_CHANGE_BUDGET_BYTES = 3_000;
const ASKS = 300;
const ask = (k: number, over: Record<string, unknown> = {}) => ({ id: `ctx-${k}`, workspaceId: `ws-${k % 40}`, agentId: "agent-1", cardKey: null, card: "", target: "agent", ask: `Why does part ${k} keep both columns?`, askedOf: "agent-1", state: "answered",
  answer: "Both columns stay until the backfill is verified. ".repeat(20), error: null, askedAt: "2026-12-20T10:00:00.000Z", settledAt: "2026-12-20T10:05:00.000Z", deliveredAt: null, by: "developer", via: "field", parentId: null, readAt: null, done: null, task: null, origin: null, ...over });
const value = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ priorities: [], rank: { running: false, lastRunAt: null, error: null }, overseer: { state: "off" }, usage: null, usageLive: true, context: Array.from({ length: ASKS }, (_, k) => ask(k)), notes: [], prStats: false, dispatches: [], alerts: [], ...over });
const bytes = (v: unknown) => JSON.stringify(v).length;
const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const tick = () => new Promise(r => setImmediate(r));

test("home-feed-sends-what-moved: one ask read in a big install sends that ask, not all of them", async () => {
  let now = value();
  const feed = new HomeFeed({ read: async () => now });
  const got: unknown[] = [], old: unknown[] = [];
  feed.serve(async e => { got.push(wire(e)); }, { patch: true });
  feed.serve(async e => { old.push(wire(e)); });
  await tick();
  assert.ok(bytes(got[0]) > 250_000, "the scene is a big install's");
  now = value({ context: (now.context as { id: string }[]).map(r => r.id === "ctx-7" ? ask(7, { readAt: "2026-12-23T08:00:00.000Z" }) : r) });
  await feed.changed();
  assert.ok(bytes(got[1]) < HOME_CHANGE_BUDGET_BYTES, `one ask sent ${bytes(got[1])} bytes (budget ${HOME_CHANGE_BUDGET_BYTES})`);
  now = { ...now, prStats: true };
  await feed.changed();
  assert.ok(bytes(got[2]) < HOME_CHANGE_BUDGET_BYTES, `one field sent ${bytes(got[2])} bytes`);
  await feed.changed();
  assert.equal(got.length, 3, "an unchanged value sends nothing");
  let held = got[0] as Record<string, unknown>;
  for (const p of got.slice(1)) held = applyHomePart(held, p as HomePart);
  assert.deepEqual({ ...held, seq: undefined }, { ...wire(now), seq: undefined }, "the parts make the worker's own value");
  assert.deepEqual(old.at(-1), wire(now), "an older client still gets whole values");
  assert.equal((old.at(-1) as { seq?: number }).seq, undefined);
});

test("home-feed-sends-what-moved: any run of changes ends at the worker's value, and what didn't move keeps its identity", () => {
  let seed = 7; const rand = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  let was = value(), held = wire(was);
  for (let step = 0; step < 300; step++) {
    const now: Record<string, unknown> = { ...was }; const rows = [...was.context as ReturnType<typeof ask>[]];
    switch (rand(7)) {
      case 0: rows.splice(rand(rows.length), 1); break;
      case 1: rows.push(ask(1000 + step)); break;
      case 2: { const i = rand(rows.length); rows[i] = { ...rows[i]!, answer: `changed ${step}` }; break; }
      case 3: rows.reverse(); break;
      case 4: now.day = rand(2) ? undefined : { title: `Day ${step}` }; break;
      case 5: now.notes = rand(2) ? undefined : [{ id: `note-${step}` }]; break;
      default: now.prStats = !now.prStats;
    }
    now.context = rows;
    const part = homePart(homeSent(was), homeSent(now), now, step);
    const next = part ? applyHomePart(held, wire(part)) : held;
    assert.deepEqual(next, wire(now), `step ${step}`);
    if (part && !part.fields.context && !part.rows.context) assert.equal(next.context, held.context, "an unmoved list is the same list");
    was = now; held = next;
  }
});

test("home-feed-sends-what-moved: both kinds of event parse as sent, and a part names no field it doesn't carry", () => {
  const part = homeFeed.event.parse({ part: true, seq: 1, fields: { prStats: true }, gone: ["day"], rows: { context: { set: [ask(1)], gone: ["ctx-2"] } } });
  assert.ok("part" in part);
  assert.deepEqual(Object.keys(part.fields), ["prStats"]);
  assert.equal(part.rows.context?.set[0]?.id, "ctx-1");
  // A worker from before parts ignores the ask and sends whole values.
  assert.equal(homeFeed.event.safeParse({ priorities: [] }).success, false, "a value with missing fields is neither kind");
  assert.ok("context" in homeValueSchema.shape);
});

test("home-feed-sends-what-moved: a client that missed a part asks for a whole value once and draws nothing from the gap", async () => {
  const { createHomeExtras } = await bundleStores() as unknown as { createHomeExtras: (client: unknown) => { context(): { id: string; readAt: string | null }[]; stop(): void } };
  const host = fakeHost(true);
  const extras = createHomeExtras(host.client);
  try {
    await settle();
    const subs = () => host.subscriptions.filter(n => n === "follow.home-feed").length;
    assert.deepEqual(JSON.parse(host.subscribed.find(s => s.name === "follow.home-feed")!.sent), { patch: true });
    host.push("follow.home-feed", { ...value({ context: [ask(1), ask(2)] }), seq: 0 });
    const part = (seq: number, id: number) => ({ part: true, seq, fields: {}, gone: [], rows: { context: { set: [ask(id, { readAt: "2026-12-23T08:00:00.000Z" })], gone: [] } } });
    host.push("follow.home-feed", part(1, 1));
    assert.deepEqual(extras.context().map(r => !!r.readAt), [true, false]);
    const before = subs();
    host.push("follow.home-feed", part(3, 2));
    assert.equal(subs(), before + 1, "a gap subscribes again");
    assert.deepEqual(extras.context().map(r => !!r.readAt), [true, false], "nothing is drawn from a part past a gap");
    host.push("follow.home-feed", part(4, 2));
    assert.equal(subs(), before + 1, "and only once");
    host.push("follow.home-feed", { ...value({ context: [ask(1), ask(2, { readAt: "2026-12-23T08:00:00.000Z" })] }), seq: 0 });
    assert.deepEqual(extras.context().map(r => !!r.readAt), [false, true], "the whole value is the worker's");
  } finally { extras.stop(); }
});
