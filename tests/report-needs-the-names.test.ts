// no-report-without-the-names-to-hide: when Follow-up can't read its saved state, a report stops with why. No plan, no
// issue and no link, through the reporter the worker uses. Every string is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import { AgentRecords } from "../server/agent-records";
import type { Daemon } from "../server/daemon";
import { Store } from "../server/store";
import { LogRing } from "../server/report-issue/diagnostics";
import { followUpReporter, reportAgents, type FollowUpReportDeps } from "../server/report-issue-adapter";
import type { State } from "../shared/model";
import { pr, snapshot, workspace } from "./fixtures";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { tempDir, testStore } from "./support/store-temp-dir";

const { ReportSheet } = await import("../client/report-issue");
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string }[] };

const WHY = "Follow-up couldn't read which names to hide, so nothing was filed: Saved follow-up state could not be read. Restore state.json before continuing";
const known = { version: 1, workspaces: [workspace({ id: "w-1", title: "Invoice export", repo: "acme/invoices", prs: [pr({ key: "acme/invoices#4", repo: "acme/invoices", number: 4, snapshot: snapshot({ title: "Export invoices as CSV" }) })] })] } as unknown as State;
const bug = { kind: "bug", fields: { title: "Send does nothing on acme/invoices", what_happened: "Send did nothing on Export invoices as CSV.", steps: ["Click Send"], expected: "It goes out.", actual: "Nothing." } };

/** The worker's reporter; what it asked GitHub for is in `asked`. */
function reporting(snapshotOf: () => Promise<State>, more: Partial<FollowUpReportDeps> = {}) {
  const asked: string[] = [];
  const send = async (_repo: string, method: string, path: string) => { asked.push(`${method} ${path}`); return path === "user" ? { status: 200, data: { login: "reporter" } } : path.startsWith("search/") ? { status: 200, data: { items: [] } } : method === "GET" ? { status: 200, data: [] } : { status: 201, data: { number: 5, html_url: "https://github.com/tomgrin10/paseo-follow-up/issues/5" } }; };
  return { asked, ...followUpReporter({ github: { send } as never, updates: async () => { throw new Error("none"); }, call: async () => null, snapshot: snapshotOf, resources: () => ({ level: "ok" }) as never, serverInfo: async () => null, logs: new LogRing(), toolTransport: () => "native", startedAt: 0, ...more }) };
}

test("no-report-without-the-names-to-hide: a saved state that can't be read stops the report and the link, with why", async t => {
  const dir = await tempDir(t, "report-names-"); await writeFile(join(dir, "state.json"), "{ not json");
  const store = testStore(Store, dir), gate = { applies: async () => true, run: async () => { throw new Error("never asked"); } };
  for (const more of [{}, { gate }]) {
    const r = reporting(() => store.snapshot(), more);
    await assert.rejects(r.reporter.run("agent-1", bug), { message: WHY });
    await assert.rejects(r.reporter.run("agent-1", { ...bug, workspace_id: "w-1" }), /couldn't read workspace_id=w-1, so nothing was filed: Saved follow-up state could not be read/);
    await assert.rejects(r.reporter.run("agent-1", { confirm: true, planId: "p-1" }), /expired or was already used/);
    await assert.rejects(r.manualLink("bug", "Send does nothing on acme/invoices"), { message: WHY });
    assert.deepEqual(r.asked, [], "GitHub isn't asked anything");
  }
  // As the worker sets it up: where reports go is read from the same state, and first.
  const local = { dir, snapshot: () => store.snapshot(), mutateWorkspace: async () => { throw new Error("nothing is delivered"); }, nudge: () => {} };
  const r = reporting(() => store.snapshot(), { local });
  await assert.rejects(r.reporter.run("agent-1", bug), { message: "Follow-up couldn't read where reports go, so nothing was filed: Saved follow-up state could not be read. Restore state.json before continuing." });
  await assert.rejects(r.reporter.run("agent-1", { ...bug, destination: "github" }), { message: WHY });
  assert.deepEqual(r.asked, []);
});

test("no-report-without-the-names-to-hide: with the state read, both go on, with the names replaced", async () => {
  const r = reporting(async () => known);
  const dry = await r.reporter.run("agent-1", bug) as { stage: string; title: string; body: string };
  const link = new URL((await r.manualLink("bug", "Send does nothing on acme/invoices")).url).searchParams;
  assert.equal(dry.stage, "dry_run");
  for (const text of [dry.title, dry.body, link.get("title")!, link.get("body")!]) assert.doesNotMatch(text, /acme|invoices/i);
});

const about = (what: string) => ({ kind: "bug", workspace_id: "w-1", fields: { ...bug.fields, title: "Send does nothing", what_happened: what } });
const listed = (id: string, title: string | null, more: object = {}) => ({ id, title, provider: "claude", cwd: "/work", workspaceId: "w-1", status: "idle", ...more });
/** Paseo's own lists, as 0.22 and later give them: live agents, and archived ones apart. */
function paseoLists(live: object[], archived: object[]) {
  const fetchAgents = async (o: { filter?: { archivedOnly?: boolean } }) => ({ entries: (o.filter?.archivedOnly ? archived : live).map(agent => ({ agent })), pageInfo: { hasMore: false, nextCursor: null } });
  const client = { fetchAgents, getLastServerInfoMessage: () => ({ features: { archivedAgentsFilter: true, backgroundWorkspaces: true } }) } as unknown as Daemon;
  return new AgentRecords({ connect: (async (work: (c: Daemon) => unknown) => work(client)) as never, directory: { cached: () => undefined } as never });
}

test("no-report-without-the-names-to-hide: a report about a workspace hides its agents' titles, archived ones too, and no other workspace's", async () => {
  const records = paseoLists([listed("a-1", "Globex ledger import"), listed("a-2", "Initech"), listed("a-3", null), listed("a-4", "Harbor lights", { workspaceId: "w-2" })], [listed("a-5", "Umbrella payout check", { archivedAt: "2026-01-02T00:00:00Z" })]);
  const r = reporting(async () => known, { agents: async () => [{ id: "a-1", title: "Globex ledger renamed", provider: "claude", status: "idle" }], agentTitles: records.titles });
  const dry = await r.reporter.run("agent-1", about("Globex ledger import, globex ledger renamed, Initech and Umbrella payout check stopped. Harbor lights went on.")) as { stage: string; body: string };
  assert.equal(dry.stage, "dry_run");
  assert.doesNotMatch(dry.body, /globex|initech|umbrella/i);
  assert.match(dry.body, /Harbor lights went on/, "another workspace's agent isn't part of this report");
});

test("no-report-without-the-names-to-hide: an agent title of one or two everyday words leaves the report readable", async () => {
  const everyday = ["Reviewer", "Review", "Fix tests", "Main agent", "Agent 2", "CI checks"];
  const r = reporting(async () => known, { agents: async () => [], agentTitles: async () => [...everyday, "Globex review", "Fix Initech"] });
  const text = "The reviewer reviewed it twice. The main agent had to fix tests, agent 2 waited for CI checks. Globex review and fix Initech went on.";
  const dry = await r.reporter.run("agent-1", about(text)) as { body: string };
  assert.match(dry.body, /The reviewer reviewed it twice\. The main agent had to fix tests, agent 2 waited for CI checks\. PR-\d and PR-\d went on\./);
});

test("no-report-without-the-names-to-hide: agents that can't be read stop a report about their workspace, and only that one", async () => {
  const down = async () => { throw new Error("can't connect to Paseo"); };
  for (const more of [{ agents: (id: string) => reportAgents({ read: down }, id), agentTitles: async () => [] }, { agents: async () => [], agentTitles: down }]) {
    const r = reporting(async () => known, more);
    for (const call of [about("Send did nothing."), { kind: "bug", workspace_id: "w-1" }]) {
      await assert.rejects(r.reporter.run("agent-1", call), /couldn't read workspace_id=w-1, so nothing was filed: its agents couldn't be listed \(can't connect to Paseo\)/);
    }
    assert.deepEqual(r.asked, [], "GitHub isn't asked anything");
    assert.equal((await r.reporter.run("agent-1", bug) as { stage: string }).stage, "dry_run");
  }
});

test("no-report-without-the-names-to-hide: Open on GitHub says why in the sheet, which stays open with the text", async t => {
  rpc.reply = name => { if (name === "follow.report-issue-link") throw new Error(WHY); return name === "follow.report-issue-place" ? { fromWorkspaceId: null, project: null, subject: null } : { outcomes: [], open: 0 }; };
  let r!: Rendered, closed = 0; rpcCalls.length = 0;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(ReportSheet, { request: { kind: "bug" }, theme, layout: { compact: false }, onClose: () => { closed++; } } as never))); });
  t.after(() => act(async () => { r.unmount(); }));
  const find = (f: (p: Record<string, any>) => boolean) => { const n = r.root.findAll((n: TestNode) => f(n.props))[0]; assert.ok(n); return n.props as Record<string, any>; };
  await act(async () => { find(p => p.accessibilityLabel === "Describe it" && !!p.onChangeText).onChangeText("Send does nothing"); });
  await act(async () => { await find(p => p.title === "Open on GitHub" && !!p.onPress).onPress(); });
  assert.equal(rpcCalls.filter(c => c.name === "follow.report-issue-link").length, 1);
  assert.equal([find(p => p.accessibilityRole === "alert").children].flat().join(""), `Not sent: ${WHY}`);
  assert.equal(find(p => p.accessibilityLabel === "Describe it" && !!p.onChangeText).value, "Send does nothing");
  assert.equal(closed, 0);
});
