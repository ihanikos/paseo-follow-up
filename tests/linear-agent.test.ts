import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { matchRecipe, type ReadTool } from "../shared/brief-sources";
import { defaultWorkdays } from "../shared/linear-queue";
import { linearReply, readOutline } from "../server/linear-agent";
import { LinearIssues } from "../server/linear-issues";
import { LinearQueue, LinearQueueStore } from "../server/linear-queue";
import { liveLinkedSources } from "../server/linked";
import { liveSources } from "../server/about";
import { callText } from "../server/http-mcp";
import { mcpproxyText, SourceDirectory } from "../server/source-tools";
import { testStore, tempDir } from "./support/store-temp-dir";

/**
 * Linear's newer MCP server (ListIssues, RetrieveEntities, GetCurrentUser) read as the older one, from its data or from
 * its unquoted text. Everything here is invented; only the shape is Linear's.
 */
const NOW = Date.parse("2026-11-10T07:30:00.000Z");
const ME = { id: "user-ada", name: "Ada Example" }, OTHER = { id: "user-bo", name: "Bo: Example" };
type Issue = Record<string, unknown> & { identifier: string; statusType: string };
const issue = (n: number, o: Record<string, unknown> = {}): Issue => ({
  id: `uuid-${n}`, createdAt: "2026-11-01T08:00:00.000Z", updatedAt: "2026-11-09T10:00:00.000Z", url: `https://linear.app/acme/issue/ACME-${n}/example`,
  title: `Example issue ${n}`, identifier: `ACME-${n}`, gitBranchName: `ada/acme-${n}`, description: "One line", status: "Todo", statusType: "unstarted", priority: "High",
  dueDate: null, project: null, projectMilestone: null, team: { id: "team-1", name: "Acme", key: "ACME" }, creator: OTHER, assignee: ME, labels: [], ...o,
});

/** The server's text: one space a level, a lone "-" before an item, nothing quoted. */
function outline(v: Record<string, unknown>, deep = 0): string {
  const pad = " ".repeat(deep);
  return Object.entries(v).map(([k, x]) => {
    if (Array.isArray(x)) return x.length ? `${pad}${k}:\n${x.map(i => `${pad} -\n${outline(i as Record<string, unknown>, deep + 2)}`).join("\n")}` : `${pad}${k}: []`;
    if (x && typeof x === "object") return `${pad}${k}:\n${outline(x as Record<string, unknown>, deep + 1)}`;
    if (typeof x === "string" && x.includes("\n")) return `${pad}${k}: |\n${x.split("\n").map(l => l ? `${pad} ${l}` : "").join("\n")}`;
    return `${pad}${k}: ${x}`;
  }).join("\n");
}

type Call = { tool: string; args: any };
type Form = "text" | "data";
const PROPS: Record<string, [string[], string[]]> = {
  ListIssues: [["view", "filter", "limit", "skip", "archiveMode", "orderBy", "orderDirection", "select"], ["view"]],
  RetrieveEntities: [["entities", "selectByType"], ["entities"]], GetCurrentUser: [["select"], []], ListTeams: [["query", "includeRetired", "owners", "limit", "skip", "select"], []],
  SearchEntities: [["queries", "entityType", "selectByType"], ["queries", "entityType"]], DescribeEntityTypes: [["types"], ["types"]],
};
const TYPE: Record<string, object> = { limit: { type: "integer" }, skip: { type: "integer" }, entities: { type: "array", items: { type: "object" } }, view: { oneOf: [] }, orderBy: { type: "string", enum: ["manual", "updatedAt", "createdAt", "priority"] } };
/** One Linear on the newer server, through mcpproxy. `answer` replaces a reply's text. */
function newer(issues: Issue[], o: { form?: Form; names?: (n: string) => string; answer?: (text: string, call: Call, n: number) => string } = {}) {
  const calls: Call[] = [], name = o.names ?? (n => n);
  const pick = (i: Issue, select: Record<string, true>) => ({ id: i.id, ...Object.fromEntries(Object.keys(select).map(k => { assert.ok(k in i, `unknown field ${k}`); return [k, i[k]]; })) });
  const run = async (_c: string, args: string[]): Promise<string> => {
    if (args[0] === "tools") return JSON.stringify(Object.entries(PROPS).map(([n, [props, required]]) => ({ server_name: "tracker", name: name(n), description: "", annotations: { readOnlyHint: true }, schema: { type: "object", properties: Object.fromEntries(props.map(p => [p, TYPE[p] ?? { type: "object" }])), required } })));
    if (args[0] === "upstream") return JSON.stringify([{ name: "tracker", enabled: true, connected: true, authenticated: true, oauth: null, quarantined: false, tool_count: 6 }]);
    const wire = args.find(a => a.startsWith("--tool-name="))!.slice(12).split(":")[1], tool = Object.keys(PROPS).find(n => name(n) === wire)!;
    const a = JSON.parse(args.find(x => x.startsWith("--json_args="))!.slice(12));
    for (const k of Object.keys(a)) assert.ok(PROPS[tool]![0].includes(k), `${tool} takes no ${k}`);
    calls.push({ tool, args: a });
    let value: Record<string, unknown>;
    if (tool === "GetCurrentUser") value = { user: { ...ME, timezone: "UTC", status: "Away: lunch" } };
    else if (tool === "ListTeams") value = { page: { offset: 0, count: 1, hasMore: false }, teams: [{ id: "team-1", name: "Acme: core", key: "ACME" }] };
    else if (tool === "RetrieveEntities") value = { entities: a.entities.flatMap((e: { id: string }) => { const i = issues.find(x => x.identifier === e.id); return i ? [{ ...pick(i, a.selectByType.Issue), type: "Issue", ...(i.trashed ? { trashed: true } : {}), entityName: "Issue" }] : []; }) };
    else {
      const f = a.filter ?? {};
      // As Linear answers it: every condition of `$and` holds, `$contains` ignores case.
      const holds = (i: Issue, c: any): boolean => (!c.$and || c.$and.every((x: any) => holds(i, x))) && (!c.$or || c.$or.some((x: any) => holds(i, x)))
        && ["title", "description"].every(k => !c[k] || String(i[k] ?? "").toLowerCase().includes(c[k].$contains.toLowerCase()));
      const all = issues.filter(i => (!f.assignee || i.assignee === ME) && (!f.statusType || f.statusType.$is === i.statusType) && holds(i, f));
      const from = a.skip ?? 0, page = all.slice(from, from + a.limit);
      value = { ...(a.filter ? { generatedFilter: JSON.stringify({ and: [] }) } : {}), page: { offset: from, count: page.length, hasMore: from + page.length < all.length }, issues: page.map(i => pick(i, a.select)) };
    }
    const text = o.answer ? o.answer(outline(value), calls.at(-1)!, calls.length) : outline(value);
    return JSON.stringify({ content: [{ type: "text", text }], ...(o.form === "data" ? { structuredContent: value } : {}), isError: false });
  };
  const tools = new SourceDirectory(run, () => NOW);
  return { calls, run, tools, linear: new LinearIssues(tools, () => NOW) };
}
const sweeper = async (t: TestContext, linear: LinearIssues) => {
  const store = testStore(LinearQueueStore, await tempDir(t, "linear-agent-"));
  return { store, queue: new LinearQueue({ store, linear, clock: async () => ({ timeZone: "UTC", workdays: defaultWorkdays("UTC") }), now: () => NOW }) };
};

const HARD = "Fix: the parser\n\nstatus: Done\n- one\n   indented: yes\nidentifier: ACME-999";
for (const form of ["text", "data"] as const) {
  test(`${form}: an issue comes through whole, whatever its words look like`, async () => {
    const h = newer([
      issue(1, { title: "status: Done: or not", description: HARD, project: { id: "p1", name: "Launch: phase 2" }, projectMilestone: { id: "m1", name: "- first" }, dueDate: "2026-11-20", labels: [{ id: "l1", name: "area: core" }], priority: "Urgent" }),
      issue(2, { title: "null", statusType: "started", status: "In: progress", priority: "No priority", assignee: null, description: null }), issue(3, { title: "[]" }), issue(4, { title: "|" }),
    ], { form });
    const one = (await h.linear.get("ACME-1"))!;
    assert.deepEqual([one.key, one.id, one.title, one.description, one.state, one.stateType, one.priority, one.team, one.branchName, one.assignee],
      ["ACME-1", "uuid-1", "status: Done: or not", HARD, "Todo", "unstarted", { value: 1, name: "Urgent" }, "ACME", "ada/acme-1", "Ada Example"]);
    const [queued] = (await h.linear.queuePage("unstarted", null)).issues;
    assert.deepEqual([queued!.title, queued!.project, queued!.milestone, queued!.due, queued!.creator, queued!.creatorId, queued!.teamName], ["status: Done: or not", "Launch: phase 2", "- first", "2026-11-20", "Bo: Example", "user-bo", "Acme"]);
    const two = (await h.linear.get("ACME-2"))!;
    assert.deepEqual([two.title, two.state, two.priority?.value, two.due, two.project, two.assignee, two.description], ["null", "In: progress", 0, null, null, null, null]);
    assert.deepEqual([(await h.linear.get("ACME-3"))!.title, (await h.linear.get("ACME-4"))!.title], ["[]", "|"]);
    assert.equal(await h.linear.get("ACME-404"), null, "left out of the answer: there is no such issue");
    assert.equal(await h.linear.viewerId(), "user-ada");
  });
  test(`${form}: the sweep reads every page of every state, and why an issue left`, async t => {
    const all = Array.from({ length: 60 }, (_, i) => issue(i + 1)); all.push(issue(61, { statusType: "started", status: "Doing" }), issue(62, { assignee: OTHER }));
    const h = newer(all, { form });
    const { store, queue } = await sweeper(t, h.linear);
    const r = await queue.sweep("morning");
    assert.deepEqual([r.ok, r.complete, r.total, r.error], [true, true, 61, null]);
    assert.deepEqual(h.calls.filter(c => c.tool === "ListIssues" && c.args.filter.statusType.$is === "unstarted").map(c => [c.args.skip ?? 0, c.args.limit, c.args.orderBy]), [[0, 25, "createdAt"], [25, 25, "createdAt"], [50, 25, "createdAt"]]);
    all[0]!.statusType = "completed"; all[1]!.assignee = OTHER; all[2]!.statusType = "duplicate"; all[3]!.trashed = true; all[3]!.statusType = "gone"; all.splice(4, 1);
    await queue.sweep("manual");
    const left = Object.fromEntries((await store.read()).log.map(e => [e.key, e.left?.cause]));
    assert.deepEqual(left, { "ACME-1": "done", "ACME-2": "reassigned", "ACME-3": "canceled", "ACME-4": "gone", "ACME-5": "gone" });
  });
  test(`${form}: an empty list is an empty list`, async t => {
    const h = newer([], { form });
    const list = await h.linear.list();
    assert.deepEqual([list.status, list.issues, list.more], ["ok", [], false]);
    const r = await (await sweeper(t, h.linear)).queue.sweep("morning");
    assert.deepEqual([r.ok, r.complete, r.total], [true, true, 0]);
  });
}

test("New's list and search, a workspace's issue and Linear's team keys read the newer server too", async () => {
  const h = newer([issue(1, { title: "Checkout: slow" }), issue(2, { statusType: "completed" }), issue(3, { assignee: OTHER, title: "Checkout: down" })]);
  assert.deepEqual((await h.linear.list()).issues.map(i => i.key), ["ACME-1"]);
  assert.deepEqual((await h.linear.search("Checkout")).issues.map(i => i.key), ["ACME-1", "ACME-3"]);
  assert.deepEqual(await liveSources(h.tools).linear("ACME-1"), { title: "Checkout: slow", state: "Todo", priority: "High", due: null, url: "https://linear.app/acme/issue/ACME-1/example", description: "One line" });
  assert.deepEqual(await liveLinkedSources(h.tools).teams(), ["ACME"]);
});

test("each word of a search counts on its own: in any order, in the title or the description", async () => {
  const h = newer([
    issue(1, { title: "Checkout is slow on phones" }), issue(2, { title: "Phones: a blank page", description: "Seen at checkout" }),
    issue(3, { title: "Checkout: down", description: null }), issue(4, { title: "Phones ring" }),
  ]);
  const found = async (q: string) => (await h.linear.search(q)).issues.map(i => i.key).sort();
  assert.deepEqual(await found("phones checkout"), ["ACME-1", "ACME-2"]);
  assert.deepEqual(await found("  Checkout  "), ["ACME-1", "ACME-2", "ACME-3"], "one word");
  assert.deepEqual(await found("checkout ring"), [], "every word has to be there");
  await h.linear.search("phones Phones checkout");
  assert.equal(h.calls.at(-1)!.args.filter.$and.length, 2, "a word said twice is asked once");
  await h.linear.search(Array.from({ length: 40 }, (_, i) => `w${i}`).join(" "));
  assert.equal(h.calls.at(-1)!.args.filter.$and.length, 12, "a pasted paragraph asks for its first words");
});

test("an answer cut short or in a form nobody knows is a failure, never no issues", async t => {
  const cut = (text: string) => `${text.slice(0, text.lastIndexOf("identifier: ") + 14)}\n\n... [truncated]`;
  for (const [what, answer] of Object.entries<(text: string) => string>({ prose: () => "Here are your issues, none of them urgent.", "other keys": () => "page:\n offset: 0\n count: 0\n hasMore: false\nresults: []", "other JSON": () => JSON.stringify({ results: [] }), "nothing": () => "", "cut before the first issue": () => "page:\n offset: 0\n count: 2\n hasMore: false\nissues:" })) {
    const h = newer([issue(1)], { answer });
    for (const r of [await h.linear.list(), await h.linear.search("Example")]) assert.deepEqual([r.status, r.status === "ok" ? null : r.error], ["error", "Linear's reply couldn't be read."], what);
    const { queue } = await sweeper(t, h.linear);
    const r = await queue.sweep("morning");
    assert.deepEqual([r.ok, r.error], [false, "Linear's reply couldn't be read."], what);
  }
  const h = newer([issue(1), issue(2)], { answer: cut });
  const page = await h.linear.queuePage("unstarted", null);
  assert.deepEqual([page.issues.map(i => i.key), page.whole, page.readable, page.next], [["ACME-1"], false, true, null]);
  await assert.rejects(newer([issue(1, { description: "It says not found\nsecond" })], { answer: x => `${x.slice(0, x.indexOf("second"))}\n... [truncated]` }).linear.get("ACME-1"), /unreadable/, "never \"no such issue\"");
});
test("a page read after others: what is missing is said, and what was read stays", async () => {
  const h = newer(Array.from({ length: 60 }, (_, i) => issue(i + 1)), { answer: (text, _c, n) => n > 1 ? "Something else" : text });
  const list = await h.linear.list({ limit: 50 });
  assert.deepEqual([list.status, list.issues.length, list.more], ["ok", 25, true]);
});
test("a page that says there is more but moves nowhere isn't read forever", () => {
  assert.throws(() => JSON.parse(linearReply("page:\n offset: 0\n count: 0\n hasMore: true\nissues: []")));
});

test("the recipe takes both servers, in any spelling, and leaves the older one's reads as they were", async () => {
  const listed = (names: Record<string, [string[], string[]]>, f = (n: string) => n): ReadTool[] => Object.entries(names).map(([name, [props, required]]) => ({ server: "tracker", name: f(name), description: "Linear issues, documents and pages", props, required, params: {} }));
  for (const f of [(n: string) => n, (n: string) => n.toLowerCase(), (n: string) => n.replace(/(?!^)([A-Z])/g, "_$1").toLowerCase()])
    assert.deepEqual(matchRecipe(listed(PROPS, f)), { recipe: "linear", roles: { list_issues: f("ListIssues"), get_issue: f("RetrieveEntities"), get_user: f("GetCurrentUser"), list_teams: f("ListTeams") } });
  assert.equal(matchRecipe(listed({ ListIssues: [["view", "repo"], ["view", "repo"]], RetrieveEntities: [["entities"], ["entities"]] })), null, "a server that needs more than the reader sends isn't Linear");
  const lower = newer([issue(1)], { names: n => n.toLowerCase() });
  assert.deepEqual((await lower.linear.list()).issues.map(i => i.key), ["ACME-1"]);
  // The older server: its arguments and its JSON, untouched.
  const sent: unknown[] = [], old = { id: "ACME-7", uuid: "uuid-7", title: "page: 1", status: "Todo", statusType: "unstarted", team: "Acme" };
  const tools = new SourceDirectory(async (_c, args) => {
    if (args[0] === "tools") return JSON.stringify(Object.entries({ list_issues: ["assignee", "state", "orderBy", "limit", "fields", "cursor", "query"], get_issue: ["id", "fields"] }).map(([name, p]) => ({ server_name: "tracker", name, description: "", annotations: { readOnlyHint: true }, schema: { type: "object", properties: Object.fromEntries(p.map(k => [k, {}])) } })));
    const a = JSON.parse(args.find(x => x.startsWith("--json_args="))!.slice(12)); sent.push(a);
    return JSON.stringify({ content: [{ text: JSON.stringify(a.id ? old : { issues: [old], hasNextPage: !a.cursor, cursor: "opaque" }) }] });
  }, () => NOW);
  const linear = new LinearIssues(tools, () => NOW);
  const first = await linear.queuePage("unstarted", null, 10), last = await linear.queuePage("unstarted", first.next, 10);
  assert.deepEqual([first.issues[0]!.title, first.next, last.next, (await linear.get("ACME-7"))!.id], ["page: 1", "opaque", null, "uuid-7"]);
  assert.deepEqual((sent as Record<string, unknown>[]).map(({ fields: _f, ...a }) => a), [{ assignee: "me", state: "unstarted", orderBy: "createdAt", limit: 10 }, { assignee: "me", state: "unstarted", orderBy: "createdAt", limit: 10, cursor: "opaque" }, { id: "ACME-7" }]);
});

test("a result's data is read before its text, only for these answers", () => {
  const value = { page: { offset: 0, count: 0, hasMore: false }, issues: [] };
  const result = { content: [{ type: "text", text: "unreadable" }], structuredContent: value };
  assert.deepEqual(JSON.parse(callText(result)), value);
  assert.deepEqual(JSON.parse(mcpproxyText(JSON.stringify(result))), value);
  assert.equal(callText({ ...result, structuredContent: { messages: [] } }), "unreadable", "another source's text stays its text");
});
test("the outline: a line that doesn't fit ends it, with what came before kept", () => {
  assert.deepEqual(readOutline("a:\n -\n  b: 1\nnot a line\nc: 2"), { value: { a: [{ b: "1" }] }, whole: false });
  assert.deepEqual(readOutline("a: |\n\n first\n\n  deeper\nb: end\n"), { value: { a: "first\n\n deeper", b: "end" }, whole: true });
});
