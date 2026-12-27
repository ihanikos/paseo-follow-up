// Three shapes the live status diagnostics logged on 2026-11-29 (say-it-once, message-rows-say-it-once,
// a-pr-summary-says-the-worst), rebuilt with fictional names. Each test fails on the copy that fired live.
import test from "node:test";
import assert from "node:assert/strict";
import type { Batch, Task, Workspace } from "../shared/model";
import { liveNeedItems, needsYou } from "../shared/attention";
import { HEADLINE_WORD, repeatsRow, sayNew, workspaceHeadline } from "../shared/headline";
import { prChip } from "../shared/home";
import { ALREADY_ON_IT, heldStrip, messageStrip, repairRows } from "../shared/task-rows";
import { INVARIANTS } from "../shared/status-invariants";
import { clock, pr, snapshot, workspace } from "./fixtures";

const at = (ms: number) => new Date(clock - ms).toISOString();
const task = (kind: Task["kind"], n: number, title: string): Task => ({ key: `${kind}:example/app#${n}`, kind, target: `example/app#${n}`, title, fingerprint: "f" });
const batch = (id: string, tasks: Task[], patch: Partial<Batch> = {}): Batch => ({ id, messageId: "m", attempts: 1, result: "", recipientAgentId: null, contextPath: null, activityAt: null, acknowledgmentError: null, recoveryHandoffs: [], tasks, state: "completed", createdAt: at(60_000), sentAt: at(50_000), settledAt: at(40_000), ...patch });
const check = (id: string) => INVARIANTS.find(i => i.id === id)!;
const prs = (...numbers: number[]) => numbers.map(n => pr({ key: `example/app#${n}`, number: n, snapshot: snapshot({ title: `Step ${n}`, url: `https://github.com/example/app/pull/${n}` }) }));

test("say-it-once: a person part's headline names what waits, never its own label again", () => {
  // Live: "Part of #N waits on a person" under the "Waits on a person" label (conflict and checks tasks).
  for (const kind of ["conflict", "checks"] as const) {
    // The task still applies (a-person-part-leaves-with-its-task): #12 conflicts, or its checks fail.
    const open = prs(12).map(p => ({ ...p, snapshot: { ...p.snapshot!, ...(kind === "conflict" ? { conflict: true } : { failedChecks: ["e2e"] }) } }));
    const w = workspace({ prs: open, batches: [batch("b1", [task(kind, 12, `Fix ${kind} on example/app#12`)], { waitingOn: "The reviewer has to pick which migration order wins" })] });
    const item = liveNeedItems(w, clock).find(i => i.kind === "person")!;
    assert.ok(item, kind);
    const h = workspaceHeadline([item])!;
    assert.equal(h.label, "Waits on a person");
    assert.equal(h.line, kind === "conflict" ? "Part of the conflicts on #12" : "Part of the failing checks on #12");
    assert.equal(repeatsRow(h.line, { word: HEADLINE_WORD[h.key], label: h.label }), null);
    // Home drops the ref its #12 chip already shows.
    assert.equal(sayNew(h.line, { chip: prChip(w)?.label }), kind === "conflict" ? "Part of the conflicts" : "Part of the failing checks");
    assert.equal(check("say-it-once").check(w, clock), null, kind);
  }
});

test("say-it-once: a whole task held for a person names the task, not \"waits on a person, not the agent\"", () => {
  const t = task("checks", 14, "Fix failing required check e2e on example/app#14");
  const w = workspace({ prs: prs(14), batches: [batch("b1", [t], { humanOnly: true, result: "Only the infra owner can re-run the e2e runner" })], heldTasks: [{ task: t, held: "person" }] } as Partial<Workspace>);
  const item = liveNeedItems(w, clock).find(i => i.kind === "person")!;
  assert.ok(item);
  const h = workspaceHeadline([item])!;
  assert.equal(h.line, "The failing checks on #14");
  assert.equal(check("say-it-once").check(w, clock), null);
});

test("message-rows-say-it-once: rows the agent is already on say Sent; the strip names the agent once", () => {
  // Live: "Sent · <the main agent's long title> is on it" on every row of an in-progress batch, with no strip above.
  const title = "Invoice export";
  const w = workspace({ mainAgentTitle: title, runtimeBusy: true, prs: prs(21, 22), batches: [batch("b1", [task("conflict", 21, "Resolve merge conflicts on example/app#21"), task("review", 22, "Use /fix-pr for example/app#22 (1 open thread)")], { inProgress: true })] });
  const rows = repairRows(w, 20, clock).open;
  assert.deepEqual(rows.map(r => r.text), ["Sent", "Sent"]);
  const strip = messageStrip(w, clock)!;
  assert.equal(strip.phase, "sent");
  assert.equal(strip.to, title);
  assert.equal(strip.reason, ALREADY_ON_IT);
  assert.equal(strip.what, "2 repairs");
  assert.equal(strip.sendNow, false);
  assert.equal(check("message-rows-say-it-once").check(w, clock), null);
  // A repair queued meanwhile takes the main strip; the held work keeps its own line, and its row still says Sent.
  const queued = { ...w, batches: [...w.batches, batch("b2", [task("restack", 23, "Restack example/app#23")], { state: "pending", sentAt: null, settledAt: null })] };
  assert.equal(messageStrip(queued, clock)?.phase, "queued");
  assert.equal(heldStrip(queued, clock)?.reason, ALREADY_ON_IT);
  assert.equal(heldStrip(queued, clock)?.what, "2 repairs");
  assert.deepEqual(repairRows(queued, 20, clock).open.map(r => r.text), ["Queued", "Sent", "Sent"]);
  assert.equal(check("message-rows-say-it-once").check(queued, clock), null);
  // An idle agent may be waiting for its checks: the hold and its words stay (a-changed-review-updates-never-cancels).
  const waiting = { ...w, runtimeBusy: false };
  assert.equal(messageStrip(waiting, clock)?.reason, ALREADY_ON_IT);
  assert.deepEqual(repairRows(waiting, 20, clock).open.map(r => r.text), ["Sent", "Sent"]);
  assert.equal(check("message-rows-say-it-once").check(waiting, clock), null);
  // Once the agent's work ends the hold lifts: no strip and no Sent rows.
  const idle = { ...waiting, batches: w.batches.map(b => ({ ...b, workSeen: true })) };
  assert.equal(messageStrip(idle, clock), null);
  assert.deepEqual(repairRows(idle, 20, clock).open, []);
});

test("a-pr-summary-says-the-worst: a failing PR whose last read was partial still counts on the chip", () => {
  // Live: the chip read nothing while 1 PR failed checks, and "✗ 2" while 3 did: a PR with failed checks whose latest
  // read wasn't complete ranked as "unknown" instead of failing.
  const failing = (n: number, complete = true) => pr({ key: `example/app#${n}`, number: n, snapshot: snapshot({ title: `Step ${n}`, complete, failedChecks: [{ name: "test" }] as never }) });
  const one = workspace({ prs: [...prs(10), failing(11, false)] });
  assert.equal(prChip(one)?.checks?.text, "✗ 1");
  assert.equal(prChip(one)?.label, "#11+1");
  const three = workspace({ prs: [...prs(20), failing(21), failing(22), failing(23, false)] });
  assert.equal(prChip(three)?.checks?.text, "✗ 3");
  for (const w of [one, three]) assert.equal(check("a-pr-summary-says-the-worst").check(w, clock), null);
});

test("say-it-once: a Merge headline that is the PR's own title is the developer's words, not a repeat", () => {
  // Live: "Merge #N" over the PR's title, which itself contains the word "Merge". The title is outside text, like a
  // question's; Follow-up's own copy is still held to the word check.
  const title = "APP-7: Merge the two settings pages";
  const w = workspace({ prs: [pr({ key: "example/app#15", number: 15, snapshot: snapshot({ title, url: "https://github.com/example/app/pull/15", reviewDecision: "APPROVED", graphiteMergeStatus: "READY_TO_MERGE" }) })] });
  const item = needsYou(w, clock).find(i => i.kind === "merge")!;
  assert.ok(item, "an approved, ready PR is a merge item");
  const h = workspaceHeadline([item])!;
  assert.equal(h.label, "Merge #15");
  assert.equal(h.line, title);
  assert.equal(check("say-it-once").check(w, clock), null);
  // Follow-up's own words are still checked: a line it composed that repeats the word fails.
  assert.match(repeatsRow("Merge it now", { word: HEADLINE_WORD.merge, label: h.label }) ?? "", /repeats "merge"/);
});
