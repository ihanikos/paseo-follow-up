// a-big-workspace-costs-what-a-small-one-does: the rules scripts/check-big-workspace.mjs judges a run by. The run needs
// a browser, which CI doesn't have; what passes and what fails is pinned here on invented readings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { HOME_MODEL_MARK, judge, readsIn, table, type Cost, type Readings } from "../scripts/big-workspace-rules.mjs";

const none: Cost = { commits: 0, renders: 0, long: 0, calls: 0, models: 0, restyled: 0, pushes: 0, reads: 0, bytes: 0 };
const PHASES = { open: { renders: 13_000, calls: 34_000, restyled: 5_700, long: 2 }, idle: { renders: 200, calls: 380_000, bytes: 9_500, long: 1 }, scroll: { renders: 28_000, calls: 4_000, restyled: 17_000, long: 60 } };
type Change = { phase: keyof typeof PHASES; round?: number; cost: Partial<Cost> };
/** A good run: the big workspace costs what the small one does, and each change costs it up to twice the calls. */
function run(change?: Change, rest: Partial<Omit<Readings, "rounds">> = {}): Readings {
  const rounds: Readings["rounds"] = [];
  for (const round of [0, 1]) for (const size of ["small", "big"] as const) for (const phase of ["open", "idle", "scroll"] as const) {
    const cost = { ...none, ...PHASES[phase] };
    if (size === "big" && phase === "idle") cost.calls *= 1.8;
    if (size === "big" && change?.phase === phase && (change.round ?? round) === round) Object.assign(cost, change.cost);
    rounds.push({ size, phase, ...cost });
  }
  return {
    rounds, bursts: [11, 5, 6].map(models => ({ ...none, models, pushes: 14 })),
    first: { reads: { "follow.workspaces-feed": 1 }, bytes: { "follow.workspaces-feed": 845_000, "follow.home-feed": 30_000 } },
    reload: { reads: { "follow.workspaces-feed": 1, "follow.home-feed": 1, "follow.release-notes": 1 }, bytes: { "follow.workspaces-feed": 500, "follow.home-feed": 20_000, "follow.release-notes": 1_600 }, list: [{ name: "follow.workspaces-feed", since: 7 }] },
    ...rest,
  };
}
const only = (readings: Readings, line: RegExp) => { const found = judge(readings); assert.equal(found.length, 1, found.join("\n")); assert.match(found[0]!, line); };

test("a big workspace that costs what the small one does passes, and the run prints both side by side", () => {
  assert.deepEqual(judge(run()), []);
  assert.match(table(run()), /open +renders 26000 -> 26000/);
});

test("more renders, restyled elements, calls, reads, bytes or long tasks in the big workspace fail, in their own phase", () => {
  only(run({ phase: "open", cost: { renders: 20_000 } }), /^open: 20000 and 20000 React renders in the big workspace, 13000 and 13000 in the small one$/);
  only(run({ phase: "scroll", cost: { restyled: 30_000 } }), /^scroll: 30000 and 30000 elements restyled/);
  only(run({ phase: "idle", cost: { calls: 1_500_000 } }), /^idle: 1500000 and 1500000 Follow-up function calls/);
  only(run({ phase: "idle", cost: { bytes: 300_000 } }), /^idle: 300000 and 300000 bytes from Follow-up/);
  only(run({ phase: "open", cost: { reads: 5 } }), /^open: 5 and 5 reads/);
  only(run({ phase: "scroll", cost: { long: 1200 } }), /^scroll: 1200 and 1200 long tasks/);
});

test("one bad round is the worker's or the machine's moment, not the workspace's size", () => {
  assert.deepEqual(judge(run({ phase: "scroll", round: 0, cost: { long: 1200, calls: 500_000 } })), []);
  assert.deepEqual(judge(run({ phase: "open", round: 1, cost: { bytes: 290_000 } })), []);
});

test("the sidebar's count waking for every change fails; one burst a slow worker spread out does not", () => {
  const bursts = (...models: number[]) => ({ bursts: models.map(m => ({ ...none, models: m, pushes: 14 })) });
  only(run(undefined, bursts(32, 19, 17)), /^burst: Home's model was built 32,19,17 times for 14,14,14 pushes$/);
  assert.deepEqual(judge(run(undefined, bursts(32, 19, 6))), []);
});

test("a reload that asks for the whole list, or reads what a start doesn't show, fails", () => {
  const good = run().reload;
  const whole = judge(run(undefined, { reload: { ...good, bytes: { ...good.bytes, "follow.workspaces-feed": 845_000 }, list: [{ name: "follow.workspaces-feed", since: null }] } }));
  assert.deepEqual(whole, ["reload: the list was asked for whole, not from the kept copy", "reload: 845000 bytes of list, of 845000 for the whole one"]);
  only(run(undefined, { reload: { ...good, bytes: { ...good.bytes, "follow.release-notes": 260_000 } } }), /bytes beside the list .* most from follow\.release-notes$/);
  only(run(undefined, { reload: { ...good, reads: { ...good.reads, "follow.context-list": 1 } } }), /follow\.context-list was read, and the home feed carries it/);
  only(run(undefined, { reload: { ...good, reads: { ...good.reads, "follow.pr-inbox-badge": 2 } } }), /follow\.pr-inbox-badge was read 2 times/);
});

test("a run that counted nothing never passes", () => {
  const empty = run(); for (const r of empty.rounds) Object.assign(r, none);
  assert.equal(judge(empty).length, 3);
  only({ ...run(), bursts: [none] }, /^burst: Home's model was never built/);
  assert.match(judge({ ...run(), rounds: [] }).join("\n"), /open: not measured in both workspaces/);
  only({ ...run(), reload: { ...run().reload, list: [] } }, /the list was never asked for/);
});

test("the mark the check finds Home's model by is still in it", async () => {
  const home = await readFile("shared/home.ts", "utf8");
  const body = home.slice(home.indexOf("export function buildHome("));
  assert.ok(body.slice(body.indexOf("HomeModel {")).includes(`input.${HOME_MODEL_MARK}`));
});

test("reads sent together in one call count one by one: two such calls are fine, the same read in both is not", () => {
  const start = [{ name: "follow.home-feed", input: {} }, { name: "follow.reads", input: { reads: [{ name: "follow.agent-titles" }, { name: "follow.usage" }] } }];
  const reload = (...names: string[]) => ({ reload: { ...run().reload, reads: readsIn([...start, { name: "follow.reads", input: { reads: names.map(name => ({ name })) } }]) } });
  assert.deepEqual(judge(run(undefined, reload("follow.onboarding", "follow.release-notes"))), []);
  only(run(undefined, reload("follow.release-notes", "follow.usage")), /^reload: follow\.usage was read 2 times$/);
  only(run(undefined, reload("follow.release-notes", "follow.context-list")), /follow\.context-list was read, and the home feed carries it/);
  assert.deepEqual(readsIn([{ name: "follow.reads", input: null }]), { "follow.reads": 1 }, "one that can't be read is still counted");
});
