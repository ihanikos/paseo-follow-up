// Invariant 1381.2 (a-hold-is-asked-again-within-the-hour): the time a hold shows can be days away, so it is never the
// only time held work asks for room. Every name, message and number here is invented.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempDir, testStore } from "./support/store-temp-dir";
import { CHAT_TOOLS, DANA, fakeMcpproxy, historyText, testCompass } from "./support/compass-fakes";
import { AiJobs, askAgainAt, HeldError } from "../server/ai-jobs";
import { askSource } from "../server/ask";
import { BriefSources } from "../server/brief-sources";
import { CompassStore } from "../server/compass";
import { MorningBriefStore } from "../server/morning-brief";
import { PriorityStore } from "../server/priorities";
import { Ranker } from "../server/ranker";
import { AgentReader, SourceToolsStore } from "../server/source-hosts";
import { SourceDirectory } from "../server/source-tools";
import { sourceId, type ReadTool } from "../shared/brief-sources";

const START = Date.parse("2026-03-03T09:00:00Z"); // a Tuesday
const MINUTE = 60_000, HOUR = 60 * MINUTE;
const iso = (ms: number) => new Date(ms).toISOString();
const RESET = iso(START + 72 * HOUR), WHY = "Waiting: the Claude account background work uses is at 91% of its weekly limit.";
/** A row: until when, why, and whether no reset is known. */
const SHOWN = [RESET, WHY, false];
const first = (reset: string | null) => reset ? SHOWN : [iso(START + 30 * MINUTE), WHY, true];
const TRACKER = "Acme Tracker";
const EVERY_DAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** A job runner whose Claude account is full for three days, and Codex's has room. */
function world(reply: (prompt: string) => object, reset: string | null = RESET) {
  const w = { now: START, provider: "claude", full: true, fullOn: "claude", reset, why: WHY, asked: 0, ran: [] as string[] };
  const jobs = new AiJobs({ now: () => w.now, runner: async i => { w.ran.push(i.provider); return { text: JSON.stringify(reply(i.prompt)), costUsd: null, inputTokens: 1, outputTokens: 1 }; },
    accountHold: async job => { w.asked++; return w.full && job.provider === w.fullOn ? { why: w.why, until: w.reset } : null; } });
  const role = async () => ({ provider: w.provider, model: null, thinking: null, label: w.provider });
  /** The worker's loop for this long, a pass every ten minutes. */
  const pass = async (tick: () => Promise<unknown>, ms: number) => { for (const end = w.now + ms; w.now < end;) { w.now += 10 * MINUTE; await tick(); } };
  return Object.assign(w, { jobs, role, pass });
}

test("held work asks at its time, and at the latest an hour after it last asked", () => {
  const at = iso(START);
  assert.equal(askAgainAt(RESET, at), START + HOUR);
  assert.equal(askAgainAt(iso(START + 20 * MINUTE), at), START + 20 * MINUTE);
  assert.equal(askAgainAt(at, iso(START + MINUTE)), START + MINUTE + HOUR, "asked since its time: an hour again, not every pass");
  assert.equal(askAgainAt(RESET, null), 0, "kept by a version that didn't say when it asked: now");
});

/** The morning's ask of one source. */
async function asks(t: TestContext, reset: string | null = RESET) {
  const dir = await tempDir(t, "again-ask-"), store = testStore(MorningBriefStore, dir), id = sourceId(TRACKER); let reads = 0;
  const w = world(() => ({ look: [], reads: [{ tool: "list_things", args: {} }], items: [] }), reset);
  const tool: ReadTool = { server: TRACKER, name: "list_things", description: "Lists things", props: [], required: [] };
  const tools = new SourceDirectory(async () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); });
  tools.useAgent({ tools: async () => [tool], read: async () => { reads++; return "[]"; }, listError: () => null,
    upstreams: async () => [{ name: TRACKER, host: "claude", enabled: true, connected: true, authenticated: true, oauth: false, quarantined: false, action: null, summary: null, tools: 1, listed: true }], wantedNow: async () => new Set([TRACKER]) } as unknown as AgentReader);
  await store.mutate(f => { f.sources.on[id] = true; f.sources.asked[id] = { at: iso(START - 24 * HOUR), preview: false, items: [], calls: [], error: null }; });
  let asked = 0;
  const sources = new BriefSources({ store, tools, deviceZone: () => "UTC", now: () => w.now, ranker: async () => null, sweep: async () => null, githubAccounts: async () => ["alice"], probe: async () => {},
    room: async () => w.jobs.hold(await w.role()), ask: (server: string, o: object) => { asked++; return askSource({ tools: { serverTools: async () => [tool], callTool: async () => { reads++; return "[]"; } } as never, jobs: w.jobs, role: w.role }, server, { ...o, now: w.now } as never); } } as never);
  const tick = async () => { await sources.tick(); await sources.settled(); };
  const row = async () => { const r = (await sources.view()).sources.find(x => x.id === id)!; return [r.heldUntil, r.detail, r.heldRetry]; };
  await tick();
  assert.deepEqual(await row(), first(reset)); assert.deepEqual(w.ran, []);
  return { w, tick, row, count: () => ({ asked, reads }) };
}

test("a morning's ask held for three days runs within the hour once its job has room", async t => {
  const { w, tick, row, count } = await asks(t);
  w.provider = "codex"; await w.pass(tick, HOUR);
  assert.equal(count().asked, 2); assert.ok(w.ran.length > 0 && w.ran.every(p => p === "codex")); assert.equal((await row())[0], undefined);
});

test("still held, a morning's ask asks each hour of a day: nothing is read, no model runs, and the time shown stays", async t => {
  const { w, tick, row, count } = await asks(t);
  const before = count(), room = w.asked; await w.pass(tick, 14 * HOUR);
  assert.deepEqual(count(), before); assert.deepEqual(w.ran, []); assert.deepEqual(await row(), SHOWN);
  assert.ok(w.asked - room >= 13 && w.asked - room <= 15, `asked ${w.asked - room} times in 14 hours`);
});

/** A turned-on server whose tools were never listed. */
async function listing(t: TestContext, reset: string | null = RESET) {
  const dir = await tempDir(t, "again-list-"), store = testStore(MorningBriefStore, dir), id = sourceId(TRACKER), w = world(() => ({ loaded: [], calls: [], reply: "{}" }), reset); let lists = 0;
  await store.mutate(f => { f.sources.on[id] = true; });
  const gone = () => Object.assign(new Error("gone"), { code: "ENOENT" }), tools = new SourceDirectory(async () => { throw gone(); }, () => w.now);
  tools.useAgent(new AgentReader({ jobs: w.jobs, store: testStore(SourceToolsStore, dir), claude: "claude", claudeConfigDir: join(dir, "config"), claudeJson: join(dir, "none.json"), gatherMs: 1, now: () => w.now,
    run: async (c, a) => { if (c === "claude" && a[0] === "mcp") { lists++; return `${TRACKER}: https://mcp.example.com/a - ✔ Connected`; } throw gone(); }, role: async () => ({ provider: "claude", model: "haiku" }), wanted: async () => new Set([TRACKER]) }));
  const sources = new BriefSources({ store, tools, deviceZone: () => "UTC", now: () => w.now, ranker: async () => null, sweep: async () => null, githubAccounts: async () => ["alice"], probe: async () => {} } as never);
  const tick = async () => { await sources.tick(); await sources.settled(); };
  const row = async () => { const r = (await sources.view()).sources.find(x => x.id === id)!; return [r.heldUntil, r.detail, r.heldRetry]; };
  await tick(); assert.deepEqual(await row(), first(reset));
  return { w, tick, row, lists: () => lists, sources };
}

test("opening Settings doesn't put off a held listing's next ask", async t => {
  const { w, sources, tick } = await listing(t); await w.pass(tick, 2 * HOUR);
  w.full = false;
  // Settings opened every ten minutes: it only looks.
  await w.pass(async () => { await sources.check(); await tick(); }, 2 * HOUR);
  assert.deepEqual(w.ran, ["claude"]);
});


test("a listing held for three days runs within the hour once there is room", async t => {
  const { w, tick } = await listing(t);
  w.full = false; await w.pass(tick, HOUR); assert.deepEqual(w.ran, ["claude"]);
});

test("still held, a listing asks each hour of a day without asking the CLI for its servers", async t => {
  const { w, tick, row, lists } = await listing(t);
  const before = lists(), room = w.asked; await w.pass(tick, 14 * HOUR);
  assert.equal(lists(), before); assert.deepEqual(w.ran, []); assert.deepEqual(await row(), SHOWN);
  assert.ok(w.asked - room >= 13 && w.asked - room <= 15, `asked ${w.asked - room} times in 14 hours`);
});

/** One conversation Compass reads, with no app open, so no daytime read hides the held one. */
async function place(t: TestContext, reset: string | null = RESET) {
  const dir = await tempDir(t, "again-compass-"), w = world(() => ({ notes: [], retracts: [], nothing: true }), reset); let n = 0;
  const mcp = fakeMcpproxy({ tools: CHAT_TOOLS(), answer: () => historyText([{ by: DANA, name: "Dana", at: "2026-03-03T07:00:00Z", text: "ACME-12 the invoice export matters" }]) });
  const store = testStore(CompassStore, dir);
  const compass = testCompass(dir, { settings: testStore(MorningBriefStore, dir), store, tools: mcp.tools, jobs: w.jobs, role: w.role, clock: async () => ({ timeZone: "UTC", workdays: [...EVERY_DAY] }), sweepAt: async () => "08:00",
    index: async () => ({ workspaces: [], issueWorkspace: () => null }), now: () => w.now, newId: () => `s-again${++n}`, appOpen: () => false });
  await compass.set({ source: { label: "Dana", who: { kind: "person", person: { id: DANA, name: "Dana" } }, places: [{ kind: "conversation", sub: "dm", id: DANA, name: "Dana" }], roles: ["priorities"] } }, "developer");
  await compass.idle(); await store.mutate(f => { f.cursors = {}; f.day = null; f.readDay = null; f.lastRead = null; }); w.ran.length = 0;
  const tick = () => compass.tick(), row = async () => { const p = (await compass.view()).places[`conversation:${DANA}`]; return [p.heldUntil, p.error, p.heldRetry]; };
  await tick(); assert.deepEqual(await row(), first(reset)); assert.deepEqual(w.ran, []);
  return { w, tick, row, compass, reads: () => mcp.calls.filter(c => c.sub === "tool-read").length };
}

test("a Compass place held for three days is read within the hour once its job has room", async t => {
  const { w, tick, row } = await place(t);
  w.provider = "codex"; await w.pass(tick, HOUR); assert.deepEqual(w.ran, ["codex"]); assert.deepEqual(await row(), [null, null, false]);
});

test("still held, a Compass place asks each hour of a day: its chat isn't read, no model runs, the time shown stays", async t => {
  const { w, tick, row, reads } = await place(t);
  const before = reads(), room = w.asked; await w.pass(tick, 14 * HOUR);
  assert.equal(reads(), before); assert.deepEqual(w.ran, []); assert.deepEqual(await row(), SHOWN);
  assert.ok(w.asked - room >= 13 && w.asked - room <= 15, `asked ${w.asked - room} times in 14 hours`);
});

for (const [name, held] of Object.entries({ "a morning's ask": asks, "a listing": listing, "a Compass place": place })) test(`${name} held with no reset known says so, until one is known, and again after`, async t => {
  const { w, tick, row } = await held(t, null);
  w.reset = RESET; await w.pass(tick, 30 * MINUTE); assert.deepEqual(await row(), SHOWN);
  w.reset = null; await w.pass(tick, HOUR); assert.deepEqual(await row(), [iso(w.now + 30 * MINUTE), WHY, true]); assert.deepEqual(w.ran, []);
});

test("whether Compass has AI work: only a source that is on and has a role it reads words for", async t => {
  const { compass } = await place(t); assert.equal(await compass.extracts(), true);
  const [source] = (await compass.view()).settings.sources;
  await compass.set({ source: { ...source!, enabled: false } } as never, "developer"); assert.equal(await compass.extracts(), false);
});

test("a calendar held by the reader's Claude goes on when Claude has room, whatever Summaries runs on", async t => {
  const dir = await tempDir(t, "again-calendar-"), w = world(() => ({ notes: [], retracts: [], nothing: true })); let n = 0, reads = 0;
  const mcp = fakeMcpproxy({ tools: [{ server_name: "agenda", name: "agenda_list_events", description: "List calendar events.", schema: { properties: { timeMin: {}, timeMax: {}, timeZone: {}, calendarId: {} }, required: [] }, annotations: { readOnlyHint: true } }] as never, answer: () => "{\"events\":[]}" });
  // The agent reader on a Claude Code too old to read without a turn: it waits for Claude's own account.
  const reader = async () => w.jobs.hold({ provider: "claude" }), tools = mcp.tools, call = tools.call.bind(tools);
  Object.assign(tools, { host: () => "agent", listingHold: reader, call: async (...a: Parameters<typeof call>) => { const hold = await reader(); if (hold) throw new HeldError(hold); reads++; return call(...a); } });
  const compass = testCompass(dir, { settings: testStore(MorningBriefStore, dir), store: testStore(CompassStore, dir), tools, jobs: w.jobs, role: w.role, clock: async () => ({ timeZone: "UTC", workdays: [...EVERY_DAY] }), sweepAt: async () => "08:00",
    index: async () => ({ workspaces: [], issueWorkspace: () => null }), now: () => w.now, newId: () => `s-cal${++n}`, appOpen: () => false });
  await compass.set({ source: { label: "Calendar", who: { kind: "me" }, places: [{ kind: "calendar", id: "primary", name: "Calendar" }], roles: ["priorities", "deadlines"] } }, "developer");
  await compass.idle(); await compass.tick();
  const row = async () => { const p = (await compass.view()).places["calendar:primary"]; return [p.heldUntil, p.error, p.heldRetry]; };
  assert.deepEqual(await row(), SHOWN); assert.equal(reads, 0); assert.equal(await compass.extracts(), false, "a calendar alone gives the model nothing to read");
  // Claude has room again; the account Summaries runs on has none.
  Object.assign(w, { provider: "codex", fullOn: "codex" }); await w.pass(() => compass.tick(), HOUR);
  assert.deepEqual(await row(), [null, null, false]); assert.equal(reads, 1); assert.deepEqual(w.ran, []);
});

test("AI priority held: a reset that moved closer is shown and kept to", async t => {
  const dir = await tempDir(t, "again-rank-move-"), w = world(() => ({ priorities: [] })), none = async () => []; let reads = 0;
  const ranker = new Ranker({ directory: dir, jobs: w.jobs, priorities: new PriorityStore(dir), workstreams: none, enabled: async () => true, now: () => w.now, log: () => {}, role: async () => ({ ...await w.role(), dailyCap: 9, maxPromptChars: 60_000, cadenceMinutes: 480 }),
    clock: async () => ({ timeZone: "UTC", workdays: [...EVERY_DAY] }), sources: { linear: none, slack: none, github: async () => { reads++; return [{ repo: "example/app", number: 7, title: "Export", url: "https://github.com/example/app/pull/7", author: "bob" }]; }, planning: async () => null } } as never);
  await ranker.tick(); const first = (await ranker.state()).lastRunAt;
  w.why = WHY.replace("91%", "96%"); await w.pass(() => ranker.tick(), HOUR);
  assert.match((await ranker.state()).last!.error!, /at 96% /, "the same reset, another reading");
  w.reset = iso(START + 150 * MINUTE); await w.pass(() => ranker.tick(), HOUR);
  const s = await ranker.state(); assert.equal(s.last!.heldUntil, w.reset); assert.match(s.last!.error!, /about 11:30\.$/); assert.equal(s.lastRunAt, first, "asking for room isn't a run");
  w.reset = null; await w.pass(() => ranker.tick(), 30 * MINUTE);
  assert.match((await ranker.state()).last!.error!, / No reset time is known; Follow-up checks again at about 12:00\.$/);
  w.full = false; await w.pass(() => ranker.tick(), 30 * MINUTE); assert.equal(reads, 2, "at 12:00, not an hour after 11:30");
});

test("AI priority first held with no reset known says when it checks again, never when it goes on", async t => {
  const dir = await tempDir(t, "again-rank-unknown-"), w = world(() => ({ priorities: [] }), null), none = async () => [];
  const ranker = new Ranker({ directory: dir, jobs: w.jobs, priorities: new PriorityStore(dir), workstreams: none, enabled: async () => true, now: () => w.now, log: () => {}, role: async () => ({ ...await w.role(), dailyCap: 9, maxPromptChars: 60_000, cadenceMinutes: 480 }),
    clock: async () => ({ timeZone: "UTC", workdays: [...EVERY_DAY] }), sources: { linear: none, slack: none, github: async () => [{ repo: "example/app", number: 7, title: "Export", url: "https://github.com/example/app/pull/7", author: "bob" }], planning: async () => null } } as never);
  await ranker.tick();
  assert.equal((await ranker.state()).last!.error, `${WHY} No reset time is known; Follow-up checks again at about 09:30.`);
});

test("AI priority held: a ranking that ends while the hold is being kept isn't undone by it", async t => {
  const dir = await tempDir(t, "again-rank-race-"), w = world(() => ({ priorities: [] })), none = async () => [];
  const ranker = new Ranker({ directory: dir, jobs: w.jobs, priorities: new PriorityStore(dir), workstreams: none, enabled: async () => true, now: () => w.now, log: () => {}, role: async () => ({ ...await w.role(), dailyCap: 9, maxPromptChars: 60_000, cadenceMinutes: 480 }),
    clock: async () => ({ timeZone: "UTC", workdays: [...EVERY_DAY] }), sources: { linear: none, slack: none, github: async () => [{ repo: "example/app", number: 7, title: "Export", url: "https://github.com/example/app/pull/7", author: "bob" }], planning: async () => null } } as never);
  await ranker.tick(); w.now += HOUR;
  // The hold's read of the state is slow: it has the old one in hand while the developer's own ranking runs.
  const state = ranker.state.bind(ranker), hold = w.jobs.hold.bind(w.jobs); let slow = false, go = () => {}, reading = () => {};
  const gate = new Promise<void>(r => { go = r; }), read = new Promise<void>(r => { reading = r; });
  w.jobs.hold = async (...a) => { const h = await hold(...a); w.jobs.hold = hold; slow = true; return h; };
  ranker.state = async () => { const s = await state(); if (slow) { slow = false; reading(); await gate; } return s; };
  const tick = ranker.tick(); await read; w.provider = "codex";
  const run = ranker.run({ trigger: "manual" }); for (let i = 0; i < 300; i++) await new Promise(r => setImmediate(r));
  go(); await Promise.all([tick, run]);
  const s = await state(); assert.deepEqual([s.last!.ok, s.last!.heldUntil, s.lastRunAt], [true, null, iso(w.now)]);
});

test("AI priority held: within the hour it asks again, reading its sources only when there is room", async t => {
  const dir = await tempDir(t, "again-rank-"), w = world(() => ({ priorities: [] })); let reads = 0;
  const none = async () => [], read = async () => { reads++; return [{ repo: "example/app", number: 7, title: "Export", url: "https://github.com/example/app/pull/7", author: "bob" }]; };
  const ranker = new Ranker({ directory: dir, jobs: w.jobs, priorities: new PriorityStore(dir), workstreams: none, enabled: async () => true, now: () => w.now, log: () => {}, role: async () => ({ ...await w.role(), dailyCap: 9, maxPromptChars: 60_000, cadenceMinutes: 480 }),
    clock: async () => ({ timeZone: "UTC", workdays: [...EVERY_DAY] }), sources: { linear: none, slack: none, github: read, planning: async () => null } } as never);
  await ranker.tick(); const said = (await ranker.state()).last!;
  assert.deepEqual([said.skipped, reads, w.ran.length], ["ceiling", 1, 0]);
  await w.pass(() => ranker.tick(), 3 * HOUR);
  assert.equal(reads, 1, "still held: nothing is read between its own runs"); assert.deepEqual((await ranker.state()).last, said);
  w.provider = "codex"; await w.pass(() => ranker.tick(), HOUR);
  assert.ok(w.ran.length > 0 && w.ran.every(p => p === "codex")); assert.equal(reads, 2);
});
