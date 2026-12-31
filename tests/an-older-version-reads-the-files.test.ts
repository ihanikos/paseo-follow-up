import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CheckWatches, WATCH_FILE } from "../server/check-watches";
import { updateObligation } from "../server/obligations";
import { OPENERS_FILE, PrOpeners } from "../server/pr-openers";
import { Store } from "../server/store";
import { WAKE_BOOK, WaitWakes } from "../server/wait-wakes";
import { listWorkspaceSchema } from "../shared/list";
import type { OwnerRepair, State } from "../shared/model";
import { TELL_EVENTS, type TellEvent } from "../shared/tell-me";
import { exportBundle } from "../shared/workspace-transfer";
import { clock, pr, snapshot, workspace } from "./fixtures";
import { testQueue } from "./support/queue";
import { tempDir, testStore, trackPersistence } from "./support/store-temp-dir";

/**
 * Going back to an older version, or a page or host that still runs one: what 2.12.0-beta.11 takes for each file this
 * version writes into (its own schemas, saved with `z.toJSONSchema(..., { io: "input" })`). It refuses a whole file over one
 * value it doesn't know, and drops a field it doesn't know. So a new value goes into a field of its own.
 */
const OLD = z.fromJSONSchema(JSON.parse(await readFile(new URL("./support/files-2.12.0-beta.11.json", import.meta.url), "utf8")) as never) as unknown as z.ZodObject;
const oldReads = (what: string, value: unknown) => {
  const issues = OLD.partial().safeParse({ [what]: value }).error?.issues ?? [];
  assert.deepEqual(issues.map(i => [i.path.join("."), i.message]), [], `beta 11 refuses ${what}`);
};
const iso = (ms: number) => new Date(ms).toISOString(), MIN = 60_000, KEY = "example/app#1";

test("beta 11 reads every file that repairs, waiting tasks and tell_me_when write", async t => {
  const directory = await tempDir(t, "older-reads-");
  const store = testStore(Store, directory);
  const repair: OwnerRepair = { id: "r", agentId: "potter", title: "Potter", tasks: [], state: "returned", createdAt: iso(clock), sentAt: iso(clock), activityAt: iso(clock), settledAt: iso(clock), opener: "thrower", triedAt: iso(clock), jobSince: iso(clock), print: "p", changedAt: iso(clock), lead: "glazer", from: { agentId: "thrower", title: null, since: iso(clock) } };
  await store.mutate(s => {
    const w = workspace({ id: "kiln", mainAgentId: "lead", enable_auto_sends: true, ownerRepairs: [repair, ...(["queued", "sending", "sent", "done"] as const).map(state => ({ ...repair, id: state, state }))], prs: [
      pr({ key: KEY, number: 1, openedBy: "potter", release: { state: "out", version: "v2.1.0", at: iso(clock + MIN) }, snapshot: snapshot({ state: "MERGED", mergedAt: iso(clock), mergeCommit: "c0ffee", observedAt: iso(clock), approvedBy: [{ by: "dana", commit: "c0ffee" }] }) }),
      pr({ key: "example/app#2", number: 2, release: { state: "none" }, snapshot: snapshot() }),
      pr({ key: "example/app#3", number: 3, snapshot: snapshot({ failedChecks: ["glaze"], checksRunning: true, checksPending: true, runningChecks: ["fire"], stackChecks: ["Graphite / mergeability_check"], observedAt: iso(clock + 11 * MIN) }) })] });
    updateObligation(w, { title: "Fire the second kiln", status: "waiting", afterPrs: [KEY], dependencyStage: "released", workingAgentId: "potter", now: clock });
    s.workspaces.push(w);
  });
  const { queue } = await testQueue(directory, { start: clock + 10 * MIN });
  const agent = { status: "idle", archived: false, workspaceId: "kiln" };
  const watches = trackPersistence(directory, new CheckWatches(directory, { snapshot: () => store.snapshot(), agent: async () => agent, now: () => clock + 10 * MIN }));
  watches.attachQueue(queue);
  const wait = (events: TellEvent[], prKey: string, workspaceId: string) => watches.tell({ agentId: "docs", events, note: "merge it", ms: 60 * MIN, prs: [{ prKey, workspaceId, url: "" }] });
  await watches.answerTell((await wait([...TELL_EVENTS], "example/app#2", "kiln")).id); await wait(["live"], "example/lib#7", "");
  // A failure it heard, and what waits on the rest: a wait for checks and tell_me_when's own.
  const s3 = (await store.snapshot()).workspaces.find(w => w.id === "kiln")!.prs.find(p => p.key === "example/app#3")!.snapshot!;
  await watches.replied("lead", "kiln", [{ pr: "example/app#3", result: "failed", text: "1 check failed", verdict: { kind: "failed", prKey: "example/app#3", head: s3.head, failed: s3.failedChecks, text: "1 check failed" } }], []);
  await watches.answered((await watches.add({ agentId: "lead", workspaceId: "kiln", prKey: "example/app#3", url: "", ms: 60 * MIN })).id, false);
  await watches.answerTell((await watches.tell({ agentId: "lead", events: ["checks"], note: null, ms: 60 * MIN, prs: [{ prKey: "example/app#3", workspaceId: "kiln", url: "" }] })).id);
  await store.mutateWorkspace("kiln", w => { w.prs[1]!.snapshot = snapshot({ state: "CLOSED", closedAt: iso(clock + 10 * MIN), observedAt: iso(clock + 11 * MIN) }); });
  await watches.evaluate();
  assert.deepEqual((await watches.listTells()).map(x => [x.sending, x.prs[0]!.workspaceId]), [[true, "kiln"], [false, ""], [false, "kiln"]]);
  assert.deepEqual([(await watches.list())[0]?.told?.kind, (await watches.listTells())[2]?.prs[0]?.told?.kind], ["failed", "failed"]);
  const wakes = new WaitWakes(directory, { snapshot: () => store.snapshot(), mode: async () => "live", agent: async () => ({ title: "Potter", busy: false }), held: () => false, releases: async () => undefined, now: () => at });
  let at = clock - MIN; await wakes.load(); wakes.attachQueue(queue);
  at = clock + 10 * MIN; await wakes.pass();
  const { items, recent } = queue.list(), kept = [...items, ...recent].map(i => `${i.kind}${i.ref.tell ? " of tell_me_when" : ""}`).sort();
  assert.deepEqual(kept, ["checks of tell_me_when", "waited"]);
  const openers = trackPersistence(directory, new PrOpeners(directory, () => clock)); await openers.note("potter", [KEY]);
  await store.flush(); await queue.flush(); await watches.flush(); await openers.flush();

  const file = async (name: string) => JSON.parse(await readFile(join(directory, name), "utf8")) as State;
  for (const name of ["state.json", "queue.json"]) oldReads(name, await file(name));
  // Its list of heard results is `.catch([])` there, which a JSON schema can't say: a failure in it empties that list, no more.
  oldReads(WATCH_FILE, { ...await file(WATCH_FILE), told: [] });
  const w = (await store.snapshot()).workspaces[0]!;
  oldReads("bundle", JSON.parse(JSON.stringify(exportBundle(w, undefined, "move", "Kiln"))));
  oldReads("list", JSON.parse(JSON.stringify(listWorkspaceSchema.parse(w))));
  // Every other file is new, so beta 11 opens none of them.
  assert.deepEqual((await readdir(directory)).filter(f => /\.jsonl?$/.test(f) && !["state.json", "queue.json", WATCH_FILE].includes(f)).sort(), [OPENERS_FILE, WAKE_BOOK]);
});

test("what beta 11 refuses is seen", async () => {
  const w = workspace({ obligations: [{ id: "a", title: "x", status: "waiting", afterPrs: [], evidence: "", enable_follow_up: false, revision: 0, dependencyStage: "released" } as never] });
  assert.throws(() => oldReads("state.json", { version: 1, workspaces: [w] }), /dependencyStage/);
  assert.throws(() => oldReads("queue.json", { version: 1, items: [{ id: "a", kind: "waited", key: "k", ref: {}, messageId: "a", text: "x", state: "queued", createdAt: iso(clock) }] }), /kind/);
});
