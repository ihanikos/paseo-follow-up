/**
 * a-running-command-needs-nobody: from Run until its command asks, fails or stops, an ask is out of Needs you and every
 * count, on every surface, while the workspace shows as working and its card stays with the terminal. Every name is invented.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appendFile, writeFile } from "node:fs/promises";
import { needsYou, liveLine, runningItems } from "../shared/attention";
import { briefAsks } from "../shared/brief";
import { buildHome, homeCounts } from "../shared/home";
import { liveFlag, type InboxRow } from "../shared/inbox";
import { pillState } from "../shared/headline";
import { deckCards, needsSource } from "../shared/catch-up";
import { needsYouBlock } from "../shared/needs-block";
import { needsCount, needsEntries } from "../shared/view-r";
import { workstreams } from "../shared/overseer";
import { doneBadge } from "../shared/row-badges";
import { summary, assistantAsks, obligationSchema, type Workspace } from "../shared/model";
import { closeAsk, deferredNow, questionSchema, runsNow, type Question } from "../shared/questions";
import { stoppedMessage } from "../shared/terminal-run";
import { messageSender } from "../shared/message-sender";
import { BUNDLE_MS, DecisionBundle } from "../server/decision-bundle";
import { TerminalRuns, type RunTerminals } from "../server/terminal-runs";
import { workspace } from "./fixtures";
import { tempDir } from "./support/store-temp-dir";

const NOW = Date.parse("2026-01-05T10:00:00.000Z"), at = new Date(NOW - 60_000).toISOString(), COMMAND = "npm run dev";
type Run = { asks?: boolean } | "failed" | null;
const over = (run: Run) => run === "failed" ? { ran: { code: 1, ms: 1_000, at } } : run ? { running: { terminal: "t1", at, ...run } } : {};
const question = (run: Run): Question => questionSchema.parse({ id: "Q1", title: "Start the dev server", question: "Start the dev server", options: [{ letter: "A", label: "Done", consequence: "Tells the agent it's done." }],
  need: "action", mode: "keep-building", command: COMMAND, askedAt: at, askedBy: "agent-shop", taskId: null, answer: null, closed: null, ...over(run) });
const tracked = (run: Run, asked: boolean): Workspace => workspace({ id: "ws-shop", title: "Shop", mainAgentId: "agent-shop", updatedAt: at, prs: [], obligations: [], questions: asked ? [question(run)] : [] });
/** The agent's row as the worker hands it out: its flag passes through liveFlag. */
const rowOf = (run: Run, asked: boolean): InboxRow => {
  const r = run && run !== "failed" ? { running: true, command: COMMAND, ...(run.asks ? { asks: true } : {}) } : {};
  const live = asked ? { needs: null, brief: null } : liveFlag("idle", { since: at, reasons: [{ reason: "finished", at, detail: "", dedupeKey: "x" }] }, { kind: "action", source: "agent", state: "open", ask: "Start the dev server", questionIds: [], at, ...r });
  return { agentId: "agent-shop", workspaceId: "ws-shop", title: "Main", workspaceTitle: "Shop", multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null, lastActivityAt: at, snooze: null, signedOffAt: null, undoable: false, seq: 1, muteTurn: false, enable_finish_flags: true, ...live } as InboxRow;
};

/** What each surface says about it: whether it is an ask there. */
async function surfaces(t: { after(f: () => unknown): void }, run: Run, asked: boolean) {
  const w = tracked(run, asked), row = rowOf(run, asked), items = needsYou(w, NOW), home = buildHome({ rows: [row], tracked: [w], paseo: [], now: NOW }), rows = home.groups.flatMap(g => g.items);
  const block = needsYouBlock(items, briefAsks(row.brief as never, row) ? { ...(row.brief as object), questionIds: [], running: row.brief!.running ? { asks: row.brief!.asks } : undefined } : null, w);
  // Slack and Telegram: an ask on its way there waits two minutes first (server/decision-bundle.ts).
  const told: string[] = [];
  for (const line of ["slack", "telegram"]) {
    let clock = NOW;
    const waits = new DecisionBundle({ directory: await tempDir(t as never, "runs-quietly-"), now: () => clock, assistant: async () => "assistant-1", row: async () => question(run) as never, tell: async l => { told.push(l); }, direct: async () => undefined });
    t.after(() => waits.stop());
    await waits.add([{ line, route: { chatId: "D1", bot: "A1", replyTo: null }, agentId: "agent-shop", workspaceId: "ws-shop", questionId: "Q1" }] as never); clock += BUNDLE_MS; await waits.look();
  }
  return { row: rows.length === 1 ? { group: rows[0]!.group, line: rows[0]!.line } : rows, drawn: block.cards.length,
    asks: { home: rows.filter(r => r.group === "needs").length, sidebar: homeCounts(home).needs, pill: pillState({ row, items, recent: null, now: NOW }) ? 1 : 0,
      view: needsCount(items, { permissions: 0, brief: null, questions: w.questions }) + (asked ? 0 : block.count), panel: block.count, assistant: workstreams({ rows: [row], tracked: [w], paseo: [], now: NOW, windowMs: 1 } as never).filter(r => r.group === "needs").length,
      its: asked ? assistantAsks({ assistant: w } as never, NOW).length : block.count, lines: asked ? told.length / 2 : block.count,
      catchUp: deckCards({ ...needsSource([row], () => w, NOW), model: home } as never).length, status: summary(w, NOW).status === "needs-you" || !asked && !!row.needs ? 1 : 0 } };
}

test("while the command runs no surface asks for him; when it asks, or fails, every one does", async t => {
  for (const asked of [true, false]) for (const [run, n] of [[null, 1], [{}, 0], [{ asks: true }, 1], ["failed", 1]] as [Run, number][]) {
    const s = await surfaces(t, run, asked), name = `${asked ? "a question" : "a card"}, ${JSON.stringify(run)}`;
    for (const [where, count] of Object.entries(s.asks)) assert.equal(count, n, `${name}: ${where}`);
    assert.equal(s.drawn, 1, `${name}: its card, with the terminal and Stop, stays where it was`);
    if (!n) assert.deepEqual(s.row, { group: "running", line: "Running npm run dev" }, name);
  }
});

test("a card open in Home or the panel follows its command: it is read again when that moves, and stays drawn meanwhile", () => {
  assert.ok(briefAsks({ kind: "action", source: "agent", state: "open" } as never, rowOf({}, false)), "the copy from before Run, under a row that says it runs");
  for (const f of ["home", "panel"]) assert.match(readFileSync(new URL(`../client/${f}.tsx`, import.meta.url), "utf8"), /"home-brief", [\w.]+, row\?\.seq \?\? 0, row\?\.brief\?\.commandAt\]/);
});

test("another ask in the same workspace still counts alone, and comes first", () => {
  const w = { ...tracked({}, true) }; w.questions = [...w.questions, { ...question(null), id: "Q2", title: "Pick a colour", command: undefined }];
  const items = needsYou(w, NOW), block = needsYouBlock(items, null, w);
  assert.deepEqual(block.cards.map(c => c.kind === "question" && [c.questionId, c.expanded, !!c.runs]), [["Q2", true, false], ["Q1", false, true]]); assert.equal(block.count, 1);
  const extra = { permissions: 0, brief: null, questions: w.questions };
  assert.deepEqual([needsEntries(items, extra).length, needsEntries(runningItems(w), extra, true).length], [1, 1]);
});

test("what the agent does leads the row, and the command he started follows it", () => {
  const w = { ...tracked({}, true), runtimeBusy: true }, row = { ...rowOf({}, true), status: "running" } as InboxRow;
  const [only] = buildHome({ rows: [row], tracked: [w], paseo: [], now: NOW }).groups.flatMap(g => g.items);
  assert.equal(only!.group, "running"); assert.match(only!.line, /^\S.* \u00b7 running npm run dev$/i);
  assert.equal(liveLine(tracked({}, true), NOW).text, "Running npm run dev");
});

test("an agent that stopped for the ask waits for the command, not for an answer", () => {
  const w = (run: Run) => { const x = tracked(run, true); x.questions = [{ ...x.questions[0]!, mode: "stop" }]; return x; };
  assert.equal(liveLine(w({}), NOW).text, "Running npm run dev");
  assert.equal(liveLine(w({ asks: true }), NOW).text, "Main agent stopped until you answer Q1", "its command asks, so it is his again");
});

test("a dismissed or answered ask doesn't run, also before the worker cleared its mark", () => {
  const running = { terminal: "t1", at };
  for (const [state, runs] of [["open", true], ["signed", false], ["answered", false], ["superseded", false]] as const) assert.equal(runsNow({ state, running }), runs, state);
  const row = rowOf({}, false); row.brief = { ...row.brief!, state: "signed" };
  assert.ok(!buildHome({ rows: [row], tracked: [tracked(null, false)], paseo: [], now: NOW }).groups.flatMap(g => g.items).some(i => /npm run dev/.test(i.line)), "Home doesn't say it runs");
  assert.equal(runsNow({ ...question({}), closed: { at, reason: "dismissed", by: null } }), false);
});

test("the sidebar never says Finished under a workspace whose card asks, or whose command runs", () => {
  const w = { ...tracked(null, false), finishGit: { at: new Date(NOW).toISOString(), clean: true } } as never as Workspace, done = { ...w, completion: { summary: "Shipped", declaredAt: at } } as Workspace;
  assert.ok(doneBadge(done, NOW, []), "nothing asks"); for (const run of [null, {}, { asks: true }] as Run[]) assert.equal(doneBadge(done, NOW, [rowOf(run, false)]), null);
});

test("a blocked task whose command runs isn't what he owes", () => {
  const w = tracked({}, true), o = obligationSchema.parse({ id: "t1", title: "Start the dev server", status: "blocked", ask: "Start the dev server", coveredBy: "Q1" , evidence: "", afterPrs: [], revision: 1, updatedAt: at, enable_follow_up: false }) as never;
  w.obligations = [o]; assert.equal(summary(w, NOW).status, "handling");
  w.questions = [question({ asks: true })]; assert.equal(summary(w, NOW).status, "needs-you");
});

const b64 = (s: string) => Buffer.from(s).toString("base64");
async function worker(t: { after(f: () => unknown): void }) {
  const dir = join(await tempDir(t as never, "runs-quietly-"), "terminal-runs"), heard: string[] = [], keys: string[] = [], clock = { now: 100_000, up: true }; let made = "";
  const terminals: RunTerminals = { async create(o) { made = o.args[1]!; await writeFile(join(made, "events"), "ready 1 42\n"); return { id: "t1" }; }, ref: () => ({ write: async d => { keys.push(d); return 1; }, async kill() { keys.push("kill"); clock.up = false; } }) };
  const runs = new TerminalRuns(dir, { shell: () => "/bin/bash", asked: async () => true, now: () => clock.now, alive: () => clock.up, terminals: () => terminals, watch: () => ({ look: async () => false, quiet: false }),
    worked: async () => { heard.push("worked"); }, failed: async (_r, e) => { heard.push(`failed ${e.code}`); }, lost: async () => { heard.push("lost"); }, stopped: async () => { heard.push("stopped"); } });
  t.after(() => runs.stop()); const ask = { workspaceId: "ws-shop", command: COMMAND }; await runs.run({ ...ask, cols: 80 }); keys.length = 0;
  const event = (s: string) => appendFile(join(made, "events"), s); await event(`start 100000 ${b64(COMMAND)}\n`);
  return { runs, ask, heard, keys, clock, event };
}

test("Stop is his, whatever the command then reports; a failure, a success and a closed terminal are not", async t => {
  for (const [name, stop, end, heard] of [["a server that ends clean", true, "end 101000 0\n", "stopped"], ["one that ends with an error", true, "end 101000 1\n", "stopped"], ["Ctrl+C typed in its terminal", false, "end 101000 130\n", "stopped"],
    ["a crash", false, "end 101000 1\n", "failed 1"], ["a command that is done", false, "end 101000 0\n", "worked"], ["its terminal closed by itself", false, null, "lost"]] as const) {
    const w = await worker(t); if (stop) { await w.runs.halt(w.ask); assert.deepEqual(w.keys, ["\x03"], name); }
    if (end) await w.event(end); else w.clock.up = false;
    w.clock.now = 101_500; await w.runs.read(); await w.runs.read(); assert.deepEqual(w.heard, [heard], name);
  }
});

test("Stop again closes the terminal, and only once Ctrl+C had its time", async t => {
  const w = await worker(t); await w.runs.halt(w.ask); await w.runs.halt(w.ask); assert.deepEqual(w.keys, ["\x03", "\x03"]);
  w.clock.now += 3_000; await w.runs.halt(w.ask); assert.equal(w.keys.at(-1), "kill"); await w.runs.read(); assert.deepEqual(w.heard, ["stopped"]);
  await assert.rejects(w.runs.halt(w.ask), /doesn't run any more/);
});

test("a stopped command's ask is closed, open to being asked again, and the agent is told so", () => {
  const q = question({}); assert.ok(closeAsk(q, { at: NOW, reason: "you stopped its command", by: null, auto: "stopped" }));
  assert.equal(q.closed!.dismissed, undefined, "a dismissed ask would refuse to be asked again"); assert.equal(deferredNow(q, NOW), false);
  const said = stoppedMessage(COMMAND, 252_000); assert.equal(messageSender(said).kind, "follow-up"); assert.match(said, /stopped the command .* after 4 min 12 s\. It didn't fail\.\nCommand: npm run dev\nYour ask is closed\./);
});
