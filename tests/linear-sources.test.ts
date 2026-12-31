import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testStore, tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";
import { LinearIssues } from "../server/linear-issues";
import { LinearQueue, LinearQueueStore } from "../server/linear-queue";
import { SourceDirectory, SourceOffError } from "../server/source-tools";
import { fleetRowsOutRpc, whySuggestedRpc } from "../shared/contracts";
import { RPC_TOOLS } from "../server/agent-parity";
import { importLinks } from "../shared/workspace-transfer";
import { noteIssueUrl } from "../shared/compass";
import { AgentReader } from "../server/source-hosts";
import { DispatchService } from "../server/dispatch";
import { BriefSources } from "../server/brief-sources";
import { MorningBriefStore } from "../server/morning-brief";
import { defaultWorkdays, toQueueIssue } from "../shared/linear-queue";
import { toLinearIssue } from "../shared/linear-issues";
import { compassSince, nobodyNeeds, suggestions } from "../shared/nobody";
import { compassSettingsSchema, noteSchema, type CompassNote } from "../shared/compass";
import { Compass, CompassStore } from "../server/compass";
import { parseReadTools } from "../shared/brief-sources";
import { mcpproxyText } from "../server/source-tools";
import { sinceBlock } from "../shared/brief-since";
import { dismissRpc } from "../shared/contracts";
import { ISSUES, withPendingIssues } from "../shared/optimistic-removals";
import * as queueWords from "../shared/linear-queue";
import * as dispatchWords from "../shared/dispatch";
import { newRows, retryOf, rowSource } from "../shared/new-view";
import { buildDailyMessage, sinceLines } from "../shared/daily-message";
import { holderOf, issueLink, issueOrg, issueWorkspaces, sourceHolder, type IssueWorkspaceInput } from "../shared/issue-workspace";
import { placeNote, settleNotes } from "../shared/compass";
import { applyCheck, classifyLink, dueChecks, emptyLinkedFile, excludeItem, linkedFileSchema, linkedView, noteCandidate, noteRefs, prIssueLinks, setTeams, unexcludeItem, upsertItem } from "../shared/linked";
import { itemRef, pasteToAdd } from "../shared/linked-display";
import { bundleCounts, exportBundle, parseBundle } from "../shared/workspace-transfer";
import { learnedTeams } from "../shared/dispatch";
import { notStartedFrom, rankPrompt, reasonInputs, stableInputs, workspaceInputs, type RankInputs, type RankWorkstream } from "../shared/ranker";
import { workspaceRefs } from "../shared/linked-extract";
import { LinkedService, LinkedStore, liveLinkedSources } from "../server/linked";
import { localTitles, titleKey } from "../shared/local-titles";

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
async function setup(t: TestContext, host: ReturnType<typeof proxy>, workspaces?: () => Promise<ReturnType<typeof issueWorkspaces>>) {
  const time = { now: TUE };
  const store = testStore(LinearQueueStore, await tempDir(t, "linear-sources-"));
  const tools = new SourceDirectory(host.run, () => time.now);
  const linear = new LinearIssues(tools, () => time.now);
  const queue = new LinearQueue({ store, linear, ...(workspaces ? { workspaces } : {}), clock: async () => ({ timeZone: "UTC", workdays: defaultWorkdays("UTC") }), now: () => time.now });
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
  assert.deepEqual((await rows()).map(n => [n.ref, queueWords.startOf(n).split("/")[3]]), [["acme-a/ENG-42", "acme-a"], ["acme-b/ENG-42", "acme-b"]]);
  const view = await queue.view({ since: null });
  assert.deepEqual(sinceBlock(view, time.now, "UTC").lines.map(l => l.id), ["acme-a/ENG-42", "acme-b/ENG-42"], "two lines, each with its own id");
  assert.ok(dismissRpc.input.safeParse({ issue: "acme-a/ENG-42" }).success);
  // An app of 2.11 starts a row by its `start`, else by its bare key, which the first server answers.
  const olderApp = (i: unknown) => { const x = i as { key: string; start?: string }; return (x.start ?? x.key).split("/")[3]; };
  const day = buildDailyMessage({ now: time.now, timeZone: "UTC", linear: sinceBlock(view, time.now, "UTC").lines, merged: [], reviews: [], cleared: { line: null, titles: [] }, needs: [], others: [], nobody: [], asks: [], meetings: null, chatLabel: null, sources: [], readAt: null, trigger: "morning" } as never);
  for (const list of [view.changes, view.groups.flatMap(g => g.issues), day.since.map(l => l.open)]) assert.deepEqual(list.map(olderApp).sort(), ["acme-a", "acme-b"]);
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
  const link = queueWords.startOf((await queue.view({})).groups[0].issues[1]!);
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

test("every-linear-server-feeds-the-queue: a server whose issue tools want something else is never swept", async t => {
  const host = proxy({ "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] } });
  const listed = host.run;
  const tool = (server_name: string, name: string, inputs: string[], required: string[]) => ({ server_name, name, description: "", annotations: { readOnlyHint: true }, approval_status: "approved", tier: "read",
    schema: { type: "object", properties: Object.fromEntries(inputs.map(p => [p, { type: "string" }])), required } });
  host.run = async (c, args) => args[0] !== "tools" ? listed(c, args) : JSON.stringify([
    tool("code-host", "list_issues", ["owner", "repo", "state", "assignee"], ["owner", "repo"]), tool("code-host", "get_issue", ["owner", "repo", "issue_number"], ["owner", "repo", "issue_number"]),
    tool("forge", "list_issues", ["project_id", "state"], []), tool("forge", "get_issue", ["id"], ["id"]),
    ...JSON.parse(await listed(c, args))]);
  const { queue, linear } = await setup(t, host);
  assert.deepEqual(await linear.servers(), ["linear-a"]);
  const r = await queue.sweep("morning");
  assert.deepEqual([r.complete, r.total, r.error], [true, 1, null]);
  assert.deepEqual([...new Set(host.calls.map(c => c.server))], ["linear-a"]);
});

test("every-linear-server-feeds-the-queue: any tracker with the same tools counts, told apart by its address", async t => {
  const servers: Record<string, Server> = { "tracker-a": { issues: [{ key: "ENG-42", org: "acme" }] }, "tracker-b": { issues: [{ key: "ENG-42", org: "acme" }] }, "tracker-c": { issues: [{ key: "ENG-42", org: "acme" }] } };
  const host = proxy(servers);
  const listed = host.run;
  // a and c are two connections to one tracker; b is another one, with an "acme" of its own.
  host.run = async (c, args) => { const text = await listed(c, args); const on = args.find(a => a.startsWith("--tool-name="))?.slice(12).split(":")[0]; return on ? text.replaceAll("linear.app", on === "tracker-b" ? "issues.example.org" : "tracker.example") : text; };
  const { queue } = await setup(t, host);
  assert.equal((await queue.sweep("morning")).total, 2);
  assert.deepEqual((await queue.forRanker()).map(i => i.source), ["tracker-b", "tracker-a"]);
  assert.deepEqual(["https://linear.app/Acme/issue/ENG-1/x", "https://tracker.example/acme/issue/ENG-1", "https://tracker.example/browse/ENG-1", "https://tracker.example/ENG-1", null].map(issueOrg), ["acme", "tracker.example:acme", "tracker.example", null, null]);
});

test("every-linear-server-feeds-the-queue: a second server costs its own pages and nothing else", async t => {
  const one = proxy({ "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] } });
  const two = proxy({ "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } });
  const reads = [];
  for (const host of [one, two]) {
    const { queue } = await setup(t, host);
    const r = await queue.sweep("morning");
    assert.equal(r.reads, host.calls.length, "every call is counted");
    assert.ok(host.calls.every(c => c.tool === "list_issues"));
    assert.equal(host.listings, 1);
    reads.push(r.reads);
  }
  assert.equal(reads[1], reads[0] * 2);
});

const seen = async (queue: LinearQueue) => (await queue.view({ since: null })).changes.map(c => [c.key, c.kinds.join(), c.left?.cause ?? null]);
const clock = async () => ({ timeZone: "UTC", workdays: defaultWorkdays("UTC") });
/** The same servers behind an MCP endpoint, which lists only what answers. */
const overHttp = (tools: SourceDirectory, host: ReturnType<typeof proxy>) => tools.useHttp({
  endpoint: async () => ({ url: "http://127.0.0.1:1/mcp" }),
  tools: async () => parseReadTools(await host.run("mcpproxy", ["tools"])),
  call: async (server: string, tool: string, args: object) => mcpproxyText(await host.run("mcpproxy", [`--tool-name=${server}:${tool}`, `--json_args=${JSON.stringify(args)}`])),
} as never);

test("every-linear-server-feeds-the-queue: an issue missing from a server never read whole is only not seen, until a whole read says why it left", async t => {
  const servers: Record<string, Server> = {
    "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] },
    "linear-b": { cut: true, issues: [{ key: "OPS-1", org: "acme-b" }, { key: "OPS-2", org: "acme-b" }, { key: "OPS-3", org: "acme-b" }] },
  };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-1", "acme-b/OPS-1", "acme-b/OPS-2", "acme-b/OPS-3"], "what its cut-off page gave");
  servers["linear-b"]!.issues = [{ key: "OPS-2", org: "acme-b" }, { key: "OPS-3", org: "acme-b" }];
  time.now += H;
  assert.equal((await queue.sweep("manual")).complete, false);
  assert.deepEqual(await seen(queue), []);
  servers["linear-b"] = { issues: [{ key: "OPS-3", org: "acme-b" }], lookups: { "OPS-2": { key: "OPS-2", org: "acme-b", state: "Done", stateType: "completed" } } };
  time.now += H;
  assert.equal((await queue.sweep("manual")).complete, true);
  assert.deepEqual(await seen(queue), [["OPS-2", "left", "done"]]);
});

for (const agent of [false, true]) test(`every-linear-server-feeds-the-queue: every server turned off empties the queue, and turned on again nothing reads as new (${agent ? "a host that lists only what's on" : "a host that lists them all"})`, async t => {
  const host = proxy({ "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } });
  const { linear, store, time } = await setup(t, host);
  let on = true;
  const reader = agent ? Object.assign(Object.create(linear), { servers: async () => on ? linear.servers() : [] }) as LinearIssues : linear;
  const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now, allowed: async () => () => on });
  await queue.sweep("morning");
  on = false; time.now += H; host.calls.length = 0;
  const r = await queue.sweep("manual");
  assert.deepEqual([r.ok, r.error], [false, "Linear is turned off in Sources."]);
  assert.equal(host.calls.length, 0);
  const view = await queue.view({ since: null });
  assert.deepEqual([view.counts.all, view.status.sweptAt, view.changes], [0, null, []]);
  await assert.rejects(queue.forRanker(), SourceOffError); // AI priority says off, not failed
  on = true; time.now += H;
  assert.equal((await queue.sweep("manual")).total, 2);
  assert.deepEqual(await seen(queue), []);
});

test("every-linear-server-feeds-the-queue: a server turned off takes its issues along even when the others can't be read", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } };
  const { linear, store, time } = await setup(t, proxy(servers));
  let off = "";
  const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => s => s !== off });
  await queue.sweep("morning");
  off = "linear-a"; servers["linear-b"]!.fail = true; time.now += H;
  assert.equal((await queue.sweep("manual")).ok, false);
  assert.deepEqual(urls(await queue.forRanker()), ["acme-b/OPS-1"]);
});

test("every-linear-server-feeds-the-queue: one of two connections to an account turned off leaves the other's queue as it was", async t => {
  const mine: Server = { viewer: "alice", issues: [{ key: "ENG-1", org: "acme-a", creatorId: "alice" }] };
  const servers: Record<string, Server> = { "linear-a": { ...mine }, "linear-b": { ...mine } };
  const { linear, store, time } = await setup(t, proxy(servers));
  let off = "";
  const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => s => s !== off });
  await queue.sweep("morning");
  off = "linear-a"; servers["linear-b"]!.fail = true; time.now += H;
  await queue.sweep("manual");
  assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-1"]);
  servers["linear-b"]!.fail = false; time.now += H;
  await queue.sweep("manual");
  assert.deepEqual(await seen(queue), []);
});

for (const viewer of ["alice", null]) test(`every-linear-server-feeds-the-queue: a server renamed on the MCP endpoint carries its issues to its new name (${viewer ? "known by the account" : "known by the organization"})`, async t => {
  const by = viewer ? { creatorId: viewer } : {};
  const servers: Record<string, Server> = {
    "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] },
    "linear-b": { viewer: viewer ?? undefined, issues: [{ key: "OPS-1", org: "acme-b", ...by }, { key: "OPS-2", org: "acme-b", ...by }] },
  };
  const host = proxy(servers);
  const { queue, store, time, tools } = await setup(t, host);
  overHttp(tools, host);
  await queue.sweep("morning");
  assert.equal(tools.host(), "http");
  // Known by the account, even an emptied queue says whose it is.
  servers["linear-team"] = { viewer: viewer ?? undefined, issues: viewer ? [] : [{ key: "OPS-1", org: "acme-b" }, { key: "OPS-3", org: "acme-b" }],
    lookups: { "OPS-1": { key: "OPS-1", org: "acme-b", state: "Done", stateType: "completed" }, "OPS-2": { key: "OPS-2", org: "acme-b", state: "Done", stateType: "completed" } } };
  delete servers["linear-b"]; host.order = ["linear-a", "linear-team"];
  time.now += H; host.calls.length = 0;
  const r = await queue.sweep("manual");
  assert.deepEqual([r.complete, r.error, r.total], [true, null, viewer ? 1 : 3]);
  assert.deepEqual(await seen(queue), viewer ? [["OPS-1", "left", "done"], ["OPS-2", "left", "done"]] : [["OPS-3", "new", null], ["OPS-2", "left", "done"]]);
  assert.deepEqual(Object.keys((await store.read()).sources).sort(), ["linear-a", "linear-team"]);
});

test("every-linear-server-feeds-the-queue: a server the MCP endpoint stops naming keeps its issues while nothing says it was renamed", async t => {
  const host = proxy({ "linear-a": { viewer: "alice-a", issues: [{ key: "ENG-1", org: "acme-a", creatorId: "x" }] }, "linear-b": { viewer: "alice-b", issues: [{ key: "OPS-1", org: "acme-b", creatorId: "x" }] } });
  const { queue, time, tools } = await setup(t, host);
  overHttp(tools, host);
  await queue.sweep("morning");
  host.order = ["linear-a"]; time.now += H;
  const r = await queue.sweep("manual");
  assert.deepEqual([r.complete, r.total, r.error], [false, 2, "linear-b: Linear isn't connected."]);
});

test("every-linear-server-feeds-the-queue: a lookup that answers with another organization's issue says nothing about this one", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-42", org: "acme-a" }] } };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  servers["linear-a"] = { issues: [], lookups: { "ENG-42": { key: "ENG-42", org: "acme-b", state: "Done", stateType: "completed" } } };
  time.now += H; await queue.sweep("manual");
  assert.deepEqual(await seen(queue), [["ENG-42", "left", "unknown"]]);
});

test("every-linear-server-feeds-the-queue: Dispatch shows a link's issue only from the link's organization", async t => {
  const { queue, linear } = await setup(t, proxy({ "linear-a": { issues: [{ key: "ENG-42", org: "acme-a" }] } }));
  const dispatch = new DispatchService({ linear: { list: (o: object) => linear.list(o), get: async (key: string, url?: string | null) => linear.get(key, url ? await queue.serverOf(key, url) : null) } } as never);
  const link = "https://linear.app/acme-c/issue/ENG-42/theirs";
  for (const body of [true, false]) {
    const read = await dispatch.readSource(link, { body });
    assert.deepEqual([read.read, read.url, read.title], [false, link, "ENG-42"]);
  }
  // An issue moved to another team answers under its new key.
  const moved = new DispatchService({ linear: { list: async () => ({ status: "ok", issues: [], at: TUE, more: false }), get: async () => toLinearIssue(raw({ key: "OPS-9", org: "acme-c" }), true) } } as never);
  assert.equal((await moved.readSource(link, { body: true })).key, "OPS-9");
});

test("every-linear-server-feeds-the-queue: Retry reads now and answers for its own server", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }], fail: true }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }], fail: true } };
  const host = proxy(servers);
  const { queue, time } = await setup(t, host);
  // A sweep that began before the fix is still running when Retry is pressed: its error isn't the Retry's.
  let release = () => {};
  const held = new Promise<void>(r => { release = r; });
  const run = host.run; let hold = true, reading = false;
  host.run = async (c, args) => { const wait = hold && args[0] === "call"; if (!wait) return run(c, args); reading = true; await held; throw new Error("the old failure"); };
  const { tools } = await setup(t, host);
  const slow = new LinearQueue({ store: testStore(LinearQueueStore, await tempDir(t, "linear-sources-retry-")), linear: new LinearIssues(tools, () => time.now), clock, now: () => time.now });
  const old = slow.sweep("morning");
  await until(() => reading, "the first sweep's read");
  servers["linear-a"]!.fail = false;
  const retry = slow.retry("linear-a");
  hold = false; release();
  assert.equal((await old).ok, false);
  await retry;
  await assert.rejects(slow.retry("linear-b"), { message: "linear-b is down" });
  servers["linear-a"]!.fail = true;
  await assert.rejects(slow.retry("linear-a"), { message: "linear-a is down" }, "its own words, not every server's");
  await assert.rejects(queue.retry("linear-gone"), /isn't connected|linear-a/);
});

// ---------- Compass's asks on two organizations' ENG-42 ----------

const ask = (id: string, org: string | null): CompassNote => noteSchema.parse({ id, source: "s-dana", place: "p", role: "priorities", by: { id: "U1", name: "Dana" }, at: "2026-11-10T06:00:00.000Z", link: org ? `https://linear.app/${org}/issue/ENG-42/x` : "https://chat.example/1",
  quote: "ENG-42 before Thu", what: `${id} ask`, keys: ["ENG-42"], kind: "issue", strength: "high", until: "2026-11-11", untilWords: null, state: "live", match: { issue: "ENG-42", score: 1, how: "key" }, restatedAt: "2026-11-10T06:00:00.000Z" });
const DANA = { id: "s-dana", label: "Dana", who: { kind: "person", person: { id: "U1", name: "Dana" } }, roles: ["priorities"], places: [{ kind: "conversation", id: "C1", name: "launch", sub: "channel" }], enabled: true, enable_needs_you: true };
const raise = (org: string) => ({ key: "ENG-42", title: `${org} ENG-42`, url: `https://linear.app/${org}/issue/ENG-42/x`, priority: 1, priorityBefore: 4, due: null, at: "2026-11-10T07:00:00.000Z" });

test("every-linear-server-feeds-the-queue: a Compass ask sits on its own organization's issue, and one that names only a key on each", async () => {
  const list = suggestions([ask("n-a", "acme-a"), ask("n-b", "acme-b"), ask("n-chat", null)], compassSettingsSchema.parse({ sources: [DANA] }), { now: TUE, clock: await clock(), taken: () => false, removed: new Set() });
  const rows = nobodyNeeds([raise("acme-a"), raise("acme-b")], list);
  assert.deepEqual(rows.map(r => [r.ref, r.reasons.flatMap(x => x.note ?? [])]), [["acme-a/ENG-42", ["n-a"]], ["acme-b/ENG-42", ["n-b"]]], "one ask an issue: of alike ones, the one that links it");
  const alone = suggestions([ask("n-chat", null)], compassSettingsSchema.parse({ sources: [DANA] }), { now: TUE, clock: await clock(), taken: () => false, removed: new Set() });
  assert.deepEqual(nobodyNeeds([raise("acme-a"), raise("acme-b")], alone).map(r => r.reasons.at(-1)!.note), ["n-chat", "n-chat"]);
  // The brief's Since block puts each ask on its own organization's line.
  const change = (org: string) => ({ ...raise(org), kinds: ["raised" as const], dueBefore: null, state: "Todo", stateBefore: "Todo", left: null, workspace: null, line: "" });
  const compass = compassSince([], { settings: compassSettingsSchema.parse({}), since: "2026-11-09T00:00:00.000Z", now: TUE, clock: await clock(), suggestions: list.filter(s => s.note !== "n-chat"), titles: new Map(), lastRead: null });
  const lines = sinceBlock({ since: "2026-11-09T00:00:00.000Z", changes: [change("acme-a"), change("acme-b")], counts: { all: 2 }, compass }, TUE, "UTC").lines;
  assert.deepEqual(lines.map(l => [l.id, /n-[ab] ask/.exec(l.sub ?? "")?.[0]]), [["acme-a/ENG-42", "n-a ask"], ["acme-b/ENG-42", "n-b ask"]]);
  // Only one of them raised: the other's ask is a row of its own, and each Remove names its issue.
  const one = nobodyNeeds([raise("acme-b")], list);
  assert.deepEqual(one.map(r => [r.ref, r.raisedTo, queueWords.startOf(r).split("/")[3]]), [["acme-b/ENG-42", 1, "acme-b"], ["acme-a/ENG-42", null, "acme-a"]]);
});

test("every-linear-server-feeds-the-queue: Remove on one organization's issue leaves the other's Compass asks", async t => {
  const dir = await tempDir(t, "linear-sources-compass-");
  const settings = testStore(MorningBriefStore, dir), store = testStore(CompassStore, dir);
  await settings.mutate(f => { f.compass = compassSettingsSchema.parse({ sources: [DANA] }); });
  await store.mutate(f => { f.notes = [ask("n-a", "acme-a"), ask("n-b", "acme-b"), ask("n-chat", null)]; });
  const compass = new Compass({ settings, store, clock, now: () => TUE, index: async () => ({ workspaces: [], issueWorkspace: () => null }) } as never);
  const removed = async () => (await store.read()).removed.map(r => r.note).sort();
  // Another row still shows the ask that names only the key: it stays there.
  await compass.removeIssue("acme-a/ENG-42", false, [raise("acme-a"), raise("acme-b")].map(r => ({ ...r, ref: queueWords.issueId(r) })));
  assert.deepEqual(await removed(), ["n-a"]);
  await compass.removeIssue("acme-b/ENG-42", false);
  assert.deepEqual(await removed(), ["n-a", "n-b", "n-chat"]);
  await compass.removeIssue("acme-b/ENG-42", true);
  assert.deepEqual(await removed(), ["n-a"]);
  await compass.removeIssue("ENG-42", false);
  assert.deepEqual(await removed(), ["n-a", "n-b", "n-chat"], "a bare key takes every one, as before");
});

// ---------- one name per issue, whatever else is on screen ----------

const change = (org: string) => ({ ...raise(org), kinds: ["raised" as const], dueBefore: null, state: "Todo", stateBefore: "Todo", left: null, workspace: null, line: "" });
const heard = async (...notes: CompassNote[]) => suggestions(notes, compassSettingsSchema.parse({ sources: [DANA] }), { now: TUE, clock: await clock(), taken: () => false, removed: new Set() });
const SINCE = "2026-11-09T00:00:00.000Z";
const LINK = "https://linear.app/acme-b/issue/ENG-42";

test("every-linear-server-feeds-the-queue: trying a dispatch again starts from the link it was started from", () => {
  assert.equal(dispatchWords.againSource({ key: "ENG-42", url: LINK, title: "Retry" }), LINK);
  assert.equal(dispatchWords.againSource({ key: "ENG-42", url: null, title: "ENG-42" }), "ENG-42", "a typed key that was never read");
  assert.equal(dispatchWords.againSource({ key: null, url: null, title: "Fix the export" }), "Fix the export");
});

test("every-linear-server-feeds-the-queue: an issue with a link is started by it, also when no other shares its key", async () => {
  assert.equal(queueWords.startOf(raise("acme-b")), `${LINK}/x`);
  assert.equal(queueWords.startOf({ key: "ENG-42", url: null }), "ENG-42");
  assert.equal(queueWords.startOf({ key: "ENG-42", url: "https://chat.example/1" }), "ENG-42", "a link that isn't an issue's never starts it");
});

test("every-linear-server-feeds-the-queue: a lone Compass ask starts its own organization's issue from Needs you and the day's message", async () => {
  const list = await heard(ask("n-b", "acme-b"));
  const rows = nobodyNeeds([], list);
  const compass = compassSince([], { settings: compassSettingsSchema.parse({}), since: SINCE, now: TUE, clock: await clock(), suggestions: list.map(s => ({ ...s, urgent: false })), titles: new Map(), lastRead: null });
  const [line] = sinceBlock({ since: SINCE, changes: [], counts: { all: 0 }, compass }, TUE, "UTC").lines;
  assert.equal(line!.source, "ENG-42");
  const day = (nobody: typeof rows) => buildDailyMessage({ now: TUE, timeZone: "UTC", linear: [line!], merged: [], reviews: [], cleared: { line: null, titles: [] }, needs: [], others: [], nobody, asks: [], meetings: null, chatLabel: null, sources: [], readAt: null, trigger: "morning" } as never);
  assert.equal(day(rows).actions![0]!.source, LINK);
  const open = day(rows).since[0]!.open as { kind: "issue"; key: string; url: string };
  assert.equal(queueWords.startOf(open), LINK);
});

test("every-linear-server-feeds-the-queue: an action item isn't a main task too, whichever organization's it is", async () => {
  const day = buildDailyMessage({ now: TUE, timeZone: "UTC", linear: [], merged: [], reviews: [], cleared: { line: null, titles: [] }, needs: [], others: [], nobody: nobodyNeeds([raise("acme-a"), raise("acme-b")], []), asks: [], meetings: null, chatLabel: null, sources: [], readAt: null, trigger: "morning" } as never);
  assert.deepEqual([day.actions!.length, day.tasks], [2, []]);
});

test("every-linear-server-feeds-the-queue: New starts a suggestion from its own issue, and a pasted link never lands on another organization's row", async () => {
  const listed = toLinearIssue(raw({ key: "ENG-42", org: "acme-a" }), true)!;
  const [s] = await heard(ask("n-b", "acme-b"));
  const sources = (issues: (typeof listed)[], compass: object[]) => ({ linear: { status: "ok" as const, issues, at: TUE, more: false }, routes: {}, compass } as never);
  assert.equal(rowSource(newRows(sources([], [s!]), "", TUE).rows[0]), LINK);
  const pasted = newRows(sources([listed], []), LINK, TUE);
  assert.deepEqual([pasted.selected, rowSource(pasted.rows[0])], ["pasted", LINK]);
  assert.equal(newRows(sources([listed], []), LINK.replace("acme-b", "acme-a"), TUE).selected, "ENG-42");
});

test("every-linear-server-feeds-the-queue: a link to an issue outside the queue is read from its organization's server", async t => {
  const { queue } = await setup(t, proxy({ "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } }));
  await queue.sweep("morning");
  assert.equal(await queue.serverOf("OPS-9", "https://linear.app/acme-b/issue/OPS-9/x"), "linear-b");
  assert.equal(await queue.serverOf("X-1", "https://linear.app/acme-c/issue/X-1/x"), null);
});

test("every-linear-server-feeds-the-queue: only the issue in Needs you gives up its Since line's actions", () => {
  const lines = sinceBlock({ since: SINCE, changes: [change("acme-a"), change("acme-b")], counts: { all: 2 } }, TUE, "UTC", nobodyNeeds([raise("acme-a")], [])).lines;
  assert.deepEqual(lines.map(l => [l.id, l.source]), [["acme-a/ENG-42", null], ["acme-b/ENG-42", "ENG-42"]]);
});

test("every-linear-server-feeds-the-queue: a row's Undo brings back its own issue, also when it was the last row with its key", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-42", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "ENG-42", org: "acme-b", priority: 4 }] } };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  servers["linear-a"]!.issues[0]!.priority = 1; servers["linear-b"]!.issues[0]!.priority = 1;
  time.now += H; await queue.sweep("manual");
  const rows = async () => nobodyNeeds((await queue.needs()).raised, []);
  const orgs = async () => (await rows()).map(n => n.url!.split("/")[3]);
  const target = (n: { key: string; ref?: string }) => n.ref ?? n.key;
  await queue.dismissRaise(target((await rows()).find(n => n.url!.includes("acme-a"))!), false);
  const [left] = await rows();
  const said = await queue.dismissRaise(target(left!), false);
  assert.deepEqual(await orgs(), []);
  await queue.dismissRaise(target(left!), true);
  assert.deepEqual(await orgs(), ["acme-b"]);
  assert.deepEqual(said, { name: "ENG-42" }, "the toast says the key");
});

test("every-linear-server-feeds-the-queue: Undo brings back the Compass asks its own Remove took, and no others", async t => {
  const dir = await tempDir(t, "linear-sources-undo-");
  const settings = testStore(MorningBriefStore, dir), store = testStore(CompassStore, dir);
  await settings.mutate(f => { f.compass = compassSettingsSchema.parse({ sources: [DANA] }); });
  await store.mutate(f => { f.notes = [ask("n-a", "acme-a"), ask("n-b", "acme-b"), ask("n-chat", null)]; });
  const compass = new Compass({ settings, store, clock, now: () => TUE, index: async () => ({ workspaces: [], issueWorkspace: () => null }) } as never);
  const removed = async () => (await store.read()).removed.map(r => r.note).sort();
  await compass.removeIssue("acme-a/ENG-42", false, [raise("acme-a"), raise("acme-b")].map(r => ({ ...r, ref: queueWords.issueId(r) })));
  await compass.removeIssue("acme-b/ENG-42", false);
  await compass.removeIssue("acme-a/ENG-42", true);
  assert.deepEqual(await removed(), ["n-b", "n-chat"], "the ask that names only the key left with acme-b's row");
  await compass.removeIssue("acme-a/ENG-42", false);
  // A later ask that names only the key is a row of its own: so are its Remove and Undo.
  await store.mutate(f => { f.notes = [...f.notes, ask("n-late", null)]; });
  const [late] = nobodyNeeds([], await compass.suggestions());
  const target = late!.ref ?? late!.key;
  assert.ok(dismissRpc.input.safeParse({ issue: target }).success);
  await compass.removeIssue(target, false);
  assert.deepEqual(await removed(), ["n-a", "n-b", "n-chat", "n-late"]);
  await compass.removeIssue(target, true);
  assert.deepEqual(await removed(), ["n-a", "n-b", "n-chat"]);
});

test("every-linear-server-feeds-the-queue: a tracker's note stays the same note while another organization's issue with its key comes and goes", async t => {
  const dir = await tempDir(t, "linear-sources-tracker-");
  const settings = testStore(MorningBriefStore, dir), store = testStore(CompassStore, dir);
  const place = { kind: "tracker" as const, scope: "project" as const, id: "linear:project:Checkout", name: "Checkout" };
  await settings.mutate(f => { f.compass = compassSettingsSchema.parse({ sources: [{ ...DANA, places: [place] }] }); });
  const issue = (org: string) => ({ ...toQueueIssue(toLinearIssue(raw({ key: "ENG-42", org }), true)!), project: "Checkout" });
  let queue = [issue("acme-a")];
  const compass = new Compass({ settings, store, clock, now: () => TUE, queue: async () => queue } as never);
  const source = (await settings.read()).compass!.sources[0]!;
  const read = () => (compass as never as { readTracker(...a: unknown[]): Promise<number> }).readTracker(source, place, {}, { workspaces: [], glossary: [], issueWorkspace: () => null }, undefined, "manual", async () => undefined);
  const notes = async () => (await store.read()).notes.map(n => [n.link!.split("/")[3], n.state]);
  await read();
  const first = (await store.read()).notes[0]!.id;
  queue = [issue("acme-a"), issue("acme-b")]; await read();
  assert.deepEqual(await notes(), [["acme-a", "live"], ["acme-b", "live"]]);
  queue = [issue("acme-a")]; await read();
  assert.deepEqual(await notes(), [["acme-a", "live"], ["acme-b", "retracted"]]);
  assert.equal((await store.read()).notes[0]!.id, first);
  // A note from before (it was named by the key alone) carries on as its own organization's issue.
  await store.mutate(f => { f.notes = f.notes.slice(0, 1).map(n => ({ ...n, ref: "ENG-42" })); });
  queue = [issue("acme-b"), issue("acme-a")]; await read();
  assert.deepEqual((await store.read()).notes.map(n => [n.id === first, n.link!.split("/")[3], n.state]), [[true, "acme-a", "live"], [false, "acme-b", "live"]]);
});

test("every-linear-server-feeds-the-queue: opening the brief reads again once any server's last whole read is old", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  servers["linear-b"]!.fail = true;
  time.now += 5 * H; await queue.sweep("manual");
  servers["linear-b"]!.fail = false;
  // linear-a was read an hour ago, linear-b six.
  time.now += H; await queue.open();
  assert.equal(queue.isRunning(), true);
  assert.equal((await queue.sweep("open")).complete, true);
  // Every server read whole an hour ago: opening reads nothing.
  time.now += H; await queue.open();
  assert.equal(queue.isRunning(), false);
});

test("every-linear-server-feeds-the-queue: a snapshot that isn't whole says so until a whole one replaces it", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } };
  const { queue, time } = await setup(t, proxy(servers));
  const complete = async () => (await queue.view({})).status.complete;
  await queue.sweep("morning");
  assert.equal(await complete(), true);
  servers["linear-b"]!.fail = true; time.now += H; await queue.sweep("manual");
  assert.equal(await complete(), false);
  servers["linear-a"]!.fail = true; time.now += H; await queue.sweep("manual");
  assert.equal(await complete(), false, "a failed sweep after it says nothing new about the snapshot");
  servers["linear-a"]!.fail = servers["linear-b"]!.fail = false; time.now += H; await queue.sweep("manual");
  assert.equal(await complete(), true);
});

// ---------- a workspace on one organization's ENG-42 ----------

const link = (org: string, key = "ENG-42") => `https://linear.app/${org}/issue/${key}/x`;
const live = (id: string, branch?: string): IssueWorkspaceInput["workspaces"][number] => ({ id, title: id, archived: false, enable_tracking: true, prs: branch ? [{ snapshot: { headBranch: branch, title: "Work" } }] : [] });
const held = (map: ReturnType<typeof issueWorkspaces>, url: string | null) => holderOf(map, "ENG-42", url)?.workspaceId ?? null;

test("every-linear-server-feeds-the-queue: a workspace that links one organization's issue has that one only", () => {
  const one = issueWorkspaces({ workspaces: [live("ws-a")], links: [["ws-a", [{ key: "ENG-42", url: link("acme-a") }]]] });
  assert.deepEqual([held(one, link("acme-a")), held(one, link("acme-b")), held(one, null)], ["ws-a", null, "ws-a"], "an issue with no link can be any organization's");
  // Its own PRs on that key are that organization's work too.
  const pr = issueWorkspaces({ workspaces: [live("ws-a", "eng-42-retry")], links: [["ws-a", [{ key: "ENG-42", url: link("acme-a") }]]] });
  assert.deepEqual([held(pr, link("acme-a")), held(pr, link("acme-b"))], ["ws-a", null]);
  const both = issueWorkspaces({ workspaces: [live("ws-a"), live("ws-b")], links: [["ws-a", [{ key: "ENG-42", url: link("acme-a") }]], ["ws-b", [{ key: "ENG-42", url: link("acme-b") }]]] });
  assert.deepEqual([held(both, link("acme-a")), held(both, link("acme-b")), held(both, link("acme-c"))], ["ws-a", "ws-b", null]);
});

test("every-linear-server-feeds-the-queue: a key alone (a branch, a PR title, a link with no organization) has it for every organization", () => {
  const branch = issueWorkspaces({ workspaces: [live("ws-pr", "eng-42-retry")], links: [] });
  assert.deepEqual([held(branch, link("acme-a")), held(branch, link("acme-b"))], ["ws-pr", "ws-pr"]);
  const bare = issueWorkspaces({ workspaces: [live("ws-key")], links: [["ws-key", ["ENG-42"]]] });
  assert.deepEqual([held(bare, link("acme-a")), held(bare, link("acme-b"))], ["ws-key", "ws-key"]);
  // The two together: the PR is where the work is, for both; without it each keeps to its own.
  const mixed = issueWorkspaces({ workspaces: [live("ws-a"), live("ws-pr", "eng-42-retry")], links: [["ws-a", [{ key: "ENG-42", url: link("acme-a") }]]] });
  assert.deepEqual([held(mixed, link("acme-a")), held(mixed, link("acme-b"))], ["ws-pr", "ws-pr"]);
  const linked = issueWorkspaces({ workspaces: [live("ws-a", "eng-42-a"), live("ws-key")], links: [["ws-a", [{ key: "ENG-42", url: link("acme-a") }]], ["ws-key", ["ENG-42"]]] });
  assert.deepEqual([held(linked, link("acme-a")), held(linked, link("acme-b"))], ["ws-a", "ws-key"]);
});

test("every-linear-server-feeds-the-queue: an Urgent raise reaches Needs you while a workspace has the other organization's issue", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-42", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "ENG-42", org: "acme-b", priority: 4 }] } };
  const { queue, time } = await setup(t, proxy(servers), async () => issueWorkspaces({ workspaces: [live("ws-a")], links: [["ws-a", [{ key: "ENG-42", url: link("acme-a") }]]] }));
  await queue.sweep("morning");
  for (const s of Object.values(servers)) s.issues[0]!.priority = 1;
  time.now += H; await queue.sweep("manual");
  assert.deepEqual(urls((await queue.needs()).raised), ["acme-b/ENG-42"]);
  const view = await queue.view({ since: null });
  assert.deepEqual(urls(view.raised), ["acme-b/ENG-42"]);
  assert.deepEqual([view.counts.all, view.counts.noWorkspace], [2, 1]);
  assert.deepEqual(view.changes.map(c => [c.url!.split("/")[3], c.workspace?.workspaceId ?? null]).sort(), [["acme-a", "ws-a"], ["acme-b", null]]);
  assert.deepEqual(urls((await queue.view({ filter: "no-workspace" })).groups.flatMap(g => g.issues)), ["acme-b/ENG-42"]);
  await assert.rejects(queue.dismissRaise("acme-a/ENG-42", false), /already gone/);
  assert.deepEqual(await queue.dismissRaise("acme-b/ENG-42", false), { name: "ENG-42" });
  assert.deepEqual((await queue.needs()).raised, []);
});

test("every-linear-server-feeds-the-queue: Dispatch and Compass offer an issue while a workspace has the other organization's", async t => {
  const map = issueWorkspaces({ workspaces: [live("ws-a")], links: [["ws-a", [{ key: "ENG-42", url: link("acme-a") }]]] });
  const source = (org: string) => ({ kind: "linear", key: "ENG-42", url: link(org) });
  assert.deepEqual([sourceHolder(source("acme-a"), map)?.workspaceId, sourceHolder(source("acme-b"), map)], ["ws-a", null]);
  // Dispatch's list.
  const taken = async (org: string) => {
    const service = new DispatchService({ store: { read: async () => ({ version: 1, records: [], actions: null, rules: {}, bases: {}, noTeam: null, lastProjectId: null }) }, linear: { list: async () => ({ status: "ok", at: TUE, more: false, issues: [toLinearIssue(raw({ key: "ENG-42", org }), true)] }) },
      projects: async () => [], learned: async () => ({}), existing: async () => null, taken: async () => map, now: () => TUE } as never);
    return (await service.sources()).taken;
  };
  assert.deepEqual([await taken("acme-a"), await taken("acme-b")], [["ENG-42"], []]);
  // Compass's suggestions, and where a note goes.
  const dir = await tempDir(t, "linear-sources-held-");
  const settings = testStore(MorningBriefStore, dir), store = testStore(CompassStore, dir);
  await settings.mutate(f => { f.compass = compassSettingsSchema.parse({ sources: [DANA] }); });
  await store.mutate(f => { f.notes = [ask("n-a", "acme-a"), ask("n-b", "acme-b")]; });
  const index = { workspaces: [], glossary: [], issueWorkspace: (key: string, url?: string | null) => holderOf(map, key, url)?.workspaceId ?? null };
  const compass = new Compass({ settings, store, clock, now: () => TUE, index: async () => index } as never);
  assert.deepEqual((await compass.suggestions()).map(s => s.note), ["n-b"]);
  const place = (org: string) => placeNote({ ...ask("n", org), match: { score: 0, how: "none" } }, index).workspace ?? null;
  assert.deepEqual([place("acme-a"), place("acme-b")], ["ws-a", null]);
});

test("every-linear-server-feeds-the-queue: a workspace links the issue it was started from, on the server that lists it", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-42", org: "acme-a" }] }, "linear-b": { issues: [{ key: "ENG-42", org: "acme-b" }, { key: "OPS-7", org: "acme-b" }] } };
  const { queue, linear, tools } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  const store = testStore(LinkedStore, await tempDir(t, "linear-sources-linked-"));
  // The known teams are the first server's.
  await store.mutate(f => setTeams(f, ["ENG"], TUE));
  const linked = new LinkedService({ store, now: () => TUE, sources: liveLinkedSources(tools, { serverOf: (key, url) => queue.serverOf(key, url), get: (key, server) => linear.get(key, server) }) });
  const opts = { origin: "manual" as const, by: "developer" };
  for (const [ws, ref] of [["ws-b", link("acme-b")], ["ws-ops", link("acme-b", "OPS-7")], ["ws-key", "ENG-42"]] as const) assert.equal((await linked.link(ws, ref, opts)).ok, true);
  const item = async (ws: string) => { const i = (await store.read()).workspaces[ws]!.items[0]!; return [i.url!.split("/")[3], i.title, !!i.byLink]; };
  assert.deepEqual(await item("ws-b"), ["acme-b", "acme-b ENG-42", true]);
  assert.deepEqual(await item("ws-ops"), ["acme-b", "acme-b OPS-7", true]);
  // A typed key is read on the first server: its link is that server's answer, not what the developer named.
  assert.deepEqual(await item("ws-key"), ["acme-a", "acme-a ENG-42", false]);
  // Its link given later says whose it is.
  await linked.link("ws-key", link("acme-b"), opts);
  assert.deepEqual(await item("ws-key"), ["acme-b", "acme-b ENG-42", true]);
  // A key another server doesn't have says nothing about it elsewhere.
  assert.equal((await linked.link("ws-b", link("acme-b", "ENG-9"), opts)).ok, false);
  assert.deepEqual(Object.keys((await store.read()).rejected), ["acme-b/ENG-9"]);
});

test("every-linear-server-feeds-the-queue: a link seen in a chat names its organization; a key alone doesn't", () => {
  const f = emptyLinkedFile(); setTeams(f, ["ENG"], TUE);
  const found = { title: "acme-a ENG-42", state: "Todo", url: link("acme-a") };
  noteCandidate(f, "ws-key", "ENG-42", TUE);
  noteCandidate(f, "ws-a", "ENG-42", TUE, true, link("acme-a"));
  noteCandidate(f, "ws-b", "ENG-42", TUE, true, link("acme-b"));
  applyCheck(f, "ENG-42", { found }, TUE);
  const items = (ws: string) => f.workspaces[ws]!.items.map(i => [i.url!.split("/")[3], !!i.byLink]);
  assert.deepEqual([items("ws-key"), items("ws-a"), items("ws-b")], [[["acme-a", false]], [["acme-a", true]], []], "another organization's answer is not about ws-b's link");
  // A link seen where the key was known: read by the link, then it is that organization's.
  noteCandidate(f, "ws-key", "ENG-42", TUE + 25 * H, true, link("acme-b"));
  applyCheck(f, "ENG-42", { found: { title: "acme-b ENG-42", state: "Todo", url: link("acme-b") } }, TUE + 25 * H, link("acme-b"));
  assert.deepEqual([items("ws-key"), f.workspaces["ws-key"]!.items[0]!.title], [[["acme-b", true]], "acme-b ENG-42"]);
});

// ---------- Remove with no link; opening the brief ----------

test("every-linear-server-feeds-the-queue: Remove takes a row with no link, whatever its server is called", async t => {
  for (const server of ["claude.ai Linear", "team/linear", "linear-a"]) {
    const servers: Record<string, Server> = { [server]: { issues: [{ key: "ENG-42", org: "acme-a", url: null, priority: 4 }] } };
    const { queue, time } = await setup(t, proxy(servers));
    await queue.sweep("morning");
    servers[server]!.issues[0]!.priority = 1; time.now += H; await queue.sweep("manual");
    const [row] = nobodyNeeds((await queue.needs()).raised, []);
    assert.equal(row!.ref, `${server}/ENG-42`);
    const parsed = dismissRpc.input.safeParse({ issue: row!.ref });
    assert.equal(parsed.success, true, server);
    assert.deepEqual(await queue.dismissRaise(parsed.data!.issue!, false), { name: "ENG-42" });
    assert.deepEqual((await queue.needs()).raised, []);
  }
  for (const issue of ["", "claude.ai Linear/", "claude.ai Linear ENG-42", "acme-a/ENG-42/x", "a\nb/ENG-42"]) assert.equal(dismissRpc.input.safeParse({ issue }).success, false, issue);
});

test("every-linear-server-feeds-the-queue: opening the brief waits between tries for a server that can't be read whole", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }], cut: true } };
  const host = proxy(servers);
  const { queue, time } = await setup(t, host);
  const opens = async () => { await queue.open(); const ran = queue.isRunning(); if (ran) await queue.sweep("open"); return ran; };
  await queue.sweep("morning");
  assert.equal((await queue.read()).sources["linear-b"]!.at, null);
  const reads = host.calls.length;
  for (let i = 0; i < 5; i++) { time.now += 60_000; assert.equal(await opens(), false); }
  assert.equal(host.calls.length, reads);
  time.now += H; assert.equal(await opens(), true, "tried again later");
  time.now += 60_000; assert.equal(await opens(), false);
  // A server that was read once and is down since is the same.
  servers["linear-b"]!.cut = false; time.now += H; await queue.sweep("manual");
  servers["linear-b"]!.fail = true; time.now += 7 * H;
  assert.equal(await opens(), true);
  time.now += 60_000; assert.equal(await opens(), false);
  servers["linear-b"]!.fail = false; time.now += H;
  assert.equal(await opens(), true);
  assert.equal((await queue.view({})).status.complete, true);
});

// ---------- what a check said is remembered; the other places that know an issue by its key ----------

test("every-linear-server-feeds-the-queue: a link nothing here can confirm is read once a day, and other checks go on", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-42", org: "acme-a" }, { key: "ENG-5", org: "acme-a" }] }, "linear-b": { issues: [] } };
  const { queue, linear, tools } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  const store = testStore(LinkedStore, await tempDir(t, "linear-sources-budget-"));
  await store.mutate(f => setTeams(f, ["ENG"], TUE));
  let now = TUE, reads = 0;
  const live = liveLinkedSources(tools, { serverOf: (key, url) => queue.serverOf(key, url), get: (key, server) => linear.get(key, server) });
  const linked = new LinkedService({ store, now: () => now, sources: { ...live, teams: async () => ["ENG"], issue: async (key, url) => { reads++; return live.issue(key, url); } } });
  // One is another organization's (its key answers with acme-a's issue), one isn't found at all.
  const goal = (n: string) => new Map([[`ws-${n}`, workspaceRefs({ goal: `Fix ${link("acme-b")} and ${link("acme-b", "ENG-9")}` })]]);
  const cycles = async (n: number) => { for (let i = 0; i < n; i++) { await linked.note(new Map([...goal("1"), ...goal("2")])); await linked.drain(); now += 10 * 60_000; } };
  await cycles(100);
  assert.equal(reads, 2, "one read a link, whichever workspaces show it");
  await linked.note(new Map([["ws-3", [{ raw: "ENG-5", strong: true }]]])); await linked.drain();
  assert.deepEqual((await store.read()).workspaces["ws-3"]!.items.map(i => i.key), ["ENG-5"]);
  now += 24 * H; await cycles(3);
  assert.equal(reads, 5, "a day later its server may list it: once more each");
  // It does: the next look finds it, and a link the developer gives is read at once.
  servers["linear-b"]!.issues.push({ key: "ENG-42", org: "acme-b" }); await queue.sweep("manual");
  assert.equal((await linked.link("ws-1", link("acme-b"), { origin: "manual", by: "developer" })).ok, true);
  assert.equal(reads, 6);
});

test("every-linear-server-feeds-the-queue: a key the first server doesn't have says nothing about a link to another organization's", () => {
  const f = emptyLinkedFile(); setTeams(f, ["ENG"], TUE);
  noteCandidate(f, "ws-1", "ENG-42", TUE);
  applyCheck(f, "ENG-42", { found: null }, TUE);
  assert.equal(noteCandidate(f, "ws-1", "ENG-42", TUE), false, "the key alone stays rejected");
  assert.deepEqual(noteRefs(f, "ws-1", [{ raw: link("acme-b"), strong: true }], TUE), { items: 0, candidates: 1 });
  applyCheck(f, "ENG-42", { found: { title: "acme-b ENG-42", state: "Todo", url: link("acme-b") } }, TUE, link("acme-b"));
  assert.deepEqual(f.workspaces["ws-1"]!.items.map(i => [i.url, i.byLink]), [[link("acme-b"), true]]);
  // Dispatch learns the team's project from the link, whatever the key alone was.
  assert.deepEqual(learnedTeams({ linked: [], records: [["ws-1", [link("acme-b")]], ["ws-2", ["ENG-42"]]], projectOf: id => id, rejected: f.rejected }), { ENG: { "ws-1": 1 } });
  assert.deepEqual(learnedTeams({ linked: [["ws-1", ["ENG-42"]]], records: [], projectOf: id => id, rejected: f.rejected }), { ENG: { "ws-1": 1 } }, "a linked item was confirmed");
});

test("every-linear-server-feeds-the-queue: a linked item from before its link was kept has the key for every organization until a link says whose", () => {
  // As linked.json has it from before: the URL is what the first server answered, for a branch or for a pasted link.
  const old = (origin: string) => ({ key: "ENG-42", kind: "linear", url: link("acme-a"), title: "acme-a ENG-42", status: "Todo", statusTone: "todo", origin, by: null, why: null, firstSeen: "2026-11-01T00:00:00.000Z", lastSeen: "2026-11-01T00:00:00.000Z", checkedAt: null });
  for (const origin of ["extracted", "registered", "manual"]) {
    const f = linkedFileSchema.parse({ version: 1, workspaces: { "ws-1": { items: [old(origin)] } } });
    const holders = () => issueWorkspaces({ workspaces: [live("ws-1", "eng-42-x")], links: Object.entries(f.workspaces).map(([id, l]) => [id, l.items.map(i => ({ key: i.key, url: i.byLink ? i.url : null }))] as const) });
    assert.deepEqual([held(holders(), link("acme-a")), held(holders(), link("acme-b"))], ["ws-1", "ws-1"], origin);
    // Its own link, seen again, settles it without a read.
    assert.equal(noteCandidate(f, "ws-1", "ENG-42", TUE, true, link("acme-a")), false);
    assert.deepEqual([held(holders(), link("acme-a")), held(holders(), link("acme-b"))], ["ws-1", null], origin);
    assert.deepEqual(f.workspaces["ws-1"]!.items.map(i => [i.title, i.status, i.origin]), [["acme-a ENG-42", "Todo", origin]]);
  }
  // The Linked sheet offers a link that says whose it is, and nothing when that is known.
  const item = { key: "ENG-42", url: link("acme-a"), spec: false };
  assert.equal(pasteToAdd(link("acme-b"), [item])?.action, "add");
  assert.equal(pasteToAdd(link("acme-a"), [{ ...item, byLink: true }]), null);
  assert.equal(pasteToAdd(link("acme-b"), [{ ...item, byLink: true }])?.action, "add");
  assert.equal(pasteToAdd("ENG-42", [item]), null);
});

test("every-linear-server-feeds-the-queue: an issue removed from a workspace keeps out only its own organization's", () => {
  const f = emptyLinkedFile(); setTeams(f, ["ENG"], TUE);
  const ws = f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] } as typeof f.workspaces[string];
  const add = (org: string, origin: "registered" | "manual" = "registered") => upsertItem(ws, { key: "ENG-42", kind: "linear", url: link(org), byLink: true, origin }, TUE).ok;
  add("acme-a"); excludeItem(ws, "ENG-42", "developer", null, TUE);
  excludeItem(ws, "ENG-42", "agent-1", null, TUE, link("acme-a")); // Again, by its link: still only acme-a's.
  assert.equal(add("acme-a"), false);
  assert.equal(noteCandidate(f, "ws-1", "ENG-42", TUE), false, "a key alone can be the removed one");
  assert.equal(noteCandidate(f, "ws-1", "ENG-42", TUE, true, link("acme-b")), true);
  assert.equal(add("acme-b"), true);
  excludeItem(ws, "ENG-42", "developer", null, TUE);
  assert.deepEqual([add("acme-a"), add("acme-b")], [false, false]);
  assert.equal(add("acme-b", "manual"), true);
  excludeItem(ws, "ENG-42", "developer", null, TUE);
  assert.deepEqual([add("acme-a"), add("acme-b")], [false, false]);
});

test("every-linear-server-feeds-the-queue: AI priority gives a workspace its own organization's issue, and the other's is not started", () => {
  const ws = (id: string, links?: RankWorkstream["links"]): RankWorkstream => ({ id, title: id, branch: null, group: "running", ask: null, prs: [], keys: ["ENG-42"], dormant: false, ...(links ? { links } : {}) });
  const issue = (org: string) => ({ key: "ENG-42", title: `${org} ENG-42`, priority: "Urgent", status: "Todo", due: null, project: null, milestone: null, url: link(org) });
  const inputs = (w: RankWorkstream): RankInputs => ({ workstreams: [w], linear: [issue("acme-a"), issue("acme-b")], slack: [], github: [], planning: null });
  const own = inputs(ws("ws-a", [{ key: "ENG-42", url: link("acme-a") }])), bare = inputs(ws("ws-key"));
  assert.deepEqual(notStartedFrom(own).map(i => i.title), ["acme-b ENG-42"]);
  assert.deepEqual(notStartedFrom(bare), []);
  assert.deepEqual(reasonInputs(own, ["ws-a"]).linear.map(i => i.title), ["acme-a ENG-42"]);
  const raised = { ...own, linear: [issue("acme-a"), { ...issue("acme-b"), change: "raised Low → Urgent" }] };
  assert.equal(workspaceInputs(own.workstreams[0]!, raised), workspaceInputs(own.workstreams[0]!, own), "the other's raise is no news for it");
  // The model sees which of the two the workspace has.
  const line = (i: RankInputs) => rankPrompt(i, "2026-11-10", 20_000).split("\n").find(l => l.startsWith("ws-"))!;
  assert.ok(line(own).includes(`ENG-42 (${link("acme-a")})`));
  assert.ok(!line(bare).includes("https://"));
  assert.ok(!line({ ...own, linear: [issue("acme-a")] }).includes("https://"), "one organization: the key says it");
});

test("every-linear-server-feeds-the-queue: a new ask on one organization's issue leaves the other's ask standing, and a PR's branch key names neither", () => {
  const notes = [ask("n-a", "acme-a"), ask("n-b", "acme-b"), ask("n-chat", null)].map(n => ({ ...n, what: "Ship the export" }));
  const expiry = compassSettingsSchema.parse({}).expiry;
  const after = (fresh: CompassNote) => settleNotes(notes, { now: TUE, expiry, fresh: [{ ...fresh, what: "Ship the export" }] }).filter(n => n.state === "live").map(n => n.id);
  assert.deepEqual(after(ask("n-new", "acme-a")), ["n-b", "n-new"]);
  const f = emptyLinkedFile();
  const put = (id: string, org: string) => upsertItem(f.workspaces[id] = { items: [], excluded: [], candidates: [] }, { key: "ENG-42", kind: "linear", url: link(org), byLink: true, title: `${org} ENG-42`, origin: "manual" }, TUE);
  put("ws-a", "acme-a");
  const pane = (workspace: string | null) => prIssueLinks({ file: f, workspace, branch: "eng-42-x" }).map(i => i.title);
  assert.deepEqual(pane(null), ["acme-a ENG-42"]);
  put("ws-b", "acme-b");
  assert.deepEqual([pane("ws-b"), pane(null)], [["acme-b ENG-42"], [null]]);
  assert.equal(prIssueLinks({ file: f, workspace: null, branch: "eng-42-x" })[0]!.url, null);
});

test("every-linear-server-feeds-the-queue: a full list asks Linear nothing it couldn't keep", async t => {
  const store = testStore(LinkedStore, await tempDir(t, "linear-sources-full-"));
  let now = TUE, reads = 0;
  const linked = new LinkedService({ store, now: () => now, sources: { teams: async () => ["ENG"], issue: async key => { reads++; return { title: key, state: "Todo", url: link("acme-a", key) }; } } });
  const cycles = async (ws: string, keys: string[], n: number) => { for (let i = 0; i < n; i++) { await linked.note(new Map([[ws, keys.map(raw => ({ raw, strong: true }))]])); await linked.drain(); now += 10 * 60_000; } };
  // Every item linked on purpose: none makes room.
  await store.mutate(f => { setTeams(f, ["ENG"], now); const ws = f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] }; for (let i = 1; i <= 50; i++) upsertItem(ws, { key: `ENG-${i}`, kind: "linear", url: null, origin: "registered" }, now); });
  await cycles("ws-1", ["ENG-99"], 5);
  assert.equal(reads, 0);
  // Its own record names more than fit: each is read once, and none pushes out one still in use only to be read again.
  await cycles("ws-2", Array.from({ length: 52 }, (_, i) => `ENG-${i + 1}`), 30);
  assert.equal(reads, 52);
});

test("every-linear-server-feeds-the-queue: a link that can't be read just now is queued, or says it isn't", async t => {
  const store = testStore(LinkedStore, await tempDir(t, "linear-sources-unread-"));
  let up = false;
  const linked = new LinkedService({ store, now: () => TUE, sources: { teams: async () => ["ENG"], reads: async () => true, issue: async (key, url) => { if (!up) throw new Error("down"); return { title: `${key} read`, state: "Todo", url: url ?? link("acme-a", key) }; } } });
  await store.mutate(f => { f.rejected["acme-b/ENG-42"] = new Date(TUE).toISOString(); f.rejected["ENG-42"] = new Date(TUE).toISOString(); });
  const add = (org: string) => linked.link("ws-1", link(org), { origin: "registered", by: "agent-1" });
  assert.deepEqual(await add("acme-b").then(r => [r.ok, r.ok && r.pending]), [true, true]);
  up = true; await linked.drain();
  assert.deepEqual((await store.read()).workspaces["ws-1"]!.items.map(i => [i.url, i.byLink]), [[link("acme-b"), true]]);
  up = false;
  const other = await add("acme-a");
  assert.equal(other.ok && other.pending, true, "as when Linear can be read, it takes the place of one linked with the same trust");
  await store.mutate(f => { upsertItem(f.workspaces["ws-2"] = { items: [], excluded: [], candidates: [] }, { key: "ENG-42", kind: "linear", url: link("acme-b"), origin: "manual" }, TUE); });
  const mine = await linked.link("ws-2", link("acme-a"), { origin: "registered", by: "agent-1" });
  assert.match(mine.ok ? "" : mine.reason, /another organization's ENG-42 is linked here/, "the developer's stays, and the agent is told why");
});

test("every-linear-server-feeds-the-queue: a check that keeps failing is tried four times and dropped, and the other checks have their budget", async t => {
  const store = testStore(LinkedStore, await tempDir(t, "linear-sources-failing-"));
  let now = TUE;
  const reads: string[] = [];
  const linked = new LinkedService({ store, now: () => now, sources: { teams: async () => ["ENG"], reads: async (_, url) => url.includes("acme-b"), issue: async (key, url) => { reads.push(url ? `b/${key}` : key); if (url || key === "ENG-1") throw new Error("sign in again"); return { title: key, state: "Todo", url: link("acme-a", key) }; } } });
  await store.mutate(f => { setTeams(f, ["ENG"], now); noteCandidate(f, "ws-1", "ENG-1", now); noteCandidate(f, "ws-1", "ENG-2", now, true, link("acme-b", "ENG-2")); });
  for (let i = 0; i < 48 * 6; i++) { await linked.drain(); now += 10 * 60_000; }
  assert.deepEqual([reads.filter(r => r === "ENG-1").length, reads.filter(r => r === "b/ENG-2").length], [4, 4], "at once, then after 1, 6 and 24 h");
  assert.deepEqual((await store.read()).workspaces["ws-1"]!.candidates, []);
  await linked.note(new Map([["ws-2", [{ raw: "ENG-3", strong: true }]]])); await linked.drain();
  assert.deepEqual((await store.read()).workspaces["ws-2"]!.items.map(i => i.key), ["ENG-3"]);
});

test("every-linear-server-feeds-the-queue: Undo brings an issue back, or keeps its removal while another organization's has its place", async t => {
  const store = testStore(LinkedStore, await tempDir(t, "linear-sources-undo-"));
  const linked = new LinkedService({ store, now: () => TUE, sources: { teams: async () => ["ENG"], reads: async () => true, issue: async (key, url) => ({ title: `${key} read`, state: "Todo", url: url ?? null }) } });
  const add = (org: string) => linked.link("ws-1", link(org), { origin: "registered", by: "agent-1" });
  const urls = async () => (await store.read()).workspaces["ws-1"]!.items.map(i => i.url);
  await add("acme-a"); await linked.unlink("ws-1", "ENG-42", "developer", null); await add("acme-b");
  assert.equal(await linked.undo("ws-1", "ENG-42"), false);
  assert.deepEqual(await urls(), [link("acme-b")]);
  assert.equal((await add("acme-a")).ok, false, "acme-a's stays removed");
  await linked.unlink("ws-1", link("acme-b"), "developer", null);
  assert.equal(await linked.undo("ws-1", "ENG-42"), true);
  assert.deepEqual(await urls(), [link("acme-b")]);
});

test("every-linear-server-feeds-the-queue: a link removes only its own organization's issue, and a removed URL is kept out as it is spelled", async t => {
  const store = testStore(LinkedStore, await tempDir(t, "linear-sources-unlink-"));
  const linked = new LinkedService({ store, now: () => TUE, sources: { teams: async () => ["ENG"], reads: async () => true, issue: async (key, url) => ({ title: `${key} read`, state: "Todo", url: url ?? link("acme-a", key) }) } });
  const add = (ws: string, ref: string) => linked.link(ws, ref, { origin: "registered", by: "agent-1" }).then(r => r.ok);
  await add("ws-1", link("acme-b"));
  assert.equal((await linked.unlink("ws-1", link("acme-c"), "agent-1", null)).removed, null);
  assert.deepEqual((await store.read()).workspaces["ws-1"]!.items.map(i => i.url), [link("acme-b")]);
  assert.deepEqual([await add("ws-1", link("acme-c")), await add("ws-1", link("acme-b"))], [false, true], "the one it names is kept out");
  assert.equal((await linked.unlink("ws-1", link("acme-b"), "agent-1", null)).removed?.url, link("acme-b"));
  // Known by the key alone: the link of the issue it shows removes it, and another organization's is still welcome.
  await add("ws-2", "ENG-42");
  assert.equal((await linked.unlink("ws-2", link("acme-b"), "agent-1", null)).removed, null);
  assert.equal((await linked.unlink("ws-2", link("acme-a"), "agent-1", null)).removed?.key, "ENG-42");
  assert.equal(await add("ws-2", "ENG-42"), false);
  await add("ws-3", "https://example.com/Report"); await linked.unlink("ws-3", "https://example.com/Report", "developer", null);
  assert.deepEqual([await add("ws-3", "https://example.com/Report"), await add("ws-3", "https://example.com/report")], [false, true]);
});

test("every-linear-server-feeds-the-queue: a link an agent only mentions doesn't say whose issue a branch's key is, in either order", () => {
  const found = (org: string) => ({ found: { title: `${org} ENG-42`, state: "Todo", url: link(org) } });
  const run = (notes: [strong: boolean, org: string | null][]) => {
    const f = emptyLinkedFile(); setTeams(f, ["ENG"], TUE);
    for (const [strong, org] of notes) noteCandidate(f, "ws-1", "ENG-42", TUE, strong, org && link(org));
    for (const due of dueChecks(f, TUE)) applyCheck(f, due.key, found(due.url ? issueOrg(due.url)! : "acme-a"), TUE, due.url ?? null);
    return f.workspaces["ws-1"]!.items.map(i => [issueOrg(i.url), !!i.byLink]);
  };
  assert.deepEqual(run([[true, null], [false, "acme-b"]]), [["acme-a", false]]);
  assert.deepEqual(run([[false, "acme-b"], [true, null]]), [["acme-a", false]]);
  assert.deepEqual(run([[false, "acme-b"], [true, "acme-a"]]), [["acme-a", true]], "a link that counts says it, whatever was mentioned before");
  assert.deepEqual(run([[true, "acme-b"], [true, null]]), [["acme-b", true]]);
  assert.deepEqual(run([[false, "acme-b"], [false, "acme-b"]]), [["acme-b", false]], "mentioned twice: read by its link, and it still doesn't say whose");
});

// ---------- what a server, a label or a key alone may say ----------

test("every-linear-server-feeds-the-queue: a server turned off or removed takes its changes along, and on again its old raises stay gone", async t => {
  for (const how of ["off", "removed", "last one off"]) {
    const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b", priority: 4 }] } };
    const { linear, store, time } = await setup(t, proxy(servers));
    let gone = false;
    const drops = (s: string) => gone && (how === "last one off" || s === "linear-a");
    const reader = how === "removed" ? Object.assign(Object.create(linear), { servers: async () => (await linear.servers()).filter(s => !drops(s)), configured: async (list: string[]) => list.filter(s => !drops(s)) }) as LinearIssues : linear;
    const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now, allowed: async () => s => how === "removed" || !drops(s) });
    await queue.sweep("morning");
    servers["linear-a"]!.issues[0]!.priority = 1; servers["linear-b"]!.issues[0]!.priority = 1;
    time.now += H; await queue.sweep("manual");
    assert.deepEqual((await queue.needs()).raised.map(r => r.key).sort(), ["ENG-1", "OPS-1"]);
    gone = true; time.now += H; await queue.sweep("manual");
    const rest = how === "last one off" ? [] : ["OPS-1"];
    assert.deepEqual((await queue.view({ since: null })).changes.map(c => c.key), rest, how);
    gone = false; time.now += H; await queue.sweep("manual");
    assert.deepEqual((await queue.needs()).raised.map(r => r.key), rest, `${how}, then on again`);
  }
});

test("every-linear-server-feeds-the-queue: a change stays while another connection has its issue, and follows it", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }] } };
  const { linear, store, time } = await setup(t, proxy(servers));
  const off = new Set<string>();
  const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => s => !off.has(s) });
  await queue.sweep("morning");
  servers["linear-a"]!.issues[0]!.priority = 1; servers["linear-b"]!.issues[0]!.priority = 1;
  time.now += H; await queue.sweep("manual");
  const raised = async () => (await queue.needs()).raised.map(r => r.key);
  off.add("linear-a"); time.now += H; await queue.sweep("manual");
  assert.deepEqual(await raised(), ["ENG-1"]);
  servers["linear-a"]!.issues = [{ key: "ENG-9", org: "acme-z" }];
  off.delete("linear-a"); off.add("linear-b"); time.now += H; await queue.sweep("manual");
  assert.deepEqual((await queue.view({ since: null })).changes, []);
});

test("every-linear-server-feeds-the-queue: an ask that names only a key is nobody's organization, whatever its source is called", async () => {
  const settings = compassSettingsSchema.parse({ sources: [{ ...DANA, label: "acme-a" }] });
  const list = suggestions([ask("n-chat", null)], settings, { now: TUE, clock: await clock(), taken: () => false, removed: new Set() });
  assert.deepEqual(nobodyNeeds([], list).map(r => r.ref), ["/ENG-42"]);
});

test("every-linear-server-feeds-the-queue: an ask that names only a key, beside ones that link their issue, is an ask on those issues", async () => {
  const soon = (strength: "low" | "high") => ({ ...ask("n-chat", null), until: "2026-11-10", strength });
  const later = { ...ask("n-b", "acme-b"), until: "2026-12-20" };
  // [notes, the one that stands, urgent]: urgent first, then the sooner; always on the linked issue.
  for (const [notes, note, urgent] of [
    [[ask("n-b", "acme-b"), soon("low")], "n-b", true],
    [[ask("n-b", "acme-b"), soon("high")], "n-chat", true],
    [[later, soon("high")], "n-chat", true],
    [[later, soon("low")], "n-chat", false],
  ] as const) for (const order of [[...notes], [...notes].reverse()]) {
    const list = await heard(...order);
    assert.deepEqual(list.map(s => [s.note, s.urgent, s.url]), [[note, urgent, LINK]]);
    assert.deepEqual(nobodyNeeds([], list).map(r => [r.ref, queueWords.startOf(r)]), urgent ? [["acme-b/ENG-42", LINK]] : []);
    // The brief's Since block has one line for it, and New starts it by its link.
    const since = compassSince([], { settings: compassSettingsSchema.parse({}), since: SINCE, now: TUE, clock: await clock(), suggestions: list, titles: new Map(), lastRead: null });
    assert.equal(since.lines.length, 1);
    const dispatch = new DispatchService({ store: { read: async () => ({ version: 1, records: [], actions: null, rules: {}, bases: {}, noTeam: null, lastProjectId: null }) }, linear: { list: async () => ({ status: "ok", at: TUE, more: false, issues: [] }) },
      projects: async () => [], learned: async () => ({}), existing: async () => null, compass: async () => list, now: () => TUE } as never);
    assert.deepEqual((await dispatch.sources()).compass.map(x => [x.key, x.url]), [["ENG-42", LINK]]);
  }
});

test("every-linear-server-feeds-the-queue: a dismissal from before servers were kept outlives another organization's Remove and Undo", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-42", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "ENG-42", org: "acme-b", priority: 4 }] } };
  const { queue, store, time } = await setup(t, proxy(servers));
  const orgs = async () => (await queue.needs()).raised.map(r => r.url!.split("/")[3]);
  await queue.sweep("morning");
  servers["linear-a"]!.issues[0]!.priority = 1;
  time.now += H; await queue.sweep("manual");
  await store.mutate(f => { f.dismissed = [{ key: "ENG-42", at: new Date(time.now).toISOString() }]; });
  servers["linear-b"]!.issues[0]!.priority = 1;
  time.now += H; await queue.sweep("manual");
  assert.deepEqual(await orgs(), ["acme-b"]);
  await queue.dismissRaise("acme-b/ENG-42", false);
  assert.deepEqual(await orgs(), []);
  await queue.dismissRaise("acme-b/ENG-42", true);
  assert.deepEqual(await orgs(), ["acme-b"]);
  await queue.dismissRaise("ENG-42", true);
  assert.deepEqual((await orgs()).sort(), ["acme-a", "acme-b"], "the key alone brings back both");
});

test("every-linear-server-feeds-the-queue: a sweep that reads no server whole counts the issues it kept", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }, { key: "ENG-2", org: "acme-a" }] } };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  servers["linear-a"]!.cut = true; time.now += H;
  const r = await queue.sweep("manual");
  assert.deepEqual([r.ok, r.complete, r.total, (await queue.view({})).counts.all], [true, false, 2, 2]);
});

/** Linked items where the first server is acme-a's and a link to acme-b's is read on its own server. */
async function linkedOn(t: TestContext, has: (key: string) => boolean = () => true) {
  const store = testStore(LinkedStore, await tempDir(t, "linear-sources-linked-")), reads: string[] = [], state = { down: false };
  const linked = new LinkedService({ store, now: () => TUE, sources: { teams: async () => ["ENG"], reads: async (_, url) => url.includes("acme-b"), issue: async (key, url) => {
    reads.push(url ? `b/${key}` : key);
    if (state.down) throw new Error("down");
    return has(key) ? { title: `${key} read`, state: "Todo", url: url ?? link("acme-a", key) } : null;
  } } });
  const add = (ref: string) => linked.link("ws-1", ref, { origin: "registered", by: "agent-1" });
  const ws = async () => (await store.read()).workspaces["ws-1"]!;
  return { linked, store, reads, state, add, ws };
}

test("every-linear-server-feeds-the-queue: a link to an organization no server here has is kept as given and says it wasn't checked", async t => {
  for (const has of [true, false]) {
    const { add, ws, store } = await linkedOn(t, () => has);
    const r = await add(link("acme-c"));
    assert.ok(r.ok && !r.pending && /couldn't be checked/.test(r.note ?? ""), `another organization's answer: ${has}`);
    assert.deepEqual((await ws()).items.map(i => [i.url, i.title, i.checkedAt]), [[link("acme-c"), null, null]]);
    assert.deepEqual((await store.read()).rejected, {});
  }
  // The server that lists the organization has the last word on it.
  const { add } = await linkedOn(t, () => false);
  assert.deepEqual(await add(link("acme-b")), { ok: false, reason: "Linear has no issue ENG-42." });
});

test("every-linear-server-feeds-the-queue: a link that couldn't be checked never takes a checked issue's place", async t => {
  const { add, ws } = await linkedOn(t);
  const first = await add(link("acme-b"));
  assert.ok(first.ok && !first.pending && !first.note);
  const r = await add(link("acme-c"));
  assert.ok(!r.ok && /another organization's ENG-42/i.test(r.reason));
  assert.deepEqual((await ws()).items.map(i => i.title), ["ENG-42 read"]);
});

test("every-linear-server-feeds-the-queue: a key and a link the first server answers for cost one check", async t => {
  const { linked, store, reads } = await linkedOn(t);
  await store.mutate(f => { setTeams(f, ["ENG"], TUE); noteCandidate(f, "ws-1", "ENG-42", TUE); noteCandidate(f, "ws-2", "ENG-42", TUE, true, link("acme-c")); });
  await linked.drain();
  const f = await store.read();
  assert.deepEqual([reads, f.daily?.count, f.workspaces["ws-1"]!.items.map(i => i.title), f.workspaces["ws-2"]!.items], [["ENG-42"], 1, ["ENG-42 read"], []]);
});

test("every-linear-server-feeds-the-queue: a tracker's note from before servers were kept goes to one issue, once", async t => {
  const dir = await tempDir(t, "linear-sources-tracker-one-");
  const settings = testStore(MorningBriefStore, dir), store = testStore(CompassStore, dir);
  const place = { kind: "tracker" as const, scope: "project" as const, id: "linear:project:Checkout", name: "Checkout" };
  await settings.mutate(f => { f.compass = compassSettingsSchema.parse({ sources: [{ ...DANA, places: [place] }] }); });
  const issue = (org: string) => ({ ...toQueueIssue(toLinearIssue(raw({ key: "ENG-42", org }), true)!), project: "Checkout" });
  let queue = [issue("acme-a")];
  const compass = new Compass({ settings, store, clock, now: () => TUE, queue: async () => queue } as never);
  const source = (await settings.read()).compass!.sources[0]!;
  const read = () => (compass as never as { readTracker(...a: unknown[]): Promise<number> }).readTracker(source, place, {}, { workspaces: [], glossary: [], issueWorkspace: () => null }, undefined, "manual", async () => undefined);
  await read();
  await store.mutate(f => { f.notes = f.notes.map(n => ({ ...n, ref: "ENG-42", link: null })); });
  queue = [issue("acme-a"), issue("acme-b")]; await read();
  const notes = (await store.read()).notes.filter(n => n.state === "live");
  assert.deepEqual(notes.map(n => n.link!.split("/")[3]).sort(), ["acme-a", "acme-b"]);
  assert.equal(new Set(notes.map(n => n.id)).size, 2);
});

test("every-linear-server-feeds-the-queue: Remove in the Linked list takes the row's own issue, and a key alone takes every one", async t => {
  assert.equal(itemRef({ key: "ENG-42", url: link("acme-b"), byLink: true }), link("acme-b"));
  assert.equal(itemRef({ key: "ENG-42", url: link("acme-b") }), "ENG-42", "found by its key alone: nothing says whose");
  assert.equal(itemRef({ key: "ENG-42", url: link("acme-b", "OPS-7"), byLink: true }), "ENG-42", "moved to another team: its link has the new key, the row the old one");
  const sheet = await readFile(new URL("../client/linked.tsx", import.meta.url), "utf8");
  assert.equal(sheet.split('action: "remove", ref: itemRef(i)').length - 1, 3, "each Remove and Unpin sends it");
  assert.ok(!sheet.includes('action: "remove", ref: i.key'));
  const { linked, add, ws } = await linkedOn(t);
  // A derived row (a published artifact's, the spec's) is no stored item: what is kept out is its link's.
  await linked.unlink("ws-1", itemRef({ key: "ENG-42", url: link("acme-a"), byLink: true }), "developer", null);
  assert.deepEqual((await ws()).excluded.map(e => issueOrg(e.url)), ["acme-a"]);
  assert.equal((await add(link("acme-b"))).ok, true);
  await linked.unlink("ws-1", link("acme-b"), "developer", null);
  await linked.unlink("ws-1", "ENG-42", "agent-1", null);
  assert.deepEqual([(await add(link("acme-a"))).ok, (await add(link("acme-b"))).ok, (await add(link("acme-c"))).ok], [false, false, false]);
});

test("every-linear-server-feeds-the-queue: unlinking by a link says when another organization's issue with the key stays", async t => {
  const { linked, add } = await linkedOn(t);
  await add(link("acme-b"));
  const { removed, other } = await linked.unlink("ws-1", link("acme-a"), "agent-1", null);
  assert.deepEqual([removed, other], [null, true]);
  assert.equal((await linked.unlink("ws-1", link("acme-b"), "agent-1", null)).other, false);
});

test("every-linear-server-feeds-the-queue: a link that waits for Linear says how long it is tried", async t => {
  const { add, state } = await linkedOn(t);
  state.down = true;
  const r = await add(link("acme-b"));
  assert.ok(r.ok && r.pending && /about a day/.test(r.message) && /link it again/.test(r.message));
});

// ---------- the two state machines, whole ----------

// "swapped": removed, and another organization's new server is there instead, which can't be read yet.
// "never whole": failing since before the other changed.
const STATES = ["on", "off", "removed", "failing", "cut off", "swapped", "never whole"] as const;
for (const a of STATES.slice(0, 6)) test(`every-linear-server-feeds-the-queue: what stays follows from which servers are on, whatever the other's read came to (${a}, and each state of the other)`, async t => {
  for (const b of STATES.filter(b => b !== "swapped")) {
    const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b", priority: 4 }] }, "linear-new": { issues: [{ key: "NEW-1", org: "acme-c" }, { key: "NEW-2", org: "acme-c" }] } };
    const { linear, store, time } = await setup(t, proxy(servers));
    const never = b === "never whole", swapped = a === "swapped";
    const start = { "linear-a": "on", "linear-b": never ? "failing" : "on", "linear-new": "removed" } as const;
    let state: Record<string, typeof STATES[number]> = start;
    const there = (s: string) => state[s] !== "removed";
    const reader = Object.assign(Object.create(linear), { servers: async () => (await linear.servers()).filter(there), configured: async (list: string[]) => list.filter(there),
      viewerId: async (s: string) => { if (s === "linear-new") throw new Error("no account"); return linear.viewerId(s); } }) as LinearIssues;
    const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now, allowed: async () => s => state[s] !== "off" });
    const sweep = async (next: typeof state) => { state = next; for (const s of Object.keys(servers)) Object.assign(servers[s]!, { fail: state[s] === "failing", cut: state[s] === "cut off" }); time.now += H; await queue.sweep("manual"); };
    const holds = async () => { const v = await queue.view({ since: null }); return [v.groups.flatMap(g => g.issues.map(i => i.key)), v.changes.map(c => c.key), (await queue.needs()).raised.map(r => r.key)].map(x => x.sort()); };
    await sweep(state);
    servers["linear-a"]!.issues[0]!.priority = 1; servers["linear-b"]!.issues[0]!.priority = 1;
    await sweep(state);
    const all = never ? ["ENG-1"] : ["ENG-1", "OPS-1"];
    assert.deepEqual(await holds(), [all, all, all]);
    // Swapped for a server that says nothing yet, a removed one may be renamed: it stays until the new one's issues say it isn't.
    const stays = all.filter((_, n) => [a, b][n] !== "off" && (swapped || [a, b][n] !== "removed"));
    const next = { "linear-a": swapped ? "removed" : a, "linear-b": never ? "failing" : b, "linear-new": swapped ? "failing" : "removed" } as const;
    for (const again of ["", ", and the next sweep"]) { await sweep(next); assert.deepEqual(await holds(), [stays, stays, stays], `${a} / ${b}${again}`); }
    if (swapped) {
      const rest = b === "removed" ? [] : stays.filter(k => k !== "ENG-1");
      await sweep({ ...next, "linear-new": "cut off" });
      const [issues, ...more] = await holds();
      assert.deepEqual([issues!.filter(k => !k.startsWith("NEW")), ...more], [rest, rest, rest], `${a} / ${b}, the new one cut off`);
      continue;
    }
    await sweep({ ...start, "linear-b": "on" });
    assert.deepEqual(await holds(), [["ENG-1", "OPS-1"], stays, stays], `${a} / ${b}, then both on again`);
  }
});

for (const viewer of [true, false]) for (const other of [false, true]) test(`every-linear-server-feeds-the-queue: a renamed server's issues wait for its first read under the new name (${viewer ? "" : "no account known, "}${other ? "beside another server" : "the only one"})`, async t => {
  const a: Server = { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }, { key: "ENG-2", org: "acme-a" }], viewer: "alice" };
  const servers: Record<string, Server> = { "linear-a": a, "linear-new": a, "linear-z": { issues: [{ key: "OPS-1", org: "acme-z" }] } };
  const { linear, store, time } = await setup(t, proxy(servers));
  let names = ["linear-a", ...other ? ["linear-z"] : []];
  const reader = Object.assign(Object.create(linear), { servers: async () => names, configured: async (list: string[]) => list.filter(s => names.includes(s)), ...(viewer ? {} : { viewerId: async () => { throw new Error("no account"); } }) }) as LinearIssues;
  const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now });
  const sweep = async () => { time.now += H; await queue.sweep("manual"); };
  const holds = async () => [(await queue.view({})).counts.all, (await queue.view({ since: null })).changes.map(c => [c.key, ...c.kinds]), (await queue.needs()).raised.map(r => r.key)];
  await sweep(); a.issues[0]!.priority = 1; await sweep();
  const want = [other ? 3 : 2, [["ENG-1", "raised"]], ["ENG-1"]];
  assert.deepEqual(await holds(), want);
  names = names.map(n => n === "linear-a" ? "linear-new" : n);
  a.fail = true; await sweep(); await sweep();
  assert.deepEqual(await holds(), want, "not read yet: it may be the old one");
  a.fail = false; await sweep();
  assert.deepEqual(await holds(), want, "read: it is");
  assert.deepEqual(Object.keys((await store.read()).sources).sort(), names.slice().sort());
});

test("every-linear-server-feeds-the-queue: an issue two connections list stays when one goes off while the other can't be read whole", async t => {
  for (const how of ["cut", "fail"] as const) for (const early of [false, true]) {
    const issue = { key: "ENG-1", org: "acme-a", priority: 4 };
    const servers: Record<string, Server> = { "linear-a": { issues: [issue] }, "linear-b": { issues: [issue, { key: "ENG-2", org: "acme-a" }] } };
    const { linear, store, time } = await setup(t, proxy(servers));
    let off = "";
    // The last issue of a cut-off page is lost, the ones before it are read; and nothing says whose account it is.
    const reader = Object.assign(Object.create(linear), { viewerId: async () => { throw new Error("no account"); } }) as LinearIssues;
    const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now, allowed: async () => s => s !== off });
    const holds = async () => [(await queue.view({ since: null })).changes.map(c => [c.key, ...c.kinds]), (await queue.needs()).raised.map(r => r.key)];
    await queue.sweep("morning");
    issue.priority = 1; time.now += H; await queue.sweep("manual");
    servers["linear-b"]![how] = true;
    if (early) { time.now += H; await queue.sweep("manual"); }
    off = "linear-a"; time.now += H; await queue.sweep("manual");
    assert.deepEqual(await holds(), [[["ENG-1", "raised"]], ["ENG-1"]], how);
    servers["linear-b"]![how] = false; time.now += H; await queue.sweep("manual");
    assert.deepEqual(await holds(), [[["ENG-1", "raised"]], ["ENG-1"]], "and doesn't come back as new");
    // Gone from both, nothing holds it.
    servers["linear-b"]!.issues.shift(); time.now += H; await queue.sweep("manual");
    assert.deepEqual(await holds(), [[["ENG-1", "left"]], []]);
  }
});

/** A sweep on each of the next days. */
const daily = async (time: { now: number }, days: number, sweep: () => Promise<unknown>) => { for (let d = 0; d < days; d++) { time.now += 24 * H; await sweep(); } };

test("every-linear-server-feeds-the-queue: a server still set up but not heard from for as long as the log is kept leaves, also while the other fails", async t => {
  for (const fail of [false, true]) {
    const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } };
    const { linear, store, time } = await setup(t, proxy(servers));
    let names = ["linear-a", "linear-b"];
    const queue = new LinearQueue({ store, linear: Object.assign(Object.create(linear), { servers: async () => names, configured: async (list: string[]) => list }) as LinearIssues, clock, now: () => time.now });
    const keys = async () => (await queue.view({})).groups.flatMap(g => g.issues.map(i => i.key)).sort();
    await queue.sweep("morning");
    names = ["linear-b"]; servers["linear-b"]!.fail = fail;
    await daily(time, queueWords.QUEUE.logDays, () => queue.sweep("manual"));
    assert.deepEqual(await keys(), ["ENG-1", "OPS-1"]);
    await daily(time, 1, () => queue.sweep("manual"));
    assert.deepEqual(await keys(), ["OPS-1"]);
  }
});

test("every-linear-server-feeds-the-queue: what a new add does to the item with its key", async t => {
  const C = link("acme-c"), adds = ["ENG-42", link("acme-a"), link("acme-b"), C, link("acme-d")];
  // Per existing item, the item after each add: the organization, with "?" when Linear never confirmed it, "no" when refused.
  const table: Record<string, string[]> = {
    none: ["a", "a", "b", "c?", "d?"],
    "ENG-42": ["a", "a", "b", "a no", "a no"],
    [link("acme-b")]: ["b", "a", "b", "b no", "b no"],
    [C]: ["c?", "a", "b", "c?", "c? no"],
  };
  for (const [first, want] of Object.entries(table)) {
    const got: string[] = [];
    for (const next of adds) {
      const { add, ws } = await linkedOn(t);
      if (first !== "none") assert.equal((await add(first)).ok, true);
      const { ok } = await add(next), [item, ...more] = (await ws()).items;
      assert.equal(more.length, 0);
      const checked = [item!.title, item!.status, item!.checkedAt].map(Boolean);
      assert.equal(new Set(checked).size, 1, "nothing of one issue is left on the other");
      got.push(`${issueOrg(item!.url)!.slice(-1)}${checked[0] ? "" : "?"}${ok ? "" : " no"}`);
    }
    assert.deepEqual(got, want, first);
  }
});

// ---------- one rule for whose issue it is, wherever it is asked ----------

test("every-linear-server-feeds-the-queue: a server that was never read whole stays while it is only disconnected", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { fail: true, issues: [{ key: "OPS-1", org: "acme-b" }] } };
  const { linear, store, time } = await setup(t, proxy(servers));
  let names = ["linear-a", "linear-b"];
  const queue = new LinearQueue({ store, linear: Object.assign(Object.create(linear), { servers: async () => names, configured: async (list: string[]) => list }) as LinearIssues, clock, now: () => time.now });
  await queue.sweep("morning");
  names = ["linear-a"]; time.now += H;
  const r = await queue.sweep("manual");
  assert.deepEqual([r.complete, r.error, "linear-b" in (await store.read()).sources], [false, "linear-b: Linear isn't connected.", true]);
  names = []; time.now += H;
  assert.deepEqual([(await queue.sweep("manual")).off, (await queue.view({})).counts.all], [false, 1], "set up but not answering is not off");
  names = ["linear-a"]; await daily(time, queueWords.QUEUE.logDays - 1, () => queue.sweep("manual"));
  assert.ok("linear-b" in (await store.read()).sources); time.now += 24 * H;
  assert.deepEqual([(await queue.sweep("manual")).complete, Object.keys((await store.read()).sources)], [true, ["linear-a"]]);
});

const issuesOnly = (issues: ReturnType<typeof toLinearIssue>[], more: object = {}) => ({ list: async () => ({ status: "ok", issues, at: TUE, more: false }), get: async () => null, search: async () => ({ status: "ok", issues: [], at: TUE, more: false }), ...more });
const dispatchOn = (d: object) => new DispatchService({ projects: async () => [], learned: async () => ({}), existing: async () => null, defaultBase: async () => null, multiplicity: async () => false, store: { read: async () => ({ version: 1, actions: [], rules: [], noTeam: null, lastProjectId: null, records: [], bases: {} }) }, ...d } as never);

test("every-linear-server-feeds-the-queue: New offers every organization's ask on a key, and the listed issue shows only its own", async () => {
  const pick = (org: string) => ({ note: `n-${org}`, key: "ENG-42", title: `${org} ENG-42`, titled: true, url: link(org), reason: `${org} ask`, source: "Dana", until: null, urgent: false, at: "2026-11-10T06:00:00.000Z", why: "" });
  const issues = (url: string | null) => issuesOnly([{ ...toLinearIssue(raw({ key: "ENG-42", org: "acme-b" }), true)!, url }]);
  // `taken`: a workspace has the listed issue. What New offers first, with what starts it and its reason.
  const offered = async (listed: string | null, taken: boolean, picks: ReturnType<typeof pick>[], open = false) => {
    const sources = await dispatchOn({ linear: issues(listed), compass: async () => picks, ...(taken ? { existing: async () => ({ workspaceId: "ws-1", title: "Work", state: "open", projectId: null }) } : {}) }).sources();
    const rows = newRows(sources as never, "", TUE, open).rows;
    assert.equal(new Set(rows.map(r => r.id)).size, rows.length, "every row can be selected");
    return rows.flatMap(r => r.kind === "issue" ? [[rowSource(r), r.reason ?? null, r.taken]] : []);
  };
  const a = [link("acme-a"), "acme-a ask", false], b = [link("acme-b"), "acme-b ask", false];
  assert.deepEqual(await offered(link("acme-b"), false, [pick("acme-a"), pick("acme-b")]), [a, b]);
  assert.deepEqual(await offered(link("acme-b"), true, [pick("acme-a")]), [a], "the listed one has a workspace, this one doesn't");
  assert.deepEqual(await offered(link("acme-b"), true, [pick("acme-a")], true), [a, [link("acme-b"), null, true]]);
  assert.deepEqual(await offered(link("acme-b"), true, [{ ...pick("acme-b"), url: null as never }]), [], "a key alone can be the taken one");
  assert.deepEqual(await offered(null, false, [pick("acme-a")]), [["ENG-42", "acme-a ask", false]]);
});

test("every-linear-server-feeds-the-queue: only a server that lists the link's organization says its issue isn't in Linear", async () => {
  const dispatch = dispatchOn({ linear: issuesOnly([], { reads: async (_: string, url: string) => url.includes("acme-b") }) });
  const state = async (ref: string) => (await dispatch.readSource(ref)).state ?? null;
  assert.deepEqual([await state("ENG-42"), await state(link("acme-b")), await state(link("acme-c"))], ["Not found in Linear", "Not found in Linear", null]);
});

test("every-linear-server-feeds-the-queue: one failed read counts once for a key, however many links share it", async t => {
  const { linked, store, reads, state } = await linkedOn(t);
  state.down = true;
  await store.mutate(f => { setTeams(f, ["ENG"], TUE); noteCandidate(f, "ws-1", "ENG-42", TUE); for (const [n, org] of ["acme-c", "acme-d", "acme-e"].entries()) noteCandidate(f, `ws-${n + 2}`, "ENG-42", TUE, true, link(org)); });
  await linked.drain();
  assert.deepEqual([reads, Object.values((await store.read()).workspaces).map(w => w.candidates[0]!.failures)], [["ENG-42"], [1, 1, 1, 1]]);
});

test("every-linear-server-feeds-the-queue: a key-only ask is an ask on the free issue while a workspace has the other organization's", async () => {
  const list = (notes: CompassNote[]) => clock().then(c => suggestions(notes, compassSettingsSchema.parse({ sources: [DANA] }), { now: TUE, clock: c, taken: (_, url) => !url || url.includes("acme-a"), removed: new Set() }));
  const chat = { ...ask("n-chat", null), until: "2026-11-10" };
  assert.deepEqual((await list([ask("n-a", "acme-a"), { ...ask("n-b", "acme-b"), until: "2026-11-12" }, chat])).map(s => [s.note, issueOrg(s.url)]), [["n-chat", "acme-b"]], "the soonest ask heads the free issue");
  assert.deepEqual(await list([ask("n-a", "acme-a"), chat]), [], "with none free it is taken");
});

async function compassOn(t: TestContext, notes: CompassNote[], issues: () => ReadonlyMap<string, { title: string; url: string | null }> = () => new Map(), orgs: readonly string[] = []) {
  const dir = await tempDir(t, "linear-sources-remove-");
  const settings = testStore(MorningBriefStore, dir), store = testStore(CompassStore, dir);
  await settings.mutate(f => { f.compass = compassSettingsSchema.parse({ sources: [DANA] }); });
  await store.mutate(f => { f.notes = notes; });
  const compass = new Compass({ settings, store, clock, now: () => TUE, issues: async () => issues(), orgs: async () => new Set(orgs), index: async () => ({ workspaces: [], issueWorkspace: () => null }) } as never);
  return { compass, removed: async () => (await store.read()).removed.map(r => r.note).sort() };
}

test("every-linear-server-feeds-the-queue: Remove on a row with no link takes the asks it shows, whatever its server is called", async t => {
  const bare = { ...raise("acme-b"), url: null, source: "linear-b" };
  const { compass, removed } = await compassOn(t, [ask("n-b", "acme-b"), ask("n-chat", null)]);
  const rows = nobodyNeeds([bare], await compass.suggestions());
  assert.deepEqual(rows.map(r => r.ref), ["linear-b/ENG-42"]);
  assert.equal(await compass.removeIssue(rows[0]!.ref!, false, rows), 2);
  assert.deepEqual(await removed(), ["n-b", "n-chat"]);
  assert.equal(await compass.removeIssue(rows[0]!.ref!, true), 2);
  assert.deepEqual(await removed(), []);
  // Beside its organization's own row, the ask goes with that one.
  const both = nobodyNeeds([bare, raise("acme-b")], await compass.suggestions());
  await compass.removeIssue("linear-b/ENG-42", false, both);
  assert.deepEqual(await removed(), []);
  await compass.removeIssue("acme-b/ENG-42", false, both);
  assert.deepEqual(await removed(), ["n-b"]);
});

test("every-linear-server-feeds-the-queue: Undo brings an ask back after the queue learned whose its key is, and counts only what came back", async t => {
  let listed = new Map<string, { title: string; url: string | null }>();
  const { compass, removed } = await compassOn(t, [ask("n-chat", null)], () => listed);
  await compass.removeIssue("/ENG-42", false);
  listed = new Map([["ENG-42", { title: "x", url: link("acme-b") }]]);
  assert.equal(await compass.removeIssue("acme-b/ENG-42", true), 0, "another row's Remove took it");
  assert.equal(await compass.removeIssue("/ENG-42", true), 1);
  assert.deepEqual(await removed(), []);
  assert.equal(await compass.removeIssue("/ENG-42", true), 0, "nothing left to bring back");
});

test("every-linear-server-feeds-the-queue: an issue that takes another organization's place brings its own words", async t => {
  const { linked, ws } = await linkedOn(t);
  await linked.link("ws-1", link("acme-c"), { origin: "registered", by: "agent-1", why: "acme-c's reason" });
  const r = await linked.link("ws-1", link("acme-b"), { origin: "registered", by: "agent-2" });
  assert.ok(r.ok && !r.pending && r.created, "it is linked now, not already");
  const [i] = (await ws()).items;
  assert.deepEqual([issueOrg(i!.url), i!.by, i!.why], ["acme-b", "agent-2", null]);
});

test("every-linear-server-feeds-the-queue: an agent's link doesn't replace the developer's, and the reply says so", async t => {
  const { linked, add, ws } = await linkedOn(t);
  await linked.link("ws-1", link("acme-c"), { origin: "manual", by: "developer" });
  const r = await add(link("acme-b"));
  assert.ok(!r.ok && /another organization's ENG-42 is linked here/i.test(r.reason));
  assert.deepEqual((await ws()).items.map(i => issueOrg(i.url)), ["acme-c"]);
});

test("every-linear-server-feeds-the-queue: linear_queue gives each raised issue the name dismiss_item takes", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-42", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "ENG-42", org: "acme-b", priority: 4 }] } };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  for (const s of Object.values(servers)) s.issues[0]!.priority = 1;
  time.now += H; await queue.sweep("manual");
  const refs = async () => (await queue.view({})).raised.map(r => r.ref).sort();
  assert.deepEqual(await refs(), ["acme-a/ENG-42", "acme-b/ENG-42"]);
  await queue.dismissRaise("acme-a/ENG-42", false);
  assert.deepEqual(await refs(), ["acme-b/ENG-42"]);
  const tools = await readFile(new URL("../server/mcp.mjs", import.meta.url), "utf8");
  for (const name of ["linear_queue", "dismiss_item"]) assert.match(tools.split("\n").find(l => l.startsWith(`  ["${name}"`))!, /\bref\b/, name);
});

test("every-linear-server-feeds-the-queue: a link never gets the title another organization's issue has here", () => {
  const titles = localTitles([{ enable_tracking: true, artifacts: [], spec: { url: link("acme-a"), title: "acme-a's plan", source: "developer" } }] as never);
  assert.deepEqual([link("acme-a"), link("acme-b")].map(u => titles.get(titleKey(u))?.title ?? null), ["acme-a's plan", null]);
});

test("every-linear-server-feeds-the-queue: a workspace's spec shows as itself while another organization's issue with its key is linked", async t => {
  const { add, ws } = await linkedOn(t);
  await add(link("acme-b"));
  const spec = (org: string) => linkedView("ws-1", ws0, { spec: { url: link(org), title: `${org} plan` }, artifacts: [] }).items.map(i => [issueOrg(i.url), i.title, i.spec]);
  const ws0 = await ws();
  assert.deepEqual(spec("acme-b"), [["acme-b", "ENG-42 read", true]]);
  assert.deepEqual(spec("acme-a"), [["acme-b", "ENG-42 read", false], ["acme-a", "acme-a plan", true]], "both show");
  const { items } = linkedView("ws-1", ws0, { spec: { url: link("acme-a"), title: "plan" }, artifacts: [] });
  assert.equal(new Set(items.map(itemRef)).size, 2, "each row has a name of its own");
});

test("every-linear-server-feeds-the-queue: a link is checked while the first server's teams aren't known", async t => {
  const { store, reads, ws } = await linkedOn(t);
  const linked = new LinkedService({ store, now: () => TUE, sources: { teams: async () => { throw new Error("down"); }, reads: async () => true, issue: async (key, url) => { reads.push(url ?? key); return { title: "read", state: "Todo", url: url ?? null }; } } });
  await store.mutate(f => { noteCandidate(f, "ws-1", "ENG-42", TUE, true, link("acme-b")); noteCandidate(f, "ws-1", "ENG-7", TUE); });
  await linked.drain();
  assert.deepEqual([reads, (await ws()).items.map(i => i.key), (await ws()).candidates.map(c => c.key)], [[link("acme-b")], ["ENG-42"], ["ENG-7"]]);
});

test("every-linear-server-feeds-the-queue: Remove on a row beside another organization's spec takes only that row", async t => {
  const { linked, store, ws } = await linkedOn(t);
  // Found by its key alone, on the first server (acme-a); the spec is acme-b's.
  await store.mutate(f => { setTeams(f, ["ENG"], TUE); noteCandidate(f, "ws-1", "ENG-42", TUE); });
  await linked.drain();
  const rows = async () => linkedView("ws-1", await ws(), { spec: { url: link("acme-b"), title: "plan" }, artifacts: [] }).items;
  const [row, spec] = await rows();
  assert.deepEqual([issueOrg(row!.url), spec!.spec], ["acme-a", true]);
  await linked.unlink("ws-1", itemRef(row!), "developer", null);
  assert.deepEqual((await rows()).map(i => [issueOrg(i.url), i.spec]), [["acme-b", true]]);
  await store.mutate(f => { noteCandidate(f, "ws-1", "ENG-42", TUE); });
  assert.deepEqual((await ws()).candidates, [], "and its key doesn't bring it back");
  // The page that lists what was found names its rows the same way.
  assert.ok(!(await readFile(new URL("../client/view-r.tsx", import.meta.url), "utf8")).includes("res.found.map(x => <View key={x.key}"));
});

test("every-linear-server-feeds-the-queue: a server that takes over from one turned off brings no news, also when its first read fails", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }], fail: true } };
  const { linear, store, time } = await setup(t, proxy(servers));
  let on = "linear-a";
  const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => s => s === on });
  await queue.sweep("morning");
  on = "linear-b"; time.now += H; await queue.sweep("manual");
  servers["linear-b"]!.fail = false; time.now += H; await queue.sweep("manual");
  const v = await queue.view({ since: null });
  assert.deepEqual([v.counts.all, v.changes], [1, []]);
});

test("every-linear-server-feeds-the-queue: a server turned off after a sweep is out of AI priority, Needs you and the queue at once, and back as it was", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }, { key: "ENG-2", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b", priority: 4 }] }, "linear-a2": { issues: [{ key: "ENG-2", org: "acme-a" }] } };
  const host = proxy(servers), { linear, store, time } = await setup(t, host);
  let off: string[] = [];
  const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => s => !off.includes(s) });
  await queue.sweep("morning");
  for (const s of Object.values(servers)) for (const i of s.issues) if (i.priority) i.priority = 1;
  time.now += H; await queue.sweep("manual");
  const now = async () => { const v = await queue.view({ since: null }), n = await queue.needs(); return [urls(await queue.forRanker()), v.counts.all, v.changes.map(c => c.key).sort(), v.raised.map(r => r.key).sort(), n.raised.map(r => r.key).sort(), [...n.issues.keys()].sort(), (await queue.snapshotIssues()).length]; };
  const all = [["acme-a/ENG-1", "acme-a/ENG-2", "acme-b/OPS-1"], 3, ["ENG-1", "OPS-1"], ["ENG-1", "OPS-1"], ["ENG-1", "OPS-1"], ["ENG-1", "ENG-2", "OPS-1"], 3];
  assert.deepEqual(await now(), all);
  const revision = (await queue.needs()).revision;
  host.calls.length = 0; off = ["linear-a"];
  assert.deepEqual(await now(), [["acme-a/ENG-2", "acme-b/OPS-1"], 2, ["OPS-1"], ["OPS-1"], ["OPS-1"], ["ENG-2", "OPS-1"], 2], "ENG-2 is on linear-a2 too");
  assert.notEqual((await queue.needs()).revision, revision, "an open brief reads again");
  off = [];
  assert.deepEqual(await now(), all);
  off = Object.keys(servers);
  await assert.rejects(queue.forRanker(), SourceOffError);
  assert.deepEqual([(await queue.view({})).counts.all, host.calls.length], [0, 0]);
});

test("every-linear-server-feeds-the-queue: Linear turned off on the agent reader empties a queue kept from before servers were", async t => {
  const host = proxy({ "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] } }), { linear, store, tools, time } = await setup(t, host);
  let on = new Set(["linear-a"]);
  const listed = parseReadTools(await host.run("mcpproxy", ["tools"]));
  tools.useAgent({ tools: async () => listed, wantedNow: async () => on, upstreams: async () => [] } as never);
  (tools as unknown as { run: unknown }).run = async () => { throw Object.assign(new Error("spawn mcpproxy ENOENT"), { code: "ENOENT" }); };
  await store.mutate(f => { f.sweeps = [{ at: "2026-11-10T07:00:00.000Z", complete: true, pages: 1, issues: { "ENG-1": toQueueIssue(toLinearIssue(raw({ key: "ENG-1", org: "acme-a" }), true)!) } }]; });
  const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => s => on.has(s) });
  assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-1"], "on: the snapshot serves");
  on = new Set();
  await assert.rejects(queue.forRanker(), SourceOffError);
  assert.equal((await queue.view({})).counts.all, 0);
});

test("every-linear-server-feeds-the-queue: AI priority reads whose issue a workspace has when only the other organization's is in the queue", () => {
  const w = (links?: RankWorkstream["links"]): RankWorkstream => ({ id: "ws-a", title: "ws-a", branch: null, group: "running", ask: null, prs: [], keys: ["ENG-42"], dormant: false, ...(links ? { links } : {}) });
  const inputs = (org: string, links?: RankWorkstream["links"]): RankInputs => ({ workstreams: [w(links)], linear: [{ key: "ENG-42", title: "x", priority: "High", status: "Todo", due: null, project: null, milestone: null, url: link(org) }], slack: [], github: [], planning: null });
  const own = [{ key: "ENG-42", url: link("acme-a") }], line = (i: RankInputs) => rankPrompt(i, "2026-11-10", 20_000).split("\n").find(l => l.startsWith("ws-"))!;
  assert.ok(line(inputs("acme-b", own)).includes(`ENG-42 (${link("acme-a")})`));
  assert.notEqual(stableInputs(inputs("acme-b", own)), stableInputs(inputs("acme-b")), "linking it ranks again");
  assert.ok(!line(inputs("acme-a", own)).includes("https://"), "one organization: the key says it");
  assert.equal(stableInputs(inputs("acme-a", own)), stableInputs(inputs("acme-a")));
});

test("every-linear-server-feeds-the-queue: an issue's name works in any case, for its Remove, its Undo and why it is suggested", async t => {
  const servers: Record<string, Server> = { "Linear B": { issues: [{ key: "ENG-7", org: "x", url: null, priority: 4 }] }, "linear-a": { issues: [{ key: "ENG-42", org: "acme-a", priority: 4 }] } };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  for (const s of Object.values(servers)) s.issues[0]!.priority = 1;
  time.now += H; await queue.sweep("manual");
  const refs = async () => (await queue.needs()).raised.map(r => r.ref).sort();
  assert.deepEqual(await refs(), ["Linear B/ENG-7", "acme-a/ENG-42"]);
  for (const name of ["ACME-A/ENG-42", "acme-a/eng-42", "eng-42"]) {
    assert.ok(dismissRpc.input.safeParse({ issue: name }).success);
    assert.deepEqual([await queue.dismissRaise(name, false), await refs()], [{ name: "ENG-42" }, ["Linear B/ENG-7"]], name);
    await queue.dismissRaise(name, true);
    assert.deepEqual(await refs(), ["Linear B/ENG-7", "acme-a/ENG-42"], name);
  }
  await queue.dismissRaise("linear b/eng-7", false);
  assert.deepEqual(await refs(), ["acme-a/ENG-42"]);
  // Compass's half of the same row.
  const bare = { ...raise("acme-b"), url: null, source: "Linear B" };
  const { compass, removed } = await compassOn(t, [ask("n-b", "acme-b"), ask("n-chat", null)]);
  const rows = nobodyNeeds([bare], await compass.suggestions());
  assert.equal(await compass.removeIssue("linear b/eng-42", false, rows), 2);
  assert.deepEqual(await removed(), ["n-b", "n-chat"]);
  assert.equal(await compass.removeIssue("LINEAR B/ENG-42", true), 2);
  assert.deepEqual((await compass.why({ issue: "acme-b/eng-42" })).notes.length, (await compass.why({ issue: "ENG-42" })).notes.length);
});

test("every-linear-server-feeds-the-queue: a Linear link in any case is its issue", () => {
  const typed = "https://linear.app/ACME-B/issue/eng-42/x";
  assert.deepEqual([classifyLink(typed)?.kind, classifyLink(typed)?.key, issueOrg(classifyLink(typed)?.url)], ["linear", "ENG-42", "acme-b"]);
  assert.deepEqual([dispatchWords.parseSource(typed).kind, dispatchWords.parseSource(typed).key], ["linear", "ENG-42"]);
  // One organization, however its links spell it.
  const f = emptyLinkedFile();
  for (const [id, url] of [["ws-1", link("acme-b", "ENG-1")], ["ws-2", link("ACME-B", "ENG-2")]] as const) upsertItem(f.workspaces[id] = { items: [], excluded: [], candidates: [] }, { key: id === "ws-1" ? "ENG-1" : "ENG-2", kind: "linear", url, byLink: true, origin: "manual" }, TUE);
  assert.equal(prIssueLinks({ file: f, workspace: null, branch: "eng-9-x" })[0]!.url, "https://linear.app/acme-b/issue/ENG-9");
});

test("every-linear-server-feeds-the-queue: links given on purpose while Linear is down are each tried in turn, and the last one stands", async t => {
  const { store, state, add, ws, linked, reads } = await linkedOn(t), waiting = async () => (await ws()).asked?.map(a => [issueOrg(a.url), a.failures, a.retryAt]);
  state.down = true;
  await store.mutate(f => { noteCandidate(f, "ws-1", "ENG-42", TUE, true, link("acme-a")); });
  await add(link("acme-b")); await add("ENG-42"); await add("ENG-42");
  assert.deepEqual([await waiting(), (await ws()).candidates], [[["acme-b", 0, null], [null, 0, null]], []], "the same one again waits once, and one only seen has nothing to say");
  await store.mutate(f => { noteCandidate(f, "ws-1", "ENG-42", TUE, true, link("acme-a")); });
  assert.deepEqual((await ws()).candidates, []);
  // The drain's failures count, and it waits 1 h; a key alone waits for the link before it, and costs no read.
  reads.length = 0; await linked.drain(); await linked.drain();
  assert.deepEqual([reads, await waiting()], [["b/ENG-42"], [["acme-b", 1, new Date(TUE + H).toISOString()], [null, 0, null]]]);
  // Another link with its key goes after them, and tries them too: now, whatever they wait for.
  state.down = false; reads.length = 0;
  assert.equal((await add("ENG-42")).ok, true);
  assert.deepEqual([reads, (await ws()).items.map(i => issueOrg(i.url)), await waiting()], [["b/ENG-42"], ["acme-b"], undefined]);
});

test("every-linear-server-feeds-the-queue: a link that says whose a waiting key is starts its own wait", () => {
  const f = emptyLinkedFile(); setTeams(f, ["ENG"], TUE);
  noteCandidate(f, "ws-1", "ENG-42", TUE);
  const c = () => f.workspaces["ws-1"]!.candidates[0]!, waits = () => [issueOrg(c().url), c().failures, c().retryAt];
  Object.assign(c(), { failures: 3, retryAt: "2026-11-11T00:00:00.000Z" });
  noteCandidate(f, "ws-1", "ENG-42", TUE);
  assert.deepEqual(waits(), [null, 3, "2026-11-11T00:00:00.000Z"], "the same key again");
  noteCandidate(f, "ws-1", "ENG-42", TUE, true, link("acme-b"));
  assert.deepEqual(waits(), ["acme-b", 0, null]);
});

test("every-linear-server-feeds-the-queue: a PR's branch key names no issue when two organizations have it, whichever item comes first", () => {
  const f = emptyLinkedFile();
  const put = (id: string, org: string | null) => upsertItem(f.workspaces[id] = { items: [], excluded: [], candidates: [] }, { key: "ENG-42", kind: "linear", url: org && link(org), byLink: !!org, title: org, origin: "manual" }, TUE);
  const pane = () => prIssueLinks({ file: f, workspace: null, branch: "eng-42-x" }).map(i => [i.title, i.url]);
  put("ws-key", null); put("ws-a", "acme-a");
  assert.deepEqual(pane(), [["acme-a", link("acme-a")]], "one organization: its own item, not the one with no link");
  put("ws-b", "acme-b");
  assert.deepEqual(pane(), [[null, null]]);
});

test("every-linear-server-feeds-the-queue: New sends a listed issue's link, and a pasted link stays the one pasted", () => {
  const listed = (org: string, url?: null) => toLinearIssue(raw({ key: "ENG-42", org, ...(url === null ? { url } : {}) }), true)!;
  const rows = (issue: ReturnType<typeof listed>, query: string) => { const r = newRows({ linear: { status: "ok", issues: [issue], at: TUE, more: false }, routes: {}, compass: [] } as never, query, TUE); return rowSource(r.rows.find(x => x.id === r.selected))!; };
  assert.equal(issueOrg(rows(listed("acme-b"), "")), "acme-b");
  assert.equal(issueOrg(rows(listed("acme-b"), link("acme-b"))), "acme-b");
  assert.equal(rows(listed("acme-b", null), link("acme-b")), link("acme-b"), "a listed issue with no link isn't known to be it");
  assert.equal(rows(listed("acme-b", null), "ENG-42"), "ENG-42");
});

test("every-linear-server-feeds-the-queue: Dispatch keeps a link's organization beside a listed issue with no link, and quotes only its own ask", async () => {
  const bare = toLinearIssue(raw({ key: "ENG-42", org: "acme-a", url: null }), true);
  const dispatch = dispatchOn({ linear: issuesOnly([bare], { get: async () => { throw new Error("down"); } }) });
  for (const body of [true, false]) assert.equal((await dispatch.readSource(link("acme-b"), { body })).url, link("acme-b"));
  const pick = (org: string | null) => ({ note: `n-${org}`, key: "ENG-42", title: "x", titled: false, url: org && link(org), reason: "", source: "Dana", until: null, urgent: false, at: "", why: `${org} said` });
  const why = async (ref: string, ...picks: ReturnType<typeof pick>[]) => (await dispatchOn({ linear: issuesOnly([], { get: async () => { throw new Error("down"); } }), compass: async () => picks,
    store: { read: async () => ({ version: 1, actions: [{ id: "act", name: "Act", icon: "Play", description: "", instructions: "why: {why}", agent: null, workspace: "local", branch: "title", follow: { goalFromSource: false, specFromArtifact: false, askWhenPlanReady: false }, appliesTo: ["issue"], hidden: false }], rules: [], noTeam: null, lastProjectId: null, records: [], bases: {} }) }, agent: async () => ({ label: "", config: {} }) }).preview({ source: ref, actionId: "act" } as never)).instructions;
  assert.match(await why(link("acme-b"), pick(null), pick("acme-b")), /acme-b said/);
  assert.match(await why(link("acme-b"), pick(null)), /null said/);
  assert.doesNotMatch(await why("ENG-42", pick("acme-a"), pick("acme-b")), /said/, "nothing says whose");
});

test("every-linear-server-feeds-the-queue: undoing a removal takes the link it was removed by", async t => {
  const { linked, add, ws, store } = await linkedOn(t);
  await add(link("acme-b"));
  await linked.unlink("ws-1", link("acme-b"), "developer", null);
  assert.equal(await linked.undo("ws-1", link("acme-a")), false, "another organization's");
  assert.equal(await linked.undo("ws-1", link("acme-b")), true);
  assert.deepEqual([(await ws()).items.map(i => issueOrg(i.url)), (await ws()).excluded], [["acme-b"], []]);
  // Two removals of one key: each link undoes its own.
  await linked.unlink("ws-1", link("acme-b"), "developer", null);
  await store.mutate(f => { excludeItem(f.workspaces["ws-1"]!, "ENG-42", "developer", null, TUE, link("acme-a")); });
  assert.equal(await linked.undo("ws-1", link("acme-b")), true);
  assert.deepEqual((await ws()).excluded.map(e => issueOrg(e.url)), ["acme-a"]);
  assert.equal(await linked.undo("ws-1", "eng-42"), true, "its key: the last removal, which took no item");
});

test("every-linear-server-feeds-the-queue: the day's message labels its evidence with the issue's key", () => {
  const c = [change("acme-a"), change("acme-b")].map(c => ({ ...c, workspace: { workspaceId: "ws-1", title: "w" } }));
  const { lines } = sinceBlock({ since: SINCE, changes: c, counts: { all: 2 } }, TUE, "UTC");
  assert.deepEqual(lines.map(l => l.source), [null, null]);
  assert.deepEqual(sinceLines({ linear: lines, merged: [], reviews: [], cleared: { line: null, titles: [] } }).flatMap(l => (l.evidence ?? []).map(e => e.label)), ["ENG-42", "ENG-42"]);
});

test("every-linear-server-feeds-the-queue: every ask on an issue is said on its Since line, one with no link too", async () => {
  const lines = (...asks: { org: string | null; words: string }[]) => sinceBlock({ since: SINCE, changes: [change("acme-a"), change("acme-b")], counts: { all: 2 },
    compass: { from: ["Dana"], lines: asks.map(a => ({ id: `c:needs:${a.org ? `${a.org}/` : ""}ENG-42`, kind: "needs", head: "ENG-42", meta: null, sub: `x · ${a.words}`, source: "ENG-42", workspace: null, url: a.org && link(a.org) })) } } as never, TUE, "UTC").lines.map(l => [issueOrg(l.url), l.sub!.split(" · ").slice(2)]);
  assert.deepEqual(lines({ org: null, words: "any" }, { org: "acme-b", words: "b" }), [["acme-a", ["any"]], ["acme-b", ["any", "b"]]]);
});

test("every-linear-server-feeds-the-queue: a spec says whose a linked item with no link is, and another organization's page is a row of its own", () => {
  const ws = { items: [], excluded: [], candidates: [] };
  upsertItem(ws, { key: "ENG-42", kind: "linear", url: null, title: null, origin: "extracted" }, TUE);
  const { items } = linkedView("ws-1", ws, { spec: { url: link("acme-a"), title: "plan" }, artifacts: [{ url: link("acme-b"), title: "b", firstAt: null, lastAt: null, by: null }] });
  assert.deepEqual(items.map(i => [issueOrg(i.url), i.spec]), [["acme-a", true], ["acme-b", false]]);
  assert.equal(new Set(items.map(itemRef)).size, 2);
});

test("every-linear-server-feeds-the-queue: a Linear link kept as a plain link is removed and brought back as the row it is", async t => {
  const { linked, store, ws } = await linkedOn(t), url = "https://linear.app/acme-b/issue/eng-42/x";
  await store.mutate(f => { upsertItem(f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] }, { key: url, kind: "link", url, origin: "manual" }, TUE); });
  await linked.unlink("ws-1", itemRef((await ws()).items[0]!), "developer", null);
  assert.deepEqual([(await ws()).items, (await ws()).excluded.map(e => e.key)], [[], [url]], "its issue isn't kept out");
  assert.equal(await linked.undo("ws-1", url), true);
  assert.deepEqual([(await ws()).items.map(i => i.key), (await ws()).excluded], [[url], []]);
});

test("every-linear-server-feeds-the-queue: Linear turned off empties a queue kept from before servers were at once, and an unknown host doesn't", async t => {
  const host = proxy({ "linear-a": { issues: [] } }), { store, time } = await setup(t, host);
  let down = true;
  const tools = new SourceDirectory(async (c, args) => { if (down) throw new Error("mcpproxy is down"); return host.run(c, args); }, () => time.now), linear = new LinearIssues(tools, () => time.now);
  const issue = (priority: number) => ({ "ENG-1": toQueueIssue(toLinearIssue(raw({ key: "ENG-1", org: "acme-a", priority }), true)!) });
  await store.mutate(f => {
    f.sweeps = [{ at: "2026-11-10T07:00:00.000Z", complete: true, pages: 1, issues: issue(1) }];
    f.log = [{ ...raise("acme-a"), key: "ENG-1", url: link("acme-a", "ENG-1"), at: "2026-11-10T07:00:00.000Z", before: { priority: 4, due: null, state: "Todo" }, after: { priority: 1, due: null, state: "Todo" } } as never];
  });
  let on = true;
  const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => () => on });
  const count = async () => [(await queue.view({})).counts.all, (await queue.needs()).raised.length, (await queue.snapshotIssues()).length];
  const full = await count();
  assert.equal(full[0], 1);
  on = false;
  assert.deepEqual(await count(), full, "the host can't be asked: unknown is not off");
  down = false; await tools.discover("always");
  assert.deepEqual(await count(), [0, 0, 0]);
  on = true;
  assert.deepEqual(await count(), full);
});

test("every-linear-server-feeds-the-queue: why an issue is suggested is told from its own organization's asks", async t => {
  const { compass } = await compassOn(t, [ask("n-b", "acme-b")]);
  const why = async (issue: string) => { const r = await compass.why({ issue }); return [r.notes.length, r.needsYou.suggested]; };
  assert.deepEqual([await why("acme-a/ENG-42"), await why("ACME-B/eng-42"), await why("ENG-42")], [[0, false], [1, true], [1, true]]);
  assert.deepEqual([await why("https://linear.app/acme-b/issue/ENG-42"), await why("https://linear.app/Acme-B/issue/eng-42/a-title?x=1"), await why("https://linear.app/acme-a/issue/ENG-42")], [[1, true], [1, true], [0, false]], "a link is its organization's issue");
  const { compass: bare } = await compassOn(t, [ask("n-chat", null)]);
  assert.equal((await bare.why({ issue: "acme-a/ENG-42" })).notes.length, 1, "one that names only a key is on each");
});

for (const [fallback, lists] of [["the agent reader", []], ["the agent reader, which lists one of them too", ["linear-a"]], ["mcpproxy", []]] as const) test(`every-linear-server-feeds-the-queue: an endpoint outage keeps its servers' issues, with ${fallback} serving; one turned off or an endpoint taken out still leaves`, async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b", priority: 4 }] } };
  const host = proxy(servers), { linear, store, tools, time } = await setup(t, host);
  let endpoint: object | null = { url: "http://127.0.0.1:1/mcp" }, down = false, agentReads = 0;
  const listed = async (has: (s: string) => boolean) => parseReadTools(await host.run("mcpproxy", ["tools"])).filter(x => has(x.server));
  tools.useHttp({ endpoint: async () => endpoint, tools: async () => { if (down) throw new Error("connect ECONNREFUSED"); return listed(() => true); },
    call: async (server: string, tool: string, args: object) => mcpproxyText(await host.run("mcpproxy", [`--tool-name=${server}:${tool}`, `--json_args=${JSON.stringify(args)}`])) } as never);
  const names: readonly string[] = lists;
  if (fallback === "mcpproxy") Object.assign(tools, { run: async (_: string, args: string[]) => args[0] === "tools" ? JSON.stringify([]) : args[0] === "upstream" ? JSON.stringify([]) : Promise.reject(new Error("not here")) });
  else {
    Object.assign(tools, { run: async () => { throw Object.assign(new Error("spawn mcpproxy ENOENT"), { code: "ENOENT" }); } });
    tools.useAgent({ tools: async () => listed(s => names.includes(s)), wantedNow: async () => new Set(), upstreams: async () => names.map(name => ({ name, enabled: true })), read: async () => { agentReads++; throw new Error("never"); } } as never);
  }
  const settings = testStore(MorningBriefStore, await tempDir(t, "linear-sources-outage-"));
  const sources = new BriefSources({ store: settings, tools, deviceZone: () => "UTC", now: () => time.now, ranker: async () => ({ lastRunAt: null, health: {}, errors: {} }), sweep: async () => null, githubAccounts: async () => [], probe: async () => {} });
  const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => (await sources.gate("linear", { cachedOnly: true })).allowed });
  const sweep = async () => { time.now += H; await tools.discover("always"); return queue.sweep("manual"); };
  await sweep();
  for (const s of Object.values(servers)) s.issues[0]!.priority = 1;
  await sweep();
  const shown = async () => { const v = await queue.view({ since: null }); return [v.counts.all, v.changes.map(c => [c.key, c.kinds]), (await queue.needs()).raised.length, urls(await queue.forRanker())]; };
  const full = await shown();
  assert.deepEqual([full[0], full[2]], [2, 2]);
  down = true;
  const r = await sweep();
  assert.deepEqual([r.ok, r.off, agentReads], [false, false, 0], "nothing the developer didn't turn on is read");
  assert.deepEqual(await shown(), full, "down, not turned off");
  down = false; await sweep();
  assert.deepEqual(await shown(), full);
  // Turned off by hand during an outage: it leaves.
  down = true; await settings.mutate(f => { f.sources.on["mcp:linear-b"] = false; });
  await sweep();
  assert.deepEqual((await queue.view({ since: null })).changes.map(c => c.key), ["ENG-1"]);
  // The endpoint taken out of Settings: nothing says its servers are still there.
  endpoint = null; await sweep();
  assert.equal((await queue.view({})).counts.all, 0);
});

for (const [how, error] of [["doesn't answer", { killed: true, signal: "SIGTERM" }], ["is down", { code: 1, stderr: "dial unix /run/mcpproxy.sock: connect: no such file or directory (ENOENT)" }]] as const) test(`every-linear-server-feeds-the-queue: an mcpproxy that ${how} keeps the queue, and nothing else serves in its place, also after a restart`, async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b", priority: 4 }] } };
  const host = proxy(servers), { store, time } = await setup(t, host), settings = testStore(MorningBriefStore, await tempDir(t, "linear-sources-proxy-"));
  let down = false, agent = 0;
  // A worker of its own: what it found before is not there after a restart.
  const worker = () => {
    const tools = new SourceDirectory(async (c, args) => { if (down) throw Object.assign(new Error(`Command failed: ${c} ${args.join(" ")}`), error); return host.run(c, args); }, () => time.now);
    const never = async () => { agent++; return []; };
    tools.useAgent({ tools: never, upstreams: never, read: never, wantedNow: async () => new Set() } as never);
    const sources = new BriefSources({ store: settings, tools, deviceZone: () => "UTC", now: () => time.now, ranker: async () => ({ lastRunAt: null, health: {}, errors: {} }), sweep: async () => null, githubAccounts: async () => [], probe: async () => {} });
    return { tools, queue: new LinearQueue({ store, linear: new LinearIssues(tools, () => time.now), clock, now: () => time.now, allowed: async () => (await sources.gate("linear", { cachedOnly: true })).allowed }) };
  };
  let { tools, queue } = worker();
  await queue.sweep("morning");
  for (const s of Object.values(servers)) s.issues[0]!.priority = 1;
  time.now += H; await queue.sweep("manual");
  const shown = async () => [(await queue.view({ since: null })).changes.map(c => [c.key, c.kinds]), (await queue.needs()).raised.length, urls(await queue.forRanker())];
  const full = await shown();
  assert.deepEqual([full[1], full[2]], [2, ["acme-a/ENG-1", "acme-b/OPS-1"]]);
  down = true;
  for (const restart of [false, true]) {
    if (restart) ({ tools, queue } = worker());
    time.now += H; await tools.discover("always").catch(() => null);
    const r = await queue.sweep("manual");
    assert.deepEqual([r.ok, r.off ?? false, await shown(), agent], [false, false, full, 0], `restart: ${restart}`);
  }
  down = false; time.now += H; await tools.discover("always");
  assert.equal((await queue.sweep("manual")).complete, true);
  assert.deepEqual(await shown(), full);
});

// ---------- off, removed, or no telling ----------

/** Two servers raised to Urgent, with the real gate, directory and agent reader; each host answers as `is` says. */
async function hosts(t: TestContext, is: { proxy: string[] | "missing" | "down"; claude: string[] | "missing"; endpoint?: "up" | "dead"; upstream?: string; fails?: string[] }, on: Record<string, boolean> = {}) {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b", priority: 4 }] } };
  const host = proxy(servers), { store, time } = await setup(t, host), settings = testStore(MorningBriefStore, await tempDir(t, "linear-sources-hosts-"));
  const missing = () => Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
  const read = async (server: string, tool: string, args: object) => mcpproxyText(await host.run("mcpproxy", [`--tool-name=${server}:${tool}`, `--json_args=${JSON.stringify(args)}`]));
  const listed = async (names: readonly string[]) => parseReadTools(await host.run("mcpproxy", ["tools"])).filter(x => names.includes(x.server));
  const run = async (c: string, args: string[]) => {
    const names = c === "claude" ? is.claude : c === "mcpproxy" ? is.proxy : "missing";
    if (names === "missing") throw missing();
    if (names === "down") throw Object.assign(new Error("Command failed: mcpproxy"), { code: 1, stderr: "dial unix: connection refused" });
    if (c === "claude") return names.map(n => `${n}: https://mcp.example/mcp - \u2714 Connected`).join("\n") || "No MCP servers configured. Use `claude mcp add` to add a server.";
    if (args[0] === "upstream") return is.upstream ?? JSON.stringify(names.map(name => ({ name, enabled: true, connected: true, authenticated: true })));
    if (is.fails?.some(s => args.includes(`--tool-name=${s}:list_issues`))) throw new Error("401 unauthorized");
    const all = await host.run(c, args);
    return args[0] === "tools" ? JSON.stringify((JSON.parse(all) as { server_name: string }[]).filter(x => names.includes(x.server_name))) : all;
  };
  let tools: SourceDirectory, queue: LinearQueue, sources: BriefSources;
  // A worker of its own: what it found before is not there after a restart.
  const worker = () => {
  tools = new SourceDirectory(run, () => time.now);
  const agent = new AgentReader({ run, now: () => time.now, harnesses: async () => new Set(["claude"]), store: { read: async () => ({ servers: {} }) }, wanted: async () => new Set(Object.entries((await settings.read()).sources.on).filter(([, v]) => v).map(([id]) => id.slice(4))) } as never);
  Object.assign(agent, { tools: async () => listed((await agent.servers(true)).map(s => s.name)), read });
  tools.useAgent(agent);
  tools.useHttp({ endpoint: async () => is.endpoint ? { url: "http://127.0.0.1:1/mcp" } : null, tools: async () => { if (is.endpoint === "dead") throw new Error("connect ECONNREFUSED"); return listed(Object.keys(servers)); }, call: read } as never);
  sources = new BriefSources({ store: settings, tools, deviceZone: () => "UTC", now: () => time.now, ranker: async () => ({ lastRunAt: null, health: {}, errors: {} }), sweep: () => queue.lastSweep(), githubAccounts: async () => [], probe: async () => {} });
  queue = new LinearQueue({ store, linear: new LinearIssues(tools, () => time.now), clock, now: () => time.now, allowed: async () => (await sources.gate("linear", { cachedOnly: true })).allowed });
  };
  worker();
  const turn = (to: Record<string, boolean | undefined>) => settings.mutate(f => { for (const [s, v] of Object.entries(to)) { if (v === undefined) delete f.sources.on[`mcp:${s}`]; else f.sources.on[`mcp:${s}`] = v; } });
  const sweep = async () => { time.now += H; await tools.discover("always").catch(() => null); return queue.sweep("manual"); };
  await turn(on);
  await sweep();
  for (const s of Object.values(servers)) s.issues[0]!.priority = 1;
  await sweep();
  /** Issues, changes and raises, as everyone reads them. */
  const kept = async () => { const v = await queue.view({ since: null }); return [v.counts.all, v.changes.length, (await queue.needs()).raised.length]; };
  assert.deepEqual(await kept(), [2, 2, 2]);
  const reads = () => tools.discoveries;
  return { is, time, store, turn, sweep, kept, reads, restart: worker, get sources() { return sources; }, get queue() { return queue; } };
}
const BOTH = ["linear-a", "linear-b"], ON = { "linear-a": true, "linear-b": true };

for (const [what, is, on, away] of [
  ["mcpproxy's command is missing, both switched on", { proxy: BOTH, claude: ["mcpproxy"] }, ON, { proxy: "missing" }],
  ["mcpproxy's command is missing, no switch set", { proxy: BOTH, claude: ["mcpproxy"] }, {}, { proxy: "missing" }],
  ["Claude Code's command is missing", { proxy: "missing", claude: BOTH }, ON, { claude: "missing" }],
  ["Claude Code lists no connector (offline or signed out)", { proxy: "missing", claude: BOTH }, ON, { claude: [] }],
  ["Claude Code lists one of two", { proxy: "missing", claude: BOTH }, ON, { claude: ["linear-a"] }],
] as const) test(`every-linear-server-feeds-the-queue: ${what}: nothing says a server was removed, so the queue stays, for as long as the log is kept`, async t => {
  const w = await hosts(t, is as never, on), before = { ...w.is };
  Object.assign(w.is, away);
  const r = await w.sweep();
  assert.deepEqual([r.complete, r.off ?? false, await w.kept()], [false, false, [2, 2, 2]]);
  Object.assign(w.is, before);
  assert.equal((await w.sweep()).complete, true);
  assert.deepEqual(await w.kept(), [2, 2, 2], "back as it was");
  Object.assign(w.is, away); await daily(w.time, 15, w.sweep);
  const left = Object.keys((await w.store.read()).sources);
  assert.ok(!left.includes("linear-b"), "not heard from for longer than the log is kept");
});

test("every-linear-server-feeds-the-queue: a server no host lists keeps its row in Sources, and turned off there it leaves", async t => {
  const w = await hosts(t, { proxy: "missing", claude: BOTH }, ON);
  w.is.claude = ["linear-a"]; await w.sweep();
  const row = (await w.sources.view()).sources.find(s => s.server === "linear-b");
  assert.deepEqual([row?.recipe, row?.on, row?.canToggle, row?.health, row?.detail], ["linear", true, true, "failed", "Your MCP servers no longer list it."]);
  await w.sources.set({ on: { "mcp:linear-b": false } });
  assert.deepEqual(await w.kept(), [1, 1, 1], "at once");
  await w.sweep(); await w.turn({ "linear-b": true });
  assert.deepEqual(await w.kept(), [1, 1, 1], "gone, not hidden");
  assert.ok(!(await w.sources.view()).sources.some(s => s.server === "linear-b"));
});

test("every-linear-server-feeds-the-queue: a server removed from the mcpproxy that served it leaves at the next sweep, also with a dead MCP endpoint set", async t => {
  for (const endpoint of [undefined, "dead"] as const) {
    const w = await hosts(t, { proxy: BOTH, claude: [], endpoint });
    w.is.proxy = ["linear-a"];
    assert.equal((await w.sweep()).complete, true);
    assert.deepEqual(await w.kept(), [1, 1, 1], `endpoint: ${endpoint}`);
  }
});

test("every-linear-server-feeds-the-queue: a server the MCP endpoint served is removed when the endpoint is, unless mcpproxy has it", async t => {
  for (const [proxies, left] of [[[], 0], ["missing", 0], [["linear-a"], 1]] as const) {
    const w = await hosts(t, { proxy: proxies as never, claude: [], endpoint: "up" });
    w.is.endpoint = "dead"; await w.sweep();
    assert.deepEqual(await w.kept(), [2, 2, 2], "down");
    w.is.endpoint = undefined; await w.sweep();
    assert.deepEqual(await w.kept(), [left, left, left], `mcpproxy: ${proxies}`);
  }
});

test("every-linear-server-feeds-the-queue: a queue from before servers were kept stays while its one listed server is off, and shows again with the other", async t => {
  const w = await hosts(t, { proxy: BOTH, claude: [] });
  await w.store.mutate(f => { f.sources = {}; for (const i of [...f.sweeps.flatMap(s => Object.values(s.issues)), ...f.log]) delete (i as { source?: unknown }).source; });
  await w.turn({ "linear-a": false }); w.is.proxy = ["linear-a"];
  for (let n = 0; n < 2; n++) {
    assert.equal((await w.sweep()).off, true);
    assert.deepEqual(await w.kept(), [0, 0, 0], "off: shown to nobody");
    await assert.rejects(w.queue.forRanker(), SourceOffError);
  }
  const f = await w.store.read();
  assert.deepEqual([Object.keys(f.sweeps[0]!.issues).length, f.log.length], [2, 2], "but nothing says the other one is off too");
  w.is.proxy = BOTH; await w.sweep();
  assert.ok((await w.queue.needs()).raised.some(r => r.key === "OPS-1"));
});

test("every-linear-server-feeds-the-queue: a queue from before servers were kept stays hidden after a restart while Linear is off, also when no host lists it any more, and no read waits on a host", async t => {
  const w = await hosts(t, { proxy: BOTH, claude: [] });
  await w.store.mutate(f => { f.sources = {}; for (const i of [...f.sweeps.flatMap(s => Object.values(s.issues)), ...f.log]) delete (i as { source?: unknown }).source; });
  await w.turn({ "linear-a": false, "linear-b": false });
  await w.sweep(); w.restart();
  assert.deepEqual([await w.kept(), w.reads()], [[0, 0, 0], 0], "after a restart, asking no host");
  w.is.proxy = [];
  for (let n = 0; n < 2; n++) { await w.sweep(); assert.deepEqual(await w.kept(), [0, 0, 0], "the host lists neither"); w.restart(); assert.deepEqual(await w.kept(), [0, 0, 0]); }
  await w.turn({ "linear-a": true });
  assert.deepEqual(await w.kept(), [2, 2, 2], "on again");
});

test("every-linear-server-feeds-the-queue: a server that never answered leaves with the mcpproxy that listed it", async t => {
  const w = await hosts(t, { proxy: BOTH, claude: [] });
  w.is.proxy = ["linear-a"]; await w.sweep();
  for (const fails of [["linear-b"], BOTH]) {
    Object.assign(w.is, { proxy: BOTH, fails }); await w.sweep(); await w.sweep();
    Object.assign(w.is, { proxy: ["linear-a"], fails: [] });
    assert.equal((await w.sweep()).complete, true);
    assert.deepEqual(await w.kept(), [1, 1, 1]);
  }
});

test("every-linear-server-feeds-the-queue: with no switch set, a server nothing lists reads on in Sources, as its issues show, and one switch removes it", async t => {
  const w = await hosts(t, { proxy: BOTH, claude: [] });
  w.is.proxy = "missing"; await w.sweep();
  assert.deepEqual(await w.kept(), [2, 2, 2]);
  const row = (await w.sources.view()).sources.find(s => s.server === "linear-b");
  assert.deepEqual([row?.on, row?.health, row?.detail], [true, "failed", "Your MCP servers no longer list it."]);
  await w.sources.set({ on: { "mcp:linear-b": false } });
  assert.deepEqual(await w.kept(), [1, 1, 1]);
});

test("every-linear-server-feeds-the-queue: a host that only failed to read a server never says it was removed; the one that served it still does", async t => {
  const http = await hosts(t, { proxy: BOTH, claude: [], endpoint: "up" });
  Object.assign(http.is, { endpoint: "dead", fails: ["linear-b"] }); await http.sweep();
  http.is.proxy = ["linear-a"]; await http.sweep();
  assert.deepEqual(await http.kept(), [2, 2, 2], "the endpoint served it, and is still set");
  const own = await hosts(t, { proxy: BOTH, claude: [] });
  own.is.fails = BOTH; await own.sweep();
  Object.assign(own.is, { proxy: ["linear-a"], fails: [] }); await own.sweep();
  assert.deepEqual(await own.kept(), [1, 1, 1], "mcpproxy served it, whatever failed since");
});

test("every-linear-server-feeds-the-queue: an mcpproxy reply with no list in it says nothing was removed", async t => {
  const w = await hosts(t, { proxy: BOTH, claude: [] });
  w.is.proxy = ["linear-a"];
  for (const upstream of ['{"error":"daemon not ready"}', "null", "", "not ready"]) { w.is.upstream = upstream; await w.sweep(); assert.deepEqual(await w.kept(), [2, 2, 2], upstream); }
  w.is.upstream = undefined; await w.sweep();
  assert.deepEqual(await w.kept(), [1, 1, 1]);
});

test("every-linear-server-feeds-the-queue: a server only ever read in part keeps its issues when another host lists it, fails to read it and drops it", async t => {
  const w = await hosts(t, { proxy: BOTH, claude: [], endpoint: "up" });
  // Every page the endpoint gave of it was cut off: issues, and no whole read.
  await w.store.mutate(f => { const { at, ...b } = f.sources["linear-b"]!; f.sources["linear-b"] = { ...b, at: null, since: at! }; });
  Object.assign(w.is, { endpoint: "dead", fails: ["linear-b"] }); await w.sweep();
  assert.equal((await w.store.read()).sources["linear-b"]?.host, "http", "what gave those issues");
  w.is.proxy = ["linear-a"]; await w.sweep();
  assert.deepEqual(await w.kept(), [2, 2, 2]);
});

// ---------- refs, links and rows, for the whole class ----------

test("every-linear-server-feeds-the-queue: why_suggested takes a whole issue link, title and all", () => {
  const issue = `https://linear.app/acme-b/issue/ENG-42/${"a-long-title-".repeat(12)}`;
  assert.equal(whySuggestedRpc.input.parse({ issue }).issue, issue);
  assert.equal((RPC_TOOLS.find(x => x.name === "why_suggested")!.input as typeof whySuggestedRpc.input).parse({ issue }).issue, issue);
});

test("every-linear-server-feeds-the-queue: a repository's issue is named by its whole key: why, Remove and Undo find it", async t => {
  const repo = (id: string, key: string): CompassNote => ({ ...ask(id, null), keys: [key], link: `https://github.com/${key.replace("#", "/issues/")}`, match: { issue: key, score: 1, how: "key" } });
  const { compass, removed } = await compassOn(t, [repo("n-app", "acme/app#42"), repo("n-other", "other/app#42"), ask("n-b", "acme-b")]);
  const why = async (issue: string) => { const r = await compass.why({ issue }); return [r.notes.map(n => (n as { id: string }).id), r.needsYou.suggested]; };
  assert.deepEqual(await why("acme/app#42"), [["n-app"], true]);
  const rows = nobodyNeeds([], await compass.suggestions());
  const row = rows.find(n => n.key.toLowerCase() === "acme/app#42")!;
  for (const ref of ["acme/app#42", row.ref!]) {
    assert.equal(await compass.removeIssue(ref, false, rows), 1, ref);
    assert.deepEqual(await removed(), ["n-app"]);
    assert.equal(await compass.removeIssue(ref, true), 1);
    assert.deepEqual(await removed(), []);
  }
  assert.deepEqual([queueWords.keyOfRef(row.ref!), queueWords.keyOfRef("acme-b/ENG-42"), queueWords.keyOfRef("/ENG-42"), queueWords.keyOfRef("my#1/ENG-42")], ["ACME/APP#42", "ENG-42", "ENG-42", "ENG-42"]);
});

for (const restart of [false, true]) test(`every-linear-server-feeds-the-queue: a host that can't be asked leaves each kept server its row in Sources, to turn it off there (restart: ${restart})`, async t => {
  const w = await hosts(t, { proxy: BOTH, claude: [] });
  w.is.proxy = "down"; if (restart) w.restart();
  const row = async () => (await w.sources.view()).sources.filter(s => s.server && BOTH.includes(s.server)).map(s => [s.server, s.on, s.canToggle, s.health]);
  assert.deepEqual((await row()).map(r => r.slice(0, 3)), BOTH.map(s => [s, true, true]), "before the host was asked");
  await w.sources.settled();
  for (let n = 0; n < 2; n++) {
    await w.sweep();
    assert.deepEqual(Object.values((await w.queue.lastSweep())!.sources!).map(s => s.ok), [false, false], "each server's own failure");
    assert.deepEqual(await row(), BOTH.map(s => [s, true, true, "failed"]));
  }
  assert.deepEqual(await w.kept(), [2, 2, 2]);
  await w.sources.set({ on: { "mcp:linear-b": false } }); await w.sources.settled();
  assert.deepEqual(await w.kept(), [1, 1, 1], "off during the outage");
  await w.sweep();
  assert.deepEqual(await w.kept(), [1, 1, 1]);
  w.is.proxy = BOTH; await w.sweep(); await w.turn({ "linear-b": true });
  assert.deepEqual(await w.kept(), [1, 1, 1], "and gone, not hidden");
});

test("every-linear-server-feeds-the-queue: a change from before servers were kept goes with its organization's server the moment it is off, as at the next sweep", async t => {
  const w = await hosts(t, { proxy: BOTH, claude: [] });
  await w.store.mutate(f => { for (const e of f.log) delete e.source; });
  assert.deepEqual(await w.kept(), [2, 2, 2]);
  await w.turn({ "linear-b": false });
  const now = await w.kept(); await w.sweep();
  assert.deepEqual([now, await w.kept()], [[1, 1, 1], [1, 1, 1]]);
});

test("every-linear-server-feeds-the-queue: a server turned off with the rest, then removed from its host and turned on, is not waited for", async t => {
  const w = await hosts(t, { proxy: BOTH, claude: [] });
  await w.turn({ "linear-a": false, "linear-b": false }); await w.sweep();
  assert.deepEqual(Object.values((await w.store.read()).sources).map(s => s.host), ["mcpproxy", "mcpproxy"]);
  w.is.proxy = ["linear-a"]; await w.turn({ "linear-a": true, "linear-b": true });
  const r = await w.sweep();
  assert.deepEqual([r.complete, Object.keys((await w.store.read()).sources)], [true, ["linear-a"]]);
});

test("every-linear-server-feeds-the-queue: opening the brief reads a server turned on since the last sweep, and one that can't be read is not asked at every open", async t => {
  const w = await hosts(t, { proxy: BOTH, claude: [] });
  const open = async () => { const before = (await w.store.read()).last!.at; w.time.now += 60_000; await w.queue.open(); await until(() => !w.queue.isRunning(), "the sweep an open starts"); return (await w.store.read()).last!.at !== before; };
  await w.turn({ "linear-b": false }); await w.sweep();
  assert.equal(await open(), false, "nothing new");
  // The only server read is turned off in the same change.
  await w.turn({ "linear-a": false, "linear-b": true });
  assert.deepEqual([await open(), (await w.queue.view({})).counts.all], [true, 1]);
  assert.equal(await open(), false);
  await w.turn({ "linear-a": true }); w.is.fails = ["linear-a"];
  assert.deepEqual([await open(), await open()], [true, false]);
});

test("every-linear-server-feeds-the-queue: opening the brief on the agent reader never sweeps for a server nobody turned on", async t => {
  const w = await hosts(t, { proxy: "missing", claude: BOTH }, ON);
  await w.turn({ "linear-b": false }); await w.sweep();
  await w.turn({ "linear-b": undefined });
  const before = (await w.store.read()).last!.at; w.time.now += 60_000; await w.queue.open();
  assert.deepEqual([w.queue.isRunning(), (await w.store.read()).last!.at], [false, before]);
});

test("every-linear-server-feeds-the-queue: a link to an issue kept with no link is checked, and kept unchecked only when it can't be", async t => {
  const missing = await linkedOn(t, () => false), at = new Date(TUE).toISOString();
  const bare = (store: typeof missing.store) => store.mutate(f => { f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] }; upsertItem(f.workspaces["ws-1"], { key: "ENG-42", kind: "linear", url: null, origin: "registered", by: "agent-1", checkedAt: at }, TUE); });
  await bare(missing.store);
  assert.deepEqual(await missing.add(link("acme-b")), { ok: false, reason: "Linear has no issue ENG-42." });
  assert.equal((await missing.ws()).items[0]!.url, null);
  const has = await linkedOn(t); await bare(has.store);
  const r = await has.add(link("acme-b"));
  assert.ok(r.ok && !r.pending && !r.note); assert.deepEqual([has.reads, (await has.ws()).items[0]!.title], [["b/ENG-42"], "ENG-42 read"]);
  // No server here lists the organization: the link says whose it is, and the reply that it wasn't checked.
  const away = await linkedOn(t); await bare(away.store);
  const u = await away.add(link("acme-c"));
  assert.ok(u.ok && !u.pending); assert.match(u.note ?? "", /couldn't be checked/);
  const down = await linkedOn(t); await bare(down.store); down.state.down = true;
  // A read that failed says nothing: the link waits, as any other.
  const d = await down.add(link("acme-b"));
  assert.ok(d.ok && d.pending); assert.deepEqual((await down.ws()).items.map(i => i.url), [null]);
});

test("every-linear-server-feeds-the-queue: a link put on an issue answered with no link shows its own issue's title, or none until it is checked", async () => {
  const known = link("acme-b"), first = { title: "the first server's issue", state: "Todo", url: null };
  const start = async () => {
    let f = emptyLinkedFile();
    const store = { read: async () => f, mutate: async (fn: (d: typeof f) => unknown) => { const c = structuredClone(f), r = fn(c); f = c; return r; } };
    const service = new LinkedService({ store, now: () => TUE, sources: { teams: async () => ["ENG"], reads: async (_: string, url: string) => url === known, issue: async (_: string, url: string | null) => url ? { title: "B's issue", state: "Done", url: known } : first } } as never);
    setTeams(f, ["ENG"], TUE); noteCandidate(f, "ws-1", "ENG-42", TUE, true); await service.drain();
    const items = () => f.workspaces["ws-1"]!.items.map(i => [i.title, i.status, i.url]);
    assert.deepEqual(items(), [[first.title, "Todo", null]]);
    return { service, items, see: () => noteCandidate(f, "ws-1", "ENG-42", TUE + 1, true, known), ws: () => f.workspaces["ws-1"] };
  };
  const seen = await start(); seen.see(); await seen.service.drain();
  assert.deepEqual(seen.items(), [["B's issue", "Done", known]]);
  const given = await start(); await given.service.link("ws-1", link("acme-z"), { origin: "manual", by: "developer" });
  assert.deepEqual(given.items(), [[null, null, link("acme-z")]], "nobody here can check it");
  const named = await start(); await named.service.link("ws-1", link("acme-z"), { origin: "manual", by: "developer", title: "Mine" });
  assert.deepEqual(named.items(), [["Mine", null, link("acme-z")]], "a title given with it stays");
  const spec = await start(), view = linkedView("ws-1", spec.ws(), { spec: { url: link("acme-z"), title: "The plan" }, artifacts: [] });
  assert.deepEqual(view.items.map(i => [i.title, i.status, i.url]), [["The plan", null, link("acme-z")]]);
});

test("every-linear-server-feeds-the-queue: what waits for Linear is read as often as its tries say, not on every drain", async t => {
  // An earlier link whose server is down is between tries; no server lists the later one's organization.
  for (const cap of [false, true]) {
    let now = TUE; const store = testStore(LinkedStore, await tempDir(t, "linear-sources-budget-")), reads: string[] = []; let down = true;
    const service = new LinkedService({ store, now: () => now, sources: { teams: async () => ["ENG"], reads: async (_, url) => url.includes("acme-b"), issue: async (key, url) => { reads.push(url ? "b" : "first"); if (down) throw new Error("down"); return { title: "read", state: "Todo", url: url ?? link("acme-a", key) }; } } });
    const day = async (hours: number) => { for (let i = 0; i < hours * 6; i++) { now += 600_000; await service.drain(); } };
    for (const org of ["acme-b", "acme-c"]) assert.ok((await service.link("ws-1", link(org), { origin: "manual", by: "developer" })).ok);
    down = false; reads.length = 0;
    // Only acme-b's server stays down.
    const issue = service["deps"].sources.issue; service["deps"].sources.issue = async (key, url) => { if (url) { reads.push("b"); throw new Error("down"); } return issue(key, url); };
    if (cap) await store.mutate(f => { f.daily = { date: new Date(now).toISOString().slice(0, 10), count: 120 }; });
    if (cap) { await day(12); assert.deepEqual(reads, [], "no room today: nothing is read"); await day(6); assert.ok(reads.length > 0, "the next day it goes on"); continue; }
    await day(24);
    assert.deepEqual(reads, ["b", "b", "b"], "tried at once, after 1 h and after 6 h");
    const ws = async () => (await store.read()).workspaces["ws-1"]!;
    assert.deepEqual((await ws()).asked!.map(a => [issueOrg(a.url), a.failures]), [[issueOrg(link("acme-b")), 3], [issueOrg(link("acme-c")), 0]]);
    await day(24);
    assert.deepEqual([(await ws()).asked ?? [], (await ws()).items.map(i => issueOrg(i.url))], [[], [issueOrg(link("acme-c"))]], "the first given up, the next has its turn");
  }
});

test("every-linear-server-feeds-the-queue: links that wait with one key go one after another, and the reply says so", async t => {
  const { linked, store, state } = await linkedOn(t); state.down = true;
  let now = TUE; (linked as unknown as { deps: { now: () => number } }).deps.now = () => now;
  const replies: string[] = [];
  for (const org of ["acme-c", "acme-d", "acme-e"]) { const r = await linked.link("ws-1", link(org), { origin: "manual", by: "developer" }); assert.ok(r.ok && r.pending); replies.push(r.message); }
  assert.deepEqual(replies.map(m => /may go first, up to a day and a half each/.test(m)), [false, true, true]);
  const left: number[] = [];
  for (let day = 0; day < 3; day++) { for (let i = 0; i < 32 * 6; i++) { now += 600_000; await linked.drain(); } left.push((await store.read()).workspaces["ws-1"]!.asked?.length ?? 0); }
  assert.deepEqual(left, [2, 1, 0]);
});

test("every-linear-server-feeds-the-queue: a link Linear confirmed is linked also when the workspaces can't be read for a title", async t => {
  const { linked, store, state, reads, ws } = await linkedOn(t); state.down = true;
  for (const key of ["ENG-42", "ENG-43"]) assert.ok((await linked.link("ws-1", link("acme-b", key), { origin: "manual", by: "developer" })).ok);
  state.down = false; reads.length = 0;
  (linked as unknown as { deps: object }).deps = { ...(linked as unknown as { deps: object }).deps, workspaces: async () => { throw new Error("state is busy"); } };
  await linked.drain();
  assert.deepEqual([reads, (await ws()).items.map(i => i.title), (await store.read()).workspaces["ws-1"]!.asked], [["b/ENG-42", "b/ENG-43"], ["ENG-42 read", "ENG-43 read"], undefined]);
  const r = await linked.link("ws-1", link("acme-b", "ENG-44"), { origin: "manual", by: "developer" });
  assert.ok(r.ok && !r.pending, "a link call says it is linked");
});

/** A worker's link and Dispatch readers over real servers. An issue that is done is in no queue. */
async function signedIn(t: TestContext, servers: Record<string, Server>, off: string[] = []) {
  const host = proxy(servers), { linear, store, time, tools } = await setup(t, host);
  const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => s => !off.includes(s) });
  const serverOf = (key: string, url: string) => queue.serverOf(key, url), get = (key: string, server: string) => linear.get(key, server);
  const links = testStore(LinkedStore, await tempDir(t, "linear-sources-signed-in-"));
  const linked = new LinkedService({ store: links, now: () => time.now, sources: { ...liveLinkedSources(tools, { serverOf, get }), teams: async () => ["ENG", "OPS"] } });
  const dispatch = new DispatchService({ linear: { list: async () => ({ status: "ok", issues: [], at: time.now, more: false }), get: async (key: string, url?: string | null) => linear.get(key, url ? await serverOf(key, url) : null), reads: async (key: string, url: string) => !!await serverOf(key, url) } } as never);
  const asked = () => host.calls.filter(c => c.args.limit === 1).map(c => c.server);
  return { host, queue, store, time, serverOf, asked, reads: () => host.calls.filter(c => c.tool === "get_issue").map(c => c.server), dispatch: (ref: string) => dispatch.readSource(ref), add: (ref: string) => linked.link("ws-1", ref, { origin: "manual", by: "developer" }) };
}
const done = (key: string, org: string): Raw => ({ key, org, stateType: "completed" });

for (const sweep of [false, true]) test(`every-linear-server-feeds-the-queue: a link is read on the server signed in to its organization, with nothing of it in the queue (${sweep ? "swept" : "never swept"})`, async t => {
  const w = await signedIn(t, { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [done("OPS-9", "acme-b")] } });
  if (sweep) await w.queue.sweep("morning");
  const r = await w.add(link("acme-b", "OPS-9")), d = await w.dispatch(link("acme-b", "OPS-9"));
  assert.ok(r.ok && !r.pending && !r.note); assert.deepEqual([issueOrg(r.item.url), d.read, w.reads()], ["acme-b", true, ["linear-b", "linear-b"]]);
  const no = await w.add(link("acme-b", "OPS-8"));
  assert.deepEqual([no, (await w.dispatch(link("acme-b", "OPS-8"))).state], [{ ok: false, reason: "Linear has no issue OPS-8." }, "Not found in Linear"], "its own server's word is final");
  assert.ok(w.asked().length <= 2, "each server is asked once");
});

test("every-linear-server-feeds-the-queue: with one server, what it doesn't have is refused, and another organization's link is not said to be missing", async t => {
  for (const sweep of [false, true]) {
    const w = await signedIn(t, { linear: { issues: [done("ENG-1", "acme-a")] } }, ["linear"]);
    if (sweep) await w.queue.sweep("morning");
    assert.deepEqual([await w.add(link("acme-a", "ENG-9")), (await w.dispatch(link("acme-a", "ENG-9"))).state], [{ ok: false, reason: "Linear has no issue ENG-9." }, "Not found in Linear"]);
    const other = await w.add(link("acme-z", "ENG-1"));
    assert.ok(other.ok && !other.pending && /no Linear connection here is known/.test(other.note ?? "")); assert.notEqual((await w.dispatch(link("acme-z", "ENG-1"))).state, "Not found in Linear");
    assert.deepEqual(w.asked(), ["linear"]);
  }
});

test("every-linear-server-feeds-the-queue: a server is asked which organization it is signed in to once a day, an hour after that failed, and never when it is off", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [done("ENG-1", "acme-a")] }, "linear-b": { fail: true, issues: [done("OPS-9", "acme-b")] }, "linear-c": { issues: [done("X-1", "acme-c")] } };
  const w = await signedIn(t, servers, ["linear-c"]), of = (org: string) => w.serverOf("ENG-7", link(org, "ENG-7")), asks = () => { const n = w.asked(); w.host.calls.length = 0; return n.sort(); };
  assert.deepEqual([await Promise.all([of("acme-b"), of("acme-a"), of("acme-c")]), asks()], [[null, "linear-a", null], ["linear-a", "linear-b"]], "links at once share one ask");
  w.time.now += 0.9 * H; assert.deepEqual([await of("acme-b"), asks()], [null, []]);
  servers["linear-b"]!.fail = false; w.time.now += 0.2 * H; assert.deepEqual([await of("acme-b"), asks()], ["linear-b", ["linear-b"]]);
  // Known, a read that fails takes nothing back; signed in anew, it is the new organization's.
  servers["linear-b"]!.fail = true; w.time.now += 25 * H; assert.deepEqual([await of("acme-b"), asks()], ["linear-b", ["linear-a", "linear-b"]]);
  servers["linear-b"] = { issues: [done("NEW-1", "acme-n")] }; w.time.now += 2 * H; assert.deepEqual([await of("acme-b"), await of("acme-n"), asks()], [null, "linear-b", ["linear-b"]]);
  assert.deepEqual(Object.keys((await w.store.read()).orgs).sort(), ["linear-a", "linear-b"]);
});

test("every-linear-server-feeds-the-queue: a link whose server is known is read at once, also while another server is asked", { timeout: 10_000 }, async t => {
  const { linear, store, time } = await setup(t, proxy({ "linear-a": { issues: [done("ENG-1", "acme-a")] }, "linear-b": { fail: true, issues: [done("OPS-9", "acme-b")] } }));
  let answer = () => {}, started = () => {}; const hung = new Promise<void>(r => { answer = r; }), asked = new Promise<void>(r => { started = r; }); let slow = false;
  const organization = async (server: string) => { if (slow) { started(); await hung; return "acme-b"; } return linear.organization(server); };
  const queue = new LinearQueue({ store, linear: Object.assign(Object.create(linear), { organization }) as LinearIssues, clock, now: () => time.now }), of = (org: string) => queue.serverOf("ENG-7", link(org, "ENG-7"));
  const a = await of("acme-a"); assert.equal(a, "linear-a");
  time.now += 2 * H; slow = true; const b = of("acme-b"); await asked;
  // Its answer comes while linear-b's is still out.
  assert.equal(await of("acme-a"), "linear-a");
  answer(); assert.notEqual(await b, null);
});

test("every-linear-server-feeds-the-queue: what a server answered holds while the queue's file can't be written, and is kept once it can", async t => {
  const w = await signedIn(t, { "linear-a": { issues: [done("ENG-1", "acme-a")] }, "linear-b": { issues: [done("OPS-9", "acme-b")] } }), write = w.store.mutate;
  w.store.mutate = async () => { throw new Error("ENOSPC"); };
  const of = (org: string) => w.serverOf("ENG-7", link(org, "ENG-7"));
  try {
    assert.deepEqual(await Promise.all([of("acme-b"), of("acme-a")]), ["linear-b", "linear-a"]); assert.equal(await of("acme-b"), "linear-b");
    assert.deepEqual([await w.add(link("acme-b", "OPS-8")), w.asked().sort()], [{ ok: false, reason: "Linear has no issue OPS-8." }, ["linear-a", "linear-b"]], "asked once");
  } finally { w.store.mutate = write; }
  w.time.now += 25 * H; assert.equal(await of("acme-b"), "linear-b");
  assert.deepEqual(Object.values((await w.store.read()).orgs).map(o => o.org), ["acme-a", "acme-b"].map(o => issueOrg(link(o, "ENG-1"))));
});

test("every-linear-server-feeds-the-queue: a host that names a server starts its silent days again, also when what is set up can't be told", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } };
  const { linear, store, time } = await setup(t, proxy(servers)); let names = ["linear-a", "linear-b"], broken = false;
  const queue = new LinearQueue({ store, linear: Object.assign(Object.create(linear), { servers: async () => names, configured: async (l: string[]) => { if (broken) throw new Error("mcpproxy is down"); return l; } }) as LinearIssues, clock, now: () => time.now });
  const silent = async () => Object.entries((await store.read()).sources).map(([s, x]) => [s, x.silent ?? 0]);
  await queue.sweep("morning");
  names = ["linear-a"]; await daily(time, 3, () => queue.sweep("manual"));
  assert.deepEqual(await silent(), [["linear-a", 0], ["linear-b", 3]]);
  names = ["linear-b"]; broken = true; await daily(time, 1, () => queue.sweep("manual"));
  assert.deepEqual(await silent(), [["linear-a", 1], ["linear-b", 0]]);
});

test("every-linear-server-feeds-the-queue: a link counts in any case for a note's organization and for the address of a key", () => {
  assert.equal(noteIssueUrl({ link: null, quote: "see HTTPS://Linear.app/Acme-B/ISSUE/eng-42/x today", match: { issue: "ENG-42", score: 1, how: "key" } }, undefined), "HTTPS://Linear.app/Acme-B/ISSUE/eng-42");
  const f = emptyLinkedFile();
  f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] };
  upsertItem(f.workspaces["ws-1"], { key: "ENG-1", kind: "linear", url: "HTTPS://Linear.app/Acme/ISSUE/ENG-1/x", origin: "registered", by: "a" }, TUE);
  assert.deepEqual(prIssueLinks({ file: f, workspace: null, branch: "eng-42-retry" }).map(i => i.url), ["https://linear.app/acme/issue/ENG-42"]);
});

test("every-linear-server-feeds-the-queue: a workspace moved to a host that keeps one organization's issue out keeps the other's out too", () => {
  const out = (org: string | null) => ({ key: "ENG-42", at: "2026-11-10T07:00:00.000Z", by: "developer", reason: null, item: null, ...(org ? { url: link(org) } : {}) });
  const moved = (here: ReturnType<typeof out>[], coming: ReturnType<typeof out>[]) => {
    const f = emptyLinkedFile(); f.workspaces["ws-1"] = { items: [], excluded: here, candidates: [] };
    importLinks(f, "ws-1", { links: { items: [], excluded: coming } } as never);
    return f.workspaces["ws-1"].excluded.map(e => issueOrg(e.url));
  };
  assert.deepEqual([moved([out("acme-a")], [out("acme-b"), out("acme-a")]), moved([out("acme-a")], [out(null)]), moved([out(null)], [out("acme-b")])], [["acme-a", "acme-b"], ["acme-a", null], [null]]);
});

test("every-linear-server-feeds-the-queue: the Linked sheet's Undo names the item as its Remove did", async t => {
  const source = await readFile(new URL("../client/linked.tsx", import.meta.url), "utf8");
  assert.match(source, /setRemoved\(\{ ref: input\.ref,/);
  assert.match(source, /action: "undo", ref: removed\.ref,/);
  // What that ref then brings back: its own organization's, though another's was removed since.
  const { linked, store, ws } = await linkedOn(t);
  await store.mutate(f => { f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] }; upsertItem(f.workspaces["ws-1"], { key: "ENG-42", kind: "linear", url: link("acme-a"), byLink: true, origin: "manual", by: "developer" }, TUE); });
  await linked.unlink("ws-1", link("acme-a"), "developer", null); await linked.unlink("ws-1", link("acme-b"), "developer", null);
  assert.equal(await linked.undo("ws-1", link("acme-a")), true);
  assert.deepEqual([(await ws()).items.map(i => i.url), (await ws()).excluded.map(e => issueOrg(e.url))], [[link("acme-a")], ["acme-b"]]);
});

test("every-linear-server-feeds-the-queue: a kept server the agent reader lists too has its row on, with its own failure, as its issues still show", async t => {
  const w = await hosts(t, { proxy: BOTH, claude: BOTH });
  const rows = async () => (await w.sources.view()).sources.filter(s => s.server && BOTH.includes(s.server)).map(s => [s.server, s.on, s.health]);
  w.is.proxy = "missing"; await w.sources.check(); await w.sweep();
  assert.deepEqual(await w.kept(), [2, 2, 2]);
  assert.deepEqual(await rows(), BOTH.map(s => [s, true, "failed"]));
  await w.sources.set({ on: { "mcp:linear-b": false } }); await w.sources.settled();
  assert.deepEqual([await w.kept(), (await rows()).map(r => r[1])], [[1, 1, 1], [true, false]]);
});

test("every-linear-server-feeds-the-queue: one of two connections to an account that is removed while the other can't be read leaves no trace of its own", async t => {
  const mine = (): Server => ({ viewer: "alice", issues: [{ key: "ENG-1", org: "acme-a", creatorId: "alice" }] });
  const servers: Record<string, Server> = { "linear-a": mine(), "linear-b": mine() };
  const host = proxy(servers), { linear, store, time } = await setup(t, host);
  let off = "", down = false;
  const reader = Object.assign(Object.create(linear), { servers: async () => { if (down) throw new Error("down"); return linear.servers(); } }) as LinearIssues;
  const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now, allowed: async () => s => s !== off });
  await queue.sweep("morning");
  const { at } = (await store.read()).sources["linear-a"]!;
  // linear-a was never read whole under its own name: the removed connection's read of the account is its own now.
  await store.mutate(f => { f.sources["linear-a"] = { ...f.sources["linear-a"]!, at: null, since: at! }; });
  host.order = ["linear-a"]; servers["linear-a"]!.fail = true; time.now += H;
  assert.equal((await queue.sweep("manual")).ok, false);
  const kept = (await store.read()).sources;
  assert.deepEqual([Object.keys(kept), kept["linear-a"]!.at], [["linear-a"], at]);
  down = true; time.now += H; await queue.sweep("manual");
  assert.deepEqual(Object.keys((await queue.lastSweep())!.sources!), ["linear-a"]);
  assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-1"]);
  off = "linear-a"; down = false; servers["linear-a"]!.fail = false;
  await assert.rejects(queue.forRanker(), SourceOffError, "the last connection off is Linear off");
});

test("every-linear-server-feeds-the-queue: the only server there is answers for an old snapshot's issues of its own organization alone", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] } };
  const host = proxy(servers), old = (key: string, org: string) => toQueueIssue(toLinearIssue(raw({ key, org }), true)!);
  for (const [org, looked, changes] of [["acme-b", [], []], ["acme-a", ["OPS-1"], [["ENG-1", "new", null], ["OPS-1", "left", "gone"]]]] as const) {
    const { queue, store } = await setup(t, host); host.calls.length = 0;
    await store.mutate(f => { f.sweeps = [{ at: new Date(TUE - 24 * H).toISOString(), complete: true, pages: 4, issues: { "OPS-1": old("OPS-1", org) } }]; });
    await queue.sweep("morning");
    assert.deepEqual(host.calls.filter(c => c.tool === "get_issue").map(c => c.args.id), looked, org);
    assert.deepEqual(await seen(queue), changes, org);
    assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-1"]);
  }
});

test("every-linear-server-feeds-the-queue: every ref a Nobody's-on-it row can have is one its Remove takes", async () => {
  const s = (key: string, url: string | null) => ({ note: "n", key, title: "t", titled: true, url, urgent: true, reason: "r", source: "s", until: "2026-12-30", at: "2026-12-01T00:00:00Z", why: "w" });
  const rows = nobodyNeeds([], [s("ENG-42", link("acme-b")), s("OPS-1", null), s("ACME/APP#42", "https://github.com/acme/app/issues/42"), s("GROUP/SUB/REPO!7", null)]);
  for (const issue of rows.flatMap(r => [r.key, r.ref!])) {
    assert.ok(dismissRpc.input.safeParse({ issue }).success, issue);
    assert.ok(RPC_TOOLS.find(x => x.name === "dismiss_item")!.input.safeParse({ issue }).success, issue);
  }
  for (const issue of ["ENG", "#42", "acme#42", "acme/app", "a\nb/app#42"]) assert.equal(dismissRpc.input.safeParse({ issue }).success, false, issue);
});

test("every-linear-server-feeds-the-queue: a workspace whose link names the organization never has another one's issue, by its PR or its link, in any order", () => {
  const kinds = ["a-link", "a-pr", "b-link", "b-pr", "key-link", "key-pr"] as const;
  const orgOf = (k: string) => k[0] === "a" ? "acme-a" : k[0] === "b" ? "acme-b" : null;
  for (const x of kinds) for (const y of kinds) for (const z of kinds) for (const at of [["1", "2", "3"], ["3", "2", "1"]]) {
    const picked = [x, y, z];
    const map = issueWorkspaces({
      workspaces: picked.map((k, n) => ({ id: `ws-${n}`, title: k, archived: false, activityAt: at[n], prs: k.endsWith("pr") ? [{ repo: "acme/app", snapshot: { title: "ENG-42 fix" } }] : [] })),
      links: picked.flatMap((k, n) => k === "key-pr" ? [] : [[`ws-${n}`, [{ key: "ENG-42", url: orgOf(k) && link(orgOf(k)!) }]] as const]),
    });
    for (const org of ["acme-a", "acme-b"]) {
      const can = picked.filter(k => [null, org].includes(orgOf(k))), has = holderOf(map, "ENG-42", link(org));
      assert.equal(!!has, can.length > 0, `${picked} ${org}`);
      if (has) assert.ok(can.includes(has.title as never), `${picked} ${org}: ${has.title}`);
    }
  }
});

// The one rule (`canSettle`): what a link seen in passing may do to the item with its key, on every path.
const wsWith = (item: Partial<Parameters<typeof upsertItem>[1]> | null) => {
  const f = emptyLinkedFile(), ws = f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] } as (typeof f.workspaces)[string];
  if (item) upsertItem(ws, { key: "ENG-42", kind: "linear", url: null, origin: "extracted", ...item }, TUE);
  return { f, get ws() { return f.workspaces["ws-1"]!; }, get is() { const i = f.workspaces["ws-1"]!.items[0]!; return [issueOrg(i.url), !!i.byLink, i.origin]; } };
};
const found = (org: string) => ({ found: { title: `${org} title`, state: "Todo", url: link(org) } });

for (const origin of ["extracted", "registered", "manual"] as const) test(`every-linear-server-feeds-the-queue: a link seen in passing settles an item only as Linear's own answer allows (${origin})`, () => {
  const sees = (w: ReturnType<typeof wsWith>, org: string, strong = true) => noteCandidate(w.f, "ws-1", "ENG-42", TUE, strong, link(org));
  // Linear's answer names the link's organization: at once.
  const same = wsWith({ url: link("acme-a"), origin });
  assert.equal(sees(same, "acme-a"), false); assert.deepEqual(same.is, ["acme-a", true, origin]);
  // Nothing says whose the item is: only once Linear confirmed the link.
  const none = wsWith({ url: null, origin });
  assert.equal(sees(none, "acme-b"), true); assert.deepEqual(none.is, [null, false, origin]);
  applyCheck(none.f, "ENG-42", found("acme-b"), TUE, link("acme-b"));
  assert.deepEqual([none.is, none.ws.candidates], [["acme-b", true, origin], []]);
  // Another organization's: it takes the place of one only found, never of one linked on purpose.
  const other = wsWith({ url: link("acme-a"), origin });
  assert.equal(sees(other, "acme-b"), origin === "extracted");
  applyCheck(other.f, "ENG-42", found("acme-b"), TUE, link("acme-b"));
  assert.deepEqual(other.is, origin === "extracted" ? ["acme-b", true, origin] : ["acme-a", false, origin]);
  // One a link was given for is that organization's, and prose never says whose it is.
  const linkedTo = wsWith({ url: link("acme-a"), byLink: true, origin });
  assert.deepEqual([sees(linkedTo, "acme-b"), upsertItem(linkedTo.ws, { key: "ENG-42", kind: "linear", url: link("acme-b"), byLink: true, origin: "extracted" }, TUE).ok, linkedTo.is], [false, false, ["acme-a", true, origin]]);
  const prose = wsWith({ url: null, origin });
  assert.deepEqual([sees(prose, "acme-b", false), prose.is], [false, [null, false, origin]]);
});

test("every-linear-server-feeds-the-queue: a link waiting for Linear goes, or settles the item, the moment the item with its key changes", async t => {
  const waiting = (org: string) => { const w = wsWith({ url: link("acme-a") }); assert.equal(noteCandidate(w.f, "ws-1", "ENG-42", TUE, true, link(org)), true); return w; };
  // Linked on purpose by its key: the other organization's link has nothing left to say, now or when Linear answers.
  const manual = waiting("acme-b");
  upsertItem(manual.ws, { key: "ENG-42", kind: "linear", url: link("acme-a"), title: "Mine", origin: "manual", by: "developer" }, TUE);
  assert.deepEqual([manual.ws.candidates, dueChecks(manual.f, TUE)], [[], []]);
  applyCheck(manual.f, "ENG-42", found("acme-b"), TUE, link("acme-b"));
  assert.deepEqual([manual.is, manual.ws.items[0]!.title], [["acme-a", false, "manual"], "Mine"]);
  // Given a link, by its own organization's sighting too.
  const settled = waiting("acme-b");
  noteCandidate(settled.f, "ws-1", "ENG-42", TUE, true, link("acme-a"));
  assert.deepEqual([settled.is, settled.ws.candidates], [["acme-a", true, "extracted"], []]);
  // Still only found: it waits on.
  const still = waiting("acme-b");
  upsertItem(still.ws, { key: "ENG-42", kind: "linear", url: link("acme-a"), title: "Again", origin: "extracted" }, TUE);
  assert.equal(still.ws.candidates.length, 1);
  // Put back, or carried in from another host: what waited for its own organization settles it.
  const back = wsWith({ url: link("acme-a"), origin: "manual" });
  excludeItem(back.ws, "ENG-42", "developer", null, TUE, link("acme-a"));
  back.ws.candidates.push({ key: "ENG-42", seen: 1, firstSeen: "2026-11-10T00:00:00.000Z", retryAt: null, failures: 0, strong: true, url: link("acme-b") });
  assert.equal(unexcludeItem(back.ws, "ENG-42", null, link("acme-a")), true);
  assert.deepEqual(back.ws.candidates, []);
  const moved = wsWith(null); noteCandidate(moved.f, "ws-1", "ENG-42", TUE, true, link("acme-a"));
  importLinks(moved.f, "ws-1", { links: { items: wsWith({ url: link("acme-a"), origin: "registered" }).ws.items, excluded: [], candidates: [] } } as never);
  assert.deepEqual([moved.is, moved.ws.candidates], [["acme-a", true, "registered"], []]);
});

test("every-linear-server-feeds-the-queue: a removed issue leaves its own organization's PR links alone, and no other one's", () => {
  const f = emptyLinkedFile(), item = (org: string) => ({ key: "ENG-42", kind: "linear" as const, url: link(org), title: org, byLink: true, origin: "manual" as const });
  const ws = (id: string) => f.workspaces[id] ??= { items: [], excluded: [], candidates: [] };
  const urlsOf = () => prIssueLinks({ file: f, workspace: "ws-1", branch: "eng-42-fix" }).map(i => issueOrg(i.url));
  upsertItem(ws("ws-1"), item("acme-a"), TUE); excludeItem(ws("ws-1"), "ENG-42", "developer", null, TUE, link("acme-a"));
  upsertItem(ws("ws-2"), item("acme-a"), TUE);
  assert.deepEqual(urlsOf(), [], "its own stays out, though another workspace has it");
  f.workspaces["ws-2"] = { items: [], excluded: [], candidates: [] }; upsertItem(ws("ws-2"), item("acme-b"), TUE);
  assert.deepEqual(urlsOf(), ["acme-b"], "another workspace's, of the other organization");
  for (const n of [1, 2, 3]) upsertItem(ws("ws-1"), { ...item("acme-b"), key: `ENG-${n}`, url: link("acme-b", `ENG-${n}`) }, TUE);
  upsertItem(ws("ws-1"), item("acme-b"), TUE);
  assert.equal(prIssueLinks({ file: f, workspace: "ws-1", branch: "eng-42-fix" })[0]!.key, "ENG-42", "and it keeps its branch's place");
  excludeItem(ws("ws-1"), "ENG-42", "developer", null, TUE);
  assert.deepEqual(prIssueLinks({ file: f, workspace: "ws-1", branch: "eng-42-fix" }).filter(i => i.key === "ENG-42"), []);
});

test("every-linear-server-feeds-the-queue: a link given on purpose while Linear is down comes in as that link, whatever is linked or seen by its key meanwhile", async t => {
  const start = async () => {
    const store = testStore(LinkedStore, await tempDir(t, "linear-sources-asked-"));
    const at = { down: true }, s = new LinkedService({ store, now: () => TUE, sources: { teams: async () => ["ENG"], reads: async () => true, issue: async (_key, url) => { if (at.down) throw new Error("down"); const org = issueOrg(url) ?? "acme-a"; return { title: org, state: "Todo", url: link(org) }; } } });
    await store.mutate(f => { setTeams(f, ["ENG"], TUE); upsertItem(f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] }, { key: "ENG-42", kind: "linear", url: link("acme-a"), title: "acme-a", origin: "extracted" }, TUE); });
    const add = (raw: string, origin: "manual" | "registered") => s.link("ws-1", raw, { origin, by: origin === "manual" ? "developer" : "agent-1", why: "Asked" });
    const up = async () => { at.down = false; await s.drain(); const ws = (await store.read()).workspaces["ws-1"]!; assert.deepEqual(ws.candidates, []); return ws.items.map(i => [i.title, !!i.byLink, i.origin, i.by, i.why]); };
    return { store, at, add, up };
  };
  const mine = [["acme-b", true, "manual", "developer", "Asked"]];
  for (const then of ["registered", "manual"] as const) {
    const w = await start();
    assert.equal((await w.add(link("acme-b"), "manual") as { pending?: boolean }).pending, true);
    assert.equal((await w.add("ENG-42", then)).ok, true);
    assert.deepEqual(await w.up(), mine, `then its key, ${then}`);
  }
  // Seen in passing, or an agent's link to another organization's issue: the developer's stands.
  const seen = await start(); await seen.add(link("acme-b"), "manual");
  await seen.store.mutate(f => { noteCandidate(f, "ws-1", "ENG-42", TUE, true, link("acme-a")); noteCandidate(f, "ws-1", "ENG-42", TUE, true, link("acme-c")); });
  for (const down of [true, false]) {
    seen.at.down = down; const r = await seen.add(link("acme-c"), "registered");
    assert.match(r.ok ? "" : r.reason, down ? /the developer linked ENG-42 here, and it waits for Linear/ : /another organization's ENG-42 is linked here/, "told why");
  }
  assert.deepEqual(await seen.up(), mine);
  // The developer's own later link takes its place, and so does a removal.
  const later = await start(); await later.add(link("acme-b"), "manual"); later.at.down = false; await later.add(link("acme-c"), "manual");
  assert.deepEqual((await later.up()).map(i => i[0]), ["acme-c"]);
  const gone = await start(); await gone.add(link("acme-b"), "manual"); await gone.store.mutate(f => { excludeItem(f.workspaces["ws-1"]!, "ENG-42", "developer", null, TUE); });
  assert.deepEqual(await gone.up(), []);
  // A full list of waiting keys drops a sighting, never it.
  const full = await start(); await full.add(link("acme-b"), "manual");
  await full.store.mutate(f => { for (let n = 100; n < 160; n++) noteCandidate(f, "ws-1", `ENG-${n}`, TUE + n); });
  assert.ok((await full.store.read()).workspaces["ws-1"]!.candidates.some(c => c.key === "ENG-42") === false && (await full.store.read()).workspaces["ws-1"]!.asked!.length === 1);
  // A full list of items has no room for a new one, and says so; one with its key is replaced in its place, down or up.
  for (const down of [true, false]) {
    const cap = await start(); cap.at.down = down;
    await cap.store.mutate(f => { for (let n = 100; n < 149; n++) upsertItem(f.workspaces["ws-1"]!, { key: `ENG-${n}`, kind: "linear", url: null, origin: "manual" }, TUE); f.workspaces["ws-1"]!.items[0]!.origin = "manual"; });
    assert.match(await cap.add("ENG-7", "manual").then(r => r.ok ? "" : r.reason), /50/, `down=${down}`);
    assert.equal((await cap.add(link("acme-b"), "manual")).ok, true);
    assert.deepEqual((await cap.up())[0], mine[0]);
  }
});

test("every-linear-server-feeds-the-queue: Undo brings an issue back in full, also after its key alone was removed", () => {
  const w = wsWith({ url: link("acme-a"), byLink: true, origin: "manual" });
  excludeItem(w.ws, "ENG-42", "developer", null, TUE, link("acme-b"));
  excludeItem(w.ws, "ENG-42", "developer", null, TUE, link("acme-a"));
  excludeItem(w.ws, "ENG-42", "developer", null, TUE);
  assert.equal(unexcludeItem(w.ws, "ENG-42", null, link("acme-a")), true);
  assert.equal(w.ws.items.length, 1);
  assert.deepEqual(w.ws.excluded.map(e => issueOrg(e.url)), ["acme-b"], "another organization's removal stays");
});

/**
 * What each way a link or key comes in does to the item with its key, for every item there can be. Rows: who linked it
 * (extracted, registered, manual), whose URL it has (`-` none, `B` the incoming link's organization, `A` another one),
 * `*` when a link gave it. Cells say the item after, the same way; `!`: refused, and the caller is told. The key alone is
 * read on the first server, which has acme-a's issue; the link names acme-b's.
 */
const TABLE = `
item       sighting   check      agent-key  agent-link dev-key    dev-link   import     undo
none       none       eB*        rA         rB*        mA         mB*        mB*        mB*
e-         e-         eB*        r-         rB*        m-         mB*        e-         e-!
eB         eB*        eB*        rB         rB*        mB         mB*        eB         eB!
eB*        eB*        eB*        rB*        rB*        mB*        mB*        eB*        eB*!
eA         eA         eB*        rA         rB*        mA         mB*        eA         eA!
eA*        eA*        eA*        rA*        rB*        mA*        mB*        eA*        eA*!
r-         r-         rB*        r-         rB*        m-         mB*        r-         r-!
rB         rB*        rB*        rB         rB*        mB         mB*        rB         rB!
rB*        rB*        rB*        rB*        rB*        mB*        mB*        rB*        rB*!
rA         rA         rA         rA         rB*        mA         mB*        rA         rA!
rA*        rA*        rA*        rA*        rB*        mA*        mB*        rA*        rA*!
m-         m-         mB*        m-         mB*        m-         mB*        m-         m-!
mB         mB*        mB*        mB         mB*        mB         mB*        mB         mB!
mB*        mB*        mB*        mB*        mB*        mB*        mB*        mB*        mB*!
mA         mA         mA         mA         mA!        mA         mB*        mA         mA!
mA*        mA*        mA*        mA*        mA*!       mA*        mB*        mA*        mA*!
`;
test("every-linear-server-feeds-the-queue: what an item becomes, for every item and every way a link comes in", async t => {
  const NAMES = { e: "extracted", r: "registered", m: "manual" } as const, say = (i?: { origin: string; url: string | null; byLink?: boolean }) => i ? `${i.origin[0]}${{ "acme-a": "A", "acme-b": "B" }[issueOrg(i.url)!] ?? "-"}${i.byLink ? "*" : ""}` : "none";
  const B = link("acme-b"), got: string[] = [], rows = ["none", ...["e", "r", "m"].flatMap(o => ["-", "B", "B*", "A", "A*"].map(u => o + u))];
  const COLUMNS = ["sighting", "check", "agent-key", "agent-link", "dev-key", "dev-link", "import", "undo", "agent-key-down", "agent-link-down", "dev-key-down", "dev-link-down"];
  for (const row of rows) {
    const cells: string[] = [];
    for (const column of COLUMNS) {
      const store = testStore(LinkedStore, await tempDir(t, "linear-sources-table-")), at = { down: column.endsWith("-down") };
      const s = new LinkedService({ store, now: () => TUE, sources: { teams: async () => ["ENG"], reads: async () => true, issue: async (_key, url) => { if (at.down) throw new Error("down"); const org = issueOrg(url) ?? "acme-a"; return { title: org, state: "Todo", url: link(org) }; } } });
      const item = (code: string) => ({ key: "ENG-42", kind: "linear" as const, origin: NAMES[code[0] as "e"], url: code[1] === "-" ? null : link(code[1] === "A" ? "acme-a" : "acme-b"), byLink: code.endsWith("*") });
      await store.mutate(f => {
        setTeams(f, ["ENG"], TUE); const ws = f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] };
        if (column === "undo") { upsertItem(ws, { ...item("mB*"), title: "Back" }, TUE); excludeItem(ws, "ENG-42", "developer", null, TUE, B); }
        // Straight in, as it stood in the file: past what a removal keeps out.
        if (row !== "none") { const w = { items: [], excluded: [], candidates: [] } as (typeof f.workspaces)[string]; upsertItem(w, item(row), TUE); ws.items = w.items as never; }
      });
      let refused = false;
      const [who, what] = column.split("-");
      if (column === "sighting") await store.mutate(f => { noteCandidate(f, "ws-1", "ENG-42", TUE, true, B); });
      else if (column === "check") { await store.mutate(f => { noteCandidate(f, "ws-1", "ENG-42", TUE, true, B); }); await s.drain(); }
      else if (column === "import") await store.mutate(f => { importLinks(f, "ws-1", { links: { items: wsWith({ ...item("mB*") }).ws.items, excluded: [], candidates: [] } } as never); });
      else if (column === "undo") refused = !await s.undo("ws-1", B);
      else {
        const r = await s.link("ws-1", what === "key" ? "ENG-42" : B, { origin: who === "dev" ? "manual" : "registered", by: who! });
        refused = !r.ok; if (!r.ok) assert.match(r.reason, /another organization's ENG-42 is linked here/);
        if (at.down) { at.down = false; await s.drain(); }
      }
      const ws = (await store.read()).workspaces["ws-1"]!;
      if (column !== "sighting") assert.deepEqual(ws.candidates, [], `${row} ${column}: nothing is left waiting`);
      cells.push(say(ws.items[0]) + (refused ? "!" : ""));
    }
    // Linear down when it was linked, then back: the same item, and the same answer.
    assert.deepEqual(cells.slice(8), cells.slice(2, 6), row);
    got.push([row, ...cells.slice(0, 8)].map(c => c.padEnd(11)).join("").trimEnd());
  }
  assert.equal(got.join("\n"), TABLE.trim().split("\n").slice(1).join("\n"));
});

/**
 * Every two things in a row that are done to one key, from every start (`A*`: the developer linked acme-a's), each with Linear up or down (then up), against the
 * same with Linear up all the time. `dA`: the developer links acme-a's issue, `aB`: an agent links acme-b's, `K`: the key
 * alone, `Z`: an organization no server here has. `B`: only acme-b's server is down. What is refused changes nothing that is kept. The rules are the ones in docs/linked-items.md, "Given on purpose".
 */
test("every-linear-server-feeds-the-queue: whatever two things are done with a key, Linear down makes no difference and the developer's last word stands", async () => {
  const kept = (f: ReturnType<typeof emptyLinkedFile>) => { const { items, excluded, asked } = f.workspaces["ws-1"]!; return structuredClone({ items, excluded, asked }); };
  const ACTS = ["dK", "dA", "dB", "dZ", "aK", "aA", "aB", "aZ", "see", "rm", "undo", "back", "drain"], u = (o: string) => link(`acme-${o.toLowerCase()}`);
  const run = async (start: string, acts: readonly string[], down: readonly (boolean | "B")[]) => {
    let f = emptyLinkedFile(), off: boolean | "B" = false, now = TUE; const replies: string[] = [];
    const store = { read: async () => f, mutate: async <T>(fn: (d: typeof f) => T) => { const c = structuredClone(f), r = fn(c); f = c; return r; } };
    const s = new LinkedService({ store: store as never, now: () => now++, sources: { teams: async () => ["ENG"], reads: async (_, url) => !url.includes("acme-z"), issue: async (_, url) => { const org = !url || url.includes("acme-z") ? "acme-a" : issueOrg(url)!; if (off === "B" ? org === "acme-b" : off) throw new Error("down"); return { title: org, state: "Todo", url: link(org) }; } } });
    setTeams(f, ["ENG"], TUE); const ws = f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] };
    if (start !== "none") upsertItem(ws, { key: "ENG-42", kind: "linear", url: u(start[0]!), ...(start[1] ? { origin: "manual", by: "developer", why: "d", byLink: true } : { origin: "extracted" }) }, TUE);
    for (const [i, a] of acts.entries()) {
      off = down[i]!;
      if (a === "see") await store.mutate(d => { noteCandidate(d, "ws-1", "ENG-42", TUE, true, u("B")); });
      else if (a === "drain") await s.drain();
      else if (a === "rm") await s.unlink("ws-1", "ENG-42", "developer", null);
      else if (a === "undo") await s.undo("ws-1", "ENG-42");
      // Removed on its row, or by its key when none shows, and undone: as it was, whatever waits.
      else if (a === "back") {
        const was = f.workspaces["ws-1"]!, ref = was.items[0] ? itemRef(was.items[0]) : "ENG-42"; await s.unlink("ws-1", ref, "developer", null);
        if (!was.items.length && !was.asked) { await s.undo("ws-1", ref); continue; }
        assert.equal(await s.undo("ws-1", ref), true, `${start}: ${acts} ${down}`);
        assert.deepEqual([f.workspaces["ws-1"]!.items, f.workspaces["ws-1"]!.asked], [was.items, was.asked], `${start}: ${acts} ${down}`);
      }
      else { await (s as unknown as { settle(ws: string, key: string): Promise<void> }).settle("ws-1", "ENG-42"); const was = kept(f); const r = await s.link("ws-1", a[1] === "K" ? "ENG-42" : u(a[1]!), { origin: a[0] === "d" ? "manual" : "registered", by: a[0] === "d" ? "developer" : "agent", why: a }); if (!r.ok) assert.deepEqual(kept(f), was, `${start}: ${acts} ${down}`); replies[i] = !r.ok ? "no" : r.pending ? "waits" : "ok"; }
    }
    // Back up, with every wait over.
    off = false; await store.mutate(d => { for (const w of [...d.workspaces["ws-1"]!.asked ?? [], ...d.workspaces["ws-1"]!.candidates]) w.retryAt = null; }); await s.drain();
    const end = f.workspaces["ws-1"]!, item = end.items[0];
    return { item, end: item ? `${item.origin} ${issueOrg(item.url)} ${item.by}` : "none", replies, waiting: end.candidates.length + (end.asked?.length ?? 0) };
  };
  const given = (a: string) => /^[da][KABZ]$/.test(a), wrong: string[] = [], differs: string[] = [];
  for (const start of ["none", "A", "B", "A*"]) for (const x of ACTS) for (const y of ACTS) {
    const up = await run(start, [x, y], [false, false]);
    for (const down of ([false, true, "B"] as const).flatMap(a => ([false, true, "B"] as const).map(b => [a, b]))) {
      const got = await run(start, [x, y], down), say = (what: string) => `${start}: ${x}${down[0] || ""} ${y}${down[1] || ""} -> ${got.end}, up ${up.end}: ${what}`;
      const is = (a: string) => !!got.item && (got.item.origin === "manual" || a[0] === "a" && got.item.origin === "registered") && (a[1] === "K" || issueOrg(got.item.url) === issueOrg(u(a[1]!)));
      if (got.waiting) wrong.push(say("something still waits"));
      // One Linear up refuses is refused in the end, after it waited.
      const no = (i: number) => got.replies[i] === "no" || up.replies[i] === "no" && got.replies[i] === "waits";
      if (given(y) && !no(1) && y[0] === "d" && !is(y)) wrong.push(say("the developer's last word is lost"));
      if (given(x) && x[0] === "d" && !no(0) && y[0] === "a" && !is(x)) wrong.push(say("an agent changed what the developer linked"));
      if (got.replies[0] === "waits" && down[1] && issueOrg(got.item?.url) === "acme-z" && x[1] !== "Z" && x[1] !== "K") wrong.push(say("a link nothing checked took a waiting one's place"));
      if (given(x) && !no(0) && ["see", "undo", "back", "drain"].includes(y) && !is(x)) wrong.push(say("it went in silence"));
      if (got.item?.by === "developer" && !got.item.why?.startsWith("d")) wrong.push(say("an agent's link in the developer's name"));
      if (got.end !== up.end) differs.push(`${start}: ${x} ${y}`);
    }
  }
  assert.deepEqual(wrong, []);
  // The documented differences. A key the developer gives isn't about an agent's link that never showed.
  assert.deepEqual([...new Set(differs)].sort(), ["none: aB dK", "none: aZ dK", "A: aB dK", "B: aA dK",
    // A link that is refused once Linear answers has waited till then: an agent's was refused meanwhile, and a sighting isn't kept.
    ...["dZ aA", "dZ aB", "dZ see", "aZ see", "see dZ", "see aZ"].map(x => `A: ${x}`), "B: dZ aA", "B: dZ aB"].sort());
});

test("every-linear-server-feeds-the-queue: Undo brings an issue back while another organization's link waits, unless that was given after the removal", async t => {
  for (const after of [false, true]) {
    const store = testStore(LinkedStore, await tempDir(t, "linear-sources-undo-")); let now = TUE, down = false;
    const s = new LinkedService({ store, now: () => now++, sources: { teams: async () => ["ENG"], reads: async () => true, issue: async (_key, url) => { if (down) throw new Error("down"); return { title: issueOrg(url)!, state: "Todo", url: url! }; } } });
    const add = (org: string) => s.link("ws-1", link(org), { origin: "manual", by: "developer" }), ws = async () => (await store.read()).workspaces["ws-1"]!;
    await add("acme-a"); down = true;
    if (!after) await add("acme-b");
    await s.unlink("ws-1", link("acme-a"), "developer", null);
    if (after) await add("acme-b");
    assert.equal(await s.undo("ws-1", link("acme-a")), !after);
    assert.deepEqual([(await ws()).items.map(i => i.title), (await ws()).asked?.map(a => issueOrg(a.url))], [after ? [] : ["acme-a"], ["acme-b"]]);
    down = false; await s.drain();
    assert.deepEqual((await ws()).items.map(i => i.title), ["acme-b"], "as with Linear up: the later link stands");
  }
});

test("every-linear-server-feeds-the-queue: with the host down a server turned off is off, as with it up, and only the others are said to have failed", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } };
  const { linear, store, time } = await setup(t, proxy(servers)), off = new Set<string>(); let down = false;
  const reader = Object.assign(Object.create(linear), { servers: async () => { if (down) throw new Error("mcpproxy is down"); return linear.servers(); } }) as LinearIssues;
  const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now, allowed: async () => s => !off.has(s) });
  await queue.sweep("morning");
  down = true; off.add("linear-b"); time.now += H;
  const one = await queue.sweep("manual");
  assert.deepEqual([one.ok, one.off, Object.keys(one.sources), Object.keys((await store.read()).sources), urls(await queue.forRanker())], [false, false, ["linear-a"], ["linear-a"], ["acme-a/ENG-1"]]);
  off.add("linear-a"); time.now += H;
  await assert.rejects(queue.forRanker(), SourceOffError);
  const none = await queue.sweep("manual");
  assert.deepEqual([none.off, none.error, none.sources], [true, "Linear is turned off in Sources.", {}]);
  // One that is on and was never read is not off: it couldn't be asked.
  off.delete("linear-b"); time.now += H;
  assert.equal((await queue.sweep("manual")).off, false);
});

test("every-linear-server-feeds-the-queue: a server that fails keeps its last issues before any sweep was whole too", async t => {
  const servers: Record<string, Server> = { "linear-a": { cut: true, issues: [{ key: "ENG-1", org: "acme-a" }, { key: "ENG-2", org: "acme-a" }] }, "linear-b": { fail: true, issues: [{ key: "OPS-1", org: "acme-b" }, { key: "OPS-2", org: "acme-b" }] } };
  const { queue, time } = await setup(t, proxy(servers));
  const sweep = async (a: Partial<Server>, b: Partial<Server>) => { Object.assign(servers["linear-a"]!, { cut: false, fail: false }, a); Object.assign(servers["linear-b"]!, { cut: false, fail: false }, b); time.now += H; const r = await queue.sweep("manual"); return [r.total, (await queue.view({ since: null })).groups.flatMap(g => g.issues.map(i => i.key)).sort(), (await queue.view({ since: null })).changes.length]; };
  assert.deepEqual(await sweep({ cut: true }, { fail: true }), [2, ["ENG-1", "ENG-2"], 0]);
  assert.deepEqual(await sweep({ fail: true }, { cut: true }), [4, ["ENG-1", "ENG-2", "OPS-1", "OPS-2"], 0], "the other one read in part");
  assert.deepEqual(await sweep({ fail: true }, {}), [4, ["ENG-1", "ENG-2", "OPS-1", "OPS-2"], 0], "the other one read whole");
  assert.deepEqual(await sweep({}, {}), [4, ["ENG-1", "ENG-2", "OPS-1", "OPS-2"], 0], "and its first whole read is no news");
});

test("every-linear-server-feeds-the-queue: a removed connection leaves every issue it listed, and one another connection still has stays", async t => {
  const issue = { key: "ENG-1", org: "acme-a" }, servers: Record<string, Server> = { "linear-a1": { issues: [issue] }, "linear-a2": { issues: [issue] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } };
  const { linear, store, time } = await setup(t, proxy(servers)), off = new Set<string>(); let names = Object.keys(servers);
  const reader = Object.assign(Object.create(linear), { servers: async () => names, configured: async (l: string[]) => l.filter(s => names.includes(s)) }) as LinearIssues;
  const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now, allowed: async () => s => !off.has(s) });
  await queue.sweep("morning");
  names = ["linear-a1", "linear-b"]; for (const s of Object.values(servers)) s.fail = true;
  time.now += H; await queue.sweep("manual");
  assert.deepEqual(Object.values((await store.read()).sweeps[0]!.issues).map(i => [i.key, i.source, i.also]), [["ENG-1", "linear-a1", undefined], ["OPS-1", "linear-b", undefined]]);
  off.add("linear-a1");
  assert.deepEqual((await queue.view({})).groups.flatMap(g => g.issues.map(i => i.key)), ["OPS-1"], "nobody that is here lists it");
});

test("every-linear-server-feeds-the-queue: an issue missing from one connection's cut-off read stays while the other keeps it", async t => {
  const a = { key: "ENG-1", org: "acme-a" }, b = { key: "ENG-2", org: "acme-a" }, c = { key: "ENG-3", org: "acme-a" };
  const servers: Record<string, Server> = { "linear-a1": { cut: true, issues: [a, b, c] }, "linear-a2": { issues: [a, b, c] }, "linear-b": { issues: [] } };
  const { queue, time } = await setup(t, proxy(servers));
  await queue.sweep("morning");
  servers["linear-a1"]!.issues = [b, c]; servers["linear-a2"]!.fail = true; time.now += H; await queue.sweep("manual");
  assert.deepEqual(urls(await queue.forRanker()), ["acme-a/ENG-1", "acme-a/ENG-2", "acme-a/ENG-3"]);
});

/** One server for acme-a (the first) and one for acme-b, each up or down, and none for acme-z. */
async function twoUp(t: TestContext) {
  const store = testStore(LinkedStore, await tempDir(t, "linear-sources-up-")), down = new Set<string>(), missing = new Set<string>(); let now = TUE;
  const s = new LinkedService({ store, now: () => ++now, sources: { teams: async () => ["ENG"], reads: async (_key, url) => !url.includes("acme-z"), issue: async (_key, url) => { const org = url && !url.includes("acme-z") ? issueOrg(url)! : "acme-a"; if (down.has(org)) throw new Error("down"); return missing.has(org) ? null : { title: org, state: "Todo", url: link(org) }; } } });
  await store.mutate(f => { setTeams(f, ["ENG"], TUE); f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] }; });
  return { s, store, down, missing, add: (ref: string, dev = true) => s.link("ws-1", ref.includes("-4") ? ref : link(ref), { origin: dev ? "manual" : "registered", by: dev ? "developer" : "agent" }), ws: async () => (await store.read()).workspaces["ws-1"]!, wait: (ms: number) => { now += ms; } };
}
test("every-linear-server-feeds-the-queue: a link nothing here can check never goes before another issue that waits, at once or in its turn", async t => {
  for (const dev of [true, false]) {
    const w = await twoUp(t); w.down.add("acme-b");
    assert.equal((await w.add("acme-b", dev) as { pending?: boolean }).pending, true);
    const before = await w.ws(), no = await w.add("acme-z");
    assert.ok(!no.ok && /waits for Linear, so that one stays/.test(no.reason), `${dev}`);
    assert.deepEqual(await w.ws(), before);
    w.down.clear(); await w.s.drain();
    assert.deepEqual((await w.ws()).items.map(i => i.title), ["acme-b"]);
  }
  // Both waited, the one that can't be checked last: it waits on for the first, and is refused once that shows.
  const w = await twoUp(t), asked = { key: "ENG-42", origin: "manual" as const, by: "developer", why: null, title: null, failures: 0 };
  await w.store.mutate(f => { f.workspaces["ws-1"]!.asked = [{ ...asked, url: link("acme-b"), at: "1", retryAt: new Date(TUE + H).toISOString() }, { ...asked, url: link("acme-z"), at: "2", retryAt: null }]; });
  await w.s.drain();
  assert.deepEqual([(await w.ws()).items, (await w.ws()).asked?.map(a => issueOrg(a.url))], [[], ["acme-b", "acme-z"]]);
  w.wait(2 * H); await w.s.drain();
  assert.deepEqual([(await w.ws()).items.map(i => i.title), (await w.ws()).asked], [["acme-b"], undefined]);
});

test("every-linear-server-feeds-the-queue: trust comes first, and an item that takes another's place starts with nothing of its own", () => {
  const add = (w: ReturnType<typeof wsWith>, org: string, origin: "registered" | "manual", byLink: boolean) => upsertItem(w.ws, { key: "ENG-42", kind: "linear", url: link(org), origin, byLink }, TUE).ok;
  const w = wsWith({ url: link("acme-a"), byLink: true, origin: "registered" });
  assert.equal(add(w, "acme-b", "registered", false), false, "as trusted, a link beats a key alone");
  assert.equal(add(w, "acme-b", "manual", false), true, "the developer's key is more trusted than an agent's link");
  assert.deepEqual(w.is, ["acme-b", false, "manual"], "known by its key alone");
  assert.equal(add(w, "acme-a", "manual", false), true, "so the next one as trusted stands");
});

test("every-linear-server-feeds-the-queue: a link that is refused leaves everything as it was, the removal it would take back too", async t => {
  const fill = (w: Awaited<ReturnType<typeof twoUp>>, items: number, waiting: number) => w.store.mutate(f => {
    const ws = f.workspaces["ws-1"]!;
    upsertItem(ws, { key: "ENG-42", kind: "linear", url: link("acme-a"), origin: "manual", byLink: true }, TUE); excludeItem(ws, "ENG-42", "developer", null, TUE);
    for (let i = 0; i < items; i++) upsertItem(ws, { key: `https://docs.example/${i}`, kind: "doc", url: `https://docs.example/${i}`, origin: "manual" }, TUE);
    if (waiting) ws.asked = Array.from({ length: waiting }, (_, i) => ({ key: `ENG-${i + 100}`, url: null, origin: "manual", by: "developer", why: null, title: null, at: "", retryAt: new Date(TUE + 99 * H).toISOString(), failures: 0 }));
  });
  for (const [what, items, waiting, down] of [["a full list", 50, 0, false], ["a full list, Linear down", 50, 0, true], ["a full queue", 0, 40, true]] as const) for (const ref of ["ENG-42", "acme-a"]) {
    const w = await twoUp(t); await fill(w, items, waiting); if (down) w.down.add("acme-a");
    const before = await w.ws();
    assert.equal((await w.add(ref)).ok, false, what);
    assert.deepEqual(await w.ws(), before, `${what}: ${ref}`);
  }
  // One that waited and is refused then leaves what being refused at once does; one that is linked takes the removal back.
  for (const missing of [true, false]) {
    const w = await twoUp(t); await fill(w, 0, 0); const { excluded } = await w.ws();
    w.down.add("acme-a"); assert.equal((await w.add("acme-a") as { pending?: boolean }).pending, true);
    const waits = await w.ws();
    await w.s.unlink("ws-1", link("acme-a"), "developer", null); assert.equal(await w.s.undo("ws-1", link("acme-a")), true);
    assert.deepEqual(await w.ws(), waits, "removed while it waits and undone, it waits as before");
    w.down.clear(); if (missing) w.missing.add("acme-a"); await w.s.drain();
    const ws = await w.ws();
    assert.deepEqual([ws.items.length, ws.excluded, ws.asked], missing ? [0, excluded, undefined] : [1, [], undefined]);
  }
});

/** `twoUp`, with acme-a's reads of ENG-42 held until `go`. `others`: whatever doesn't wait for them has had its time. */
async function heldReads(t: TestContext) {
  const w = await twoUp(t), held: (() => void)[] = [], { sources } = (w.s as unknown as { deps: { sources: { issue(key: string, url: string | null): Promise<unknown> } } }).deps, read = sources.issue; let holds = true;
  sources.issue = async (key, url) => { if (holds && key === "ENG-42" && issueOrg(url) !== "acme-b") await new Promise<void>(r => held.push(r)); return read(key, url); };
  const others = async () => { for (const n of [1, 2, 3]) await w.s.link(`ws-${n + 1}`, `ENG-${n}`, { origin: "manual", by: "developer" }); };
  return { ...w, others, reading: () => until(() => held.length > 0), go: () => { holds = false; held.splice(0).forEach(r => r()); } };
}
test("every-linear-server-feeds-the-queue: link calls that overlap on one key end as one after the other", async t => {
  // The first can't be checked and its read is slow; acme-b's comes meanwhile.
  for (const [first, second, down, asked, linked, replies] of [
    [true, true, true, ["manual acme-b"], ["manual acme-z"], [true, true]],
    [false, true, true, ["manual acme-b"], ["registered acme-z"], [true, true]],
    [true, true, false, undefined, ["manual acme-b"], [true, true]],
    [true, false, false, undefined, ["manual acme-z"], [true, false]],
  ] as const) {
    const w = await heldReads(t); if (down) w.down.add("acme-b");
    const a = w.add("acme-z", first); await w.reading();
    const b = w.add("acme-b", second); await w.others(); w.go();
    assert.deepEqual([(await a).ok, (await b).ok], replies);
    const say = (i: { origin: string; url: string | null }) => `${i.origin} ${issueOrg(i.url)}`, ws = await w.ws();
    assert.deepEqual([ws.asked?.map(say), ws.items.map(say)], [asked, linked]);
    w.down.clear(); await w.s.drain();
    assert.deepEqual((await w.ws()).items.map(say), [second ? "manual acme-b" : "manual acme-z"], "the developer's last word stands");
  }
  // One given while the drain reads what waited before it.
  const slow = await heldReads(t); await slow.store.mutate(f => { f.workspaces["ws-1"] = { ...f.workspaces["ws-1"]!, asked: [{ key: "ENG-42", url: link("acme-z"), origin: "manual", by: "developer", why: null, title: null, at: "1", retryAt: null, failures: 0 }] }; });
  slow.down.add("acme-b"); const drain = slow.s.drain(); await slow.reading();
  const b = slow.add("acme-b"); await slow.others(); slow.go(); await drain;
  assert.equal((await b as { pending?: boolean }).pending, true);
  assert.deepEqual((await slow.ws()).asked?.map(a => issueOrg(a.url)), ["acme-b"], "it waits");
});
test("every-linear-server-feeds-the-queue: an issue removed while its link is read stays out", async t => {
  const gone = await heldReads(t), late = gone.add("acme-a"); await gone.reading();
  await gone.s.unlink("ws-1", "ENG-42", "developer", null); gone.go();
  assert.deepEqual([(await late).ok, (await gone.ws()).items], [false, []]);
});

test("every-linear-server-feeds-the-queue: a slow read holds up its own key only, in the drain too", async t => {
  const w = await heldReads(t), slow = w.add("acme-a"); await w.reading();
  await w.store.mutate(f => { const asked = { url: null, origin: "manual" as const, by: "developer", why: null, title: null, at: "1", retryAt: null, failures: 0 }; f.workspaces["ws-1"]!.asked = [{ ...asked, key: "ENG-42" }, { ...asked, key: "ENG-7" }]; });
  await w.s.drain();
  assert.equal((await w.s.link("ws-1", "ENG-8", { origin: "manual", by: "developer" })).ok, true);
  assert.equal((await w.s.link("ws-2", "ENG-9", { origin: "manual", by: "developer" })).ok, true);
  assert.deepEqual((await w.ws()).items.map(i => i.key), ["ENG-7", "ENG-8"]);
  w.go(); assert.equal((await slow).ok, true);
});

test("every-linear-server-feeds-the-queue: an agent is told that a removed issue the developer added back waits for Linear", async t => {
  const w = await twoUp(t); await w.add("acme-a"); await w.s.unlink("ws-1", link("acme-a"), "developer", null);
  const out = await w.add("acme-a", false); assert.ok(!out.ok && /was removed from this workspace/.test(out.reason));
  w.down.add("acme-a"); await w.add("acme-a");
  for (const ref of ["acme-a", "ENG-42"]) { const r = await w.add(ref, false); assert.ok(!r.ok && /the developer linked ENG-42 here, and it waits for Linear/.test(r.reason), ref); }
});

test("every-linear-server-feeds-the-queue: an answer with no link is a given link's issue only from a server that lists its organization", async t => {
  const issue = { ...toLinearIssue(raw({ key: "ENG-42", org: "acme-a", title: "Another one" }))!, url: null };
  const read = (reads: boolean) => dispatchOn({ linear: { ...issuesOnly([]), get: async () => issue, reads: async () => reads } }).readSource(link("acme-b"));
  assert.deepEqual([(await read(false)).url, (await read(false)).read, (await read(false)).title === "Another one"], [link("acme-b"), false, false]);
  assert.deepEqual([(await read(true)).url, (await read(true)).title], [link("acme-b"), "Another one"], "and the link stays");
  for (const listed of [false, true]) {
    const store = testStore(LinkedStore, await tempDir(t, "linear-sources-nolink-"));
    const s = new LinkedService({ store, now: () => TUE, sources: { teams: async () => ["ENG"], reads: async () => listed, issue: async () => ({ title: "Another one", state: "Todo", url: null }) } });
    await store.mutate(f => { setTeams(f, ["ENG"], TUE); noteCandidate(f, "ws-1", "ENG-42", TUE, true, link("acme-b")); });
    await s.drain();
    assert.deepEqual((await store.read()).workspaces["ws-1"]!.items.map(i => [i.title, i.url]), listed ? [["Another one", link("acme-b")]] : [], "seen in passing");
    const r = await s.link("ws-2", link("acme-b"), { origin: "manual", by: "developer" });
    assert.ok(r.ok && !r.pending); assert.deepEqual([r.item.title, r.item.url, !!r.note], listed ? ["Another one", link("acme-b"), false] : [null, link("acme-b"), true]);
  }
});

test("every-linear-server-feeds-the-queue: with no host to ask, a server not heard from for as long as the log is kept leaves", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a", priority: 4 }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } };
  const { linear, store, time } = await setup(t, proxy(servers)); let down = false;
  const reader = Object.assign(Object.create(linear), { servers: async () => { if (down) throw new Error("mcpproxy is down"); return linear.servers(); } }) as LinearIssues;
  const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now, allowed: async () => () => true });
  await queue.sweep("morning");
  // Named by the host, a server that fails is not silent.
  servers["linear-b"]!.fail = true; await daily(time, 20, () => queue.sweep("manual"));
  down = true; await daily(time, queueWords.QUEUE.logDays - 1, () => queue.sweep("manual"));
  time.now += 24 * H; const r = await queue.sweep("manual");
  assert.deepEqual([r.off, r.error, (await queue.view({})).counts.all], [false, "mcpproxy is down", 2]);
  await daily(time, 1, () => queue.sweep("manual"));
  assert.deepEqual([(await queue.view({})).counts.all, Object.keys((await store.read()).sources)], [0, []]);
  // Back, it starts afresh: nothing is news.
  down = false; servers["linear-b"]!.fail = false; await daily(time, 1, () => queue.sweep("manual"));
  assert.deepEqual([(await queue.view({})).counts.all, await seen(queue)], [2, []]);
});

for (const names of [["linear-a"], ["linear-a", "linear-b"]]) for (const how of ["no host answers", "the host doesn't list it"]) test(`${"every-linear-server-feeds-the-queue"}: after a long pause a first sweep in which ${how} loses nothing (${names.length} on)`, async t => {
  const a: Raw = { key: "ENG-1", org: "acme-a", priority: 4 }, issues = [a, { key: "ENG-2", org: "acme-a" }], servers: Record<string, Server> = { "linear-a": { issues } };
  if (names[1]) servers["linear-b"] = { issues: [{ key: "OPS-1", org: "acme-b" }] };
  const { linear, store, time } = await setup(t, proxy(servers)); let away = false;
  const reader = Object.assign(Object.create(linear), { servers: async () => { if (away && how.startsWith("no host")) throw new Error("mcpproxy is down"); return away ? names.slice(1) : names; }, configured: async (l: string[]) => l }) as LinearIssues;
  const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now, allowed: async () => () => true }), all = names.length + 1;
  await queue.sweep("morning");
  // Asleep, only on now and then, or a clock that jumped: the days nobody asked don't count.
  for (const days of [15, 40, 0]) { away = true; time.now += days * 24 * H; await queue.sweep("manual"); assert.equal((await queue.view({})).counts.all, all, `${days} days`); }
  away = false; a.priority = 1; issues.push({ key: "ENG-3", org: "acme-a" }); time.now += H; await queue.sweep("manual");
  assert.deepEqual([(await seen(queue)).map(([k, what]) => `${k} ${what}`).sort(), (await queue.needs()).raised.map(r => r.key)], [["ENG-1 raised", "ENG-3 new"], ["ENG-1"]]);
});

test("every-linear-server-feeds-the-queue: a new issue on a server read before is news, also when a new connection lists it first", async t => {
  for (const fresh of ["linear-a", "linear-z"]) {
    const issues = [{ key: "ENG-1", org: "acme-a" }], servers: Record<string, Server> = { "linear-m": { issues }, [fresh]: { issues } };
    const { linear, store, time } = await setup(t, proxy(servers)); let names = ["linear-m"];
    const reader = Object.assign(Object.create(linear), { servers: async () => names, viewerId: async () => { throw new Error("no account"); } }) as LinearIssues;
    const queue = new LinearQueue({ store, linear: reader, clock, now: () => time.now });
    await queue.sweep("morning");
    names = ["linear-m", fresh].sort(); issues.push({ key: "ENG-2", org: "acme-a" }); time.now += H; await queue.sweep("manual");
    assert.deepEqual(await seen(queue), [["ENG-2", "new", null]], fresh);
  }
});

test("every-linear-server-feeds-the-queue: Remove on a raise of a server just turned off says it is gone, and on again the raise is back", async t => {
  const a: Raw = { key: "ENG-42", org: "acme-a", priority: 4 }, { linear, store, time } = await setup(t, proxy({ "linear-a": { issues: [a] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } }));
  let off = ""; const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => s => s !== off });
  await queue.sweep("morning"); a.priority = 1; time.now += H; await queue.sweep("manual");
  off = "linear-a";
  await assert.rejects(queue.dismissRaise("acme-a/ENG-42", false), /already gone/);
  off = ""; assert.deepEqual((await queue.needs()).raised.map(r => r.key), ["ENG-42"]);
  await queue.dismissRaise("ENG-42", false); assert.deepEqual((await queue.needs()).raised, []);
});

test("every-linear-server-feeds-the-queue: an answer with no link is nobody's whose organization no server lists, also in a second workspace", async () => {
  let f = emptyLinkedFile();
  const store = { read: async () => f, mutate: async (fn: (d: ReturnType<typeof emptyLinkedFile>) => unknown) => { const c = structuredClone(f), r = fn(c); f = c; return r; } };
  const service = new LinkedService({ store, now: () => TUE, sources: { teams: async () => ["ENG"], reads: async () => false, issue: async () => ({ title: "Another one", state: "Todo", url: null }) } } as never);
  setTeams(f, ["ENG"], TUE);
  ["acme-b", "acme-c", "acme-d"].forEach((org, i) => noteCandidate(f, `ws-${i}`, "ENG-42", TUE + i, true, link(org)));
  await service.drain();
  assert.deepEqual(Object.values(f.workspaces).map(w => [w.items.length, w.candidates.length]), [[0, 0], [0, 0], [0, 0]]);
});

test("every-linear-server-feeds-the-queue: one that waited behind a link Linear refuses is linked in the same try", async t => {
  for (const by of ["drain", "link"] as const) {
    const w = await twoUp(t); w.down.add("acme-a").add("acme-b"); await w.add("acme-a", false); await w.add("acme-b");
    w.down.clear(); w.missing.add("acme-b");
    if (by === "drain") await w.s.drain(); else assert.deepEqual([(await w.add("ENG-42", false) as { pending?: boolean }).pending], [false]);
    assert.deepEqual([(await w.ws()).items.map(i => i.title), (await w.ws()).asked], [["acme-a"], undefined], by);
  }
});

test("every-linear-server-feeds-the-queue: a link whose organization isn't known yet waits while Linear can't be read, as another issue with its key is linked", async t => {
  const store = testStore(LinkedStore, await tempDir(t, "linear-sources-unknown-")); let down = false, now = TUE;
  // No sweep yet: no organization is known. The first server is acme-b's.
  const s = new LinkedService({ store, now: () => now, sources: { teams: async () => ["ENG"], reads: async () => false, issue: async () => { if (down) throw new Error("down"); return { title: "acme-b", state: "Todo", url: link("acme-b") }; } } });
  await store.mutate(f => { setTeams(f, ["ENG"], TUE); const ws = f.workspaces["ws-1"] = { items: [], excluded: [], candidates: [] }; upsertItem(ws, { key: "ENG-42", kind: "linear", url: link("acme-a"), origin: "extracted", title: "acme-a" }, TUE); });
  const titles = async () => (await store.read()).workspaces["ws-1"]!.items.map(i => i.title), add = (org: string) => s.link("ws-1", link(org), { origin: "manual", by: "developer" });
  down = true; assert.equal((await add("acme-b") as { pending?: boolean }).pending, true);
  await s.drain(); now += 2 * H; await s.drain();
  assert.deepEqual([await titles(), (await store.read()).workspaces["ws-1"]!.asked?.map(a => a.failures)], [["acme-a"], [2]], "failed reads say nothing of it");
  down = false; now += 7 * H; await s.drain(); assert.deepEqual(await titles(), ["acme-b"]);
  // Linear answers, and nobody has it: refused, as at once.
  const no = await add("acme-z"); assert.ok(!no.ok && /couldn't be checked/.test(no.reason));
  down = true; assert.equal((await add("acme-z")).ok, true); down = false; await s.drain();
  assert.deepEqual([await titles(), (await store.read()).workspaces["ws-1"]!.asked], [["acme-b"], undefined]);
});

test("every-linear-server-feeds-the-queue: an agent's link and the developer's that nobody can check never hold each other up", async t => {
  const w = await twoUp(t); w.down.add("acme-a").add("acme-b"); await w.add("acme-b", false); await w.add("acme-z");
  w.down.clear(); await w.s.drain();
  assert.deepEqual([(await w.ws()).items.map(i => [i.title, i.origin]), (await w.ws()).asked], [[["acme-b", "registered"]], undefined], "as with Linear up: the one that was there stays");
});

test("every-linear-server-feeds-the-queue: at the cap a link that takes a listed key's place is offered, a new one isn't", () => {
  const full = Array.from({ length: 50 }, (_, i) => ({ key: `ENG-${i + 1}`, url: link("acme-a", `ENG-${i + 1}`), byLink: true, spec: false }));
  assert.equal(pasteToAdd(link("acme-b"), full)?.action, "add");
  assert.equal(pasteToAdd(link("acme-b", "ENG-99"), full)?.action, "refuse");
  assert.equal(pasteToAdd(link("acme-b"), [...full.filter(i => i.key !== "ENG-42"), { ...full[0]!, key: "ENG-51" }, { ...full[41]!, spec: true }])?.action, "refuse", "the spec is no place to take");
});

test("every-linear-server-feeds-the-queue: a link that waits for Linear moves with its workspace and is linked there", async t => {
  const from = await twoUp(t), to = await twoUp(t); from.down.add("acme-b"); await from.add("acme-b");
  const bundle = JSON.parse(JSON.stringify(exportBundle(undefined, await from.ws(), "copy", "Work")));
  assert.equal(bundleCounts(bundle).links, 1);
  assert.equal(await to.store.mutate(f => importLinks(f, "ws-1", bundle)), 1);
  await to.s.drain(); assert.deepEqual((await to.ws()).items.map(i => i.title), ["acme-b"]);
  // An older host's bundle has none.
  assert.equal(await to.store.mutate(f => importLinks(f, "ws-1", { ...bundle, links: { items: [], excluded: [] } })), 0);
});

test("every-linear-server-feeds-the-queue: links that wait for Linear, and nothing else, arrive where the workspace has no links yet, and beside the ones it has", async t => {
  const from = await twoUp(t); from.down.add("acme-b"); await from.add("acme-b");
  const bundle = parseBundle(JSON.parse(JSON.stringify(exportBundle(undefined, await from.ws(), "copy", "Work"))));
  assert.deepEqual([bundle.links.items, bundle.links.asked?.map(a => a.url)], [[], [link("acme-b")]]);
  for (const has of ["no entry", "an empty one", "another issue"]) {
    const to = await twoUp(t);
    if (has === "no entry") await to.store.mutate(f => { delete f.workspaces["ws-1"]; });
    if (has === "another issue") await to.store.mutate(f => { upsertItem(f.workspaces["ws-1"]!, { key: "OPS-7", kind: "linear", url: link("acme-a", "OPS-7"), title: "Here", origin: "manual", byLink: true }, TUE); });
    const here = (await to.store.read()).workspaces["ws-1"]?.items.map(i => i.key) ?? [];
    assert.equal(await to.store.mutate(f => importLinks(f, "ws-1", bundle)), 1, has);
    assert.deepEqual((await to.ws()).asked?.map(a => [a.key, a.url, a.failures]), [["ENG-42", link("acme-b"), 0]], has);
    await to.s.drain();
    assert.deepEqual([(await to.ws()).items.map(i => i.key), (await to.ws()).asked], [[...here, "ENG-42"], undefined], has);
  }
});

test("every-linear-server-feeds-the-queue: a workspace has one Linear issue for a key, so the map says whose it is; a tracker's page beside it is found by its own link", async t => {
  // Every way in keeps one item for a key: linked again as another organization's, it takes the first one's place.
  const w = await twoUp(t); await w.add("acme-a"); await w.add("acme-b");
  const { items } = await w.ws();
  assert.deepEqual(items.map(i => [i.key, issueOrg(i.url)]), [["ENG-42", "acme-b"]]);
  const page = classifyLink(at("tracker.example", "acme/issue"), true)!;
  const both = [...items.map(i => ({ key: i.key, url: i.byLink ? i.url : null })), page];
  for (const links of [both, [...both].reverse()]) {
    const map = issueWorkspaces({ links: [["ws-1", links]], workspaces: [{ id: "ws-1", title: "Work", archived: false, prs: [{ snapshot: { title: "ENG-42: Retry" } }] }] });
    assert.deepEqual([link("acme-b"), page.url, null, link("acme-a")].map(url => held(map, url)), ["ws-1", "ws-1", "ws-1", null]);
  }
});

test("every-linear-server-feeds-the-queue: Remove on a Nobody's-on-it row dismisses its raise also when the rows can't be built", async t => {
  const source = await readFile(new URL("../index.server.ts", import.meta.url), "utf8"), at = source.indexOf("its Remove takes the queue's raise and every Compass ask on it.");
  assert.match(source.slice(at, source.indexOf("dismissRaise(issue", at)), /nobodyOnIt\(\)\.catch\(\(\) => undefined\)/);
  // Without the rows, the asks of the organization the item names go, and another one's stay.
  const { compass, removed } = await compassOn(t, [ask("n-a", "acme-a"), ask("n-b", "acme-b")]);
  assert.equal(await compass.removeIssue("acme-b/ENG-42", false, undefined), 1);
  assert.deepEqual(await removed(), ["n-b"]);
});

// A tracker's own address, in each form an issue's link has there.
const at = (host: string, form: string, key = "ENG-42") => `https://${host}/${form}/${key}`;
const FORMS = ["acme/issue", "acme/issues", "team/acme/issue", "browse"];

test("every-linear-server-feeds-the-queue: an issue's link is read one way: its organization, its key, and where it is in a text", () => {
  for (const form of FORMS) {
    const url = at("tracker.example", form), org = issueOrg(url);
    for (const more of ["", "/", "/a-title", "?x=1", "#comment-1"]) assert.deepEqual(issueLink(url + more), { org, key: "ENG-42" }, url + more);
    assert.equal(issueOrg(queueWords.issueUrlIn(`See (${url}/a-title), or ${at("other.example", form, "ENG-421")}.`, "eng-42", new Set([org!]))), org, url);
  }
  assert.deepEqual(["https://linear.app/acme/issue/ENG-42", "HTTPS://Linear.app/Acme/ISSUE/eng-42/x"].map(issueLink), [{ org: "acme", key: "ENG-42" }, { org: "acme", key: "ENG-42" }]);
  assert.deepEqual(["https://github.com/example/app/issues/42", "https://tracker.example/acme/wiki/ENG-42", "https://tracker.example/acme/issue/new", "ENG-42", null].map(issueLink), [null, null, null, null, null]);
});

test("every-linear-server-feeds-the-queue: an ask that links a tracker's issue is about that one: why, its place and Remove", async t => {
  for (const form of FORMS) {
    const [a, b] = [at("tracker.example", form), at("other.example", form)];
    const on = (id: string, url: string): CompassNote => ({ ...ask(id, null), link: url });
    const { compass, removed } = await compassOn(t, [on("n-a", a), on("n-b", b), ask("n-linear", "acme")], undefined, [issueOrg(a)!, issueOrg(b)!]);
    const why = async (issue: string) => (await compass.why({ issue })).notes.map(n => (n as { id: string }).id);
    assert.deepEqual([await why(a), await why(`${b}/a-title#c1`), await why(link("acme"))], [["n-a"], ["n-b"], ["n-linear"]], form);
    assert.equal((await compass.why({ issue: a })).needsYou.suggested, true);
    const rows = nobodyNeeds([], await compass.suggestions());
    assert.equal(rows.length, 3, "three issues, three rows");
    assert.equal(await compass.removeIssue(rows.find(r => r.url === b)!.ref!, false, rows), 1);
    assert.deepEqual(await removed(), ["n-b"]);
    const placed = placeNote(on("n-a", a), { workspaces: [], glossary: [], orgs: new Set([issueOrg(a)]), issueWorkspace: (_: string, url: string | null) => issueOrg(url) === issueOrg(a) ? "ws-a" : null } as never);
    assert.equal(placed.workspace, "ws-a");
  }
});

test("every-linear-server-feeds-the-queue: a tracker's issue starts from its link as that issue, listed in the queue or not, however the link is written", async t => {
  const servers: Record<string, Server> = { "tracker-a": { issues: [{ key: "ENG-42", org: "acme" }] } };
  const host = proxy(servers), listed = host.run;
  host.run = async (c, args) => (await listed(c, args)).replaceAll("linear.app", "tracker.example");
  const { queue, linear } = await setup(t, host);
  const dispatch = dispatchOn({ linear: { list: (o: object) => linear.list(o), search: (q: string) => linear.search(q), get: async (key: string, url?: string | null) => linear.get(key, url ? await queue.serverOf(key, url) : null), reads: async (key: string, url: string) => !!await queue.serverOf(key, url) } });
  const url = "https://tracker.example/acme/issue/ENG-42/some-title";
  const kinds = async () => {
    for (const text of [url, "https://tracker.example/acme/issue/ENG-42", `${url}/`, `${url}#comment-1`, `${url}.`]) {
      const s = await dispatch.readSource(text);
      assert.deepEqual([s.kind, s.key, s.team, s.title, s.read], ["linear", "ENG-42", "ENG", "acme ENG-42", true], text);
      assert.deepEqual(dispatchWords.linkRef(s), { ref: s.url, key: "ENG-42" }, "its workspace holds that issue, not a web page");
      assert.equal((await dispatch.readSource(dispatchWords.againSource(s))).kind, "linear", "and Try again starts the same");
    }
  };
  await kinds(); // No sweep yet.
  servers["tracker-a"]!.issues.push({ key: "ENG-7", org: "acme" }); await queue.sweep("morning"); servers["tracker-a"]!.issues.push({ key: "ENG-8", org: "acme" });
  await kinds();
  assert.equal((await dispatch.readSource("https://tracker.example/acme/issue/ENG-8")).title, "acme ENG-8", "one the sweep didn't list");
  for (const page of ["https://tracker.example/acme/wiki/ENG-42", "https://jira.example/browse/ENG-42"]) assert.deepEqual([(await dispatch.readSource(page)).kind, (await dispatch.readSource(page)).key], ["link", page], "a page, or a tracker no server here reads, stays a link");
});

/** Two servers with an ENG-42 each, one of them a tracker on its own address, and the workspaces that link them. */
async function twoTrackers(t: TestContext, order: string[]) {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-42", org: "acme" }] }, "tracker-b": { issues: [{ key: "ENG-42", org: "acme" }] } };
  const host = proxy(servers, order), run = host.run;
  host.run = async (c, args) => { const out = await run(c, args); return args.some(a => a.startsWith("--tool-name=tracker-b")) ? out.replaceAll("linear.app", "tracker.example") : out; };
  const { queue, linear } = await setup(t, host), store = testStore(LinkedStore, await tempDir(t, "linear-sources-started-"));
  await store.mutate(f => { setTeams(f, ["ENG"], TUE); });
  const byLink = { serverOf: (key: string, url: string) => queue.serverOf(key, url), get: (key: string, server: string | null) => linear.get(key, server) };
  const linked = new LinkedService({ store, now: () => TUE, sources: { teams: async () => ["ENG"], reads: async (key, url) => !!await queue.serverOf(key, url),
    issue: async (key, url) => { const i = await linear.get(key, url ? await queue.serverOf(key, url) : null); return i && { title: i.title, state: i.state, url: i.url }; } } });
  const taken = async () => { const file = await store.read(), ids = Object.keys(file.workspaces); return issueWorkspaces({ workspaces: ids.map(id => ({ id, title: id, archived: false, prs: [] })), links: ids.map(id => [id, file.workspaces[id]!.items.map(i => ({ key: i.key, url: i.byLink ? i.url : null }))] as const) }); };
  const dispatch = dispatchOn({ taken, existing: async (s: dispatchWords.DispatchSource) => sourceHolder(s, await taken()), linear: { list: (o: object) => linear.list(o), search: (q: string) => linear.search(q), get: async (key: string, url?: string | null) => linear.get(key, url ? await byLink.serverOf(key, url) : null), reads: async (key: string, url: string) => !!await byLink.serverOf(key, url) } });
  // What the worker's `afterCreate` links.
  const start = async (id: string, source: dispatchWords.DispatchSource) => { const { ref, key } = dispatchWords.linkRef(source); return linked.link(id, ref!, { origin: "manual", by: "developer", title: source.title, key }); };
  return { host, servers, store, linked, dispatch, taken, start, items: async (id: string) => (await store.read()).workspaces[id]?.items.map(i => [i.kind, i.key, i.url]) ?? [] };
}
const HERE = "https://linear.app/acme/issue/ENG-42/some-title", THERE = "https://tracker.example/acme/issue/ENG-42/some-title";

test("every-linear-server-feeds-the-queue: a workspace started from a tracker's issue holds that issue, whichever server is first", async t => {
  for (const order of [["linear-a", "tracker-b"], ["tracker-b", "linear-a"]]) {
    const w = await twoTrackers(t, order), source = await w.dispatch.readSource(`${THERE}#c1`);
    assert.equal(source.kind, "linear");
    assert.equal((await w.start("ws-b", source)).ok, true);
    assert.deepEqual(await w.items("ws-b"), [["linear", "ENG-42", THERE]], order[0]);
    const has = async (url: string | null) => sourceHolder({ kind: "linear", key: "ENG-42", url }, await w.taken())?.workspaceId ?? null;
    assert.deepEqual([await has(THERE), await has("https://tracker.example/acme/issue/ENG-42"), await has(link("acme"))], ["ws-b", "ws-b", null], "found by its link; the other organization's is free");
    // Try again sends the record's own link. Beside other issues it is words that end with that link (a start from words links nothing): only the link in them is read here.
    const record = { source: { kind: "linear" as const, key: source.key, title: source.title, url: source.url } };
    for (const also of [undefined, ["ENG-43"]]) {
      const typed = retryOf({ ...record, also } as never).split(/[\s,]+/).at(-1)!, again = await w.dispatch.readSource(typed);
      assert.deepEqual([again.kind, again.key, again.url], ["linear", "ENG-42", source.url], typed);
      assert.equal(sourceHolder(again, await w.taken())?.workspaceId, "ws-b");
    }
    // Its server down when the workspace is made: it waits with its link, and is that issue once it answers.
    w.servers["tracker-b"]!.fail = true;
    const late = await w.start("ws-late", source);
    assert.ok(late.ok && late.pending);
    w.servers["tracker-b"]!.fail = false; await w.linked.drain();
    assert.deepEqual(await w.items("ws-late"), [["linear", "ENG-42", THERE]]);
    // Remove and Undo take the row's own.
    const view = (await w.linked.view("ws-b", { spec: null, artifacts: [] } as never)).items[0]!;
    assert.equal((await w.linked.unlink("ws-b", itemRef(view), "developer", null)).removed?.url, THERE);
    assert.equal(await w.linked.undo("ws-b", itemRef(view)), true);
    assert.deepEqual(await w.items("ws-b"), [["linear", "ENG-42", THERE]]);
  }
});

test("every-linear-server-feeds-the-queue: a tracker's link given to Add, link_item or unlink_item is the issue that is linked here by it", async t => {
  const other = "https://other.example/acme/issue/ENG-42", bare = "https://tracker.example/acme/issue/ENG-42";
  for (const order of [["linear-a", "tracker-b"], ["tracker-b", "linear-a"]]) {
    const w = await twoTrackers(t, order), issues = async () => (await w.items("ws-b")).map(([kind, key]) => [kind, key]);
    await w.start("ws-b", await w.dispatch.readSource(THERE));
    for (const [origin, by] of [["registered", "agent-1"], ["manual", "developer"]] as const) for (const url of [THERE, bare, `${bare}/`, `${THERE}#c1`]) {
      const r = await w.linked.link("ws-b", url, { origin, by });
      assert.ok(r.ok && !r.pending && !r.created, `${order[0]} ${url}`);
      assert.deepEqual(await issues(), [["linear", "ENG-42"]]);
      assert.equal(pasteToAdd(url, (await w.linked.view("ws-b", { spec: null, artifacts: [] } as never)).items), null, "it is in the list");
    }
    // The row's link removes it, keeps an agent's from coming back as a page, and Undo brings it back.
    assert.equal((await w.linked.unlink("ws-b", bare, "agent-1", null)).removed?.key, "ENG-42");
    assert.equal((await w.linked.link("ws-b", THERE, { origin: "registered", by: "agent-1" })).ok, false);
    assert.deepEqual(await issues(), []);
    assert.equal(await w.linked.undo("ws-b", THERE), true);
    assert.deepEqual(await issues(), [["linear", "ENG-42"]]);
    // One found by its key, so only Linear's answer has the link: removed, the link still names it.
    await w.store.mutate(f => { upsertItem(f.workspaces["ws-found"] = { items: [], excluded: [], candidates: [] }, { key: "ENG-42", kind: "linear", url: THERE, title: "Found", origin: "extracted" }, TUE); });
    assert.equal((await w.linked.unlink("ws-found", "ENG-42", "developer", null)).removed?.url, THERE);
    assert.equal((await w.linked.link("ws-found", bare, { origin: "registered", by: "agent-1" })).ok, false);
    assert.deepEqual(await w.items("ws-found"), []);
    assert.equal(await w.linked.undo("ws-found", bare), true);
    assert.deepEqual(await w.items("ws-found"), [["linear", "ENG-42", THERE]]);
    // Another address's page with the key is a page, and its removal leaves the issue.
    assert.equal((await w.linked.link("ws-b", other, { origin: "registered", by: "agent-1" })).ok, true);
    assert.deepEqual(await issues(), [["linear", "ENG-42"], ["link", other]]);
    assert.equal((await w.linked.unlink("ws-b", other, "agent-1", null)).removed?.kind, "link");
    assert.deepEqual(await issues(), [["linear", "ENG-42"]]);
    // A page linked before stays a page: its link is its own.
    await w.linked.link("ws-page", THERE, { origin: "registered", by: "agent-1" });
    assert.deepEqual((await w.items("ws-page")).map(i => i[0]), ["link"]);
    assert.equal((await w.linked.unlink("ws-page", THERE, "agent-1", null)).removed?.kind, "link");
    // One that waits for its server is that issue too.
    w.servers["tracker-b"]!.fail = true;
    await w.start("ws-late", { ...await w.dispatch.readSource(bare), kind: "linear", key: "ENG-42", url: THERE });
    assert.ok((await w.linked.link("ws-late", bare, { origin: "manual", by: "developer" }) as { pending?: boolean }).pending);
    w.servers["tracker-b"]!.fail = false; await w.linked.drain();
    assert.deepEqual((await w.items("ws-late")).map(i => i[0]), ["linear"]);
  }
});

test("every-linear-server-feeds-the-queue: New's routes are one server's issues, so each key's route is the listed issue's own", async t => {
  for (const order of [["linear-a", "tracker-b"], ["tracker-b", "linear-a"]]) for (const holds of ["listed", "other", "both"]) {
    const w = await twoTrackers(t, order), urls = order[0] === "linear-a" ? [HERE, THERE] : [THERE, HERE];
    for (const [i, id] of ["listed", "other"].entries()) if (holds === id || holds === "both") await w.linked.link(`ws-${id}`, urls[i]!, { origin: "manual", by: "developer", key: "ENG-42" });
    const pick = { note: "n", key: "ENG-42", title: "Asked", url: urls[1]!, reason: "Dana asked", source: "Dana", urgent: false };
    const dispatch = Object.assign(w.dispatch, { d: { ...(w.dispatch as never as { d: object }).d, compass: async () => holds === "listed" ? [pick] : [] } }) as DispatchService;
    w.host.calls.length = 0;
    for (const query of [undefined, "Fix"]) {
      const s = await dispatch.sources({ query, fresh: true });
      assert.deepEqual(s.linear.issues.map(i => i.url), [urls[0]], "one server's list, never two put together");
      assert.deepEqual(Object.keys(s.routes), ["ENG-42"]);
      const mine = holds === "other" ? null : "ws-listed";
      assert.deepEqual([s.routes["ENG-42"]!.existing?.workspaceId ?? null, s.taken], [mine, mine ? ["ENG-42"] : []], `${order[0]} ${holds} ${query}`);
      const rows = newRows(s as never, "", TUE, true).rows.flatMap(r => r.kind === "issue" ? [[rowSource(r), r.taken, r.route.text]] : []);
      const own = [urls[0], !!mine, mine ? "ws-listed · open" : "→ which project?"];
      assert.deepEqual(rows, s.compass!.length ? [[urls[1], false, "→ which project?"], own] : [own], "the other organization's is a row of its own, with no route of this one's");
    }
    assert.deepEqual([...new Set(w.host.calls.filter(c => c.tool === "list_issues").map(c => c.server))], [order[0]]);
  }
});

test("every-linear-server-feeds-the-queue: a workspace that holds a tracker's issue as a web link has that issue, however the link is written", () => {
  for (const form of FORMS) {
    const url = at("tracker.example", form), item = classifyLink(`${url}/a-title`, true)!;
    assert.equal(item.kind, "link");
    const map = (more: [string, { key: string; url: string | null }[]][] = [], prs: { snapshot: { title: string } }[] = []) => issueWorkspaces({ links: [["ws-page", [item]], ...more], workspaces: ["ws-page", "ws-key"].map(id => ({ id, title: id, archived: false, prs: id === "ws-key" ? prs : [] })) });
    for (const said of [url, `${url}/`, `${url}/a-title`, `${url}#comment-1`]) assert.equal(sourceHolder({ kind: "linear", key: "ENG-42", url: said }, map())?.workspaceId, "ws-page", said);
    for (const other of [null, link("acme"), at("other.example", form)]) assert.equal(held(map(), other), null, `${form}: ${other} is another issue`);
    assert.equal(held(map([["ws-key", [{ key: "ENG-42", url: null }]]]), link("acme")), "ws-key");
    assert.equal(held(map([], [{ snapshot: { title: "ENG-42: Retry" } }]), url), "ws-key", "where the work is, over one that only links it");
  }
});

test("every-linear-server-feeds-the-queue: only a link that can be a Linear issue here says whose issue a note is about", async t => {
  const map = issueWorkspaces({ links: [["ws-1", [{ key: "ENG-42", url: link("acme") }]]], workspaces: [{ id: "ws-1", title: "Billing", archived: false, prs: [] }] });
  const servers: Record<string, Server> = { "tracker-a": { issues: [{ key: "ENG-7", org: "acme" }] } };
  const host = proxy(servers), listed = host.run;
  host.run = async (c, args) => (await listed(c, args)).replaceAll("linear.app", "tracker.example");
  const { queue } = await setup(t, host), tracker = "https://tracker.example/acme/issue/ENG-42";
  const placed = async (quote: string) => placeNote({ ...ask("n", null), quote, match: { score: 0, how: "none" } }, { workspaces: [], glossary: [], orgs: await queue.knownOrgs(), issueWorkspace: (key, url) => held(map, url ?? null) }).workspace ?? null;
  const pages = ["https://acme.atlassian.net/browse/ENG-42", "https://github.com/example/app/blob/main/issues/ENG-42.md"];
  for (const page of pages) assert.equal(await placed(`ENG-42 blocks us, see ${page}`), "ws-1", page);
  assert.equal(await placed(`${pages[0]} is ${link("acme-b")}`), null, "the issue's own link beside it still says");
  assert.equal(await placed(tracker), "ws-1", "nothing here has met that tracker yet: the key decides");
  await queue.sweep("morning");
  assert.equal(await placed(tracker), null, "the queue lists its issues: another organization's");
  assert.equal(await placed(pages[0]!), "ws-1");
  // The same ask, said again with a page of no Linear server, takes the earlier one's place.
  const said = (id: string, url: string | null): CompassNote => ({ ...ask(id, null), link: url, what: "Ship the export" });
  const settled = settleNotes([said("n-1", link("acme"))], { now: TUE, expiry: compassSettingsSchema.parse({}).expiry, fresh: [said("n-2", pages[0]!)], orgs: await queue.knownOrgs() });
  assert.deepEqual(settled.filter(n => n.state === "live").map(n => n.id), ["n-2"]);
  const { compass } = await compassOn(t, [said("n-1", pages[0]!)]);
  assert.deepEqual((await compass.why({ issue: link("acme") })).notes.length, 1);
});

test("every-linear-server-feeds-the-queue: an organization a server said it is signed in to is known without an issue of it", async t => {
  const { queue, store } = await setup(t, proxy({ "linear-a": { issues: [] } }));
  await store.mutate(f => { f.orgs = { "tracker-a": { org: "tracker.example:acme", at: new Date(TUE).toISOString() }, "linear-a": { org: null, at: new Date(TUE).toISOString() } }; });
  assert.deepEqual([...await queue.knownOrgs()], ["tracker.example:acme"]);
});

test("every-linear-server-feeds-the-queue: opening the brief goes by the servers that are on: one that is off never makes it old", async t => {
  const servers: Record<string, Server> = { "linear-a": { issues: [{ key: "ENG-1", org: "acme-a" }] }, "linear-b": { issues: [{ key: "OPS-1", org: "acme-b" }] } };
  const { store, time, linear } = await setup(t, proxy(servers)), off = new Set<string>();
  const queue = new LinearQueue({ store, linear, clock, now: () => time.now, allowed: async () => s => !off.has(s) });
  const opens = async () => { await queue.open(); const ran = queue.isRunning(); if (ran) await queue.sweep("open"); return ran; };
  await queue.sweep("morning");
  off.add("linear-b"); time.now += 7 * H;
  assert.equal(await opens(), true, "linear-a is old");
  time.now += H; assert.equal(await opens(), false, "read an hour ago, whatever linear-b's age");
  time.now += 6 * H; assert.equal(await opens(), true);
  // Every one off: the first sweep empties the queue, then there is nothing to read.
  off.add("linear-a"); time.now += H; await queue.sweep("manual");
  for (let i = 0; i < 3; i++) { time.now += 7 * H; assert.equal(await opens(), false); }
  // Turned on again: read at the next open.
  off.delete("linear-b"); assert.equal(await opens(), true);
  assert.deepEqual(urls(await queue.snapshotIssues()), ["acme-b/OPS-1"]);
});

test("every-linear-server-feeds-the-queue: an agent's link nobody can check leaves what the developer linked by its key as it is", async t => {
  for (const waited of [false, true]) {
    const store = testStore(LinkedStore, await tempDir(t, "linear-sources-trust-")); let down = false, now = TUE;
    // The first server answers with no link of its own.
    const s = new LinkedService({ store, now: () => now, sources: { teams: async () => ["ENG"], reads: async () => false, issue: async () => { if (down) throw new Error("down"); return { title: "Billing retries", state: "Todo", url: null }; } } });
    await store.mutate(f => { setTeams(f, ["ENG"], TUE); });
    assert.equal((await s.link("ws-1", "ENG-42", { origin: "manual", by: "developer" })).ok, true);
    const items = async () => (await store.read()).workspaces["ws-1"]!.items, before = await items();
    const add = (origin: "manual" | "registered", title: string) => s.link("ws-1", link("acme-z"), { origin, by: origin === "manual" ? "developer" : "agent", title });
    down = waited; const r = await add("registered", "Another one");
    if (waited) { down = false; now += 2 * H; await s.drain(); } else assert.ok(!r.ok && /ENG-42 is already linked here by its key, so that one stays/.test(r.reason));
    assert.deepEqual([await items(), (await store.read()).workspaces["ws-1"]!.asked], [before, undefined]);
    assert.equal((await add("manual", "Mine")).ok, true, "the developer's own link stands");
    assert.deepEqual((await items()).map(i => [i.title, i.url]), [["Mine", link("acme-z")]]);
  }
});

test("every-linear-server-feeds-the-queue: a repository's numbered issue names no organization, so its link and its key are one issue", () => {
  assert.deepEqual(["https://github.com/example/app/issues/42", "https://gitlab.acme.dev/platform/app/-/issues/7?x=1", "https://tracker.example/acme/issue/42-ENG"].map(issueOrg), [null, null, "tracker.example:acme"]);
});

test("every-linear-server-feeds-the-queue: a PR's issue is the organization's that Linear's own comment links", () => {
  const f = emptyLinkedFile();
  upsertItem(f.workspaces["ws-2"] = { items: [], excluded: [], candidates: [] }, { key: "ENG-42", kind: "linear", url: link("acme-a"), title: "Theirs", origin: "manual", byLink: true }, TUE);
  const closing = [{ kind: "linear" as const, key: "ENG-42", title: "Ours", url: link("acme-b"), status: null, tone: null }];
  assert.deepEqual(prIssueLinks({ file: f, workspace: null, branch: "eng-42-x", closing }).map(i => [i.title, i.url]), [["Ours", link("acme-b")]]);
});

test("every-linear-server-feeds-the-queue: a server read through MCP Proxy keeps its issues until the link is taken out", async () => {
  const d = new SourceDirectory(async (_c, args) => { assert.equal(args[0], "upstream"); return JSON.stringify([{ name: "linear-a", enabled: true, connected: true }]); });
  let endpoint: object | null = { url: "http://127.0.0.1:1/mcp" };
  d.useLinked({ endpoint: async () => endpoint } as never);
  const names = ["linear-a", "MCP Proxy linear"], kept = () => d.configured(names, () => "mcpproxy");
  assert.deepEqual(await kept(), names, "mcpproxy's own list says nothing about it");
  endpoint = null;
  assert.deepEqual(await kept(), ["linear-a"]);
});

test("every-linear-server-feeds-the-queue: Try again on a start of several issues keeps the first one's organization", () => {
  const record = { source: { kind: "linear" as const, key: "ENG-42", title: "Fix it", url: link("acme-b") }, also: ["ENG-43"] };
  const again = retryOf(record), source = dispatchWords.parseSource(again);
  assert.ok(again.includes(link("acme-b")));
  assert.deepEqual([source.kind, source.title, source.body], ["text", "ENG-42, ENG-43", again], "its name comes from the keys, and the agent gets the link");
  assert.equal(retryOf({ ...record, source: { ...record.source, url: null } }), "ENG-42, ENG-43");
});

test("every-linear-server-feeds-the-queue: a workspace's PRs are its tracker page's organization's, when that organization is known here", () => {
  const page = "https://tracker.example/acme/issue/ENG-42", org = issueOrg(page)!, there = link("globex");
  const map = (orgs?: ReadonlySet<string>, own: { key: string; url: string | null }[] = [{ key: page, url: null }]) => issueWorkspaces({ workspaces: [live("ws-page", "eng-42-retry"), live("ws-b")], links: [["ws-page", own], ["ws-b", [{ key: "ENG-42", url: there }]]], ...(orgs ? { orgs } : {}) });
  assert.deepEqual([held(map(new Set([org])), there), held(map(new Set([org])), page)], ["ws-b", "ws-page"]);
  // A page with an issue's form that no server here has says nothing about the PR.
  assert.deepEqual([held(map(), there), held(map(new Set(["globex"])), there)], ["ws-page", "ws-page"]);
  // Linked as an issue too: that says whose it is.
  assert.equal(held(map(new Set([org]), [{ key: page, url: null }, { key: "ENG-42", url: link("acme-c") }]), link("acme-c")), "ws-page");
});

test("every-linear-server-feeds-the-queue: a tracker's row is removed by its link, so the other organization's waiting one stays", () => {
  const url = "https://tracker.example/acme/issue/ENG-42";
  assert.equal(itemRef({ key: "ENG-42", url, byLink: true }), url);
  assert.equal(itemRef({ key: "ENG-42", url: "https://tracker.example/acme/issue/OPS-7", byLink: true }), "ENG-42", "moved to another team");
});

test("every-linear-server-feeds-the-queue: a key-only ask joins the ask that links its issue, whichever organization's the queue lists", async t => {
  const chat = { ...ask("n-chat", null), until: "2026-11-10" }, issues = new Map([["ENG-42", { title: "Listed", url: link("acme-a") }]]);
  const list = async (notes: CompassNote[], taken = (_: string, _u: string | null) => false) => suggestions(notes, compassSettingsSchema.parse({ sources: [DANA] }), { now: TUE, clock: await clock(), taken, removed: new Set(), issue: k => issues.get(k) ?? null });
  assert.deepEqual((await list([ask("n-b", "acme-b"), chat])).map(s => [s.note, issueOrg(s.url)]), [["n-chat", "acme-b"]], "one entry, on the linked issue");
  assert.deepEqual((await list([chat])).map(s => [s.note, issueOrg(s.url), s.title]), [["n-chat", "acme-a", "Listed"]], "alone: the listed one");
  assert.deepEqual(await list([chat], (_, u) => issueOrg(u) === "acme-a"), [], "which a workspace has");
  // Remove on that row takes both, and Undo brings both back.
  const { compass, removed } = await compassOn(t, [ask("n-b", "acme-b"), chat], () => issues), rows = nobodyNeeds([], await compass.suggestions());
  assert.deepEqual(rows.map(r => r.ref), ["acme-b/ENG-42"]);
  await compass.removeIssue("acme-b/ENG-42", false, rows);
  assert.deepEqual([await removed(), await compass.suggestions()], [["n-b", "n-chat"], []]);
  await compass.removeIssue("acme-b/ENG-42", true);
  assert.deepEqual(await removed(), []);
  // A linked ask nobody is shown (its source is off) changes nothing: Remove takes what its row shows.
  const off = await compassOn(t, [{ ...ask("n-b", "acme-b"), source: "s-off" }, chat], () => issues), both = nobodyNeeds([raise("acme-b")], await off.compass.suggestions());
  assert.deepEqual(both.map(r => r.ref).sort(), ["acme-a/ENG-42", "acme-b/ENG-42"]);
  assert.equal(await off.compass.removeIssue("acme-a/ENG-42", false, both), 1);
  assert.deepEqual([await off.removed(), await off.compass.suggestions()], [["n-chat"], []]);
});

test("every-linear-server-feeds-the-queue: beside a raise with no link, two organizations' asks are a row each", async t => {
  const bare = { ...raise("acme-c"), url: null, source: "linear-c" };
  const { compass, removed } = await compassOn(t, [ask("n-a", "acme-a"), ask("n-b", "acme-b")]);
  const rows = nobodyNeeds([bare], await compass.suggestions());
  assert.deepEqual(rows.map(r => [r.ref, r.reasons.flatMap(x => x.note ?? [])]).sort(), [["acme-a/ENG-42", ["n-a"]], ["acme-b/ENG-42", ["n-b"]], ["linear-c/ENG-42", []]]);
  await compass.removeIssue("linear-c/ENG-42", false, rows); assert.deepEqual(await removed(), []);
  await compass.removeIssue("acme-a/ENG-42", false, rows); assert.deepEqual(await removed(), ["n-a"]);
});

test("every-linear-server-feeds-the-queue: an issue replaced by the other organization's alike one ranks again", () => {
  const inputs = (org: string): RankInputs => ({ workstreams: [], linear: [{ key: "ENG-42", title: "x", priority: "Urgent", status: "Todo", due: null, project: null, milestone: null, url: link(org) }], slack: [], github: [], planning: null });
  assert.notEqual(stableInputs(inputs("acme-a")), stableInputs(inputs("acme-b")));
});

test("every-linear-server-feeds-the-queue: a link whose server went off between the look and the read is tried again, never read by its key", async () => {
  let keys = 0;
  const live = liveLinkedSources({ call: async () => { keys++; return JSON.stringify({ title: "Another organization's", status: "Todo" }); } } as never, { serverOf: async () => null, get: async () => null });
  await assert.rejects(live.issue("ENG-42", link("acme-b")), /No Linear server here/);
  assert.equal(keys, 0);
});

test("every-linear-server-feeds-the-queue: rows from another host bring the links that say whose their issues are", async () => {
  const server = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.match(server, /handle\(rpc\.fleetRowsOutRpc,[^\n]*withLinks\(/, "the owning host adds them");
  assert.match(server, /workstreams: async \(\) => withLinks\(await overseer!\.workstreams\(\)\)/);
  assert.match(server, /links: w\.links \?\? links\.get\(w\.workspaceId\)/, "and the Assistant's host keeps them");
  const out = fleetRowsOutRpc.output.parse({ rows: [{ workspaceId: "w1", links: [{ key: "ENG-42", url: link("acme-a") }] }] });
  assert.deepEqual(out.rows[0]!.links, [{ key: "ENG-42", url: link("acme-a") }]);
});
