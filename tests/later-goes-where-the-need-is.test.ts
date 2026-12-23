// Invariant 1231 (later-goes-where-the-need-is). A user reported it: Later on a merge card in Catch up counted the card
// as "for later" and sent an agent snooze the inbox ignores (the merge is the workspace's, its agent has no flag), so a
// refresh dealt the card again. These press the real buttons against a host that applies the real server rules.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { testQueryClient } from "./support/query-client";
import { sample } from "./support/sample-input";
import { until } from "./support/until";
import { workspace, pr, snapshot } from "./fixtures";
import { act, create, createElement, theme } from "./support/render";
import { buildHome } from "../shared/home";
import { deckCards, needsSource } from "../shared/catch-up";
import { laterTarget, needsYou } from "../shared/attention";
import { controlWorkspace } from "../server/agent-actions";
import type { State, Workspace } from "../shared/model";

type Node = { type: unknown; props: Record<string, unknown> };
type Renderer = { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
const native = await import("./support/native/plugin-client.mjs" as string) as { paseoHost: { set(api: unknown): void }; rpc: { reply: (name: string, input: unknown) => unknown } };
const handle = { status: "idle", pendingPermissions: [], current: () => null, refresh: async () => null, subscribe: () => () => {}, timeline: { refetch: async () => ({ entries: [] }) } };
native.paseoHost.set({ agents: { ref: () => handle, get: () => null, subscribe: () => () => {}, list: () => [] } });
const { listEntry } = await import("../shared/list");
const { inboxRowSchema } = await import("../shared/inbox");
const { createLiveStore } = await import("../client/live");
const { createInboxStore } = await import("../client/inbox-store");
const { createHomeExtras } = await import("../client/home-view");
const { createPaseoWorkspaces } = await import("../client/home-data");
const { setContextSource } = await import("../client/context-source");
const { contributeInboxCommands } = await import("../client/inbox");
const { pendingPatches, settlePatches } = await import("../client/pending-patches");
const { CatchUp } = await import("../client/catch-up");
const { QueryClientProvider } = await import("@tanstack/react-query");

const now = new Date().toISOString(); // real-clock: the choices are computed from it
const merge = (): Workspace => workspace({ id: "acme-ws-1", title: "Acme export", mainAgentId: "acme-main-1", updatedAt: now,
  prs: [pr({ key: "example/app#3", number: 3, snapshot: snapshot({ title: "Add the order export", reviewDecision: "APPROVED", graphiteMergeStatus: "READY_TO_MERGE" }) })] });
const flaggedRow = inboxRowSchema.parse({ ...(sample(inboxRowSchema) as object), snooze: null, signedOffAt: null, agentId: "acme-main-1", workspaceId: "acme-ws-1", title: "Export agent", workspaceTitle: "Acme export", status: "idle",
  needs: { reasons: [{ reason: "finished", at: now, detail: "Asked a decision", dedupeKey: "f1" }], since: now }, brief: { kind: "decision", source: "agent", state: "open", ask: "Which encoding?", at: now } });
const empty = (schema: unknown) => { const clear = (v: unknown): unknown => Array.isArray(v) ? [] : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clear(x)])) : v; return clear(sample(schema)); };

/** A host that keeps its state as the worker does: `follow.control` is `controlWorkspace`; the inbox snoozes only a flag. */
function host(rows: unknown[] = [], refuse = false) {
  const state = { version: 1, workspaces: [merge()] } as State;
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  const reply = (name: string, input: Record<string, unknown> = {}, output?: unknown) => {
    if (name === "follow.list") return { workspaces: state.workspaces.map(w => listEntry(w as never)), error: null, revision: calls.length + 1, full: true, removed: [] };
    if (name === "follow.inbox-list") return { etag: `e${calls.length}`, enabled: true, firstRun: false, batchUndo: null, signOffs: 0, error: null, overseer: null, unsorted: null, rows };
    if (name === "follow.get") return { workspace: state.workspaces[0], revision: 1, error: null };
    if (name === "follow.control") { calls.push({ name, input }); if (refuse) throw new Error("Couldn't save"); return controlWorkspace(state, input as never, Date.now()); }
    if (name === "follow.inbox-act") { calls.push({ name, input }); return { results: [] }; }
    if (name === "follow.priorities") return { items: [] };
    if (name.endsWith(".read")) return { status: "ready", revision: "r1", values: {} };
    return output ? empty(output) : {};
  };
  native.rpc.reply = (name, input) => reply(name, input as never);
  const page = async () => ({ entries: [], pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } });
  const client = {
    rpc: async (contract: { name: string; output?: unknown }, input?: Record<string, unknown>) => reply(contract.name, input, contract.output),
    paseo: { agents: { subscribe: () => () => undefined, list: page, ref: () => null, get: () => null }, workspaces: { subscribe: () => () => undefined, list: page } },
    addSidebarHeaderItem: () => () => undefined,
  } as never;
  /** The deck a refresh deals, from what the host saved. */
  const deck = (at = Date.now()) => deckCards({ model: buildHome({ rows: [], tracked: state.workspaces, paseo: [], now: at }), ...needsSource([], id => state.workspaces.find(w => w.id === id) as never, at) });
  return { client, calls, state, deck };
}

const words = (n: Node) => [n.props.children].flat(9).filter(x => typeof x === "string" || typeof x === "number").join("");
const textOf = (r: Renderer) => r.root.findAll(n => n.type === "Text").map(words).filter(Boolean).join(" | ");
async function pressLater(h: ReturnType<typeof host>, body: (r: Renderer, press: (label: RegExp) => Promise<void>, shown: (t: RegExp) => Promise<void>) => Promise<void>) {
  const live = createLiveStore(h.client), inbox = createInboxStore(h.client), extras = createHomeExtras(h.client);
  setContextSource(extras);
  const briefDeps = { signOff() {}, openNext() {}, openAgent() {}, workspace: (id: string) => live.get(id), openPanel() {}, row: () => null, noteDone() {}, endDone() {}, holdAnswered() {} };
  const orig = console.error, warn = console.warn; console.error = () => {}; console.warn = () => {};
  let r: Renderer | undefined;
  try {
    await until(() => live.all().length > 0, "the first list");
    await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(CatchUp, { theme, compact: true, deps: { sources: { inbox, live, paseo: createPaseoWorkspaces(h.client), extras }, briefDeps, openHome() {}, openPanel() {} }, navigation: undefined, onExit() {} } as never))); });
    const shown = (t: RegExp) => until(async () => { await act(async () => { await new Promise(res => setTimeout(res, 0)); }); return t.test(textOf(r!)); }, `the screen reads ${t}`);
    const press = async (label: RegExp) => {
      const at = r!.root.findAll(n => typeof n.props.onPress === "function" && label.test(String(n.props.accessibilityLabel ?? n.props.title ?? "")))[0];
      assert.ok(at, `no ${label} on ${textOf(r!)}`);
      await act(async () => { (at.props.onPress as () => void)(); });
    };
    await shown(/1 of 1/);
    await body(r!, press, shown);
  } finally { r?.unmount(); settlePatches(Object.keys(pendingPatches())); live.stop(); inbox.stop(); await extras.stop(); console.error = orig; console.warn = warn; }
}

test("Later on a merge card puts off the workspace's need, so a refresh deals no card until its time", async () => {
  const h = host();
  assert.deepEqual(h.deck().map(c => c.item?.kind), ["merge"]);
  await pressLater(h, async (_r, press, shown) => { await press(/^Later$/); await press(/^Tomorrow/); await shown(/1 for later/); });
  assert.deepEqual(h.calls.map(c => c.name), ["follow.control"], "the workspace's own Later, never an agent snooze the inbox drops");
  assert.deepEqual(h.deck(), [], "the merge card stays put off");
  assert.equal(h.deck(Date.now() + 3 * 86_400_000).length, 1, "and comes back at its time");
});

test("Later on a card whose agent has a flag still puts off the agent's row", async () => {
  const h = host([flaggedRow]);
  await pressLater(h, async (_r, press, shown) => { await press(/^Later$/); await press(/^Tomorrow/); await shown(/1 for later/); });
  assert.deepEqual(h.calls.map(c => [c.name, c.input.action]), [["follow.inbox-act", "snooze"]]);
});

test("a Later the host refuses isn't counted as for later", async () => {
  const h = host([], true);
  await pressLater(h, async (_r, press, shown) => { await press(/^Later$/); await press(/^Tomorrow/); await shown(/1 skipped/); });
  assert.equal(h.deck().length, 1);
});

test("the Later command in a workspace-only ask's chat puts off the workspace's need", async () => {
  const h = host();
  const live = createLiveStore(h.client), inbox = createInboxStore(h.client);
  const items = new Map<string, { onSelect(ctx: unknown): void }>();
  const client = Object.assign(Object.create(h.client as object), { addCommandCenterItem: (i: { id: string; onSelect(ctx: unknown): void }) => { items.set(i.id, i); return () => {}; }, addSlashCommand: () => () => {} });
  const off = contributeInboxCommands(client, inbox, live, () => {});
  try {
    await until(() => live.all().length > 0, "the first list");
    items.get("inbox-later")!.onSelect({ agent: { id: "acme-main-1" }, workspace: { id: "acme-ws-1" } });
    await until(() => h.calls.length > 0, "the Later's request");
    assert.deepEqual(h.calls.map(c => c.name), ["follow.control"]);
    assert.deepEqual(h.deck(), []);
  } finally { (off as unknown as (() => void) | undefined)?.(); settlePatches(Object.keys(pendingPatches())); live.stop(); inbox.stop(); }
});

test("laterTarget: the flag first, the workspace's own row next, else nothing to put off", () => {
  const w = merge(), needs = needsYou(w);
  assert.equal(laterTarget({ key: "agent:acme-main-1" }, flaggedRow, w, needs), "agent");
  assert.equal(laterTarget({ key: "ws:acme-ws-1" }, null, w, needs), "workspace");
  assert.equal(laterTarget({ key: "agent:acme-helper" }, null, w, needs), null, "another agent's row never puts off the workspace");
  assert.equal(laterTarget({ key: "ws:acme-ws-1" }, null, w, []), null, "an answer to read has no Later");
});

test("every surface's Later takes the one path, or sits on an agent's own flag", () => {
  const dir = new URL("../client/", import.meta.url);
  const direct = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(f => /\.tsx?$/.test(f) && /\binbox\.snooze\(|\bstore\.snooze\(/.test(readFileSync(new URL(f, dir), "utf8")));
  // home.tsx's pane and pill.tsx draw Later only for a flagged agent (`paneButtons`, `flagged &&`); fleet.ts routes the store.
  assert.deepEqual(direct.sort().filter(f => f !== "fleet.ts"), ["home.tsx", "pill.tsx", "row-actions.ts"]);
});
