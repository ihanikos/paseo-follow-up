import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { AgentRecords, ARCHIVED_FRESH_MS, RECORDS_FRESH_MS } from "../server/agent-records";
import { chatTail, TAIL_PAGES_MAX, type TailPage } from "../server/chat-tail";
import { chatFile } from "../server/archive-review-digest";
import { developerTurns } from "../server/start-workspace";
import { theirMessages } from "../server/their-word-gate";
import { daemonDirectory } from "../server/inbox-directory";
import { DaemonDirectory } from "../server/directory";
import { typedId } from "./support/typed";

/**
 * Follow-up on Paseo 0.22.4 and 0.23.0 alike: an agent's record comes from Paseo, never its files
 * (paseo-s-records-come-from-paseo), and a short page is not the chat's start (a-short-page-is-not-the-start).
 */
type Row = { id: string; provider: string; cwd: string; workspaceId: string; createdAt: string; archivedAt: string | null; persistence: unknown };
const row = (n: number, patch: Partial<Row> = {}): Row => ({ id: `agent-${n}`, provider: "claude", cwd: `/work/${n}`, workspaceId: `w${n}`, createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(), archivedAt: null, persistence: { sessionId: `sess-${n}`, metadata: { mcpServers: "invented-secret-value" } }, ...patch });
const archived = (n: number, at = n) => row(n, { archivedAt: new Date(1_710_000_000_000 + at * 1000).toISOString() });

/** What fetch_agents and fetch_agent do; `features` is what the daemon says it can (0.22.4 and 0.23.0 say both). */
function paseo(rows: Row[], features: Record<string, boolean> = { archivedAgentsFilter: true, backgroundWorkspaces: true }) {
  const calls: any[] = []; const single: string[] = [];
  const world = { rows, down: false, now: 0, calls, single };
  const client = {
    getLastServerInfoMessage: () => ({ features }),
    fetchAgent: async (id: string) => { single.push(id); if (world.down) throw new Error("Paseo is not answering"); const agent = world.rows.find(r => r.id.startsWith(id)); return agent ? { agent } : null; },
    fetchAgents: async (o: any) => {
      calls.push(o);
      if (world.down) throw new Error("Paseo is not answering");
      assert.ok(o.page.limit <= 200, "Paseo refuses a larger page");
      if (o.includeBackground) assert.ok(features.backgroundWorkspaces, "an older Paseo refuses includeBackground");
      if (o.filter?.archivedOnly || o.sort?.some((s: any) => s.key === "archived_at")) assert.ok(features.archivedAgentsFilter, "an older Paseo refuses the archived list");
      const key = o.sort[0].key === "archived_at" ? "archivedAt" as const : "createdAt" as const;
      const all = world.rows.filter(r => o.filter?.archivedOnly ? r.archivedAt : o.filter?.includeArchived || !r.archivedAt).sort((a, b) => b[key]!.localeCompare(a[key]!));
      const from = Number(o.page.cursor ?? 0), next = from + o.page.limit;
      return { entries: all.slice(from, next).map(agent => ({ agent })), pageInfo: { hasMore: next < all.length, nextCursor: next < all.length ? String(next) : null } };
    },
  };
  // The history request answers the same for these questions; Paseo 0.23 reads only the page's agents for it.
  const history: any[] = []; const { fetchAgents } = client;
  Object.assign(client, { fetchAgentHistory: async (o: any) => { history.push(o); assert.equal(o.includeBackground, undefined, "the history request takes it in its filter"); return fetchAgents(o); } });
  const cached = new Map<string, unknown>();
  const records = new AgentRecords({ connect: (async (work: (c: unknown) => unknown) => work(client)) as never, directory: { cached: (id: string) => cached.get(id) } as never, now: () => world.now });
  return Object.assign(world, { records, cached, history });
}

for (const [version, features] of [["0.22.4 and 0.23.0", undefined], ["a Paseo without the archived list", {}]] as const) {
  test(`paseo-s-records-come-from-paseo: every agent, archived ones too, from a few pages (${version})`, async () => {
    const f = paseo([...Array.from({ length: 250 }, (_, i) => row(i)), ...Array.from({ length: 600 }, (_, i) => archived(1000 + i))], features);
    const [all, same] = await Promise.all([f.records.all(), f.records.all()]);
    assert.equal(all.size, 250 + 600);
    assert.equal(all, same, "readers at the same time share one list");
    assert.deepEqual(all.get("agent-1003"), { id: "agent-1003", provider: "claude", cwd: "/work/1003", workspaceId: "w1003", persistence: { sessionId: "sess-1003", nativeHandle: null } }, "and nothing of its launch settings");
    assert.ok(f.calls.length <= 6, `${f.calls.length} pages`);
    assert.deepEqual(f.single, [], "never once per agent");
  });
}
test("paseo-s-records-come-from-paseo: a minute's list serves everybody, and a later one lists only newly archived agents", async () => {
  const f = paseo([row(1), row(2), ...Array.from({ length: 600 }, (_, i) => archived(1000 + i))]);
  await f.records.all(); f.calls.length = 0;
  f.now = RECORDS_FRESH_MS - 1; await f.records.all(); assert.equal(f.calls.length, 0);
  f.now = ARCHIVED_FRESH_MS; f.rows = f.rows.map(r => r.id === "agent-2" ? archived(2, 5000) : r.id === "agent-1003" ? { ...r, archivedAt: null } : r);
  const all = await f.records.all();
  assert.equal(f.calls.length, 2, "one page of each");
  assert.ok(all.get("agent-2")); assert.ok(all.get("agent-1003"), "unarchived again");
  assert.equal(all.size, 602);
});
test("paseo-s-records-come-from-paseo: archived agents are asked for in the history request, every ten minutes, and nobody is lost between", async () => {
  const f = paseo([row(1), row(2), row(3), ...Array.from({ length: 600 }, (_, i) => archived(1000 + i))]);
  await f.records.all();
  assert.equal(f.history.length, 3); assert.deepEqual(f.history[0].filter, { archivedOnly: true, includeBackground: true });
  assert.equal(f.calls.length - f.history.length, 1, "fetch_agents never lists archived agents: it would build every one");
  f.now = RECORDS_FRESH_MS; f.history.length = 0;
  f.rows = [...f.rows.filter(r => r.id !== "agent-3").map(r => r.id === "agent-2" ? { ...archived(2, 5000), cwd: "/moved" } : r), archived(4, 6000)];
  const all = await f.records.all();
  assert.equal(f.history.length, 0, "not again a minute later");
  assert.equal(all.get("agent-2")?.cwd, "/work/2", "an agent that left the list keeps the record it had");
  assert.equal((await f.records.known("agent-2"))?.cwd, "/moved", "a reader of that one agent asks Paseo");
  assert.equal(await f.records.known("agent-3"), null, "gone is gone"); assert.equal((await f.records.known("agent-4"))?.id, "agent-4", "an id nobody knows is asked for by itself");
  assert.deepEqual(f.single, ["agent-2", "agent-3", "agent-4"]);
  // The titles a report hides need them all, now.
  f.rows = f.rows.map(r => r.id === "agent-4" ? { ...r, title: "Synthetic title" } as Row : r);
  assert.deepEqual(await f.records.titles("w4"), ["Synthetic title"]); assert.equal(f.history.length, 1); assert.equal(f.history[0].page.limit, 20, "a small page: few were archived since");
  assert.equal((await f.records.all()).has("agent-3"), false);
});
test("paseo-s-records-come-from-paseo: couldn't read throws, there is none is null", async () => {
  const f = paseo([row(1), archived(2)]);
  f.down = true;
  for (const read of [() => f.records.all(), () => f.records.known("agent-1"), () => f.records.one("agent-1")]) await assert.rejects(read(), /not answering/);
  f.down = false;
  assert.equal((await f.records.known("agent-2"))?.cwd, "/work/2", "a failed list isn't kept");
  assert.equal(await f.records.known("agent-9"), null);
  assert.equal(await f.records.one("agent"), null, "Paseo also answers to the start of an id");
  assert.equal(await f.records.one("../agent-1"), null);
});
test("paseo-s-records-come-from-paseo: a pass over many agents asks for a list, not for each", async () => {
  const f = paseo(Array.from({ length: 150 }, (_, i) => row(i)));
  f.cached.set("agent-0", row(0));
  assert.equal((await f.records.known("agent-0"))?.persistence?.sessionId, "sess-0"); assert.equal(f.calls.length, 0, "the directory's row needs no request");
  for (let i = 0; i < 150; i++) assert.ok(await f.records.known(`agent-${i}`));
  assert.equal(f.calls.length, 2); assert.deepEqual(f.single, []);
});
test("paseo-s-records-come-from-paseo: the archive review's chat file tells no chat from no answer", async () => {
  const f = paseo([]);
  assert.equal(await chatFile(f.records.known)("agent-1"), null);
  f.down = true; f.now = RECORDS_FRESH_MS;
  await assert.rejects(chatFile(f.records.known)("agent-1"), /not answering/);
});

/** Paseo's own files and folders, by the names it gives them. Recovery before 0.23 is the one reader (server/recovery-config.ts). */
test("paseo-s-records-come-from-paseo: no server file reads Paseo's agents, workspaces or database", async () => {
  const root = join(import.meta.dirname, "..");
  const files = ["index.server.ts", ...(await readdir(join(root, "server"), { recursive: true })).filter(f => /\.(ts|mjs)$/.test(f) && !f.endsWith("-source.ts")).map(f => `server/${f}`)];
  const own = /(?:join|resolve)\([^)\n]*["'`](?:agents|agents\.migrated|workspaces\.json|projects\.json|paseo\.db|projects\/(?:workspaces|projects)\.json)["'`/]|paseo\.db|agents\.migrated/;
  const found: string[] = [];
  for (const file of files) for (const line of (await readFile(join(root, file), "utf8")).split("\n")) if (own.test(line)) found.push(`${file}: ${line.trim().slice(0, 120)}`);
  assert.deepEqual(found.map(f => f.split(":")[0]), ["server/recovery-config.ts"], found.join("\n"));
});

/** A chat behind Paseo's pager: at most `cap` rows a page, however many were asked for. */
function chat(items: unknown[], cap: number, options: { timestamp?: string } = {}) {
  const asked: any[] = [];
  const refetch = async (o: any): Promise<TailPage> => {
    asked.push(o);
    const end = o.cursor ? o.cursor.seq : items.length, from = Math.max(0, end - Math.min(o.limit, cap));
    return { entries: items.slice(from, end).map((item, i) => ({ seqStart: from + i, item, ...options })), hasOlder: from > 0, startCursor: from < end ? { epoch: "e1", seq: from } : null };
  };
  return { refetch, asked };
}
const work = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "tool_call", name: "Read", callId: `c${i}` }));

test("a-short-page-is-not-the-start: a tail is read back until it holds what was asked, and says whether it reaches the start", async () => {
  const items = work(600);
  for (const [cap, limit, rows, start, pages] of [[2000, 400, 400, false, 1], [200, 400, 400, false, 2], [200, 700, 600, true, 3], [2000, 700, 600, true, 1], [35, 140, 140, false, 4]] as const) {
    const c = chat(items, cap), tail = await chatTail(c.refetch, limit);
    assert.deepEqual([tail.entries.length, tail.start, c.asked.length], [rows, start, pages], `${cap} a page, ${limit} asked`);
    assert.deepEqual(tail.entries.map(e => e.seqStart), Array.from({ length: rows }, (_, i) => 600 - rows + i));
  }
  const big = chat(items, 1); assert.equal((await chatTail(big.refetch, 400)).start, false); assert.equal(big.asked.length, TAIL_PAGES_MAX);
  await assert.rejects(chatTail(async () => ({ entries: [], error: "broken" }), 10), /couldn't be read/);
  let n = 0; await assert.rejects(chatTail(async () => n++ ? { entries: [], staleCursor: true } : { entries: [{ seqStart: 5, item: {} }], hasOlder: true, startCursor: { epoch: "e1", seq: 5 } }, 10), /couldn't be read/);
});

const sources = { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false };
const ASK = "Please start a new workspace for the fixture cleanup";
test("a-short-page-is-not-the-start: the developer's ask is found past a long turn, on capped pages too", async () => {
  const items = [{ type: "user_message", messageId: typedId(), text: ASK }, ...work(300)];
  for (const cap of [2000, 200, 35]) {
    const c = chat(items, cap, { timestamp: new Date().toISOString() });
    const turns = await developerTurns(limit => chatTail(c.refetch, limit), "a1", sources, Date.now());
    assert.deepEqual(turns.map(t => t.message), [ASK], `${cap} rows a page`);
  }
  let reads = 0;
  assert.deepEqual(await developerTurns(async () => { reads++; throw new Error("Timeout"); }, "a1", sources, Date.now()), []);
  assert.equal(reads, 1);
});
test("a-short-page-is-not-the-start: every message of a long turn is the developer's, on capped pages too", async () => {
  const now = Date.now();
  const items = [{ type: "assistant_message", text: "Done." }, { type: "user_message", text: "Merge the small one", messageId: `msg_${now}_a1` }, ...work(250), { type: "user_message", text: "and close the other", messageId: `msg_${now}_a2` }];
  for (const cap of [2000, 200, 35]) {
    const c = chat(items, cap, { timestamp: new Date(now).toISOString() });
    const said = await theirMessages(limit => chatTail(c.refetch, limit), "a1", sources, { id: null, at: now - 1000 }, now);
    assert.deepEqual(said.map(s => s.text), ["Merge the small one", "and close the other"], `${cap} rows a page`);
  }
});
test("a-short-page-is-not-the-start: the task linker's read says whether it reached the chat's first item, and never wakes", async () => {
  const c = chat([{ type: "user_message", messageId: typedId(), text: "first" }, ...work(250)], 200);
  let status = "running";
  const client = { fetchAgent: async () => ({ agent: { id: "a1", status } }), fetchAgentTimeline: async (_: string, o: unknown) => c.refetch(o) };
  const connect = (async (w: (x: unknown) => unknown) => w(client)) as never;
  const d = daemonDirectory(new DaemonDirectory(connect), connect);
  const whole = await d.tailToStart("a1", 400);
  assert.deepEqual([whole.items.length, whole.start], [251, true]);
  assert.equal((await d.tailToStart("a1", 240)).start, false);
  status = "closed"; c.asked.length = 0;
  assert.deepEqual(await d.tailToStart("a1", 40), { items: [], start: false }); assert.equal(c.asked.length, 0);
});
