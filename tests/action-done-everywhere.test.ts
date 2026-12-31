// Needs-you rows item 7 (invariant 249, one-ask-reads-the-same-everywhere): an Action card has its Done on every
// surface. Home's detail pane and Catch up passed `embedded`, which also dropped the card's moves (a leftover from Home's
// old Overview pane, 0889c016, which had its own action bar), so "Check the reminder emails after #12" had no Done there
// while the workspace tab's card and the chat's had one. The real BriefCard under the native stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { briefSchema } from "../shared/brief";
import { clock, workspace } from "./fixtures";
import { act, colors, create, createElement } from "./support/render";

type Node = { type: unknown; props: Record<string, any>; children: unknown[]; parent: Node | null };
type Rendered = { root: Node & { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
const { BriefCard } = await import("../client/brief");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };

const at = new Date(clock).toISOString();
const w = workspace({});
const b = briefSchema.parse({ id: "brief:a1", source: "agent", kind: "action", ask: "Check the reminder emails in production after #1", at, workspaceId: w.id, questionIds: [], decisions: [],
  moves: [{ kind: "done", label: "Done", prKey: null, url: null, agentId: null }] });
rpc.reply = name => name === "follow.inbox-brief" ? { brief: b } : null;
const clients: QueryClient[] = [];
test.after(() => { for (const c of clients) c.clear(); });
const deps = { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => w };

async function done(props: Record<string, unknown>): Promise<number> {
  let r!: Rendered;
  const orig = console.error; console.error = () => {};
  try { await act(async () => { r = create(createElement(QueryClientProvider, { client: clients[clients.push(testQueryClient({ defaultOptions: { queries: { retry: false } } })) - 1] }, createElement(BriefCard, { item: { data: b }, theme: { colors }, layout: { compact: false }, agentId: "main-agent", deps, ...props }))); }); }
  finally { console.error = orig; }
  try { return r.root.findAll(n => typeof n.type === "string" && typeof n.props.onPress === "function" && /^Done\b/.test(String(n.props.accessibilityLabel ?? ""))).length; }
  finally { await act(() => r.unmount()); }
}

test("7: an Action card has one Done in the chat, the workspace tab, Home's pane and Catch up", async () => {
  assert.equal(await done({}), 1, "the chat's card");
  assert.equal(await done({ bare: true }), 1, "the workspace tab's Needs you block");
  assert.equal(await done({ embedded: true, bare: true }), 1, "Home's detail pane (1280 and 390)");
  assert.equal(await done({ embedded: true }), 1, "Catch up's card");
});

test("a-running-command-needs-nobody: the card's kind is amber while it asks, quiet while its command only runs", async () => {
  const amber = async (over: object) => {
    let r!: Rendered; const data = { ...b, flagged: true, command: "npm run dev", ...over }; rpc.reply = name => name === "follow.inbox-brief" ? { brief: data } : null;
    await act(async () => { r = create(createElement(QueryClientProvider, { client: clients[clients.push(testQueryClient({ defaultOptions: { queries: { retry: false } } })) - 1] }, createElement(BriefCard, { item: { data }, theme: { colors: hues }, layout: { compact: false }, agentId: "main-agent", deps, bare: true }))); });
    try { const kind = r.root.findAll(n => n.type === "Text" && n.props.children === "Action")[0]!, style = Object.assign({}, ...[n(kind)].flat(3)) as { color: string }; return style.color === hues.statusWarning; }
    finally { await act(() => r.unmount()); }
  };
  const hues = new Proxy(colors as Record<string, string>, { get: (t, k) => k === "statusWarning" ? "#c08a2b" : t[k as string] });
  const n = (x: Node) => x.props.style as object, running = { terminal: "t1", at };
  assert.deepEqual([await amber({}), await amber({ running }), await amber({ running: { ...running, asks: true } }), await amber({ ran: { code: 1, ms: 1_000, at } })], [true, false, true, true]);
});
