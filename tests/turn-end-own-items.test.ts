import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../server/daemon";
import { daemonDirectory } from "../server/inbox-directory";
import { HistoryCache } from "../server/history-cache";
import { SessionGuard } from "../server/session-guard";
import { TURN_READ_CAP, TurnTimeline } from "../server/turn-timeline";
import { turnEndCheck, type TurnEndInput } from "../server/turn-end";
import { askedElsewhere } from "../shared/ask-shape";
import { turnCalls } from "../shared/turn-checks.mjs";
import { openedPrs } from "../server/submissions";
import { clock } from "./fixtures";
import { rm, tempDir } from "./support/store-temp-dir";

// Invariant a-turn-end-check-reads-only-its-turn. 2026-11-28 walk with a question-board plugin installed (an ACP
// agent, the turn-end event path): a turn whose only call asked the developer through that plugin got Follow-up's sync
// reminder, though the pure check over that turn's items returns null. Paseo's `after` read hands back an entry whole,
// under its first row's seq, whenever any row it collapses is newer than the cursor, so a tool call the turn start read
// `in_progress` came back `completed` at the turn end, and the turn held both copies. The unfinished copy is not an
// ask (an ask counts once it finished), so it counted as a change; the finished one kept the needs_you nudge quiet.

/** Paseo's store as its projection serves it: an entry collapses rows, `after` returns any entry with a newer row. */
function timeline() {
  const epoch = "e1"; let seq = -1;
  const entries: { seqStart: number; rows: number[]; item: Record<string, unknown>; turnId?: string }[] = [];
  const add = (item: Record<string, unknown>, turnId?: string) => { seq++; entries.push({ seqStart: seq, rows: [seq], item, ...(turnId ? { turnId } : {}) }); };
  /** A later row of the same entry (a tool call's lifecycle update): Paseo folds it into the entry it follows. */
  const update = (callId: string, patch: Record<string, unknown>) => {
    const e = entries.find(x => x.item.callId === callId)!; seq++; e.rows.push(seq); e.item = { ...e.item, ...patch };
  };
  const view = (e: (typeof entries)[number]) => ({ seqStart: e.seqStart, item: structuredClone(e.item), ...(e.turnId ? { turnId: e.turnId } : {}) });
  const fetch = async (_id: string, o: { direction: string; cursor?: { epoch: string; seq: number }; limit: number }) => {
    const end = seq >= 0 ? { epoch, seq } : null;
    if (o.direction === "after") {
      const page = entries.filter(e => e.rows.some(r => r > o.cursor!.seq)).map(view);
      return { entries: page, startCursor: null, endCursor: end, epoch, reset: false, hasOlder: true, hasNewer: false, error: null, gap: false, staleCursor: false };
    }
    const page = entries.slice(-o.limit).map(view);
    return { entries: page, startCursor: page.length ? { epoch, seq: page[0]!.seqStart } : null, endCursor: end, epoch, reset: false, hasOlder: entries.length > page.length, error: null, gap: false, staleCursor: false };
  };
  return { add, update, fetch };
}

async function setup(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await tempDir(t, "follow-own-turn-");
  const agent = { id: "acme-acp", workspaceId: "w", provider: "acme-acp", cwd: "/fixture", createdAt: "2026-01-01T00:00:00Z", status: "running", activeTurn: null, labels: {}, lastUserMessageAt: new Date(clock).toISOString(), pendingPermissions: [] } as Agent;
  const tl = timeline();
  const client = {
    fetchAgents: async () => ({ entries: [{ agent }], pageInfo: { hasMore: false, nextCursor: null } }),
    fetchWorkspaces: async () => ({ entries: [{ id: "w", name: "w", projectId: "project" }], pageInfo: { hasMore: false, nextCursor: null } }),
    listProjects: async () => ({ projects: [] }),
    fetchAgent: async () => ({ agent }),
    fetchAgentTimeline: tl.fetch,
  } as unknown as Daemon;
  const connect = (async (work: (c: Daemon) => unknown) => work(client)) as typeof withDaemon;
  const gateway = new PaseoGateway(connect, new SessionGuard(dir), async () => false, new HistoryCache(null), () => clock);
  const turns = new TurnTimeline(() => clock);
  gateway.turnTimeline = turns;
  const directory = daemonDirectory(gateway.directory, connect, turns);
  return { tl, agent, directory, turns };
}

const ask = { title: "Coupons on sale items", question: "Should a coupon apply to items that are already on sale?", options: [{ letter: "A", label: "Never stack" }, { letter: "B", label: "Stack, capped" }] };
const askCall = (status: string) => ({ type: "tool_call", callId: "tc-ask", name: "mcp__paseo__progress_question_ask", status, error: null, detail: { type: "unknown", input: ask, ...(status === "completed" ? { output: { output: "Asked Q1", isError: false } } : {}) } });
const check = (items: readonly unknown[] | null, patch: Partial<TurnEndInput> = {}) => turnEndCheck({
  provider: "acme-acp", entry: { role: "main", workspaceId: "w" }, items, startedAt: clock, syncedAt: null, needsYouAt: null, nudge: true, receipt: {}, now: clock + 5000, ...patch,
});

test("a-turn-end-check-reads-only-its-turn: a call read unfinished at the turn start is one finished call at the turn end", async t => {
  const { tl, directory } = await setup(t);
  // The turn before: Follow-up's own ask, and the reply to its turn-end message.
  tl.add({ type: "user_message", text: "Fixture prompt 1" }, "t1");
  await directory.turnStart!("acme-acp");
  tl.add({ type: "tool_call", callId: "tc-follow", name: "mcp__paseo__follow_ask_question", status: "completed", detail: { type: "unknown", input: ask } }, "t1");
  tl.add({ type: "assistant_message", text: "Asked Q1." }, "t1");
  await directory.turnItems!("acme-acp", "t1");
  // This turn: the ask through another plugin. The turn start's read lands after the call began (a fast agent, a busy
  // worker), so it reads the call unfinished; the call finishes in a later row of the same entry.
  tl.add({ type: "user_message", text: "Ask the developer about coupons" }, "t2");
  tl.add(askCall("in_progress"), "t2");
  await directory.turnStart!("acme-acp");
  tl.update("tc-ask", askCall("completed"));
  tl.add({ type: "assistant_message", text: "Asked Q1 on the board." }, "t2");
  const items = await directory.turnItems!("acme-acp", "t2") as { type: string; status?: string }[];
  const calls = items.filter(i => i.type === "tool_call");
  assert.deepEqual(calls.map(c => c.status), ["completed"], "one copy of the call, the finished one");
  assert.equal((items[0] as { text?: string }).text, "Ask the developer about coupons", "the turn's own prompt first");
  assert.equal(check(items).text, null, "an ask-only turn: no sync reminder and no needs_you nudge");
});

test("a-turn-end-check-reads-only-its-turn: an entry of another turn never reaches this turn's check", async t => {
  const { tl, directory } = await setup(t);
  tl.add({ type: "user_message", text: "Fixture prompt 1" }, "t1");
  await directory.turnStart!("acme-acp");
  tl.add({ type: "assistant_message", text: "Done." }, "t1");
  await directory.turnItems!("acme-acp", "t1");
  tl.add({ type: "user_message", text: "Ask the developer about coupons" }, "t2");
  await directory.turnStart!("acme-acp");
  // A late row of the turn before (its own turn id), written after this turn's prompt.
  tl.add({ type: "tool_call", callId: "tc-late", name: "shell", status: "completed", detail: { type: "shell", command: "npm test" } }, "t1");
  tl.add(askCall("completed"), "t2");
  const items = await directory.turnItems!("acme-acp", "t2") as { callId?: string }[];
  assert.ok(!items.some(i => i.callId === "tc-late"), "the other turn's call is not this turn's");
  assert.equal(check(items).text, null);
  // A second reader of a turn whose read found nothing new gets that turn's read, never another turn's.
  assert.deepEqual(await directory.turnItems!("acme-acp", "t3"), [], "a turn with nothing read is empty, not the last turn");
});

test("a-turn-end-check-reads-only-its-turn: the decision counts each call once, its finished copy deciding", () => {
  const prompt = { type: "user_message", text: "Ask the developer about coupons" };
  // Any reader that hands both copies: the finished ask decides, before or after the unfinished one.
  assert.equal(check([prompt, askCall("in_progress"), askCall("completed")]).text, null);
  assert.equal(check([prompt, askCall("completed"), askCall("in_progress")]).text, null);
  assert.equal(turnCalls([askCall("in_progress"), askCall("completed")]).length, 1);
  assert.ok(askedElsewhere([askCall("completed"), askCall("in_progress")]));
  // A call that changed something still syncs, and an ask that never finished is still no ask.
  const edit = { type: "tool_call", callId: "tc-edit", name: "edit", status: "completed", detail: { type: "edit" } };
  assert.match(check([prompt, askCall("completed"), edit]).text ?? "", /follow_sync_workspace/);
  assert.match(check([prompt, askCall("in_progress")]).text ?? "", /needs_you/, "an unfinished ask didn't reach the developer");
  // Calls without an id stay separate calls.
  assert.equal(turnCalls([edit, { ...edit, callId: undefined }, { ...edit, callId: undefined }]).length, 3);
});

test("a-turn-end-check-reads-only-its-turn: the Stop hook's rule for a changed turn is written down", async () => {
  const hooks = await readFile(new URL("../docs/hooks.md", import.meta.url), "utf8");
  assert.match(hooks, /a-turn-end-check-reads-only-its-turn/);
  assert.match(hooks, /sync-only-after-a-changing-turn/);
});

test("a PR opened before another agent's message joined the turn is in the turn's whole read, however long the turn is", async t => {
  const { tl, directory, turns } = await setup(t);
  const opened: string[][] = []; turns.whole = (_id, items) => { opened.push(openedPrs(items)); };
  tl.add({ type: "user_message", text: "Open the PR" }, "t1");
  await directory.turnStart!("acme-acp");
  tl.add({ type: "tool_call", callId: "tc-open", name: "shell", status: "completed", error: null, detail: { type: "shell", command: "gh pr create", output: "https://github.com/example/app/pull/12\n" } }, "t1");
  tl.add({ type: "tool_call", callId: "paseo-agent-message:m1", name: "agent_message", status: "completed", detail: { type: "unknown", input: {} } }, "t1");
  for (let i = 0; i < 2 * TURN_READ_CAP; i++) tl.add({ type: "assistant_message", text: `Step ${i}` }, "t1");
  const items = await directory.turnItems!("acme-acp", "t1");
  assert.ok(items.length <= TURN_READ_CAP, "its readers still get the end of it");
  assert.deepEqual(opened, [["example/app#12"]]);
});
