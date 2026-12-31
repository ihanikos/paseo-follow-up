// an-ask-closes-only-on-a-fact: what Follow-up closes by itself, the reason it gives, the week it is listed and its Undo.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { AgentSettingsStore } from "../server/agent-settings";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { askPrReader, OUTDATED_BOOK, OUTDATED_LOG, OutdatedAsks } from "../server/outdated-asks";
import { settleArchivedAsks, undoDismiss } from "../server/questions";
import { briefSchema, type Brief } from "../shared/brief";
import type { Workspace } from "../shared/model";
import { eligibleNeeds } from "../shared/attention";
import { flagFate } from "../shared/inbox";
import { hideStillNeeded, stillNeededRow, stillNeededValues } from "../shared/still-needed";
import { openAsks, type AskCard, type AskClose, type PrRead } from "../shared/outdated-closes";
import { closeAsk, closedLine, isOpen, questionSchema, type Question } from "../shared/questions";
import { checkedApi } from "./support/checked-graphql";
import { rm, tempDir, testStore } from "./support/store-temp-dir";
import { clock, pr, snapshot, workspace } from "./fixtures";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const ago = (days: number, now = clock) => new Date(now - days * DAY).toISOString();
const ask = (id: string, title: string, over: Record<string, unknown> = {}): Question => questionSchema.parse({ id, title, question: title, options: [], askedBy: "main-agent", askedAt: ago(5), mode: "work-around", ...over });
const ws = (questions: Question[], over: Partial<Workspace> = {}) => workspace({ prs: [], repo: "acme/app", questions, ...over } as Partial<Workspace>);
const card = (title: string, over: Partial<Brief> = {}): AskCard => ({ agentId: "main-agent", loaded: true, brief: briefSchema.parse({ id: "brief:t1", source: "agent", kind: "action", ask: title, at: ago(5), workspaceId: "workspace", sourceLine: null, ...over }) });
const merged = (days = 2): Omit<PrRead, "readAt"> => ({ state: "MERGED", endedAt: ago(days), openedAt: ago(9) });

async function worker(t: TestContext, o: { workspaces: Workspace[]; cards?: AskCard[]; prs?: Record<string, Omit<PrRead, "readAt">>; dryRun?: boolean; loaded?: boolean; quietTasks?: Set<string>; later?: Set<string>; hidden?: boolean }) {
  const dir = await tempDir(t, "outdated-asks-");
  const reads: string[][] = [], w = { now: clock, dryRun: o.dryRun ?? false, prs: { "acme/app#12": merged(), ...o.prs } as Record<string, Omit<PrRead, "readAt">>, fail: false, down: [] as string[], hidden: o.hidden ?? false };
  const cards = o.cards ?? [];
  const find = (c: AskClose) => o.workspaces.find(x => x.id === c.workspaceId)!;
  const make = () => new OutdatedAsks(dir, {
    snapshot: async () => ({ workspaces: o.workspaces }), settings: async () => ({ dryRun: w.dryRun }), quiet: async () => ({ days: 14, tasks: o.quietTasks ?? new Set(), hidden: w.hidden }), now: () => w.now,
    cards: async () => ({ cards, loaded: () => o.loaded ?? true, running: new Set<string>(), later: o.later ?? new Set() }),
    mark: async m => { const c = m.briefId && cards.find(x => x.brief.id === m.briefId), q = o.workspaces.find(x => x.id === m.workspaceId)?.questions.find(x => x.id === m.questionId); const on = c ? c.brief : q; if (on) { if (m.quiet) on.quiet = m.quiet; else delete on.quiet; } },
    readPrs: async keys => { reads.push([...keys]); if (w.fail) throw new Error("offline"); const failed = keys.filter(k => w.down.some(d => k.startsWith(d))); return { failed, found: new Map(keys.flatMap(k => w.prs[k] && !failed.includes(k) ? [[k, w.prs[k]!] as const] : [])) }; },
    close: async c => { const q = find(c)?.questions.find(x => x.id === c.questionId); return !!q && closeAsk(q, { at: c.at, reason: c.reason, by: null, auto: c.rule }); },
    reopen: async c => { undoDismiss(find(c), c.questionId!); },
  });
  const log = async () => (await readFile(join(dir, OUTDATED_LOG), "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l) as { event: string; id: string; rule: string });
  return { ...w, w, dir, reads, log, make, asks: make() };
}

test("its dry run is off unless somebody turns it on, which counts from the next pass and survives a restart", async t => {
  const dir = await tempDir(t, "agents-"), store = testStore(AgentSettingsStore, dir);
  assert.deepEqual(await store.outdatedAskSettings(), { dryRun: false });
  const w = ws([old("Q1"), ask("Q2", "Merge #12")]), f = await worker(t, { workspaces: [w], loaded: false });
  const pass = async () => { f.w.dryRun = (await store.outdatedAskSettings()).dryRun; await f.asks.pass(); };
  await store.setOutdatedAskSettings({ dry_run: true });
  await pass(); assert.deepEqual([moved(w), isOpen(w.questions[1]!)], [[], true], "no restart in between");
  await store.flush();
  const again = testStore(AgentSettingsStore, dir);
  assert.deepEqual(await again.outdatedAskSettings(), { dryRun: true }, "saved, so the default never turns it off");
  await store.setOutdatedAskSettings({ dry_run: false });
  await pass(); assert.deepEqual([moved(w), isOpen(w.questions[1]!)], [["Q1"], false]);
  assert.equal((await store.load()).file.outdated_asks, undefined, "the default isn't saved");
  await store.setOutdatedAskSettings({ dry_run: true });
  await pass(); assert.deepEqual(moved(w), [], "turned back on, what moved is back in Needs you");
  assert.equal((await f.asks.closed()).length, 1, "and what closed keeps its Undo");
});

test("a dry run only logs what it would close, once", async t => {
  const w = ws([ask("Q1", "Merge #12"), ask("Q2", "Check production after #12 merged")]);
  const before = structuredClone(w);
  const f = await worker(t, { workspaces: [w], dryRun: true });
  await f.asks.pass(); await f.asks.pass();
  assert.deepEqual(w, before);
  assert.deepEqual(await f.asks.closed(), []);
  assert.deepEqual((await f.log()).map(l => [l.event, l.id]), [["would-close", "workspace/Q1"], ["kept", "workspace/Q2"]]);
  f.w.dryRun = false; await f.asks.pass();
  assert.equal(isOpen(w.questions[0]!), false, "turned off, the next pass closes it");
  assert.equal(isOpen(w.questions[1]!), true);
});

test("an-ask-can-be-taken-back: why an ask is in doubt is known after a pass, for the agent that says it is done", async t => {
  const f = await worker(t, { workspaces: [ws([])], cards: [card("Merge #12, then deploy it"), card("Pick a name", { id: "brief:t2" })] });
  assert.equal(f.asks.doubtOf("card:main-agent/brief:t1"), null, "nothing read yet");
  await f.asks.pass();
  assert.equal(f.asks.doubtOf("card:main-agent/brief:t1"), "#12 merged, but it may ask for more than that."); assert.equal(f.asks.doubtOf("card:main-agent/brief:t2"), null);
});

test("a close says why, is listed for a week, and its Undo brings the ask back for good", async t => {
  const w = ws([ask("Q1", "Merge #12")]);
  const f = await worker(t, { workspaces: [w] });
  await f.asks.pass();
  assert.equal(closedLine(w.questions[0]!), "Closed by Follow-up · #12 merged");
  assert.equal(w.questions[0]!.closed!.dismissed, undefined, "nobody dismissed it");
  assert.deepEqual((await f.asks.closed()).map(c => [c.id, c.title, c.reason]), [["workspace/Q1", "Merge #12", "#12 merged."]]);
  const again = f.make();
  assert.equal((await again.closed()).length, 1, "a restart keeps the list");
  await again.undo("workspace/Q1");
  assert.equal(isOpen(w.questions[0]!), true);
  assert.deepEqual(await again.closed(), []);
  await again.pass();
  assert.equal(isOpen(w.questions[0]!), true, "never closed again by itself");
  await assert.rejects(again.undo("workspace/Q1"), /nothing to undo/);
});

test("brought back by any Undo, it stays; after a week it leaves the list", async t => {
  const w = ws([ask("Q1", "Merge #12"), ask("Q2", "Approve #12")]);
  const f = await worker(t, { workspaces: [w] });
  await f.asks.pass();
  undoDismiss(w, "Q1");
  await f.asks.pass();
  assert.equal(isOpen(w.questions[0]!), true);
  assert.deepEqual((await f.asks.closed()).map(c => c.id), ["workspace/Q2"]);
  assert.deepEqual(await f.asks.closed(clock + 7 * DAY + HOUR), []);
  f.w.now = clock + 7 * DAY + HOUR;
  await assert.rejects(f.asks.undo("workspace/Q2"), /last week/);
});

test("an ask brought back stays open even when a pass didn't see it", async t => {
  const w = ws([ask("Q1", "Merge #12")]);
  const f = await worker(t, { workspaces: [w] });
  await f.asks.pass(); await f.asks.undo("workspace/Q1");
  // Unfollowed for a while (or the inbox came back short): the ask isn't in the list, and its Undo still counts.
  w.enable_tracking = false; await f.asks.pass(clock + HOUR);
  w.enable_tracking = true; await f.make().pass(clock + 80 * DAY);
  assert.equal(isOpen(w.questions[0]!), true);
  // The time counts from when it was last seen, not from the Undo.
  w.enable_tracking = false; await f.make().pass(clock + 95 * DAY);
  w.enable_tracking = true; await f.make().pass(clock + 96 * DAY);
  assert.equal(isOpen(w.questions[0]!), true);
  const undone = async () => Object.keys((JSON.parse(await readFile(join(f.dir, OUTDATED_BOOK), "utf8")) as { undone: object }).undone);
  assert.deepEqual(await undone(), ["workspace/Q1"]);
  w.enable_tracking = false; await f.make().pass(clock + 200 * DAY);
  assert.deepEqual(await undone(), [], "gone for 90 days, it is forgotten");
});

test("a book that can't be read stops the pass and is left alone; only a missing one is empty", async t => {
  const w = ws([ask("Q1", "Merge #12"), ask("Q2", "Approve #12")]);
  const f = await worker(t, { workspaces: [w] });
  const path = join(f.dir, OUTDATED_BOOK);
  await f.asks.pass(); await f.asks.undo("workspace/Q1");
  const good = await readFile(path, "utf8");
  w.questions.push(ask("Q3", "Merge #12"));
  await writeFile(path, good.slice(0, -9));
  const again = f.make();
  await assert.rejects(again.pass(), /can't read .*outdated-asks\.json/);
  await assert.rejects(again.closed(), /can't read/);
  const listed = await again.listed();
  assert.equal(listed.closed, undefined); assert.match(listed.closedError!, /can't read/, "still_needed says so and keeps its tasks");
  await assert.rejects(again.undo("workspace/Q2"), /can't read .*Nothing was changed/);
  assert.equal(await readFile(path, "utf8"), good.slice(0, -9));
  assert.deepEqual(w.questions.map(isOpen), [true, false, true]);
  // Not only a broken file: one the disk won't give.
  await rm(path); await mkdir(path);
  await assert.rejects(again.pass(), /can't read/);
  await rm(path, { recursive: true }); await writeFile(path, good);
  await again.pass();
  assert.deepEqual(w.questions.map(isOpen), [true, false, false], "readable again, it goes on with every Undo it had");
  assert.deepEqual((await again.closed()).map(c => c.id).sort(), ["workspace/Q2", "workspace/Q3"]);
});

test("one account that fails holds back only its own PRs, for an hour", async t => {
  const w = ws([ask("Q1", "Merge #12"), ask("Q2", "Merge acme/site#4")]);
  const f = await worker(t, { workspaces: [w], prs: { "acme/site#4": merged(), "acme/app#13": merged() } });
  f.w.down = ["acme/site#"];
  await f.asks.pass();
  assert.deepEqual(w.questions.map(isOpen), [false, true]);
  w.questions.push(ask("Q3", "Merge #13"));
  await f.asks.pass(clock + HOUR / 2);
  assert.deepEqual(f.reads, [["acme/app#12", "acme/site#4"], ["acme/app#13"]]);
  assert.deepEqual(w.questions.map(isOpen), [false, true, false]);
  f.w.down = []; await f.asks.pass(clock + HOUR);
  assert.deepEqual(f.reads.slice(2), [["acme/site#4"]]);
  assert.equal(isOpen(w.questions[1]!), false);
});

test("each named PR is read once: merged never again, open after a day, and not at all while its workspace sees it open", async t => {
  const tracked = pr({ key: "acme/app#14", repo: "acme/app", number: 14, snapshot: snapshot({ state: "OPEN" }) });
  const w = ws([ask("Q1", "Check production after #12 merged"), ask("Q2", "Merge #13"), ask("Q3", "Merge #14")], { prs: [tracked] });
  const f = await worker(t, { workspaces: [w], prs: { "acme/app#13": { state: "OPEN", endedAt: null, openedAt: ago(9) } } });
  await f.asks.pass(); await f.asks.pass();
  assert.deepEqual(f.reads, [["acme/app#12", "acme/app#13"]]);
  f.w.prs["acme/app#13"] = { state: "MERGED", endedAt: new Date(clock + HOUR).toISOString(), openedAt: ago(9) };
  await f.asks.pass(clock + DAY);
  assert.deepEqual(f.reads.slice(1), [["acme/app#13"]]);
  assert.equal(isOpen(w.questions[1]!), false);
  assert.equal(isOpen(w.questions[2]!), true);
});

test("PRs that can't be read close nothing, and are asked for again an hour later", async t => {
  const w = ws([ask("Q1", "Merge #12")]);
  const f = await worker(t, { workspaces: [w] });
  f.w.fail = true;
  await f.asks.pass(); await f.asks.pass(clock + HOUR / 2);
  assert.equal(f.reads.length, 1); assert.equal(isOpen(w.questions[0]!), true);
  f.w.fail = false; await f.asks.pass(clock + HOUR);
  assert.equal(isOpen(w.questions[0]!), false);
});

test("which asks it looks at: a blocked task's own only to move with it, one a done task left, a card made of questions, or an archived workspace's", () => {
  const task = (id: string, status: string) => ({ id, title: "Name the parcel page", status, kind: "agent", revision: 1, afterPrs: [], evidence: null }) as never;
  const w = ws([ask("Q1", "Merge #12"), ask("Q2", "Merge #12", { taskId: "t1", taskRevision: 1 }), ask("Q3", "Which name?", { taskId: "t2" }), ask("Q4", "Which color?", { taskId: "t3" })],
    { obligations: [task("t1", "blocked"), task("t2", "done"), task("t3", "waived")] });
  const off = ws([ask("Q1", "Merge #12")], { id: "off", archived: true }), quiet = ws([ask("Q1", "Merge #12")], { id: "quiet", enable_tracking: false });
  const cards = [card("Merge #12"), card("Pick one", { id: "brief:q", questionIds: ["Q1"] }), card("Done", { id: "brief:d", kind: "done" }), card("Merge #12", { id: "brief:off", workspaceId: "off" })];
  const found = openAsks([w, off, quiet], cards, () => true, new Set(["workspace"]));
  assert.deepEqual(found.map(a => a.id), ["workspace/Q1", "workspace/Q2", "workspace/Q3", "workspace/Q4", "card:main-agent/brief:t1"]);
  assert.deepEqual(found.map(a => a.taskDropped), [false, false, false, true, false], "a done task may leave its question standing; one dropped takes it along");
  assert.deepEqual(found.map(a => a.mirror), [false, true, false, false, false]);
  assert.ok(found.every(a => a.held === "running"));
  assert.equal(openAsks([ws([ask("Q1", "Merge #12")], { important: { at: ago(1), by: "developer" } })], [], () => true, new Set())[0]!.held, "important");
});

test("a question whose task was marked done stays; one whose task was dropped as not needed closes and says so", async t => {
  const task = (id: string, status: string) => ({ id, title: "Name the parcel page", status, kind: "agent", revision: 1, afterPrs: [], evidence: null }) as never;
  const w = ws([ask("Q1", "Which name goes on the page?", { taskId: "t1" }), ask("Q2", "Which color?", { taskId: "t2" })], { obligations: [task("t1", "done"), task("t2", "waived")] });
  const f = await worker(t, { workspaces: [w] });
  await f.asks.pass();
  assert.equal(isOpen(w.questions[0]!), true);
  assert.equal(closedLine(w.questions[1]!), "Closed by Follow-up · Its task was dropped as not needed");
});

const old = (id: string, over: Record<string, unknown> = {}) => ask(id, "Pick a color", { askedAt: ago(20), ...over });
const moved = (w: Workspace) => w.questions.filter(q => q.quiet).map(q => q.id);

test("an old ask nobody is on moves to Still needed?, and back when its agent is there again or the dry run is on", async t => {
  const w = ws([old("Q1"), ask("Q2", "Pick a size"), old("Q3", { title: "Check production after #12 merged" })]);
  const f = await worker(t, { workspaces: [w], dryRun: true, loaded: false, prs: { "acme/app#12": { ...merged(), openedAt: ago(30) } } });
  await f.asks.pass(); assert.deepEqual(moved(w), [], "only logged in the dry run");
  f.w.dryRun = false; await f.asks.pass();
  assert.deepEqual(moved(w), ["Q1", "Q3"]);
  assert.ok(w.questions.every(isOpen), "moved, never closed");
  assert.equal(w.questions[0]!.quiet!.why, undefined); assert.match(w.questions[2]!.quiet!.why!, /^#12 merged, but/);
  f.w.dryRun = true; await f.asks.pass(); assert.deepEqual(moved(w), [], "turned back on, every ask is back in Needs you");
  const back = await worker(t, { workspaces: [ws([old("Q1", { quiet: { at: ago(1) } })])], loaded: true });
  await back.asks.pass(); assert.equal((await back.log())[0]!.event, "kept");
});

test("important, about something running, or in Later: it never moves by age", async t => {
  const cases: [Partial<Workspace>, Record<string, unknown>, Set<string>][] = [[{ important: { at: ago(1), by: "developer" } } as never, {}, new Set()], [{ runtimeBusy: true }, {}, new Set()],
    [{}, { later: { until: ago(-2), at: ago(1), by: "developer" } }, new Set()], [{}, {}, new Set(["main-agent"])], [{ snooze: { until: ago(-2), at: ago(1), keys: [] } }, {}, new Set()]];
  for (const [over, q, later] of cases) {
    const w = ws([old("Q1", q)], over), f = await worker(t, { workspaces: [w], loaded: false, later });
    await f.asks.pass(); assert.deepEqual(moved(w), []);
  }
});

test("while the row is hidden no new ask moves into it; the ones in it stay, and the rest follow once it shows again", async t => {
  const w = ws([old("Q1"), ask("Q2", "Which color?", { askedAt: ago(10) })]), cards = [{ ...card("Pick a color", { at: ago(10) }), loaded: false }];
  const f = await worker(t, { workspaces: [w], cards, loaded: false });
  await f.asks.pass(); assert.deepEqual(moved(w), ["Q1"]);
  f.w.hidden = true;
  await f.asks.pass(clock + 5 * DAY);
  assert.deepEqual(moved(w), ["Q1"], "Q2 turned old meanwhile and stays in Needs you"); assert.equal(cards[0]!.brief.quiet, undefined);
  f.w.hidden = false;
  await f.make().pass(clock + 14 * DAY);
  assert.deepEqual(moved(w), ["Q1", "Q2"]); assert.ok(cards[0]!.brief.quiet);
});

test("hidden for its two weeks, then back by itself: every open ask is in Needs you or counted on the row, never neither", async t => {
  const task = { id: "t1", title: "Send the parcels", status: "waiting", kind: "agent", revision: 1, afterPrs: [], evidence: null, updatedAt: ago(30) };
  const w = ws([old("Q1"), old("Q2", { taskId: "t1" }), ask("Q3", "Which size?", { askedAt: ago(3) }), old("Q4")], { obligations: [task] } as unknown as Partial<Workspace>);
  const cards = [{ ...card("Pick a color", { at: ago(20) }), loaded: false }];
  const f = await worker(t, { workspaces: [w], cards, loaded: false });
  const saved = hideStillNeeded(stillNeededValues(null, clock), "2w", clock);
  const at = async (now: number, pass = true) => {
    f.w.hidden = !!stillNeededValues(saved, now).still_needed_hidden_until;
    if (pass) await f.make().pass(now);
    const row = await stillNeededRow(stillNeededValues(saved, now), now, async () => ({ workspaces: [w], landedLive: false, cards: cards.map(c => ({ agentId: c.agentId, title: "Parcels", brief: c.brief })), asksLive: true }));
    // A closed agent's card older than three days is in Home's Older fold, still answerable there.
    const c = cards[0]!.brief, inbox = { status: "closed", workspaceId: null, workspaceTitle: null, needs: { since: c.at, reasons: [{ reason: "finished", at: c.at, detail: "" }] }, brief: { ...c, quiet: !!c.quiet } };
    const needs = [...eligibleNeeds(w, [], now).flatMap(i => i.key.startsWith("question:") ? [i.key.slice(9)] : []), ...(flagFate(inbox as never, now) !== "drop" ? ["card"] : [])].sort();
    const listed = [...(row?.asks ?? []), ...(row?.tasks ?? []).flatMap(x => x.ask ? [x.ask] : [])].map(a => a.questionId ?? "card").sort();
    return { needs, listed, title: row?.title ?? null };
  };
  const all = ["Q1", "Q2", "Q3", "Q4", "card"];
  for (const day of [0, 7, 13.99]) assert.deepEqual(await at(clock + day * DAY), { needs: all, listed: [], title: null }, `hidden, day ${day}: all of them where they were`);
  // Answered where it always stood, while the row is hidden.
  Object.assign(w.questions[3]!, { answer: { choice: "Blue", at: ago(-13), by: "developer", delivery: { state: "sent", to: "main-agent", messageId: null, at: ago(-13) } } });
  const open = all.filter(x => x !== "Q4");
  // The two weeks end with nobody pressing anything: until the next pass nothing has moved.
  assert.deepEqual(await at(clock + 14 * DAY, false), { needs: open, listed: [], title: "1 task: still needed?" });
  assert.deepEqual(await at(clock + 14 * DAY), { needs: [], listed: open, title: "3 asks and 1 task: still needed?" }, "the ask about the task is counted as that task");
});

test("Keep puts it back in Needs you, and it is asked about again after another period", async t => {
  const w = ws([old("Q1")]), f = await worker(t, { workspaces: [w], loaded: false });
  await f.asks.pass(); await f.asks.keep("workspace/Q1");
  assert.deepEqual(moved(w), [], "at once"); await f.make().pass(); assert.deepEqual(moved(w), [], "after a restart too");
  // A pass that doesn't see it (unfollowed for a while) doesn't forget the Keep.
  w.enable_tracking = false; await f.make().pass(clock + 5 * DAY); w.enable_tracking = true;
  await f.make().pass(clock + 13 * DAY); assert.deepEqual(moved(w), []);
  await f.asks.pass(clock + 14 * DAY); assert.deepEqual(moved(w), ["Q1"]);
});

test("a blocked task's own question moves only with its task and never closes alone; a card of questions moves with all of them or not at all", async t => {
  const w = ws([old("Q1", { title: "Merge #12", taskId: "t1", taskRevision: 1 }), old("Q2", { taskId: "t2", taskRevision: 1 }), old("Q3", { taskId: "t3", taskRevision: 1 }), old("Q4")]);
  const cards = [card("Two things", { id: "brief:a", questionIds: ["Q2", "Q4"] }), card("One is new", { id: "brief:b", questionIds: ["Q3", "Q4"] }), card("Pick a color", { id: "brief:c", at: ago(20) })].map(c => ({ ...c, loaded: false }));
  const f = await worker(t, { workspaces: [w], cards, loaded: false, quietTasks: new Set(["workspace/t1", "workspace/t2"]) });
  await f.asks.pass();
  assert.ok(isOpen(w.questions[0]!)); assert.deepEqual(moved(w), ["Q1"], "Q3 stays, so the cards that share a question with it stay whole"); assert.equal(w.questions[0]!.quiet!.why, undefined, "nothing worth saying is known");
  assert.deepEqual(cards.map(c => !!c.brief.quiet), [false, false, true]);
  cards.splice(1, 1); await f.asks.pass();
  assert.deepEqual(moved(w), ["Q1", "Q2", "Q4"]); assert.deepEqual(cards.map(c => !!c.brief.quiet), [true, true]);
});

test("an ask its agent withdrew meanwhile isn't listed as closed by Follow-up", async t => {
  const w = ws([ask("Q1", "Merge #12")]);
  const f = await worker(t, { workspaces: [w] });
  const real = f.asks as unknown as { deps: { close: (c: AskClose) => Promise<boolean> } };
  const close = real.deps.close;
  real.deps.close = async c => { closeAsk(w.questions[0]!, { at: clock, reason: "Not needed.", by: "main-agent" }); return close(c); };
  await f.asks.pass();
  assert.equal(w.questions[0]!.closed!.reason, "Not needed.");
  assert.deepEqual(await f.asks.closed(), []);
  assert.ok((await f.log()).every(l => l.event !== "close"));
});

test("Undo reopens only what Follow-up or the developer closed", () => {
  const w = ws([ask("Q1", "Merge #12"), ask("Q2", "Merge #13")]);
  closeAsk(w.questions[0]!, { at: clock, reason: "Changed my mind.", by: "main-agent" });
  assert.throws(() => undoDismiss(w, "Q1"), /nothing to undo/);
  w.archived = true; settleArchivedAsks(w, clock);
  assert.throws(() => undoDismiss(w, "Q2"), /nothing to undo/);
});

test("a card closes with its reason and loses its flag; Undo brings both back, unless the agent has moved on", async t => {
  const agent: AgentInfo = { id: "main-agent", workspaceId: "workspace", parentAgentId: null, title: "Main", status: "idle", archivedAt: null, updatedAt: ago(0), lastUserMessageAt: null, requiresAttention: false, attentionReason: null };
  const directory: Directory = { async agents() { return [agent]; }, async workspaces() { return [{ id: "workspace", name: "Parcels" }]; }, async agent() { return agent; }, async tail() { return []; }, async clearAttention() {} };
  const call = { ask: "Merge #12", kind: "action" as const };
  let now = clock;
  const box = testStore(Inbox, await tempDir(t, "outdated-card-"), { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory, now: () => now, guard: async () => null,
    sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false },
    briefs: { async sink() {}, async call() { return { at: now, turnId: "t1", call } as never; }, async pr() { return null; }, async prs() { return []; } } });
  await box.turnStarted(agent, "t1"); await box.turnEnded(agent, { kind: "completed" }, "t1");
  const entry = async () => (await box.store.snapshot()).entries["main-agent"]!;
  const id = (await entry()).brief!.id;
  assert.ok((await entry()).needs);
  now += HOUR;
  await box.apply([{ agentId: "main-agent", event: { type: "ask_ended", briefId: id, why: "#12 merged." } }]);
  assert.equal((await entry()).needs, null);
  assert.equal((await entry()).brief!.outcome, "Closed by Follow-up · #12 merged");
  await box.apply([{ agentId: "main-agent", event: { type: "ask_back", briefId: id } }]);
  assert.equal((await entry()).brief!.state, "open"); assert.equal((await entry()).brief!.outcome, null);
  assert.deepEqual((await entry()).needs!.reasons.map(r => [r.reason, r.detail]), [["finished", "Merge #12"]]);
  // One 210 closed, or one replaced by a newer card, takes no such Undo.
  await box.apply([{ agentId: "main-agent", event: { type: "ask_ended", briefId: id } }, { agentId: "main-agent", event: { type: "ask_back", briefId: id } }]);
  assert.equal((await entry()).brief!.state, "superseded"); assert.equal((await entry()).needs, null);
});

test("the PR reader asks GitHub once per account and leaves out what it can't see", async () => {
  const queries: string[] = [];
  const api = checkedApi({ groups: (repos: string[]) => [repos], graphql: async () => { throw new Error("one query is enough"); }, batch: async (_: string[], query: string) => { queries.push(query); return { data: { r0: { p12: { state: "MERGED", createdAt: ago(9), closedAt: ago(2), title: "Retry the parcel lookup" }, p13: null }, r1: null }, errors: [{ type: "NOT_FOUND" }] }; } });
  const read = await askPrReader(() => api as never)(["acme/app#12", "acme/app#13", "acme/site#4"]);
  assert.equal(queries.length, 1);
  assert.deepEqual([...read.found], [["acme/app#12", { state: "MERGED", endedAt: ago(2), openedAt: ago(9), title: "Retry the parcel lookup" }]]);
  assert.deepEqual(read.failed, []);
  assert.deepEqual((await askPrReader(() => ({ ...api, batch: async () => ({ data: {}, errors: [{ type: "RATE_LIMITED" }] }) }) as never)(["acme/app#12"])).failed, ["acme/app#12"]);
});

test("the PR reader keeps what the other accounts answered when one fails, whichever comes first", async () => {
  for (const down of ["acme/app", "acme/site"]) {
    const api = checkedApi({ groups: (repos: string[]) => repos.map(r => [r]), graphql: async () => { throw new Error("one query is enough"); },
      batch: async ([repo]: string[]) => { if (repo === down) throw new Error("bad credentials"); return { data: { r0: { p4: { state: "MERGED", createdAt: ago(9), closedAt: ago(2) } } } }; } });
    const read = await askPrReader(() => api as never)(["acme/app#4", "acme/site#4"]);
    assert.deepEqual(read.failed, [`${down}#4`]);
    assert.deepEqual([...read.found.keys()], [down === "acme/app" ? "acme/site#4" : "acme/app#4"]);
  }
});

test("a step's card closes when its pull request is closed without merging, whatever its words; another ask about it only when it asks for nothing more", async t => {
  const act = { id: "a1", plan: "p1", letter: "A", tool: "pr_step", args: {}, label: "Mark acme/app#12 ready for review", detail: "", items: [{ key: "acme/app#12", name: "acme/app#12", exact: "ready" }], state: "held" };
  const w = ws([ask("Q1", "Mark acme/app#12 ready for review?", { acts: [act], background: "It follows acme/app#7." }), ask("Q2", "Merge #12"), ask("Q3", "Merge #12, then deploy it")]);
  const f = await worker(t, { workspaces: [w], prs: { "acme/app#12": { ...merged(), state: "CLOSED" } } });
  await f.asks.pass();
  assert.deepEqual(w.questions.map(isOpen), [false, false, true]);
  assert.match(w.questions[0]!.closed!.reason, /#12 was closed/); assert.match(w.questions[1]!.closed!.reason, /#12 closed without merging/);
});

test("a pull request that was closed is read again before an ask closes over it: it can be open again", async t => {
  const w = ws([ask("Q1", "Merge #12 and #13")]), closed = { ...merged(), state: "CLOSED" as const }, open = { state: "OPEN" as const, endedAt: null, openedAt: ago(9) };
  const f = await worker(t, { workspaces: [w], prs: { "acme/app#12": closed, "acme/app#13": open } });
  await f.asks.pass(); assert.equal(isOpen(w.questions[0]!), true);
  // #12 is opened again, and then #13 merges.
  f.w.prs["acme/app#12"] = open; f.w.prs["acme/app#13"] = merged(1);
  await f.asks.pass(clock + DAY + HOUR);
  assert.deepEqual([f.reads.at(-1)!.sort(), isOpen(w.questions[0]!)], [["acme/app#12", "acme/app#13"], true]);
  // Closed for good, but the read fails: what an earlier read said closes nothing.
  f.w.prs["acme/app#12"] = closed; f.w.fail = true;
  await f.asks.pass(clock + 3 * DAY); assert.equal(isOpen(w.questions[0]!), true);
  f.w.fail = false; await f.asks.pass(clock + 4 * DAY); assert.equal(isOpen(w.questions[0]!), false);
});
