import test from "node:test";
import assert from "node:assert/strict";
import { needsYou } from "../shared/attention";
import { flagHeadline, pillState } from "../shared/headline";
import { activity } from "../shared/activity";
import { nowOf, type AgentFacts } from "../shared/now";
import { allQuestions, answerTextOf, outsideQuestions, ownerPillShows, removedMessage, runActivity, runNotice, runNoticeKey, runsSettingsCopy, withoutOwnerItems, type OutsideRun } from "../shared/outside-run";
import { OutsideRuns, ownerFrom } from "../server/outside-runs";
import { dismissItem } from "../server/dismiss";
import { AgentActions } from "../server/agent-actions";
import { displayPreferences } from "../shared/display";
import { DEVELOPER } from "../shared/actor";
import { clock, workspace } from "./fixtures";
import type { ListWorkspace } from "../shared/list";

// PR 3 of the outside-run integration (docs/progress.md): what the developer sees of another plugin's run. Fictional
// data only; the owner's name comes from the run, so a second plugin ("Acme Steps") must read as naturally as Progress.
const at = (minutesAgo: number) => new Date(clock - minutesAgo * 60_000).toISOString();
const ask = (patch: Partial<OutsideRun["asks"][number]> = {}): OutsideRun["asks"][number] => ({
  id: "Q1", title: "Coupon stacking", question: "Can two coupons stack?", options: [{ letter: "A", label: "No" }, { letter: "B", label: "Yes" }],
  recommend: "A", big: null, background: null, mode: "work-around", askedBy: "main-agent", askedAt: at(5), answeredThere: null, ...patch,
});
const run = (patch: Partial<OutsideRun> = {}): OutsideRun => ({
  plugin: "Progress", title: "Checkout coupons", now: "Ticket 03: Coupon field", done: 2, total: 6, stuck: [], asks: [], outputs: [], finished: null,
  agentId: "main-agent", startedAt: at(30), updatedAt: at(1), ...patch,
});
const stuck = { id: "blocked:T04", text: "The sandbox gateway rejects every test card", ticket: "Ticket 04: Payment retries", since: at(3) };
const finishedRow = () => { const now = new Date(clock).toISOString(); return { needs: { since: now, reasons: [{ reason: "finished" as const, detail: "", at: now, dedupeKey: "finished" }] }, snooze: null, brief: null }; };
const list = (w: ReturnType<typeof workspace>) => w as unknown as ListWorkspace;

test("the-pill-leaves-an-owners-asks-to-its-own-pill: only while the owner is installed and enabled", () => {
  const w = workspace({ prs: [], outsideRun: run({ asks: [ask()], stuck: [stuck] }) });
  const items = needsYou(w, clock);
  assert.deepEqual(items.map(i => i.kind).sort(), ["question", "stuck"]);
  assert.equal(ownerPillShows(w), true, "unknown owner state reads as on: nothing listed twice on a guess");
  assert.deepEqual(withoutOwnerItems(items, w), [], "the owner's pill lists them in the chat");
  const on = workspace({ prs: [], outsideRun: run({ asks: [ask()], stuck: [stuck], ownerOn: true }) });
  assert.deepEqual(withoutOwnerItems(needsYou(on, clock), on), []);
  const off = workspace({ prs: [], outsideRun: run({ asks: [ask()], stuck: [stuck], ownerOn: false }) });
  assert.equal(ownerPillShows(off), false);
  assert.equal(withoutOwnerItems(needsYou(off, clock), off).length, 2, "the owner disabled: nothing else in the chat would list them");
  // Follow-up's own question is never left out.
  const both = workspace({ prs: [], questions: [{ ...outsideQuestions({ mainAgentId: "main-agent", outsideRun: run({ asks: [ask()] }) })[0], id: "Q2", outside: undefined }], outsideRun: run({ asks: [ask()] }) });
  assert.deepEqual(withoutOwnerItems(needsYou(both, clock), both).map(i => "questionId" in i ? i.questionId : i.kind), ["Q2"]);
  // The pill's state follows: a finish beside only the owner's ask isn't a question in Follow-up's pill.
  const state = pillState({ row: { agentId: "main-agent", ...finishedRow() }, items: withoutOwnerItems(items, w), recent: null, now: clock, run: w.outsideRun });
  assert.notEqual(state?.mode === "undo" ? null : state?.headline.key, "question");
});

test("Copy and Put in chat give the owner's own text for its ask, Follow-up's own for Follow-up's", () => {
  const [q] = outsideQuestions(workspace({ outsideRun: run({ asks: [ask()] }) }));
  assert.equal(answerTextOf(q, "A"), "Q1 A");
  assert.equal(answerTextOf(q, "A", "only on weekends"), "Q1 A\nonly on weekends");
  assert.equal(answerTextOf(q, "other", "Ask the product lead"), "Q1: Ask the product lead");
  assert.equal(answerTextOf(q, "other"), null, "nothing to send yet");
  const own = { ...q, id: "Q4", outside: undefined };
  assert.match(answerTextOf(own, "A") ?? "", /^Follow-up answer Q4 \(Coupon stacking\): A/);
});

test("Finished said once: a finished run on a Finished row, and an ask answered in the owner's UI", () => {
  const done = workspace({ prs: [], outsideRun: run({ done: 4, total: 4, finished: { outcome: "all 4 tickets done", at: at(1) } }) });
  const h = flagHeadline(finishedRow(), clock, needsYou(done, clock), done.outsideRun);
  assert.equal(h?.key, "finished");
  assert.equal(h?.line, "Progress run · 4 of 4 done");
  assert.doesNotMatch(`${h?.label} · ${h?.line}`, /finished.*finished/i, "never 'Finished · Progress run finished'");
  const there = workspace({ prs: [], outsideRun: run({ asks: [ask({ answeredThere: { state: "queued" } })] }) });
  assert.equal(flagHeadline(finishedRow(), clock, needsYou(there, clock), there.outsideRun)?.line, "Q1 answered in Progress");
  assert.equal(flagHeadline(finishedRow(), clock, [], null)?.line, "Finished", "no run: as before");
});

test("Activity carries the run's start and finish, in the owner's name", () => {
  const w = workspace({ prs: [], outsideRun: run({ finished: { outcome: "all 6 tickets done", at: at(1) } }) });
  const rows = activity(list(w)).filter(r => r.key.startsWith("run-"));
  assert.deepEqual(rows.map(r => [r.text, r.detail]), [["Progress: Checkout coupons finished", "all 6 tickets done"], ["Progress: Checkout coupons started", null]]);
  assert.deepEqual(runActivity(run()).map(r => r.text), ["Progress: Checkout coupons started"]);
  assert.deepEqual(runActivity(null), []);
});

test("every string comes from the run's plugin name, and none puts a state word before \"in <plugin>\"", () => {
  const status = (patch: object = {}) => ({ plugin: "Acme Steps", enabled: true, seen: true, unknownFormat: null, ownerQuestionMode: "work-around" as const, ...patch });
  const acme = run({ plugin: "Acme Steps" as never, asks: [ask(), ask({ id: "Q2", answeredThere: { state: "held" } })], stuck: [stuck] });
  const w = workspace({ prs: [], outsideRun: acme });
  const main: AgentFacts = { agentId: "main-agent", role: "main", status: "idle", lastActivityAt: at(13) };
  const strings = [
    ...Object.values(runsSettingsCopy(status())), ...Object.values(runsSettingsCopy(status({ unknownFormat: "v2" }))),
    ...Object.values(runNotice(status(), {})!), ...Object.values(runNotice(status({ unknownFormat: "v2" }), {})!),
    removedMessage("Acme Steps Q1", "Acme Steps"), ...needsYou(w, clock).flatMap(i => [i.title, "detail" in i ? i.detail : ""]),
    nowOf(w, main, clock).state.text, nowOf(workspace({ outsideRun: { ...acme, asks: [acme.asks[1]] } }), main, clock).state.text,
    flagHeadline(finishedRow(), clock, [], { ...acme, finished: { outcome: "x", at: at(1) } })!.line, ...runActivity({ ...acme, finished: { outcome: "x", at: at(1) } }).map(r => r.text),
  ].filter((s): s is string => typeof s === "string" && !s.startsWith("http") && !s.startsWith("outside-"));
  for (const s of strings) {
    assert.doesNotMatch(s, /Progress/, `hard-coded plugin name: ${s}`);
    // "Stuck in Progress" reads as "stuck while in progress"; "Answered in" can't be read as a state.
    assert.doesNotMatch(s, /\b(Stuck|Waiting|Blocked|Running|Working|Open|Off|On) in Acme/i, `state word before the plugin: ${s}`);
  }
  assert.ok(strings.some(s => s.includes("Acme Steps Q1")), "asks keep the owner's name on their id");
  assert.equal(runsSettingsCopy(status()).questionLine, "Acme Steps questions follow Acme Steps's own setting: Work around.");
  assert.equal(runsSettingsCopy(status({ enabled: false })).questionLine, null, "no line while the switch is off");
});

test("Home's notice once per host: shown until Got it, separate for an unknown format, never while off", () => {
  const status = (patch: object = {}) => ({ plugin: "Progress", enabled: true, seen: true, unknownFormat: null, ownerQuestionMode: "work-around" as const, ...patch });
  assert.equal(runNotice(status({ seen: false }), {}), null, "no run seen on this host yet");
  const n = runNotice(status(), undefined)!;
  assert.equal(n.key, runNoticeKey("Progress", "on"));
  assert.equal(n.title, "Progress runs show here now");
  assert.equal(runNotice(status(), { [n.key]: "2026-11-28" }), null, "Got it hides it on every device of the host");
  assert.equal(runNotice(status({ enabled: false }), {}), null, "turned off: nothing to announce");
  const f = runNotice(status({ unknownFormat: "v2" }), { [n.key]: "2026-11-28" })!;
  assert.equal(f.title, "Follow-up stopped showing Progress runs", "never 'Progress runs are off'");
  assert.equal(f.action, "guide", "its switch is off and disabled, so it points at the guide, not Settings");
  assert.equal(runNotice(status({ unknownFormat: "v2" }), { [n.key]: "x", [f.key]: "x" }), null);
  assert.ok(displayPreferences.schema.safeParse({ notices_seen: { [n.key]: "2026-11-28" } }).success, "stored on the host's Display document");
});

test("Got it is an agent tool too: set_display merges notices_seen, so one notice's Got it keeps the others", async () => {
  let values: Record<string, unknown> = { notices_seen: { "outside-format:progress": "2026-11-20" } };
  const display = { read: async () => ({ revision: 1, values }), write: async (_r: number, next: Record<string, unknown>) => { values = next; } };
  const actions = new AgentActions({ display, now: () => clock, inbox: { noteAction: async () => undefined } } as never);
  const planned = await actions.run("helper-1", "set_display", { values: { notices_seen: { "outside-runs:progress": "2026-11-28" } } }) as { planId?: string };
  assert.ok(planned.planId, "planned, then confirmed (agent parity)");
  await actions.run("helper-1", "set_display", { confirm: true, planId: planned.planId });
  assert.deepEqual(values.notices_seen, { "outside-format:progress": "2026-11-20", "outside-runs:progress": "2026-11-28" });
});

test("the owner's state from Paseo's plugin list: disabled keeps the run with ownerOn false, uninstalled shows nothing", async () => {
  assert.equal(ownerFrom(null, "progress"), null);
  assert.equal(ownerFrom([], "progress"), "absent");
  assert.equal(ownerFrom([{ id: "progress", enabled: true, status: "running" }], "progress"), "on");
  assert.equal(ownerFrom([{ id: "progress", enabled: false, status: "stopped" }], "progress"), "off");
  const reader = new OutsideRuns("/nonexistent-home");
  let calls = 0;
  reader.listPlugins = async () => { calls++; return [{ id: "progress", enabled: false }]; };
  await reader.refreshOwner(1_000); await reader.refreshOwner(2_000);
  assert.equal(calls, 1, "at most once a minute");
  assert.equal(reader.owner, "off");
  await reader.refreshOwner(70_000);
  assert.equal(calls, 2);
  reader.listPlugins = async () => [];
  await reader.refreshOwner(140_000);
  assert.equal(reader.owner, "absent");
  assert.equal(await reader.read({ id: "w1" }, ["/nonexistent"]), null, "an uninstalled owner's runs show nowhere");
  assert.equal((await reader.status()).plugin, "Progress");
});

test("Remove on an owner's item says it's still open there, and sends nothing", () => {
  const w = workspace({ prs: [], outsideRun: run({ asks: [ask()], stuck: [stuck] }) });
  assert.deepEqual(dismissItem(w, "question:Progress Q1", DEVELOPER, clock), { name: "Progress Q1", owner: "Progress" });
  assert.equal(dismissItem(w, `stuck:${stuck.id}`, DEVELOPER, clock).owner, "Progress");
  assert.equal(removedMessage("Progress Q1", "Progress"), "Removed Progress Q1. Progress still shows it open; the agent wasn't messaged.");
  assert.equal(removedMessage("Q3"), "Removed Q3. The agent wasn't messaged.");
  assert.equal(removedMessage("Q3", undefined, true), "Removed Q3.", "an agent waits for it and hears that it is gone");
  assert.deepEqual(needsYou(w, clock), [], "both hidden in Follow-up");
  assert.equal(allQuestions(w).length, 1, "the ask is still the owner's, open there");
});
