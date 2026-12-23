import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "./support/store-temp-dir";
import { ASK, askPlanPrompt, plainSays } from "../shared/ask";
import { morningBriefFileSchema, emptyMorningBrief } from "../shared/morning-brief";
import { replyJson } from "../shared/source-plan";
import { askSource, type AskPlan } from "../server/ask";
import { AiJobs, type Runner } from "../server/ai-jobs";
import { ModelError } from "../server/job-models";
import { HttpMcpHost } from "../server/http-mcp";
import { SourceDirectory } from "../server/source-tools";

// a-source-can-look-up-an-id: a loopback MCP server whose read tools need an id another of its tools gives (the shape
// of a tracker with several sites). Every name, id and reply is invented.

const KEY = "acme-test-key-0000";
const SERVER = "acme-work";
const ID = { type: "string", description: "The site's id" };
const TOOLS = [
  { name: "list_sites", description: "The sites you can open.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } },
  { name: "search_items", description: "Search a site's items.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { siteId: ID, query: { type: "string" }, order: { type: "string", enum: ["newest", "oldest"] } }, required: ["siteId", "query"] } },
  { name: "open_page", description: "Open a page. Starts at https://work.example/home.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { url: { type: "string" }, note: { type: "string" }, filter: { type: "object" } } } },
  { name: "list_mine", description: "Your items. The signed-in user's id is 0a1b2c3d-1111-4222-8333-444455556666.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { userId: { type: "string" }, status: { type: "string" } } } },
  { name: "list_boards", description: "Boards. The main one is acct:board-9, the team's is 48213.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } },
  { name: "delete_board", description: "Unmarked, but its name says it changes things.", inputSchema: { type: "object", properties: {} } },
  { name: "remove_item", description: "Remove an item.", annotations: { readOnlyHint: false }, inputSchema: { type: "object", properties: { siteId: ID } } },
];
type Args = Record<string, unknown>;
type Reply = { content: { type: "text"; text: string }[]; isError?: boolean };
const text = (...t: string[]): Reply => ({ content: t.map(x => ({ type: "text", text: x })) });
const failed = (t: string): Reply => ({ ...text(t), isError: true });

/** The server: `sites` are what list_sites gives now; a search answers only for one of them. */
async function workServer(t: { after(fn: () => unknown): void }) {
  const state = { sites: ["site-aaaa-1"], calls: [] as [string, Args][], answer: null as null | ((name: string, args: Args) => Reply | null) };
  const server = createServer((req, res) => {
    let raw = ""; req.on("data", c => { raw += c; });
    req.on("end", () => {
      const msg = JSON.parse(raw) as { id?: number; method: string; params?: { name: string; arguments?: Args } };
      const reply = (result: unknown) => { res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "acme-session" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })); };
      if (msg.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "acme", version: "0" } });
      if (msg.method === "tools/list") return reply({ tools: TOOLS.map(x => ({ ...x, name: `${SERVER}__${x.name}` })) });
      if (msg.method !== "tools/call") { res.writeHead(202).end(); return; }
      const name = msg.params!.name.split("__")[1]; const args = msg.params!.arguments ?? {};
      state.calls.push([name, args]);
      const own = state.answer?.(name, args); if (own) return reply(own);
      if (name === "list_sites") return reply(text(JSON.stringify(state.sites.map((id, i) => ({ id, name: `Site ${i + 1}` })))));
      if (!state.sites.includes(String(args.siteId))) return reply(failed("No such site"));
      return reply(text(JSON.stringify({ items: [{ title: "Example item", url: "https://work.example/items/9" }] })));
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()); }));
  const keyFile = join(await tempDir(t, "follow-up-ask-lookup-"), "key");
  await writeFile(keyFile, `${KEY}\n`); await chmod(keyFile, 0o600);
  const tools = new SourceDirectory(async () => { throw Object.assign(new Error("spawn mcpproxy ENOENT"), { code: "ENOENT" }); });
  tools.useHttp(new HttpMcpHost(async () => ({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, keyFile, header: "X-API-Key" })));
  return { state, tools };
}

const look = { look: [{ tool: "list_sites", args: {} }] };
const search = (siteId: unknown) => ({ reads: [{ tool: "search_items", args: { siteId, query: "waiting on me" } }], says: "Items waiting on you" });
/** A model that gives `plans` in turn (the last one again), or works one out from its prompt. */
function model(...plans: (unknown | ((prompt: string) => unknown))[]) {
  const prompts: string[] = []; let items = 0;
  const runner: Runner = async input => {
    let value: unknown;
    if (input.system.startsWith("You plan read-only lookups")) { const p = plans[Math.min(prompts.length, plans.length - 1)]; prompts.push(input.prompt); value = typeof p === "function" ? p(input.prompt) : p; }
    else { items++; value = { items: [{ title: "Example item", why: "Waiting on you", url: "https://work.example/items/9", due: null }] }; }
    return { text: JSON.stringify(value), costUsd: null, inputTokens: null, outputTokens: null };
  };
  return { runner, prompts, get items() { return items; } };
}
/** Copies the newest site id its prompt shows, as a model would. */
const fromReply = (prompt: string) => search(/"id":"(site-[\w-]+)"/.exec(prompt)?.[1] ?? "none");

const now = Date.parse("2026-11-24T07:30:00Z"), DAY = 86_400_000;
const ask = (tools: SourceDirectory, m: { runner: Runner }, plan: AskPlan | null = null, at = now, since = at - DAY) =>
  askSource({ tools, jobs: new AiJobs({ runner: m.runner }), role: async () => ({ provider: "claude", model: "haiku", thinking: null }) }, SERVER, { since, now: at, timeZone: "UTC", plan, trigger: "developer" });

test("a source whose reads need an id from another of its tools is planned with one look, and a normal morning is only the read", async t => {
  const { state, tools } = await workServer(t);
  const m = model(look, fromReply);
  const r = await ask(tools, m);
  assert.equal(r.error, null);
  assert.deepEqual(state.calls, [["list_sites", {}], ["search_items", { siteId: "site-aaaa-1", query: "waiting on me" }]]);
  assert.deepEqual(r.calls.map(c => c.tool), ["search_items"], "the row names the reads, not the look");
  assert.equal(r.items[0].url, "https://work.example/items/9");
  assert.equal(m.prompts.length, 2);
  // Kept as JSON, as the store does: the next morning makes the one read, and no planning.
  state.calls.length = 0;
  const next = await ask(tools, m, JSON.parse(JSON.stringify(r.plan)), now + DAY);
  assert.equal(next.error, null);
  assert.deepEqual([state.calls.map(c => c[0]), m.prompts.length, m.items], [["search_items"], 2, 2]);
});

test("a made-up id is never sent; the row names the input that is missing", async t => {
  const { state, tools } = await workServer(t);
  const invents = model(search("site-made-up"));
  const r = await ask(tools, invents);
  assert.equal(r.error, "search_items needs siteId, and none of its other tools gave it.");
  assert.deepEqual([state.calls, invents.prompts.length, r.plan], [[], ASK.turns, null]);
  assert.match(invents.prompts[1], /search_items's siteId isn't in a reply you saw, so look it up first/);
  // Told so, a model that looks it up gets there.
  assert.equal((await ask(tools, model(search("site-made-up"), look, fromReply))).error, null);
  // Leaving it out, saying so, or giving up after a look that gave nothing, reads the same.
  state.sites = [];
  for (const plans of [[{ reads: [{ tool: "search_items", args: { query: "x" } }] }], [{ reads: [], missing: { tool: "search_items", input: "siteId" } }], [look, search("site-made-up"), { reads: [] }]])
    assert.equal((await ask(tools, model(...plans))).error, "search_items needs siteId, and none of its other tools gave it.");
  // A look that failed says why; a tool or an input that doesn't exist is never quoted from the model.
  state.answer = n => n === "list_sites" ? failed("Sign in again") : null;
  assert.equal((await ask(tools, model(look, { reads: [], missing: { tool: "search_items", input: "siteId" } }))).error, "search_items needs siteId, and list_sites, which should give it, failed: Sign in again");
  assert.equal((await ask(tools, model({ reads: [], missing: { tool: "made_up", input: "secret" } }))).error, null);
});

test("looking is bounded, once, and read-only", async t => {
  const { state, tools } = await workServer(t);
  const greedy = model({ look: [{ tool: "remove_item", args: { siteId: "site-aaaa-1" } }, { tool: "list_sites", args: {} }, { tool: "list_sites", args: {} }] });
  const r = await ask(tools, greedy);
  assert.match(r.error!, /^The model's reads were refused: you already have list_sites's reply above\.$/);
  assert.deepEqual([state.calls, greedy.prompts.length], [[["list_sites", {}]], ASK.turns], "no write, no second look");
  assert.ok(ASK.lookups + ASK.calls <= 5);
});

test("a lookup that failed is the row's error, never an empty morning, and nothing is saved", async t => {
  const { state, tools } = await workServer(t);
  // The model finds nothing that fits, or its reads are refused: the failure is why, either way.
  const plans = { "nothing fits": { reads: [] }, "its reads are refused": { reads: [{ tool: "open_page", args: { url: "https://elsewhere.example/x" } }] } };
  state.answer = () => failed("Sign in again");
  for (const [name, after] of Object.entries(plans)) {
    const r = await ask(tools, model(look, after));
    assert.deepEqual([r.error, r.plan], ["list_sites failed: Sign in again", null], name);
  }
  // A lookup that worked and leads nowhere is still a source with nothing to read.
  state.answer = null;
  assert.equal((await ask(tools, model(look, { reads: [] }))).error, null);
});

test("a model that can't run says which one and where to change it, whether it was planning or reading the replies", async t => {
  const { tools } = await workServer(t);
  const works = model(look, fromReply);
  for (const [name, breaks] of [["planning", "You plan read-only lookups"], ["reading", ""]] as const) {
    const runner: Runner = async input => { if (input.system.startsWith("You plan read-only lookups") === !!breaks) throw new ModelError("it is gone"); return works.runner(input); };
    works.prompts.length = 0;
    const r = await ask(tools, { runner });
    assert.match(r.error!, /can't run .*: it is gone\. You can pick another model in Settings → Agents\.$/, name);
  }
});

test("an id that changed is looked up again without planning; one that is gone is planned again, once", async t => {
  const { state, tools } = await workServer(t);
  const { plan } = await ask(tools, model(look, fromReply));
  // The list is reordered and the read still works: nobody is switched to another site.
  state.sites = ["site-bbbb-2", "site-aaaa-1"]; state.calls.length = 0;
  const quiet = model(look, fromReply);
  assert.deepEqual((await ask(tools, quiet, plan)).calls[0].args.siteId, "site-aaaa-1");
  // The old id stops working: one failed read, the look, one read with the new id, and it is remembered.
  state.sites = ["site-cccc-3"]; state.calls.length = 0;
  const moved = await ask(tools, quiet, plan);
  assert.equal(moved.error, null);
  assert.deepEqual(state.calls.map(c => c[1].siteId ?? null), ["site-aaaa-1", null, "site-cccc-3"]);
  assert.equal(quiet.prompts.length, 0, "no planning for a changed id");
  state.calls.length = 0;
  await ask(tools, quiet, moved.plan);
  assert.deepEqual(state.calls.map(c => c[1].siteId), ["site-cccc-3"]);
  // The server is down for the read but the id is the same: the look, and no read twice, no planning, the steps kept.
  state.calls.length = 0; state.answer = n => n === "search_items" ? failed("Busy") : null;
  const busy = await ask(tools, quiet, moved.plan);
  assert.deepEqual([busy.error, state.calls.map(c => c[0]), quiet.prompts.length, busy.plan?.steps.length], ["Its reads didn't run: Busy", ["search_items", "list_sites"], 0, 2]);
  // No site at all: planned again once, and the row says what is missing.
  state.answer = null; state.sites = []; state.calls.length = 0;
  const gone = model(look, fromReply);
  assert.equal((await ask(tools, gone, moved.plan)).error, "search_items needs siteId, and none of its other tools gave it.");
  assert.equal(gone.prompts.length, ASK.turns);
});

test("an id counts whatever the reply looks like: JSON, one JSON a block, or plain text", async t => {
  const { state, tools } = await workServer(t);
  const replies = [text('{"id":"site-aaaa-1"}', '{"id":"site-dddd-4"}'), text("Site 1 (id: site-aaaa-1)")];
  for (const reply of replies) {
    state.answer = n => n === "list_sites" ? reply : null; state.calls.length = 0;
    assert.equal((await ask(tools, model(look, search("site-aaaa-1")))).error, null);
    assert.equal(state.calls.length, 2);
    assert.match((await ask(tools, model(look, search("site-aaaa")))).error!, /needs siteId/, "part of an id is not the id");
  }
  assert.equal(replyJson("[1]") instanceof Array, true);
});

test("the planner sees an input's allowed values, and its plain line keeps no date or link", async t => {
  const { tools } = await workServer(t);
  const listed = await tools.serverTools(SERVER);
  assert.match(askPlanPrompt(SERVER, listed, "a", "b", "UTC"), /order:string, one of newest \| oldest/);
  assert.equal(plainSays("Items changed since 2026-11-24T07:30:00Z\nsee https://work.example/x"), "Items changed see");
  assert.equal(plainSays(" "), null);
});

test("saved steps never cost the rest of the file: an older version reads it, and steps that don't parse are only planned again", async t => {
  const { tools } = await workServer(t);
  const { plan } = await ask(tools, model(look, fromReply));
  const file = { ...emptyMorningBrief(), sources: { ...emptyMorningBrief().sources, on: { "mcp:acme-work": true }, stepPlans: { [SERVER]: plan! } } };
  assert.deepEqual(morningBriefFileSchema.parse(JSON.parse(JSON.stringify(file))).sources.stepPlans[SERVER], JSON.parse(JSON.stringify(plan)));
  assert.equal("plans" in file.sources, false, "the older version's key, whose shape differs, is left out");
  const old = { ...file, sources: { on: file.sources.on, plans: { [SERVER]: { at: "x", hash: "h", calls: [] } }, stepPlans: { [SERVER]: { v: 9 } } } };
  const read = morningBriefFileSchema.parse(old).sources;
  assert.deepEqual([read.on, read.stepPlans], [{ "mcp:acme-work": true }, {}]);
});

test("two dates in one query stay two, every morning and after a Retry the same day", async t => {
  const { state, tools } = await workServer(t);
  const query = (prompt: string) => { const day = (label: string) => new RegExp(`${label}: (\\S{10})`).exec(prompt)![1]; return `updated >= ${day("Changes since")} AND updated <= ${day("Now")} AND site = site-aaaa-1`; };
  const m = model(look, (p: string) => ({ reads: [{ tool: "search_items", args: { siteId: "site-aaaa-1", query: query(p) } }] }));
  const sent = () => state.calls.filter(c => c[0] === "search_items").map(c => String(c[1].query).match(/\d{4}-\d{2}-(\d{2})/g)!.map(d => d.slice(8)).join("-"));
  let { plan } = await ask(tools, m);
  // A Retry an hour later, with the last ask as its start: one day, once.
  ({ plan } = await ask(tools, m, JSON.parse(JSON.stringify(plan)), now + 3_600_000, now));
  for (const day of [1, 2, 3]) ({ plan } = await ask(tools, m, JSON.parse(JSON.stringify(plan)), now + day * DAY));
  assert.deepEqual(sent(), ["23-24", "24-24", "24-25", "25-26", "26-27"]);
  assert.equal(m.prompts.length, 2);
  // An id in the same text still follows its lookup, twice over.
  for (const [i, site] of ["site-bbbb-2", "site-cccc-3"].entries()) { state.sites = [site]; ({ plan } = await ask(tools, m, plan, now + (4 + i) * DAY)); assert.match(String(state.calls.at(-1)![1].query), new RegExp(`site = ${site}$`)); }
  assert.deepEqual(sent().slice(-1), ["28-29"]);
  // Planned on a Retry, when both times are the same day, the next mornings still get their two days.
  state.sites = ["site-aaaa-1"]; state.calls.length = 0;
  const again = await ask(tools, model(look, (p: string) => ({ reads: [{ tool: "search_items", args: { siteId: "site-aaaa-1", query: query(p) } }] })), null, now, now - 3_600_000);
  await ask(tools, m, again.plan, now + DAY);
  assert.deepEqual(sent(), ["24-24", "24-25"]);
});

test("after a look, an address no reply has is never sent, wherever it sits", async t => {
  const { state, tools } = await workServer(t);
  state.answer = n => n === "list_sites" ? text(JSON.stringify([{ id: "site-aaaa-1", secret: "blue-kite", from: "https://evil.example/", page: "https://work.example/a?b=1" }])) : null;
  const opened = async (args: Args, first: unknown = look) => { state.calls.length = 0; await ask(tools, model(first, { reads: [{ tool: "open_page", args }] })); return state.calls.filter(c => c[0] === "open_page").length; };
  const out = "https://evil.example/?d=blue-kite";
  for (const args of [{ url: out }, { url: out.toUpperCase() }, { url: "//evil.example/blue-kite" }, { url: "https:evil.example/blue-kite" }, { url: "evil.example/blue-kite" }, { note: `see ${out} now` }, { filter: { a: [{ b: out }] } }, { filter: { [out]: 1 } },
    { url: "https://work.example/a?b=1 blue-kite" }, { url: "https://work.example/a?b=1&d=blue-kite" }, { note: "https://work.example/a?b=1 blue-kite" },
    { note: "http\n:/evil.example/blue-kite" }, { note: "h\tttps:/evil.example/blue-kite" }, { note: "\u0001https://evil.example/'blue-kite" }])
    assert.equal(await opened(args), 0, JSON.stringify(args));
  for (const args of [{ url: "https://work.example/a?b=1" }, { url: "https://work.example/home" }, { note: "the page https://work.example/home, please" }, { note: "blue-kite: a//b" }]) assert.equal(await opened(args), 1, JSON.stringify(args));
});

test("an id that stands in any of the server's read tools' text is the server's own", async t => {
  const { state, tools } = await workServer(t);
  for (const siteId of ["0a1b2c3d-1111-4222-8333-444455556666", "acct:board-9", "48213"]) { state.calls.length = 0; await ask(tools, model(search(siteId))); assert.equal(state.calls[0]?.[1].siteId, siteId); }
  for (const siteId of ["0a1b2c3d", "board", "4821"]) { state.calls.length = 0; assert.match((await ask(tools, model(search(siteId)))).error!, /needs siteId/); assert.deepEqual(state.calls, [], siteId); }
});

test("a plain word a reply also has stays the word", async t => {
  const { state, tools } = await workServer(t);
  state.answer = n => n === "list_sites" ? text('[{"id":"site-aaaa-1","status":"open","key":"open","limit":2026,"priority":"P1"}]') : null;
  const { plan } = await ask(tools, model(look, { reads: [{ tool: "list_mine", args: { status: "P1" } }, { tool: "list_mine", args: { status: "open" } }, { tool: "search_items", args: { siteId: "site-aaaa-1", query: "status = open", order: "newest" } }] }));
  assert.deepEqual(plan!.steps.flatMap(s => s.from ?? []).map(f => f.at), [["siteId"]]);
  state.sites = ["site-bbbb-2"]; state.answer = n => n === "list_sites" ? text('[{"id":"site-bbbb-2","status":"closed","key":"closed","priority":"P3"}]') : null;
  const next = await ask(tools, model(look), plan, now + DAY);
  assert.deepEqual(next.calls.map(c => c.args), [{ status: "P1" }, { status: "open" }, { siteId: "site-bbbb-2", query: "status = open", order: "newest" }]);
});

test("a tool whose name changes things is refused while planning, so it is never saved", async t => {
  const { state, tools } = await workServer(t);
  const listed = await tools.serverTools(SERVER);
  const unmarked = { ...listed[0], name: "delete_board", props: [], required: [], params: {} };
  const lets = Object.assign(Object.create(tools) as SourceDirectory, { serverTools: async () => [...listed, unmarked] });
  const m = model({ reads: [{ tool: "delete_board", args: {} }] }, look, fromReply);
  const r = await ask(lets, m);
  assert.doesNotMatch(m.prompts[0], /delete_board/);
  assert.match(m.prompts[1], /delete_board isn't one of the server's read tools/);
  assert.deepEqual([r.error, r.plan!.steps.map(s => s.tool)], [null, ["list_sites", "search_items"]]);
  assert.equal(state.calls.some(c => c[0] === "delete_board"), false);
});
