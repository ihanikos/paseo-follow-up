import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { testStore, tempDir } from "./support/store-temp-dir";
import { LinearIssues } from "../server/linear-issues";
import { LinearQueue, LinearQueueStore } from "../server/linear-queue";
import { SourceDirectory } from "../server/source-tools";
import { defaultWorkdays } from "../shared/linear-queue";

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
    return reply(s.cut ? page.slice(0, -20) : page);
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
