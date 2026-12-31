import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { BRIEF_KINDS } from "../shared/brief";
import { cardChecksPr } from "../shared/rerun-checks";
import { ACTIVE_SCOPE_MIGRATION } from "../shared/settings";
import { INVARIANTS } from "../shared/status-invariants";
import type { Batch, Pr, Workspace } from "../shared/model";
import { Engine, type Gateway } from "../server/engine";
import { writeFinishGit } from "../server/finish-git";
import { Store } from "../server/store";
import { testStore, tempDir } from "./support/store-temp-dir";
import { clock, pr, snapshot, workspace } from "./fixtures";

// Three pieces of work the resting worker did again and again, counted, never timed: one question asked for each PR of a
// workspace, a check of every PR a workspace ever had, and a copy of the whole state nobody reads.

const many = (n: number, state: (i: number) => "OPEN" | "MERGED" | "CLOSED" = () => "OPEN"): Pr[] =>
  Array.from({ length: n }, (_, i) => pr({ key: `example/app#${i + 1}`, number: i + 1, snapshot: snapshot({ state: state(i) }) }));

const answered: Batch = { id: "b1", tasks: [], state: "completed", createdAt: "2026-01-01T09:00:00Z", sentAt: "2026-01-01T09:05:00Z", settledAt: "2026-01-01T09:47:00Z", messageId: "m1", attempts: 1, result: "Rebased", recipientAgentId: null, contextPath: null, activityAt: null, acknowledgmentError: null, recoveryHandoffs: [] };

test("a pass asks once per workspace whether a moved read time counts, however many PRs it has", async t => {
  const asked = async (prs: number): Promise<number> => {
    const store = testStore(Store, await tempDir(t, "follow-reads-"), 60_000);
    await store.mutate(s => { s.migrations = [ACTIVE_SCOPE_MIGRATION]; s.workspaces.push(workspace({ id: "w1", prs: many(prs), batches: [answered] })); });
    let now = clock;
    const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "r", contextPath: "/r.json" }), observe: async () => ({ busy: false, reason: null, archived: false, mainLoaded: true, mainRecent: true }), send: async () => {}, label: async () => {} };
    const github = { observe: async (list: Pr[]) => new Map(list.map(p => [p.key, { snapshot: { ...p.snapshot, observedAt: new Date(now).toISOString() }, error: null }])) };
    const engine = new Engine(store, github as never, gateway, () => now);
    await engine.tick(); await engine.tick();
    const settled = engine.observationWrites, batches = (await store.snapshot()).workspaces[0].batches;
    assert.ok(batches.length, "the workspace keeps its answered message");
    let scans = 0; const some = Array.prototype.some;
    Array.prototype.some = function (this: unknown[], ...args: Parameters<typeof some>) { if (this === batches) scans++; return some.apply(this, args); } as typeof some;
    try { now += 15_000; await engine.tick(); } finally { Array.prototype.some = some; }
    assert.equal(engine.observationWrites, settled, "only read times moved, so nothing is written");
    return scans;
  };
  const few = await asked(3), lots = await asked(60);
  assert.ok(few > 0, "the pass does ask");
  assert.equal(lots, few, `${lots} scans of the messages with 60 PRs, ${few} with 3`);
});

test("which checks still run is kept current for a pull request an agent waits on, and costs the others nothing", async t => {
  for (const waited of [true, false]) {
    const store = testStore(Store, await tempDir(t, "follow-running-"), 60_000);
    const p = pr({ key: "example/app#7", number: 7, snapshot: snapshot({ checksRunning: true, runningChecks: ["unit", "lint"] }) });
    await store.mutate(s => { s.migrations = [ACTIVE_SCOPE_MIGRATION]; s.workspaces.push(workspace({ id: "w1", prs: [p] })); });
    let now = clock, running = ["unit", "lint"];
    const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "r", contextPath: "/r.json" }), observe: async () => ({ busy: false, reason: null, archived: false, mainLoaded: true, mainRecent: true }), send: async () => {}, label: async () => {} };
    const github = { observe: async (list: Pr[]) => new Map(list.map(x => [x.key, { snapshot: { ...p.snapshot!, runningChecks: running, observedAt: new Date(now).toISOString() }, error: null }])) };
    const engine = new Engine(store, github as never, gateway, () => now);
    engine.checkWatches = { watched: () => new Map(waited ? [[p.key, clock]] : []), evaluate: async () => {} };
    await engine.tick(); await engine.tick();
    now += 15_000; running = ["unit"]; await engine.tick();
    assert.deepEqual((await store.snapshot()).workspaces[0].prs[0].snapshot!.runningChecks, waited ? ["unit"] : ["unit", "lint"]);
  }
});

const rule = INVARIANTS.find(i => i.id === "a-checks-action-names-its-own-pr")!;

test("the check of a card's checks actions costs a workspace's open PRs, not every PR it ever had", () => {
  const PRS = 300, OPEN = 10;
  let reads = 0;
  const prs = many(PRS, i => i % (PRS / OPEN) ? "MERGED" : "OPEN").map(p => new Proxy(p, { get(target, key, receiver) { if (key === "key") reads++; return Reflect.get(target, key, receiver); } }));
  assert.equal(rule.check(workspace({ prs }), clock), null);
  assert.ok(reads > 0, "the open PRs are checked");
  // For each kind and each open PR: at most one look through the list, and the two reads of its own key.
  const bound = BRIEF_KINDS.length * OPEN * (PRS + 3);
  assert.ok(reads <= bound, `${reads} key reads, bound ${bound}`);
});

/** The rule as it was: every PR, in any state. */
function overEveryPr(w: Workspace): string | null {
  for (const kind of BRIEF_KINDS) {
    const own = cardChecksPr({ kind, factsPr: null, moves: [], links: [] }, w.prs);
    if (own && kind !== "unknown") return `a ${kind} card naming no PR offers checks actions for ${own.key}`;
    for (const named of w.prs) {
      const got = cardChecksPr({ kind, factsPr: null, moves: [], links: [{ pr: named.key }] }, w.prs);
      if (got && got.key !== named.key) return `a ${kind} card about ${named.key} offers checks actions for ${got.key}`;
    }
  }
  return null;
}

test("a finding about an open PR reads the same as when every PR was checked", () => {
  const states = ["OPEN", "MERGED", "CLOSED"] as const;
  const prs = [...many(12, i => states[i % 3]), pr({ key: "example/app#13", number: 13, snapshot: null })];
  // A lookup that answers with another PR for one key: the fault the rule is there for.
  const mixedUp = (target: Pr): Workspace => {
    const list = [...prs], find = list.find.bind(list);
    list.find = ((fn: (p: Pr) => boolean) => { const got = find(fn); return got === target ? list[(list.indexOf(target) + 1) % list.length] : got; }) as typeof list.find;
    return { ...workspace(), prs: list };
  };
  let found = 0;
  for (const target of prs) {
    const w = mixedUp(target), before = overEveryPr(w), state = target.snapshot?.state;
    assert.ok(before, `${target.key} is a finding when every PR is checked`);
    if (state === "MERGED" || state === "CLOSED") { assert.equal(rule.check(w, clock), null, `${target.key} is ${state}: not asked any more`); continue; }
    assert.equal(rule.check(w, clock), before); found++;
  }
  assert.equal(found, 5, "four open PRs and the one not read yet");
});

test("storing a workspace's git read copies nothing but that workspace", async t => {
  const store = testStore(Store, await tempDir(t, "follow-git-"), 60_000);
  await store.mutate(s => { for (let i = 0; i < 40; i++) s.workspaces.push(workspace({ id: `w${i}`, prs: many(3) })); });
  const before = await store.snapshot();
  let copied = 0; const stringify = JSON.stringify;
  // What a mutation hands back is copied through JSON when it holds the draft: the whole state shows as its workspace list.
  JSON.stringify = ((value: unknown, ...rest: []) => { if (value && typeof value === "object" && Array.isArray((value as { workspaces?: unknown }).workspaces)) copied++; return stringify(value, ...rest); }) as typeof JSON.stringify;
  const git = { at: new Date(clock).toISOString(), state: "clean" as const, changed: 0, unpushed: 0, stash: 0 };
  let answer: unknown;
  try { answer = await writeFinishGit(store)("w7", git); } finally { JSON.stringify = stringify; }
  assert.equal(answer, undefined);
  assert.equal(copied, 0, "the whole state was copied for a caller that doesn't read it");
  const after = await store.snapshot();
  assert.deepEqual(after.workspaces[7].finishGit, git);
  assert.ok(after.workspaces.every((w, i) => i === 7 || w === before.workspaces[i]), "the others keep their objects");
});

test("no state mutation hands the whole state back", () => {
  const files = ["index.server.ts", ...readdirSync(new URL("../server/", import.meta.url)).filter(f => f.endsWith(".ts")).map(f => `server/${f}`)];
  for (const f of files) {
    const text = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    for (const m of text.matchAll(/^( *).*\bstore\.mutate\((?:async )?\(?(\w+)\)? => \{(.*(?:\n(?!\1\S).*)*)/gm))
      assert.doesNotMatch(m[3], new RegExp(`\\breturn ${m[2]};`), `${f}: a store.mutate returns its whole draft, so all of it is copied`);
  }
});
