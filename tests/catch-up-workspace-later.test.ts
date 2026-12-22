// Later on a Catch up card for a workspace-only Needs-you row (an approved PR ready to merge): the card names the main
// agent, but the agent itself has no flag, so the workspace is what has to be put off. These press the real screen's
// Later → Tomorrow, with the real client stores calling the worker's own code (Inbox.act, controlAndSend) over stores on
// disk, then open Catch up again on fresh client stores over stores read back from disk. Every name is invented.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { testStore, tempDir } from "./support/store-temp-dir";
import { testQueryClient } from "./support/query-client";
import { sample } from "./support/sample-input";
import { until } from "./support/until";
import { pr, snapshot, workspace } from "./fixtures";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { needsYou } from "../shared/attention";
import { newEntry, reduce } from "../shared/inbox";
import { listEntry } from "../shared/list";
import type { Workstream } from "../shared/home";
import type { Workspace } from "../shared/model";
import { controlAndSend } from "../server/agent-actions";
import { Inbox, type AgentInfo, type Directory } from "../server/inbox";
import { Store } from "../server/store";

const native = await import("./support/native/plugin-client.mjs" as string) as { paseoHost: { set(api: unknown): void }; rpc: { reply: (name: string, input: unknown) => unknown } };
const handle = { status: "idle", pendingPermissions: [], current: () => null, refresh: async () => null, subscribe: () => () => {}, timeline: { refetch: async () => ({ entries: [] }) } };
native.paseoHost.set({ agents: { ref: () => handle, get: () => null, subscribe: () => () => {}, list: () => [] } });
const { createLiveStore } = await import("../client/live");
const { createInboxStore } = await import("../client/inbox-store");
const { createHomeExtras } = await import("../client/home-view");
const { createPaseoWorkspaces, useHomeModel } = await import("../client/home-data");
const { setContextSource } = await import("../client/context-source");
const { useRowMenu } = await import("../client/row-actions");
const { CatchUp } = await import("../client/catch-up");
const { QueryClientProvider } = await import("@tanstack/react-query");

const now = new Date().toISOString(); // real-clock: the screen reads the clock for Tomorrow
const readyToMerge = (): Workspace => workspace({ id: "acme-ws", title: "Acme checkout", mainAgentId: "acme-main", updatedAt: now,
  prs: [pr({ snapshot: snapshot({ title: "Retry declined cards", reviewDecision: "APPROVED", graphiteMergeStatus: "READY_TO_MERGE" }) })] });
const quiet = (): Workspace => workspace({ id: "acme-ws", title: "Acme checkout", mainAgentId: "acme-main", updatedAt: now, prs: [] });

/** The worker's two stores on disk; `restart` reads both back from their files. The main agent is there, idle. */
async function worker(t: TestContext, w: Workspace, flagged: boolean) {
  const dir = await tempDir(t, "catch-up-later-"), inboxDir = await tempDir(t, "catch-up-later-inbox-");
  const agent: AgentInfo = { id: "acme-main", workspaceId: "acme-ws", parentAgentId: null, title: "Checkout agent", status: "idle", archivedAt: null, updatedAt: now, lastUserMessageAt: null, requiresAttention: false, attentionReason: null };
  const directory: Directory = { agents: async () => [agent], workspaces: async () => [{ id: "acme-ws", name: "Acme checkout" }], agent: async id => id === agent.id ? agent : null, tail: async () => [], clearAttention: async () => {} };
  const open = () => ({ store: testStore(Store, dir), inbox: testStore(Inbox, inboxDir, { enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory,
    sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, guard: async () => null, graceMs: 5, settleMs: 0 }) });
  let on = open();
  await on.store.mutate(s => { s.workspaces = [w]; });
  await on.inbox.store.mutate(s => {
    s.importedAt = s.lastSeen = s.primedAt = s.notifiedAt = now;
    if (flagged) s.entries["acme-main"] = reduce(newEntry("acme-main"), { type: "turn_end", outcome: "failed", detail: "Provider overloaded" }, now);
  });
  const calls: string[] = [];
  const reply = async (name: string, input: any, output?: unknown): Promise<unknown> => {
    const { store, inbox } = on;
    if (name === "follow.list") return { workspaces: (await store.snapshot()).workspaces.map(x => listEntry(x)), error: null, full: true, removed: [] };
    if (name === "follow.get") return { workspace: (await store.snapshot()).workspaces.find(x => x.id === input.workspaceId) ?? null, error: null };
    if (name === "follow.inbox-list") return { ...await inbox.list(), error: null };
    if (name === "follow.inbox-act") { calls.push(`inbox-act:${input.action}`); return inbox.act(input); }
    if (name === "follow.control") { calls.push("control"); return controlAndSend(store, {} as never, input); }
    if (name === "follow.priorities") return { items: [] };
    if (name.endsWith(".read")) return { status: "ready", revision: "r1", values: {} };
    return output ? empty(output) : {};
  };
  const page = async () => ({ entries: [], pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } });
  native.rpc.reply = (name, input) => reply(name, input);
  const client = { rpc: (contract: { name: string; output?: unknown }, input: unknown) => reply(contract.name, input, contract.output),
    paseo: { agents: { subscribe: () => () => undefined, list: page, ref: () => null, get: () => null }, workspaces: { subscribe: () => () => undefined, list: page } }, addSidebarHeaderItem: () => () => undefined } as never;
  return { client, calls, stored: async () => (await on.store.snapshot()).workspaces[0]!, rows: async () => (await on.inbox.list()).rows,
    async restart() { await on.store.flush(); await on.inbox.store.mutate(() => undefined); on = open(); } };
}
/** A reply with every list empty: the contract's own sample, lists cleared. */
const empty = (schema: unknown) => { const clear = (v: unknown): unknown => Array.isArray(v) ? [] : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clear(x)])) : v; return clear(sample(schema)); };

const textOf = (r: Rendered) => r.root.findAll(n => n.type === "Text").map(n => [n.props.children].flat(9).filter(x => typeof x === "string" || typeof x === "number").join("")).filter(Boolean).join(" | ");
const press = (r: Rendered, label: RegExp) => act(async () => {
  const b = r.root.findAll(n => typeof n.props.onPress === "function" && label.test(String(n.props.accessibilityLabel ?? n.props.title)))[0];
  assert.ok(b, `no ${label} button on: ${textOf(r)}`);
  b.props.onPress();
});
const shows = (r: Rendered, want: RegExp) => until(async () => { await act(async () => { await new Promise(res => setTimeout(res, 0)); }); return want.test(textOf(r)); }, `${want} on screen`)
  .catch(e => { throw new Error(`${(e as Error).message}; the screen reads: ${textOf(r)}`); });

type Client = Awaited<ReturnType<typeof worker>>["client"];
/** A client just loaded: new stores that read the worker, then `use` with `el` drawn over them. */
async function onScreen<T>(client: Client, el: (sources: any) => unknown, use: (r: Rendered) => Promise<T>): Promise<T> {
  const live = createLiveStore(client), inbox = createInboxStore(client), extras = createHomeExtras(client);
  const sources = { inbox, live, paseo: createPaseoWorkspaces(client), extras };
  setContextSource(extras);
  let r: Rendered | undefined;
  try {
    await until(() => live.all().length > 0 && inbox.data() !== null, "the stores' first reads");
    await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, el(sources))); });
    return await use(r!);
  } finally { await act(async () => { r?.unmount(); }); live.stop(); inbox.stop(); await extras.stop(); setContextSource(null); }
}
const catchUp = (sources: any) => createElement(CatchUp, { theme, compact: true, navigation: undefined, onExit() {}, deps: { sources, openHome() {}, openPanel() {},
  briefDeps: { signOff() {}, openNext() {}, openAgent() {}, workspace: (id: string) => sources.live.get(id), openPanel() {}, row: () => null, noteDone() {}, endDone() {}, holdAnswered() {} } } });
const DEALT = /\bof \d+\b|Nothing needs you|All caught up|End of the deck/;
/** Catch up's Later → Tomorrow on its one card; the deck moves past it. */
const laterTomorrow = (client: Client, card: RegExp) => onScreen(client, catchUp, async r => {
  await shows(r, card);
  await press(r, /^Later$/);
  await shows(r, /Back in your Needs you/);
  await press(r, /^Tomorrow \d\d:\d\d$/);
  await shows(r, /1 for later/);
});
const reopened = (client: Client) => onScreen(client, catchUp, async r => { await shows(r, DEALT); return textOf(r); });

test("Catch up: Later on a flagged agent's card keeps it out of the deck after a restart (control: the same clicks)", async t => {
  const f = await worker(t, quiet(), true);
  assert.ok((await f.rows())[0]?.needs, "the agent is flagged");
  await laterTomorrow(f.client, /1 of 1/);
  await f.restart();
  assert.ok((await f.rows())[0]?.snooze, "the agent's Later is on disk");
  assert.doesNotMatch(await reopened(f.client), /1 of 1/);
});

test("Home's row menu: Later on a ready-to-merge workspace keeps it out of Catch up after a restart (control: the same row)", async t => {
  const f = await worker(t, readyToMerge(), false);
  assert.match(await reopened(f.client), /1 of 1/, "dealt before Later");
  let row: Workstream | undefined, menu: ReturnType<typeof useRowMenu> | undefined;
  const Probe = ({ sources }: { sources: never }) => {
    row = useHomeModel(sources).byKey.get("ws:acme-ws");
    menu = useRowMenu({ sources, openFull() {}, openQuestion() {}, overseerOn: false } as never);
    return null;
  };
  await onScreen(f.client, sources => createElement(Probe, { sources }), async () => {
    const choice = menu!.build(row!).flatMap(g => g.items).find(i => i.action === "later_ws")?.children?.find(c => c.arg === "tomorrow");
    assert.ok(choice, "the row menu offers Later → Tomorrow");
    await act(async () => { await menu!.pick(row!, choice); });
  });
  await f.restart();
  assert.deepEqual(f.calls, ["control"]);
  assert.ok((await f.stored()).snooze, "the workspace's Later is on disk");
  assert.doesNotMatch(await reopened(f.client), /1 of 1/);
});

test("Catch up: Later on a ready-to-merge workspace card keeps it out of the deck after a restart", async t => {
  const f = await worker(t, readyToMerge(), false);
  assert.deepEqual(needsYou(await f.stored()).map(i => i.kind), ["merge"], "the workspace asks for the merge");
  assert.ok(!(await f.rows()).some(r => r.needs), "its main agent asks for nothing");
  await laterTomorrow(f.client, /1 of 1.*Merge #1/);
  await f.restart();
  const again = await reopened(f.client);
  assert.doesNotMatch(again, /1 of 1/, `the card put off until tomorrow is dealt again. Calls to the worker: ${f.calls.join(", ") || "none"}; workspace snooze on disk: ${JSON.stringify((await f.stored()).snooze ?? null)}; agent rows: ${JSON.stringify(await f.rows())}. Screen`);
});
