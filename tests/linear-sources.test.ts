import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { testStore, tempDir } from "./support/store-temp-dir";
import { LinearIssues } from "../server/linear-issues";
import { LinearQueue, LinearQueueStore } from "../server/linear-queue";
import { SourceDirectory } from "../server/source-tools";
import { DispatchService } from "../server/dispatch";
import { BriefSources } from "../server/brief-sources";
import { MorningBriefStore } from "../server/morning-brief";
import { defaultWorkdays, toQueueIssue } from "../shared/linear-queue";
import { toLinearIssue } from "../shared/linear-issues";
import { nobodyNeeds } from "../shared/nobody";
import { sinceBlock } from "../shared/brief-since";
import { dismissRpc } from "../shared/contracts";
import { ISSUES, withPendingIssues } from "../shared/optimistic-removals";

// every-linear-server-feeds-the-queue: the sweep reads every Linear server discovery found, whatever order the host
// lists them in. Fixtures are fictional (linear-a, linear-b, acme-*).

const H = 3_600_000;
const TUE = Date.parse("2026-11-10T07:30:00.000Z");
type Raw = { key: string; org: string; title?: string; priority?: number; state?: string; stateType?: string; assigneeId?: string; creatorId?: string; url?: null };
const raw = (r: Raw) => ({ id: r.key, title: r.title ?? `${r.org} ${r.key}`, priority: { value: r.priority ?? 3, name: "x" }, status: r.state ?? "Todo", statusType: r.stateType ?? "unstarted", team: { name: r.org },
  url: r.url === null ? undefined : `https://linear.app/${r.org}/issue/${r.key}/some-title`, updatedAt: "2026-11-09T10:00:00.000Z", ...(r.assigneeId ? { assigneeId: r.assigneeId } : {}), ...(r.creatorId ? { createdById: r.creatorId } : {}) });

type Server = { issues: Raw[]; viewer?: string; lookups?: Record<string, Raw>; fail?: boolean; pageSize?: number; cut?: boolean };
type Call = { server: string; tool: string; args: Record<string, any> };
const props: Record<string, string[]> = { list_issues: ["assignee", "state", "orderBy", "limit", "fields", "cursor", "query"], get_issue: ["id", "fields"], get_user: ["query"] };

/** One mcpproxy with several separately authenticated Linear servers. `order` is the order it lists them in. */
function proxy(servers: Record<string, Server>, order = Object.keys(servers)) {
  const calls: Call[] = [];
  const host = { calls, order, listings: 0 };
  const run = async (_c: string, args: string[]): Promise<string> => {
    if (args[0] === "tools") {
      host.listings++;
      return JSON.stringify(host.order.flatMap(server_name => Object.entries(props).map(([name, p]) => ({ server_name, name, description: "", annotations: { readOnlyHint: true }, approval_status: "approved", tier: "read",
        schema: { type: "object", properties: Object.fromEntries(p.map(x => [x, x === "limit" ? { type: "integer" } : x === "fields" ? { type: "array", items: { type: "string" } } : { type: "string" }])), required: [] } }))));
    }
    if (args[0] === "upstream") return JSON.stringify(host.order.map(name => ({ name, enabled: true, connected: true, authenticated: true, oauth: null, quarantined: false, tool_count: 3 })));
    const [server, tool] = args.find(a => a.startsWith("--tool-name="))!.slice(12).split(":") as [string, string];
    const a = JSON.parse(args.find(x => x.startsWith("--json_args="))!.slice(12));
    calls.push({ server, tool, args: a });
    const s = servers[server]!;
    if (s.fail) throw new Error(`${server} is down`);
    const reply = (v: unknown) => JSON.stringify({ content: [{ text: typeof v === "string" ? v : JSON.stringify(v) }], isError: false });
    if (tool === "get_user") return reply({ id: s.viewer ?? `${server}-me` });
    if (tool === "get_issue") { const i = s.lookups?.[a.id] ?? s.issues.find(x => x.key === a.id); return reply(i ? raw(i) : "Entity not found"); }
    const mine = s.issues.filter(i => (i.stateType ?? "unstarted") === a.state || !a.state);
    const from = a.cursor ? Number(String(a.cursor).replace(`${server}@`, "")) : 0, size = s.pageSize ?? a.limit;
    assert.ok(!Number.isNaN(from), `${server} got another server's cursor: ${a.cursor}`);
    const page = JSON.stringify({ issues: mine.slice(from, from + size).map(raw), hasNextPage: from + size < mine.length, cursor: `${server}@${from + size}` });
    return reply(s.cut && mine.length ? page.slice(0, -20) : page);
  };
  return Object.assign(host, { run });
}
async function setup(t: TestContext, host: ReturnType<typeof proxy>) {
  const time = { now: TUE };
  const store = testStore(LinearQueueStore, await tempDir(t, "linear-sources-"));
  const tools = new SourceDirectory(host.run, () => time.now);
  const linear = new LinearIssues(tools, () => time.now);
  const queue = new LinearQueue({ store, linear, clock: async () => ({ timeZone: "UTC", workdays: defaultWorkdays("UTC") }), now: () => time.now });
  return { queue, store, time, linear, tools };
}
const urls = (issues: readonly { url: string | null }[]) => issues.map(i => i.url!.split("/").slice(3, 6).join("/").replace("/issue", "")).sort();

for (const order of [["linear-a", "linear-b"], ["linear-b", "linear-a"]]) {
  test(`every-linear-server-feeds-the-queue: two servers' issues are all in the queue and the ranker's input (${order.join(", ")})`, async t => {
    const host = proxy({
      "linear-a": { pageSize: 1, issues: [{ key: "ENG-1", org: "acme-a" }, { key: "ENG-2", org: "acme-a" }] },
      "linear-b": { pageSize: 1, issues: [{ key: "OPS-1", org: "acme-b", priority: 1 }, { key: "OPS-2", org: "acme-b" }, { key: "OPS-3", org: "acme-b" }] },
    }, order);
    const { queue } = await setup(t, host);
    const r = await queue.sweep("morning");
    assert.deepEqual([r.ok, r.complete, r.total], [true, true, 5]);
    const all = ["acme-a/ENG-1", "acme-a/ENG-2", "acme-b/OPS-1", "acme-b/OPS-2", "acme-b/OPS-3"];
    const ranked = await queue.forRanker();
    assert.deepEqual(urls(ranked), all, "AI priority reads both");
    assert.equal(ranked[0].key, "OPS-1", "the urgent one first, whichever server has it");
    const reads = host.calls.length;
    await queue.forRanker();
    assert.equal(host.calls.length, reads, "a second ranking reuses the combined queue");
  });
}

test("every-linear-server-feeds-the-queue: one issue behind two connections counts once; two organizations' ENG-42 are two issues", async t => {
  const host = proxy({
    "linear-a": { issues: [{ key: "ENG-42", org: "acme-a" }, { key: "ENG-7", org: "acme-a" }] },
    "linear-b": { issues: [{ key: "ENG-42", org: "acme-b" }] },
    "linear-c": { issues: [{ key: "ENG-7", org: "acme-a" }] },
  });
  const { queue } = await setup(t, host);
  assert.equal((await queue.sweep("morning")).total, 3);
  assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-42", "acme-a/ENG-7", "acme-b/ENG-42"]);
});

test("every-linear-server-feeds-the-queue: an issue that left is looked up on the connection that listed it, against that connection's viewer", async t => {
  const servers: Record<string, Server> = {
    "linear-a": { issues: [{ key: "ENG-42", org: "acme-a" }], viewer: "alice-a" },
    "linear-b": { issues: [{ key: "ENG-42", org: "acme-b" }, { key: "ENG-43", org: "acme-b" }], viewer: "alice-b" },
  };
  const host = proxy(servers);
  const { queue, time } = await setup(t, host);
  await queue.sweep("morning");
  // ENG-42 was finished in acme-b; the walk missed ENG-43, which is still hers there.
  servers["linear-b"] = { ...servers["linear-b"]!, issues: [], lookups: { "ENG-42": { key: "ENG-42", org: "acme-b", state: "Done", stateType: "completed" }, "ENG-43": { key: "ENG-43", org: "acme-b", assigneeId: "alice-b" } } };
  time.now += H; host.calls.length = 0;
  await queue.sweep("manual");
  assert.deepEqual(host.calls.filter(c => c.tool === "get_issue").map(c => [c.server, c.args.id]).sort(), [["linear-b", "ENG-42"], ["linear-b", "ENG-43"]]);
  assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-42", "acme-b/ENG-43"]);
  const changes = (await queue.view({ since: null })).changes;
  assert.deepEqual(changes.map(c => [c.url!.split("/")[3], c.key, c.left?.cause]), [["acme-b", "ENG-42", "done"]]);
});

test("every-linear-server-feeds-the-queue: a server that fails keeps its last issues while the others refresh", async t => {
  const servers: Record<string, Server> = {
    "linear-a": { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }] },
    "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] },
  };
  const host = proxy(servers);
  const { queue, time } = await setup(t, host);
  await queue.sweep("morning");
  servers["linear-a"] = { issues: [{ key: "ENG-1", org: "acme-a", priority: 1 }, { key: "ENG-2", org: "acme-a" }] };
  servers["linear-b"]!.fail = true;
  time.now += H;
  const r = await queue.sweep("manual");
  assert.deepEqual([r.ok, r.complete], [true, false]);
  assert.match(r.error ?? "", /linear-b/);
  assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-1", "acme-a/ENG-2", "acme-b/OPS-1"]);
  assert.deepEqual((await queue.view({ since: null })).changes.map(c => [c.key, c.kinds.join()]), [["ENG-1", "raised"], ["ENG-2", "new"]], "nothing of linear-b's reads as left");
  // It's back: only what really changed there.
  servers["linear-b"] = { issues: [{ key: "OPS-1", org: "acme-b" }, { key: "OPS-2", org: "acme-b" }] };
  time.now += H;
  assert.equal((await queue.sweep("manual")).complete, true);
  assert.deepEqual((await queue.view({ since: null })).changes.map(c => [c.key, c.kinds.join()]).sort(), [["ENG-1", "raised"], ["ENG-2", "new"], ["OPS-2", "new"]]);
});

test("every-linear-server-feeds-the-queue: a server never read whole joins without its issues reading as new", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }], fail: true } };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-1"]);
  servers["linear-b"]!.fail = false;
  time.now += H;
  assert.equal((await queue.sweep("manual")).complete, true);
  assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-1", "acme-b/OPS-1"]);
  assert.deepEqual((await queue.view({ since: null })).changes, []);
});

test("every-linear-server-feeds-the-queue: a server cut off part way keeps its last whole part; every server failing keeps the snapshot", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }, { key: "OPS-2", org: "acme-b" }] } };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  servers["linear-b"]!.cut = true;
  time.now += H;
  const cut = await queue.sweep("manual");
  assert.deepEqual([cut.ok, cut.complete, cut.total], [true, false, 3]);
  assert.match(cut.error ?? "", /^linear-b: partial/);
  assert.equal((await queue.view({})).status.complete, false, "and the status says the snapshot isn't whole");
  servers["linear-a"]!.fail = servers["linear-b"]!.fail = true;
  time.now += H;
  const down = await queue.sweep("manual");
  assert.equal(down.ok, false);
  assert.match(down.error ?? "", /linear-a: .*linear-b: /);
  const view = await queue.view({ since: null });
  assert.deepEqual([view.counts.all, view.status.stale, view.changes.length], [3, true, 0]);
});

test("every-linear-server-feeds-the-queue: a server the host stops listing keeps its issues while it is set up there; removed, they go without a line each", async t => {
  const host = proxy({ "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } });
  let setUp = ["linear-a", "linear-b"];
  const listed = host.run;
  host.run = async (c, args) => args[0] === "upstream" ? JSON.stringify(setUp.map(name => ({ name, enabled: true, connected: host.order.includes(name) }))) : listed(c, args);
  const { queue, time } = await setup(t, host);
  await queue.sweep("morning");
  host.order = ["linear-a"];
  time.now += H;
  const r = await queue.sweep("manual");
  assert.deepEqual([r.complete, r.total, r.error], [false, 2, "linear-b: Linear isn't connected."]);
  setUp = ["linear-a"];
  time.now += H;
  const gone = await queue.sweep("manual");
  assert.deepEqual([gone.complete, gone.total], [true, 1]);
  assert.deepEqual((await queue.view({ since: null })).changes, []);
});

test("every-linear-server-feeds-the-queue: a server that connects after the first discovery is read by the next sweep", async t => {
  const host = proxy({ "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } }, ["linear-a"]);
  const { queue, time } = await setup(t, host);
  await queue.sweep("morning");
  host.order = ["linear-b", "linear-a"];
  time.now += H;
  assert.equal((await queue.sweep("open")).total, 2);
});

test("every-linear-server-feeds-the-queue: a server turned off in Sources isn't read, and its issues leave quietly", async t => {
  const host = proxy({ "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } });
  const { linear, store, time } = await setup(t, host);
  let off = "";
  const queue = new LinearQueue({ store, linear, clock: async () => ({ timeZone: "UTC", workdays: defaultWorkdays("UTC") }), now: () => time.now, allowed: async () => s => s !== off });
  await queue.sweep("morning");
  off = "linear-b"; time.now += H; host.calls.length = 0;
  const r = await queue.sweep("manual");
  assert.deepEqual([r.complete, r.total], [true, 1]);
  assert.deepEqual([...new Set(host.calls.map(c => c.server))], ["linear-a"]);
  assert.deepEqual((await queue.view({ since: null })).changes, []);
});

test("every-linear-server-feeds-the-queue: a snapshot from before servers were kept carries on: only real changes log", async t => {
  const servers: Record<string, Server> = {
    "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] },
    "linear-b": { issues: [{ key: "OPS-1", org: "acme-b", priority: 1 }, { key: "OPS-3", org: "acme-b" }], lookups: { "OPS-2": { key: "OPS-2", org: "acme-b", state: "Done", stateType: "completed" } } },
  };
  const host = proxy(servers);
  const { queue, store } = await setup(t, host);
  // 2.10 read linear-b alone and kept no server names.
  const old = (key: string) => ({ ...toQueueIssue(toLinearIssue(raw({ key, org: "acme-b" }), true)!) });
  await store.mutate(f => { f.sweeps = [{ at: new Date(TUE - 24 * H).toISOString(), complete: true, pages: 4, issues: { "OPS-1": old("OPS-1"), "OPS-2": old("OPS-2") } }]; });
  await queue.sweep("morning");
  assert.deepEqual((await queue.view({ since: null })).changes.map(c => [c.key, c.kinds.join(), c.left?.cause ?? null]), [["OPS-1", "raised", null], ["OPS-3", "new", null], ["OPS-2", "left", "done"]]);
  assert.deepEqual(host.calls.filter(c => c.tool === "get_issue").map(c => c.server), ["linear-b"]);
});

test("every-linear-server-feeds-the-queue: who opened an issue is told by its own server's viewer, read once each", async t => {
  const host = proxy({ "linear-a": { viewer: "alice-a", issues: [{ key: "ENG-1", org: "acme-a", creatorId: "alice-a" }] }, "linear-b": { viewer: "alice-b", issues: [{ key: "OPS-1", org: "acme-b", creatorId: "alice-a" }] } });
  const { queue, time } = await setup(t, host);
  await queue.sweep("morning"); time.now += H; await queue.sweep("manual");
  assert.equal(host.calls.filter(c => c.tool === "get_user").length, 2);
  assert.deepEqual((await queue.view({})).groups[0].issues.map(i => [i.key, i.openedByYou]), [["ENG-1", true], ["OPS-1", false]]);
});

test("every-linear-server-feeds-the-queue: two organizations' ENG-42 raised together are two Needs-you rows, removed one at a time", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-42", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "ENG-42", org: "acme-b", priority: 4 }] } };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  servers["linear-a"]!.issues[0]!.priority = 1; servers["linear-b"]!.issues[0]!.priority = 2;
  time.now += H; await queue.sweep("manual");
  const rows = async () => nobodyNeeds((await queue.needs()).raised, []);
  assert.deepEqual((await rows()).map(n => [n.ref, n.start?.split("/")[3]]), [["acme-a/ENG-42", "acme-a"], ["acme-b/ENG-42", "acme-b"]]);
  const view = await queue.view({ since: null });
  assert.deepEqual(sinceBlock(view, time.now, "UTC").lines.map(l => l.id), ["acme-a/ENG-42", "acme-b/ENG-42"], "two lines, each with its own id");
  assert.ok(dismissRpc.input.safeParse({ issue: "acme-a/ENG-42" }).success);
  const hidden = withPendingIssues({ needs: await rows() }, { [`${ISSUES}/acme-a/ENG-42`]: { at: 0 } as never });
  assert.deepEqual(hidden.needs.map(n => n.url!.split("/")[3]), ["acme-b"], "the click hides only its own row");
  await queue.dismissRaise("acme-a/ENG-42", false);
  assert.deepEqual((await rows()).map(n => [n.key, n.url!.split("/")[3]]), [["ENG-42", "acme-b"]]);
  await queue.dismissRaise("acme-a/ENG-42", true);
  assert.equal((await rows()).length, 2);
  // A bare key (an agent's dismiss_item) takes both.
  await queue.dismissRaise("ENG-42", false);
  assert.deepEqual(await rows(), []);
});

test("every-linear-server-feeds-the-queue: Dispatch reads a typed key from the first server as before, and a queue issue's link from the server that listed it", async t => {
  const host = proxy({ "linear-a": { issues: [{ key: "ENG-42", org: "acme-a" }] }, "linear-b": { issues: [{ key: "ENG-42", org: "acme-b" }] } });
  const { queue, linear } = await setup(t, host);
  await queue.sweep("morning");
  const link = (await queue.view({})).groups[0].issues[1]!.start!;
  assert.equal((await linear.get("ENG-42"))!.url!.split("/")[3], "acme-a");
  assert.equal((await linear.get("ENG-42", await queue.serverOf("ENG-42", link)))!.url!.split("/")[3], "acme-b");
  // Through Dispatch itself, with and without the description.
  const dispatch = new DispatchService({ linear: { list: (o: object) => linear.list(o), get: async (key: string, url?: string | null) => linear.get(key, url ? await queue.serverOf(key, url) : null) } } as never);
  for (const body of [true, false]) {
    assert.equal((await dispatch.readSource("ENG-42", { body })).url!.split("/")[3], "acme-a");
    assert.equal((await dispatch.readSource(link, { body })).url!.split("/")[3], "acme-b");
  }
});

test("every-linear-server-feeds-the-queue: Settings shows each Linear server's own read", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [], fail: true } };
  const { queue, tools } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  const sources = new BriefSources({ store: testStore(MorningBriefStore, await tempDir(t, "linear-sources-brief-")), tools, deviceZone: () => "UTC", now: () => TUE + H, ranker: async () => ({ lastRunAt: null, health: {}, errors: {} }),
    sweep: () => queue.lastSweep(), githubAccounts: async () => [], probe: async () => {} });
  await sources.check();
  assert.deepEqual((await sources.view()).sources.filter(r => r.recipe === "linear").map(r => [r.server, r.health, r.detail]), [["linear-a", "ok", null], ["linear-b", "failed", "linear-b is down"]]);
});
