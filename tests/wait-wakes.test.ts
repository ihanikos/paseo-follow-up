import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { mkdir, readFile, rename, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { ConversationGone } from "../server/delivery";
import { PrReleases, PR_RELEASE_GAP_MS } from "../server/pr-releases";
import { updateObligation } from "../server/obligations";
import { openTasks, tasksFor } from "../server/tasks";
import { WAKE_BOOK, WAKE_LOG, WAKE_PASS_GAP_MS, WaitWakes } from "../server/wait-wakes";
import { NOT_A_STOP, LANDED_DEFAULTS, emptyLandedBook, planCloses } from "../shared/landed-closes";
import type { Obligation, Pr, Snapshot, State, Workspace } from "../shared/model";
import { obligationSchema, prObjectSchema, stateSchema } from "../shared/model";
import { QUEUE_KINDS, queueFileSchema, readQueue, writtenQueue } from "../shared/queue";
import type { RepairAgent } from "../shared/owner-repairs";
import { linkedUpdate } from "../shared/task-links";
import { taskStage } from "../shared/finished";
import { taskDue } from "../shared/task-due";
import { releasesWanted, WAKE_MAX_AGE_MS, WAKE_SETTLE_MS, wakeFact, waitFact, type WakeMode } from "../shared/wait-wakes";
import { clock, pr, snapshot, workspace } from "./fixtures";
import { testQueue } from "./support/queue";
import { tempDir } from "./support/store-temp-dir";

/**
 * a-waiting-task-wakes-its-own-agent. A replay of one week: agents waited for merges, deploys and releases with tasks
 * that named the PRs, and heard only when another agent passed it on, or never. The shapes and timings below are from
 * it; every name is invented.
 */
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const K1 = "example/app#1", K2 = "example/app#2";
const merged = (at: number, patch: Partial<Snapshot> = {}) => snapshot({ state: "MERGED", mergedAt: iso(at), closedAt: iso(at), mergeCommit: `commit-${at}`, observedAt: iso(at), ...patch });
const onPr = (n: number, s: Snapshot, patch: Partial<Pr> = {}) => pr({ key: `example/app#${n}`, number: n, snapshot: s, ...patch });
const task = (patch: Partial<Obligation> = {}): Obligation => ({ id: "aaaaaaaa-1", title: "Fire the second kiln", status: "waiting", afterPrs: [K1], dependencyStage: "merged", evidence: "", enable_follow_up: false, revision: 1, createdBy: "lead", workingAgentId: "potter", updatedAt: iso(clock), ...patch });
const kiln = (obligations: Obligation[], prs: Pr[], patch: Partial<Workspace> = {}) => workspace({ id: "kiln", mainAgentId: "lead", enable_auto_sends: true, obligations, prs, ...patch });

test("the fact: merged, deployed, released or closed unmerged, whatever its re-check date says", () => {
  const at = clock + HOUR, now = at + MIN;
  const fact = (o: Partial<Obligation>, prs: Pr[]) => waitFact(task(o), kiln([], prs), now);
  assert.equal(fact({}, [onPr(1, snapshot())]), null, "still open");
  assert.deepEqual(fact({}, [onPr(1, merged(at))]), { key: `merged:${K1}`, at, fact: "#1 merged" });
  assert.deepEqual(fact({ recheckAt: iso(at + DAY) }, [onPr(1, merged(at))])?.fact, "#1 merged", "the date was for the case that nothing happens");
  assert.equal(fact({ afterPrs: [K1, K2] }, [onPr(1, merged(at)), onPr(2, snapshot())]), null, "all of them");
  assert.equal(fact({ afterPrs: [K1, K2] }, [onPr(1, merged(at)), onPr(2, snapshot({ state: "CLOSED", closedAt: iso(at) }))])?.fact, "#2 closed unmerged");
  assert.equal(fact({ status: "done" }, [onPr(1, merged(at))]), null);
  assert.equal(fact({ status: "working" }, [onPr(1, merged(at))]), null, "it isn't waiting");
  assert.equal(fact({ afterPrs: [] }, []), null, "nothing named");
  // Deployed: with a check, that decides.
  const live = { state: "deployed" as const, environment: "production", commits: [], evidence: "", observedAt: iso(now) };
  assert.equal(fact({ dependencyStage: "deployed" }, [onPr(1, merged(at, { deployment: { ...live, state: "pending" } }))]), null);
  assert.equal(fact({ dependencyStage: "deployed" }, [onPr(1, merged(at, { deployment: live }), { deploymentAnchor: { mergeCommit: `commit-${at}`, at: iso(at + 1) } })])?.key, `deployed:${K1}`);
  // Without one the release does, and only a repository without releases falls back to the merge.
  const release = (r: Pr["release"], untilReleased = false) => fact({ dependencyStage: "deployed", untilReleased }, [onPr(1, merged(at), r ? { release: r } : {})]);
  assert.equal(release(undefined), null, "not read yet");
  assert.equal(release({ state: "waiting" }), null);
  assert.deepEqual(release({ state: "out", version: "v2.1.0-beta.3", at: iso(at + 1) }), { key: `released:${K1}`, at: at + 1, fact: "#1 is out in v2.1.0-beta.3" });
  assert.equal(release({ state: "none" })?.fact, "#1 merged (no deploy check)");
  assert.equal(release({ state: "none" }, true), null, "it asked for a release, so a merge is never one");
  assert.equal(fact({ afterPrs: [K1, K2], dependencyStage: "deployed", untilReleased: true }, [1, 2].map(n => onPr(n, merged(at), { release: { state: "out", version: "v2.1.0", at: iso(at) } })))?.fact, "#1, #2 are out in v2.1.0");
});

test("a fact from before the task's last word, or from before the switch, wakes nobody; a trigger always goes", () => {
  const at = clock + HOUR, now = at + 10 * MIN, w = kiln([], [onPr(1, merged(at))]);
  assert.ok(wakeFact(task(), w, now, clock));
  assert.equal(wakeFact(task(), w, now, at), null, "merged before wakes were on");
  assert.equal(wakeFact(task({ updatedAt: iso(at + MIN) }), w, now, clock), null, "whoever wrote it could see the merge");
  const trigger = { event: "merge" as const, delayDays: 0 };
  assert.ok(wakeFact(task({ updatedAt: iso(at + MIN), trigger, enable_follow_up: true }), w, now, clock));
  assert.equal(wakeFact(task({ trigger: { ...trigger, delayDays: 1 }, enable_follow_up: true }), w, now, clock), null, "a day after the merge");
  assert.equal(wakeFact(task({ trigger: { ...trigger, delayDays: 1 }, enable_follow_up: true }), w, now + DAY, clock)?.fact, "#1 merged, 1d ago");
});

type Agents = Record<string, RepairAgent | null | "unreachable">;
async function studio(t: { after(f: () => unknown): void }, w: Workspace | Workspace[], o: { mode?: WakeMode; deliver?: (to: string) => void; releases?: (wakes: boolean) => Promise<void> } = {}) {
  const directory = await tempDir(t, "wait-wakes-");
  const state = { version: 2, workspaces: [w].flat() } as unknown as State;
  const agents: Agents = { potter: { title: "Potter", busy: false }, glazer: { title: "Glazer", busy: false }, lead: { title: "Lead", busy: false } };
  const x = { mode: o.mode ?? "live" as WakeMode, held: false, now: clock };
  const { queue, timers, delivered } = await testQueue(directory, { start: clock, ...(o.deliver ? { deliver: async target => { o.deliver!(target.recipients[0]!); return target.recipients[0]!; } } : {}) });
  const make = () => {
    const wakes = new WaitWakes(directory, {
      snapshot: async () => state, mode: async () => x.mode, held: () => x.held, now: () => x.now, releases: async (_state, wakes) => { await o.releases?.(wakes); },
      agent: async id => { const a = agents[id]; if (a === "unreachable") throw new Error("no answer"); return a ?? null; },
    });
    wakes.attachQueue(queue);
    return wakes;
  };
  let wakes = make();
  await wakes.load();
  return {
    state, agents, x, queue, timers, delivered, directory, get wakes() { return wakes; },
    /** One pass a minute until `until`, as the engine does, with whatever the queue holds sent. */
    async run(ms: number) { for (const end = x.now + ms; x.now < end;) {
      x.now += WAKE_PASS_GAP_MS; await wakes.evaluate(); await queue.idle();
      while (timers.pending.length && clock + timers.now + timers.pending[0]! <= x.now) { await timers.fire(); await queue.idle(); }
      timers.now = x.now - clock;
    } },
    async restart() { wakes = make(); await wakes.load(); },
    log: async () => (await readFile(join(directory, WAKE_LOG), "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l) as { dryRun: boolean; how: string; agentId: string; text: string; tasks?: { taskId: string }[] }),
  };
}

test("the task's own agent hears it once, minutes after the merge, also over a restart", async t => {
  const s = await studio(t, kiln([task()], [onPr(1, snapshot())]));
  await s.run(HOUR);
  assert.equal(s.delivered.length, 0, "nothing happened yet");
  s.state.workspaces[0]!.prs[0]!.snapshot = merged(s.x.now);
  await s.run(WAKE_SETTLE_MS - MIN);
  assert.equal(s.delivered.length, 0, "whoever was about to say it gets a few minutes");
  await s.run(2 * MIN);
  assert.deepEqual(s.delivered.map(d => d.to), ["potter"]);
  assert.match(s.delivered[0]!.text, /^Follow-up: what this task waited for happened\.\n\n- Task aaaaaaaa "Fire the second kiln": #1 merged\.\n\nDo what was waiting for it\./);
  assert.doesNotMatch(s.delivered[0]!.text, NOT_A_STOP);
  await s.restart(); await s.run(4 * HOUR);
  assert.equal(s.delivered.length, 1, "once per task and fact");
});

test("the message names the repository where the workspace has PRs in several, and only there", async t => {
  const web = (n: number, s: Snapshot, patch: Partial<Pr> = {}) => onPr(n, s, { key: `example/web#${n}`, repo: "example/web", ...patch });
  const at = clock + MIN, out = { release: { state: "out" as const, version: "v2.1.0", at: iso(at) } };
  const fact = (o: Partial<Obligation>, prs: Pr[]) => waitFact(task(o), kiln([], prs), at + MIN)?.fact;
  // The same number in two repositories, one of them only there beside the task's own PR.
  assert.equal(fact({ afterPrs: ["example/web#1"] }, [onPr(1, snapshot()), web(1, merged(at))]), "example/web#1 merged");
  assert.equal(fact({ afterPrs: ["example/web#1"] }, [onPr(1, snapshot()), web(1, snapshot({ state: "CLOSED", closedAt: iso(at) }))]), "example/web#1 closed unmerged");
  assert.equal(fact({ afterPrs: [K1, "example/web#1"], dependencyStage: "deployed", untilReleased: true }, [onPr(1, merged(at), out), web(1, merged(at), out)]), "example/app#1, example/web#1 are out in v2.1.0");
  assert.equal(fact({}, [onPr(1, merged(at)), onPr(2, snapshot())]), "#1 merged", "one repository: the number says it");
  assert.equal(fact({}, [onPr(1, merged(at)), onPr(2, snapshot(), { repo: "Example/App" })]), "#1 merged", "a name in another case is the same repository");
  const s = await studio(t, kiln([task({ afterPrs: ["example/web#1"] })], [onPr(1, snapshot()), web(1, merged(at))]));
  await s.run(HOUR);
  assert.deepEqual(s.delivered.map(d => d.to), ["potter"]);
  assert.match(s.delivered[0]!.text, /"Fire the second kiln": example\/web#1 merged\./);
});

test("never into a running turn, and not at all once the agent wrote the task itself", async t => {
  const s = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))]));
  s.agents.potter = { title: "Potter", busy: true, turn: true };
  await s.run(3 * HOUR);
  assert.equal(s.delivered.length, 0);
  s.agents.potter = { title: "Potter", busy: false };
  await s.run(2 * MIN);
  assert.equal(s.delivered.length, 1, "the moment it is free");
  const u = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))]));
  u.agents.potter = { title: "Potter", busy: true, turn: true };
  await u.run(HOUR);
  u.state.workspaces[0]!.obligations[0]!.updatedAt = iso(u.x.now); u.agents.potter = { title: "Potter", busy: false };
  await u.run(HOUR);
  assert.equal(u.delivered.length, 0, "it saw the merge in its turn");
});

test("a turn that starts while the message waits holds it, and a task closed meanwhile takes it back", async t => {
  const s = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))]));
  // Free when the pass asks, in a turn when the queue does.
  let asked = 0; const free: RepairAgent = { title: "Potter", busy: false }, busy: RepairAgent = { title: "Potter", busy: true, turn: true };
  Object.defineProperty(s.agents, "potter", { get: () => ++asked === 1 ? free : busy, configurable: true });
  await s.run(6 * MIN);
  assert.equal(s.delivered.length, 0);
  assert.equal(s.queue.list().items.filter(i => i.state === "queued").length, 1);
  s.state.workspaces[0]!.obligations[0]!.status = "done";
  Object.defineProperty(s.agents, "potter", { value: free, configurable: true });
  await s.run(HOUR);
  assert.equal(s.delivered.length, 0);
});

test("facts that come true together are one message, and one release wakes a few agents at a time", async t => {
  const at = clock + MIN, out: Pr["release"] = { state: "out", version: "v2.1.0", at: iso(at) };
  const waits = (id: string, by: string, key: string) => task({ id, title: `Look at job ${id}`, workingAgentId: by, afterPrs: [key], dependencyStage: "deployed", untilReleased: true });
  const s = await studio(t, [
    kiln([waits("aaaaaaaa-1", "potter", K1), waits("bbbbbbbb-2", "potter", K2), waits("cccccccc-3", "glazer", K1), waits("dddddddd-4", "carver", K2)], [1, 2].map(n => onPr(n, merged(clock - HOUR), { release: out }))),
    kiln([waits("eeeeeeee-5", "potter", K1)], [onPr(1, merged(clock - HOUR), { release: out })], { id: "glaze", mainAgentId: "other-lead" }),
  ]);
  s.agents.carver = { title: "Carver", busy: false };
  await s.run(6 * MIN);
  assert.equal(s.delivered.length, 2, "two in the first pass");
  await s.run(MIN);
  assert.deepEqual(s.delivered.map(d => d.to).sort(), ["carver", "glazer", "potter"]);
  const potter = s.delivered.find(d => d.to === "potter")!.text;
  for (const id of ["aaaaaaaa", "bbbbbbbb", "eeeeeeee"]) assert.ok(potter.includes(`Task ${id} `), id);
  assert.match(potter, /^Follow-up: what these tasks waited for happened\./);
});

test("an agent that is gone hands it to the main agent; one Paseo can't be asked about waits", async t => {
  const s = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))]));
  s.agents.potter = "unreachable";
  await s.run(HOUR);
  assert.equal(s.delivered.length, 0, "never a guess");
  s.agents.potter = null;
  await s.run(2 * MIN);
  assert.deepEqual(s.delivered.map(d => d.to), ["lead"]);
  assert.match(s.delivered[0]!.text, /the agent that had it is gone, so it comes to you/);
  // Its conversation turns out to be gone only when the message goes.
  const u = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))]), { deliver: to => { if (to === "potter") throw new ConversationGone("potter", "gone"); } });
  await u.run(HOUR);
  assert.deepEqual(u.delivered.map(d => d.to), ["lead"]);
});

test("Auto-send decides: off, a fact is over for good; paused, it waits, but not for days", async t => {
  const off = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))], { enable_auto_sends: false }));
  await off.run(HOUR); off.state.workspaces[0]!.enable_auto_sends = true; await off.run(HOUR);
  assert.equal(off.delivered.length, 0, "turning it on sends nothing from before");
  const hold = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))], { hold: "Paused" }));
  await hold.run(HOUR); assert.equal(hold.delivered.length, 0);
  hold.state.workspaces[0]!.hold = null; await hold.run(2 * MIN); assert.equal(hold.delivered.length, 1);
  const old = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))], { hold: "Paused" }));
  old.x.now += WAKE_MAX_AGE_MS + HOUR; await old.run(MIN); old.state.workspaces[0]!.hold = null; await old.run(HOUR);
  assert.equal(old.delivered.length, 0);
  const setup = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))])); setup.x.held = true;
  await setup.run(HOUR); assert.equal(setup.delivered.length, 0);
});

test("the dry run says all of it to its log and nothing to anybody, and going live starts from then", async t => {
  const own = task({ id: "bbbbbbbb-2", workingAgentId: "lead", createdBy: "potter", afterPrs: [K1] });
  const s = await studio(t, kiln([task(), own], [onPr(1, merged(clock + MIN))]), { mode: "dry-run" });
  await s.run(HOUR);
  assert.equal(s.delivered.length, 0); assert.equal(s.queue.list().items.length, 0);
  assert.equal(s.wakes.liveSince(), null, "the main agent's message is as before");
  const log = await s.log();
  assert.deepEqual(log.map(l => [l.dryRun, l.how, l.agentId, l.tasks!.map(x => x.taskId)]).sort(), [[true, "auto-send", "lead", ["bbbbbbbb-2"]], [true, "own", "potter", ["aaaaaaaa-1"]]]);
  s.x.mode = "live"; await s.run(HOUR);
  assert.equal(s.delivered.length, 0, "old merges stay quiet when it is switched on");
  assert.ok(s.wakes.liveSince()! > clock);
  s.x.mode = "off"; await s.run(MIN); assert.equal(s.wakes.liveSince(), null);
});

test("a message stopped before it ran is said again", async t => {
  const s = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))]));
  await s.run(7 * MIN); assert.equal(s.delivered.length, 1);
  await s.wakes.neverRan(s.queue.list().recent.filter(i => i.kind === "waited"));
  await s.run(2 * MIN); assert.equal(s.delivered.length, 2);
});

test("a start that couldn't read the book: a message stopped or dropped after it is still said again", async t => {
  for (const how of ["stopped", "dropped"] as const) {
    const s = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))])), book = join(s.directory, WAKE_BOOK);
    if (how === "stopped") { await s.run(7 * MIN); assert.equal(s.delivered.length, 1); }
    else { s.x.now += 7 * MIN; await s.wakes.pass(); assert.equal(s.queue.list().items.length, 1, "queued, not sent yet"); }
    await rename(book, `${book}.aside`); await mkdir(book);
    await assert.rejects(s.restart(), { code: "EISDIR" });
    await rmdir(book); await rename(`${book}.aside`, book);
    if (how === "stopped") await s.wakes.neverRan(s.queue.list().recent.filter(i => i.kind === "waited"));
    else { await s.timers.fire(); await s.queue.idle(); assert.equal(s.delivered.length, 0, "nobody knows yet since when wakes are on"); }
    await s.run(5 * MIN); assert.equal(s.delivered.length, how === "stopped" ? 2 : 1, how);
  }
});

test("one channel per agent: the main agent's message has its own tasks' facts, never another agent's", () => {
  const at = clock + HOUR, now = at + MIN, wakesSince = () => clock;
  const titles = (o: Partial<Obligation>, since: (() => number | null) | undefined, s = merged(at), patch: Partial<Workspace> = {}) => openTasks(kiln([task(o)], [onPr(1, s)], patch), now, since ? { wakesSince: since } : {}).filter(t => t.kind === "obligation").map(t => t.title);
  // The task another agent has: to it alone, unless Auto-send is off, when the developer's Send has it as before.
  assert.equal(titles({}, undefined).length, 1);
  assert.deepEqual(titles({}, wakesSince), []);
  assert.equal(titles({}, wakesSince, merged(at), { enable_auto_sends: false }).length, 1);
  assert.equal(titles({}, () => at + 1).length, 1, "a merge from before the switch goes as it did");
  const trigger = { event: "merge" as const, delayDays: 0 };
  assert.deepEqual(titles({ trigger, enable_follow_up: true }, wakesSince), []);
  assert.equal(titles({ trigger, enable_follow_up: true }, undefined).length, 1);
  // Its own: a re-check date doesn't hold it, a close counts, whoever recorded it.
  const mine = { workingAgentId: "lead", createdBy: "potter", recheckAt: iso(at + DAY) };
  assert.deepEqual(titles(mine, undefined), []);
  assert.match(titles(mine, wakesSince)[0]!, /#1 merged/);
  assert.match(titles(mine, wakesSince, snapshot({ state: "CLOSED", closedAt: iso(at) }))[0]!, /#1 closed unmerged/);
  // Where no deploy check is set up, deployed is the release: nothing goes at the merge.
  assert.equal(titles({ workingAgentId: undefined, dependencyStage: "deployed" }, undefined).length, 1);
  assert.deepEqual(titles({ workingAgentId: undefined, dependencyStage: "deployed" }, wakesSince), []);
  // Once per fact: the same words to the queue whether its date passed or not.
  const id = (o: Partial<Obligation>, n: number) => tasksFor(kiln([task(o)], [onPr(1, merged(at))]), n, { wakesSince }).find(t => t.kind === "obligation")?.fingerprint;
  assert.equal(id(mine, now), id(mine, now + 2 * DAY));
});

test("released: the first version whose tag has the PR's commit, read only while a task waits for it", async () => {
  const at = clock, asked: string[] = [];
  const w = kiln([task({ dependencyStage: "deployed", untilReleased: true })], [onPr(1, merged(at)), onPr(2, merged(at))]);
  let releases: unknown[] = [{ tag_name: "v1.9.0", published_at: iso(at - DAY) }], now = at + MIN, fail = false;
  // v2.0.1 is newer than the merge but was cut from an older version.
  const has: Record<string, string> = { "v2.0.1": "diverged", "v2.1.0-beta.1": "behind", "v2.1.0": "behind" };
  const r = new PrReleases({ now: () => now, github: () => true, mutate: async (_id, work) => work(w), rest: async (_repo, path) => {
    asked.push(path); if (fail) throw new Error("502");
    return path.includes("/compare/") ? { status: has[decodeURIComponent(/compare\/(.+)\.\.\./.exec(path)![1]!)] } : releases;
  } });
  const pass = () => r.pass({ workspaces: [w] } as unknown as State);
  await pass(); assert.deepEqual(w.prs.map(p => p.release), [{ state: "waiting" }, undefined], "only the PR a task waits for");
  await pass(); assert.equal(asked.length, 1, "at most every ten minutes");
  releases = [{ tag_name: "v2.1.0", published_at: iso(at + 3 * HOUR) }, { tag_name: "v2.1.0-beta.1", published_at: iso(at + 2 * HOUR), prerelease: true }, { tag_name: "v2.0.1", published_at: iso(at + HOUR) }, { tag_name: "v3", draft: true, published_at: null }];
  now += PR_RELEASE_GAP_MS; fail = true; await pass(); assert.deepEqual(w.prs[0]!.release, { state: "waiting" }, "a failed read changes nothing");
  fail = false; await pass(); assert.equal(asked.length, 2, "and isn't asked again at once");
  now += PR_RELEASE_GAP_MS; await pass();
  assert.deepEqual(w.prs[0]!.release, { state: "out", version: "v2.1.0-beta.1", at: iso(at + 2 * HOUR) });
  const n = asked.length; now += DAY; await pass(); assert.equal(asked.length, n, "known for good");
  releases = []; assert.equal(await new PrReleases({ github: () => true, mutate: async () => undefined, rest: async () => releases }).publishes("example/app"), false);
  assert.equal(await new PrReleases({ github: () => false, mutate: async () => undefined, rest: async () => { throw new Error("asked GitHub"); } }).publishes("git.example.com/team/app"), false);
});

test("a task that waits for the release says so, comes due with it, and isn't closed at the merge", () => {
  const o = task({ dependencyStage: "deployed", untilReleased: true }), at = clock + HOUR, now = at + DAY;
  const w = kiln([o], [onPr(1, merged(at))], { taskAgents: {} });
  assert.equal(taskDue(o, w, now)!.label, "After #1 is released");
  assert.deepEqual(planCloses([w], emptyLandedBook(), LANDED_DEFAULTS, {}, [], now).lines, []);
  w.prs[0]!.release = { state: "out", version: "v2.1.0", at: iso(at + MIN) };
  assert.equal(taskDue(o, w, now)!.label, "Due · #1 released");
  assert.equal(planCloses([w], emptyLandedBook(), LANDED_DEFAULTS, {}, [], now).lines.length, 1);
  // Out only now, long after the merge: the settle time starts there.
  w.prs[0]!.release = { ...w.prs[0]!.release!, at: iso(now - MIN) };
  assert.equal(planCloses([w], emptyLandedBook(), LANDED_DEFAULTS, {}, [], now).lines.length, 0);
  assert.equal(planCloses([w], emptyLandedBook(), LANDED_DEFAULTS, {}, [], now - MIN + LANDED_DEFAULTS.settleHours * HOUR).lines.length, 1);
});

test("releases are read for every task that names one, waiting or not, also with wakes off", async t => {
  const at = clock + MIN, wanted = (o: Partial<Obligation>, wakes: boolean) => releasesWanted([kiln([task(o)], [onPr(1, merged(at))])], at + MIN, wakes).length;
  const released = { dependencyStage: "deployed" as const, untilReleased: true };
  for (const status of ["waiting", "pending", "working"] as const) for (const wakes of [true, false]) assert.equal(wanted({ ...released, status }, wakes), 1, `${status} ${wakes}`);
  assert.equal(wanted({ ...released, status: "done" }, true), 0);
  assert.deepEqual([true, false].map(on => wanted({ dependencyStage: "deployed" }, on)), [1, 0], "a wait for a deploy needs it only for its wake");
  assert.equal(wanted({ dependencyStage: "deployed", status: "working" }, true), 0);
  const asked: boolean[] = [], s = await studio(t, kiln([task(released)], [onPr(1, merged(at))]), { mode: "off", releases: async wakes => { asked.push(wakes); } });
  await s.run(3 * MIN);
  assert.ok(asked.length > 0 && asked.every(on => !on)); assert.deepEqual([s.delivered.length, await s.log()], [0, []]);
});

test("a task the developer set to Auto off wakes nobody, planned or queued, and stays in the main agent's message", async t => {
  const manualTasks = ["obligation:aaaaaaaa-1"], at = clock + MIN;
  const s = await studio(t, kiln([task()], [onPr(1, merged(at))], { manualTasks }));
  await s.run(HOUR); assert.equal(s.delivered.length, 0);
  assert.equal(openTasks(s.state.workspaces[0]!, s.x.now, { wakesSince: s.wakes.liveSince }).filter(x => x.kind === "obligation").length, 1);
  delete s.state.workspaces[0]!.manualTasks; await s.run(2 * MIN); assert.equal(s.delivered.length, 1, "on again: it goes");
  // Switched off while the message waits for the agent's turn to end.
  const q = await studio(t, kiln([task()], [onPr(1, merged(at))]));
  let asked = 0; const free: RepairAgent = { title: "Potter", busy: false };
  Object.defineProperty(q.agents, "potter", { get: () => ++asked === 1 ? free : { ...free, busy: true, turn: true }, configurable: true });
  await q.run(6 * MIN); assert.equal(q.queue.list().items.length, 1);
  q.state.workspaces[0]!.manualTasks = manualTasks; Object.defineProperty(q.agents, "potter", { value: free, configurable: true });
  await q.run(HOUR); assert.equal(q.delivered.length, 0);
});

test("a task's own agent may say what it waits for and set its trigger", () => {
  const o = task(), ok = linkedUpdate({ id: o.id, status: "waiting", dependencyStage: "released", trigger: { event: "at", inMinutes: 30 } } as never, o, () => true, "owner") as Record<string, unknown>;
  assert.equal(ok.dependencyStage, "released"); assert.ok(ok.trigger);
  assert.throws(() => linkedUpdate({ id: o.id, status: "waiting", title: "Mine now" } as never, o, () => true, "owner"), /not title/);
});

/** What 2.12.0-beta.11, the last version before this one, takes for a stage and a queued message's kind. It refuses its whole file over any other. */
const OLD_STAGE = z.enum(["merged", "deployed"]).optional(), OLD_KINDS = ["answer", "brief", "repair", "recovery", "message", "checks", "scheduled", "wake", "updates", "pr-repair"];
test("a task that waits for the release never costs an older version its file: it reads one that waits for the deploy", () => {
  const w = kiln([], [onPr(1, merged(clock), { release: { state: "waiting" } })]);
  const o = updateObligation(w, { title: "Fire the second kiln", status: "waiting", afterPrs: [K1], dependencyStage: "released", caller: "lead", now: clock });
  assert.equal(taskStage(o), "released");
  const saved = JSON.parse(JSON.stringify(stateSchema.parse({ version: 1, workspaces: [w] }))).workspaces[0];
  // The state, a moved workspace's bundle and the list all read tasks by this one shape.
  const old = z.object({ ...obligationSchema.shape, dependencyStage: OLD_STAGE }).omit({ untilReleased: true });
  const read = old.parse(saved.obligations[0]);
  assert.deepEqual([read.dependencyStage, "untilReleased" in read], ["deployed", false]);
  assert.equal("release" in prObjectSchema.omit({ release: true }).parse(saved.prs[0]), false);
  assert.deepEqual(obligationSchema.shape.dependencyStage.unwrap().options, ["merged", "deployed"], "a new stage gets a field of its own");
  // Kept by an update that says nothing about it, gone with another stage or a trigger, and each a change.
  const again = (patch: object) => { const from = o.revision; updateObligation(w, { id: o.id, status: "waiting", now: clock, ...patch }); return [taskStage(o), o.revision - from]; };
  assert.deepEqual(again({}), ["released", 0]);
  assert.deepEqual(again({ dependencyStage: "deployed" }), ["deployed", 1]);
  assert.deepEqual(again({ dependencyStage: "released" }), ["released", 1]);
  assert.deepEqual(again({ trigger: { event: "merge", delayDays: 0 } }), ["merged", 1]);
});

test("a queued wake is written as a kind an older version knows, and read back as what it is", async t => {
  const s = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))]));
  await s.run(7 * MIN); await s.queue.flush();
  const raw = JSON.parse(await readFile(join(s.directory, "queue.json"), "utf8"));
  assert.ok(raw.recent.length);
  for (const i of [...raw.items, ...raw.recent]) assert.ok(OLD_KINDS.includes(i.kind), i.kind);
  assert.deepEqual(readQueue(raw).recent.map(i => [i.kind, i.ref.kind, i.ref.agentId]), [["waited", undefined, "potter"]]);
  const each = queueFileSchema.parse({ version: 1, items: QUEUE_KINDS.map(kind => ({ id: kind, kind, key: "kiln", ref: {}, messageId: kind, text: "x", state: "queued", createdAt: iso(clock) })) });
  assert.deepEqual(writtenQueue(each).items.filter(i => !OLD_KINDS.includes(i.kind)), [], "every new kind has one");
  assert.deepEqual(readQueue(writtenQueue(each)), each);
});

test("a version GitHub no longer has answers for itself only: the other PRs there still get theirs", async () => {
  const w = kiln([task({ untilReleased: true, afterPrs: [K1, K2] })], [onPr(1, merged(clock)), onPr(2, merged(clock + 1))]); let gone = 404, asked = 0;
  const reader = () => new PrReleases({ now: () => clock + HOUR, github: () => true, mutate: async (_id, work) => work(w), rest: async (_repo, path) => {
    if (!path.includes("/compare/")) return [{ tag_name: "v2.0.0", published_at: iso(clock + MIN) }, { tag_name: "v2.1.0", published_at: iso(clock + 2 * MIN) }];
    asked++; if (path.includes("v2.0.0")) throw Object.assign(new Error(`GitHub HTTP ${gone}`), { status: gone });
    return { status: "behind" };
  } });
  const r = reader(), state = { workspaces: [w] } as unknown as State;
  await r.pass(state);
  assert.deepEqual(w.prs.map(p => p.release?.version), ["v2.1.0", "v2.1.0"]); assert.equal(asked, 4);
  for (const p of w.prs) delete p.release;
  gone = 502; asked = 0; await reader().pass(state);
  assert.deepEqual([w.prs.map(p => p.release), asked], [[undefined, undefined], 1], "a failing GitHub is left alone");
});

test("slow GitHub holds no pass: the wakes go on with what is known, and only one read runs", async t => {
  let reads = 0, open = () => {}; const held = new Promise<void>(resolve => { open = resolve; });
  const s = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))]), { releases: () => { reads++; return held; } });
  await s.run(HOUR);
  assert.deepEqual([s.delivered.map(d => d.to), reads], [["potter"], 1]);
  open(); await held; await s.run(2 * MIN); assert.ok(reads > 1, "the next one starts once it is over");
  const failing = await studio(t, kiln([task()], [onPr(1, merged(clock + MIN))]), { releases: async () => { throw new Error("disk full"); } });
  await failing.run(HOUR); assert.equal(failing.delivered.length, 1);
});

test("a start that couldn't read its settings or its book is tried again, and goes over nothing", async t => {
  const directory = await tempDir(t, "wait-wakes-"); let fail = true, now = clock;
  const w = kiln([task()], [onPr(1, merged(clock + MIN))]), agents: string[] = [];
  const wakes = new WaitWakes(directory, { snapshot: async () => ({ version: 2, workspaces: [w] }) as unknown as State, held: () => false, now: () => now, releases: async () => undefined,
    mode: async () => { if (fail) throw new Error("no settings"); return "dry-run"; }, agent: async id => { agents.push(id); return { title: "Potter", busy: false }; } });
  await assert.rejects(wakes.load(), /no settings/);
  fail = false; await mkdir(join(directory, WAKE_BOOK));
  await assert.rejects(wakes.load(), { code: "EISDIR" });
  await rmdir(join(directory, WAKE_BOOK)); await wakes.load();
  now += 10 * MIN; await wakes.pass();
  assert.deepEqual(agents, ["potter"]);
  // The next worker hears of a stopped message before it read the book (the previous one may still hold the lock).
  const book = await readFile(join(directory, WAKE_BOOK), "utf8"); assert.match(book, /dry-run/);
  const next = new WaitWakes(directory, { snapshot: async () => ({ version: 2, workspaces: [w] }) as unknown as State, held: () => false, now: () => now, releases: async () => undefined, mode: async () => "dry-run", agent: async () => null });
  await next.neverRan([{ id: "waited:potter:1" }]);
  assert.equal(await readFile(join(directory, WAKE_BOOK), "utf8"), book);
});
