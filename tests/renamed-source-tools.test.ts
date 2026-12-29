import test from "node:test";
import assert from "node:assert/strict";
import { matchRecipe, type ReadTool } from "../shared/brief-sources";
import { NoSourceError, SourceDirectory, SourceOffError } from "../server/source-tools";
import { LinearIssues } from "../server/linear-issues";
import { LinearQueue, LinearQueueStore } from "../server/linear-queue";
import { defaultWorkdays } from "../shared/linear-queue";
import { testStore, tempDir } from "./support/store-temp-dir";

/**
 * A server that renames its tools (`list_events` to `ListEvents`) keeps its recipe: names are matched by their words,
 * never by case or separators. The names Follow-up calls stay the server's own.
 */
const tool = (name: string, props: string[], description = ""): ReadTool => ({ server: "acme", name, description, props, required: [], params: {} });
const SERVERS: Record<string, ReadTool[]> = {
  linear: [tool("list_issues", ["assignee", "state", "limit"]), tool("get_issue", ["id"]), tool("get_user", ["query"]), tool("list_teams", [])],
  chat: [tool("search_messages", ["query", "channel_types"]), tool("search_channels", ["query"]), tool("search_users", ["query"]), tool("read_thread", ["ts"]), tool("read_channel", ["channel_id"])],
  calendar: [tool("list_events", ["timeMin", "timeMax"])],
  mail: [tool("search_emails", ["query"], "Search the inbox")],
  doc: [tool("fetch_page", ["id"], "Read a page"), tool("search_docs", ["query"], "Search pages")],
};
const words = (n: string) => n.split("_");
const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);
const STYLES: Record<string, (n: string) => string> = {
  PascalCase: n => words(n).map(cap).join(""),
  camelCase: n => words(n).map((w, i) => i ? cap(w) : w).join(""),
  "kebab-case": n => words(n).join("-"),
  "dot.case": n => words(n).join("."),
  SCREAMING_CASE: n => n.toUpperCase(),
};
for (const [recipe, tools] of Object.entries(SERVERS)) for (const [style, rename] of Object.entries(STYLES)) test(`${recipe} keeps its recipe and every role in ${style}`, () => {
  const before = matchRecipe(tools);
  assert.equal(before?.recipe, recipe);
  assert.deepEqual(matchRecipe(tools.map(t => ({ ...t, name: rename(t.name) }))), { recipe, roles: Object.fromEntries(Object.entries(before!.roles).map(([role, n]) => [role, rename(n)])) });
});
test("a renamed tool that changes something is still never matched", () => {
  assert.equal(matchRecipe([tool("SendMessagesSearch", ["query"], "inbox")]), null);
});

/** One mcpproxy whose servers list these tools; `listed` can change between reads, as when a server renames its tools. */
function host(listed: Record<string, string[]>) {
  const state = { listed };
  const run = async (_c: string, args: string[]): Promise<string> => {
    if (args[0] === "tools") return JSON.stringify(Object.entries(state.listed).flatMap(([server_name, names]) => names.map(name => ({ server_name, name, description: "", annotations: { readOnlyHint: true }, schema: { type: "object", properties: {} } }))));
    if (args[0] === "upstream") return JSON.stringify(Object.keys(state.listed).map(name => ({ name, enabled: true, connected: true, authenticated: true, oauth: null, quarantined: false, tool_count: 1 })));
    return JSON.stringify({ content: [{ text: JSON.stringify({ issues: [], hasNextPage: false }) }], isError: false });
  };
  return Object.assign(state, { run });
}
const UNKNOWN = "Linear is connected, but Follow-up doesn't recognize its tools. A Follow-up update may fix it.";
const OLD = ["list_issues", "get_issue"], ODD = ["browse_work", "open_work"];
const read = { reason: "test", timeoutMs: 2500, trigger: "background" as const };
test("connected with tools Follow-up doesn't know: New and the sweep say that, never that it isn't connected", async t => {
  const h = host({ linear: ODD });
  const now = Date.parse("2026-11-10T07:30:00.000Z");
  const linear = new LinearIssues(new SourceDirectory(h.run, () => now), () => now);
  const list = await linear.list();
  assert.deepEqual([list.status, list.status === "ok" ? null : list.error], ["error", UNKNOWN]);
  const queue = new LinearQueue({ store: testStore(LinearQueueStore, await tempDir(t, "renamed-tools-")), linear, clock: async () => ({ timeZone: "UTC", workdays: defaultWorkdays("UTC") }), now: () => now });
  assert.equal((await queue.sweep("morning")).error, UNKNOWN);
  await assert.rejects(queue.forRanker(), (e: Error) => !(e instanceof SourceOffError) && e.message === UNKNOWN, "AI priority says so too, never that Linear is off");
});
test("a server swept before whose tools were renamed says so, whatever it is called", async t => {
  const h = host({ tracker: OLD });
  let now = Date.parse("2026-11-10T07:30:00.000Z");
  const linear = new LinearIssues(new SourceDirectory(h.run, () => now), () => now);
  const store = testStore(LinearQueueStore, await tempDir(t, "renamed-tools-"));
  const queue = new LinearQueue({ store, linear, clock: async () => ({ timeZone: "UTC", workdays: defaultWorkdays("UTC") }), now: () => now });
  assert.equal((await queue.sweep("morning")).complete, true);
  h.listed = { tracker: ODD, other: OLD }; now += 3_600_000;
  const r = await queue.sweep("manual");
  assert.equal(r.complete, false);
  assert.deepEqual((await store.read()).last?.sources?.tracker, { ok: false, error: UNKNOWN });
});
test("no server that looks like it: still \"not connected\"; one that is only switched off isn't a mismatch", async () => {
  const none = new SourceDirectory(host({ notes: ["browse_pages"] }).run);
  assert.equal((await new LinearIssues(none).list()).status, "missing");
  await assert.rejects(none.call("linear", "list_issues", {}, read), NoSourceError);
  const off = new SourceDirectory(host({ linear: OLD, "linear-two": ODD }).run);
  await assert.rejects(off.call("linear", "list_issues", {}, { ...read, allowed: () => false }), NoSourceError);
});
