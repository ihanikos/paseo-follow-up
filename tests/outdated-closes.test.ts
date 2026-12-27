// an-ask-closes-only-on-a-fact: what Follow-up closes by itself, the reason it gives, the week it is listed and its Undo.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { AgentSettingsStore } from "../server/agent-settings";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { askPrReader, OUTDATED_LOG, OutdatedAsks } from "../server/outdated-asks";
import { settleArchivedAsks, undoDismiss } from "../server/questions";
import { briefSchema, type Brief } from "../shared/brief";
import type { Workspace } from "../shared/model";
import { openAsks, type AskCard, type AskClose, type PrRead } from "../shared/outdated-closes";
import { closeAsk, closedLine, isOpen, questionSchema, type Question } from "../shared/questions";
import { tempDir, testStore } from "./support/store-temp-dir";
import { clock, pr, snapshot, workspace } from "./fixtures";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const ago = (days: number, now = clock) => new Date(now - days * DAY).toISOString();
const ask = (id: string, title: string, over: Record<string, unknown> = {}): Question => questionSchema.parse({ id, title, question: title, options: [], askedBy: "main-agent", askedAt: ago(5), mode: "work-around", ...over });
const ws = (questions: Question[], over: Partial<Workspace> = {}) => workspace({ prs: [], repo: "acme/app", questions, ...over } as Partial<Workspace>);
const card = (title: string, over: Partial<Brief> = {}): AskCard => ({ agentId: "main-agent", loaded: true, brief: briefSchema.parse({ id: "brief:t1", source: "agent", kind: "action", ask: title, at: ago(5), workspaceId: "workspace", sourceLine: null, ...over }) });
const merged = (days = 2): Omit<PrRead, "readAt"> => ({ state: "MERGED", endedAt: ago(days), openedAt: ago(9) });

async function worker(t: TestContext, o: { workspaces: Workspace[]; cards?: AskCard[]; prs?: Record<string, Omit<PrRead, "readAt">>; dryRun?: boolean; loaded?: boolean }) {
  const dir = await tempDir(t, "outdated-asks-");
  const reads: string[][] = [], w = { now: clock, dryRun: o.dryRun ?? false, prs: { "acme/app#12": merged(), ...o.prs } as Record<string, Omit<PrRead, "readAt">>, fail: false };
  const cards = o.cards ?? [];
  const find = (c: AskClose) => o.workspaces.find(x => x.id === c.workspaceId)!;
  const make = () => new OutdatedAsks(dir, {
    snapshot: async () => ({ workspaces: o.workspaces }), settings: async () => ({ dryRun: w.dryRun }), quietDays: async () => 14, now: () => w.now,
    cards: async () => ({ cards, loaded: () => o.loaded ?? true, running: new Set<string>() }),
    readPrs: async keys => { reads.push([...keys]); if (w.fail) throw new Error("offline"); return new Map(keys.flatMap(k => w.prs[k] ? [[k, w.prs[k]!] as const] : [])); },
    close: async c => { const q = find(c)?.questions.find(x => x.id === c.questionId); return !!q && closeAsk(q, { at: c.at, reason: c.reason, by: null, auto: c.rule }); },
    reopen: async c => { undoDismiss(find(c), c.questionId!); },
  });
  const log = async () => (await readFile(join(dir, OUTDATED_LOG), "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l) as { event: string; id: string; rule: string });
  return { ...w, w, reads, log, make, asks: make() };
}

test("it ships in dry run: what it would close is only logged, once", async t => {
  assert.deepEqual(await new AgentSettingsStore(await tempDir(t, "agents-")).outdatedAskSettings(), { dryRun: true }, "on until somebody turns it off");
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

test("which asks it looks at: not a blocked task's own, one a done task left, a card made of questions, or an archived workspace's", () => {
  const task = (id: string, status: string) => ({ id, title: "Name the parcel page", status, kind: "agent", revision: 1, afterPrs: [], evidence: null }) as never;
  const w = ws([ask("Q1", "Merge #12"), ask("Q2", "Merge #12", { taskId: "t1", taskRevision: 1 }), ask("Q3", "Which name?", { taskId: "t2" }), ask("Q4", "Which color?", { taskId: "t3" })],
    { obligations: [task("t1", "blocked"), task("t2", "done"), task("t3", "waived")] });
  const off = ws([ask("Q1", "Merge #12")], { id: "off", archived: true }), quiet = ws([ask("Q1", "Merge #12")], { id: "quiet", enable_tracking: false });
  const cards = [card("Merge #12"), card("Pick one", { id: "brief:q", questionIds: ["Q1"] }), card("Done", { id: "brief:d", kind: "done" }), card("Merge #12", { id: "brief:off", workspaceId: "off" })];
  const found = openAsks([w, off, quiet], cards, () => true, new Set(["workspace"]));
  assert.deepEqual(found.map(a => a.id), ["workspace/Q1", "workspace/Q3", "workspace/Q4", "card:main-agent/brief:t1"]);
  assert.deepEqual(found.map(a => a.taskDropped), [false, false, true, false], "a done task may leave its question standing; one dropped takes it along");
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
  const api = { groups: (repos: string[]) => [repos], graphql: async () => { throw new Error("one query is enough"); }, batch: async (_: string[], query: string) => { queries.push(query); return { data: { r0: { p12: { state: "MERGED", createdAt: ago(9), closedAt: ago(2) }, p13: null }, r1: null }, errors: [{ type: "NOT_FOUND" }] }; } };
  const read = await askPrReader(() => api as never)(["acme/app#12", "acme/app#13", "acme/site#4"]);
  assert.equal(queries.length, 1);
  assert.deepEqual([...read], [["acme/app#12", { state: "MERGED", endedAt: ago(2), openedAt: ago(9) }]]);
  await assert.rejects(askPrReader(() => ({ ...api, batch: async () => ({ data: {}, errors: [{ type: "RATE_LIMITED" }] }) }) as never)(["acme/app#12"]));
});
