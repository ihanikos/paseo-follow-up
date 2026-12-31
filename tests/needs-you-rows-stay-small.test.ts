// nothing-opens-itself-in-needs-you (docs/needs-you.md). 2026-12-28, the developer, with the sidebar full of the weekly
// archive review: "this is too interrupting in the sidebar, make it be a regular one row notification that I can expand
// or dismiss, but not like this by default, it just takes up the whole sidebar". Everything Needs you can hold is drawn
// here closed, with its longest words, at every width it has: none is taller than two workspace rows. A new kind of
// row, or a new list on an item, fails the last tests until it is in THINGS. Every string is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme } from "./support/render";
import { rowHeight } from "./support/row-height";
import { clock, workspace, pr, snapshot } from "./fixtures";
import { alertSchema, ROW_DETAIL_MAX, type Alert } from "../shared/alerts";
import { approvalAlert } from "../shared/approvals";
import { DEPLOY_CHECK_KEY } from "../shared/deploy-wait";
import { buildHome } from "../shared/home";
import { backlogLine, backlogTitle } from "../shared/list-entries";
import { secretRowKey } from "../shared/secret-requests";
import { INVITE_DETAIL, INVITE_KEY, INVITE_TITLE, SOURCES_OFF_DETAIL, SOURCES_OFF_KEY, SOURCES_OFF_TITLE } from "../shared/source-setup";
import type { ReviewRow, ReviewView } from "../shared/archive-review";

const { AlertRows } = await import("../client/alert-rows");
const { NobodyRows } = await import("../client/brief-since");
const { NeedsRow } = await import("../client/needs-row");
const { HomeList } = await import("../client/home-list");
const { SetupOffer } = await import("../client/onboarding");

/** Where Needs you is drawn: the sidebar view, a phone, Home beside the sidebar and the Assistant, Home alone. */
const PLACES = [
  { name: "sidebar", width: 300, compact: false, stacked: true }, { name: "phone", width: 390, compact: true, stacked: true },
  { name: "narrow Home", width: 470, compact: false, stacked: false },
  { name: "Home", width: 1200, compact: false, stacked: false },
] as const;
type Place = (typeof PLACES)[number];

const at = new Date(clock).toISOString();
const say = (n: number) => "Read the invoices the importer left behind and send the ones it could not match again. ".repeat(20).slice(0, n).trim();
const alert = (over: Partial<Alert> = {}): Alert => ({ source: "acme-sync", key: "k", title: say(120), detail: say(240), severity: "warning", since: at, expiresAt: at, failed: null, workspaceId: null, agentId: null, action: null, canReply: true, ...over }) as Alert;
const action = (over: object = {}) => ({ label: "Sign in again", plugin: "acme-sync", rpc: "acme.fix", ...over }) as never;
const row = (i: number, verdict: ReviewRow["verdict"]): ReviewRow => ({ workspaceId: `w${i}`, title: say(80), verdict, line: say(200), state: "open", note: null, agentId: `a${i}` });
const review = (over: Partial<ReviewView> = {}) => alert({ source: "follow-up", key: "archive-review", title: "Archive review", detail: null, review: { id: "r1", state: "done", when: "Mon 09:00", at, count: 30, read: 30, later: 4, reason: null,
  rows: Array.from({ length: 30 }, (_, i) => row(i, i < 12 ? "proven" : i < 22 ? "loose_ends" : "cant_prove")), ...over } });
const task = (i: number) => ({ workspaceId: "w1", workspaceTitle: say(80), obligationId: `t${i}`, revision: 1, title: say(200), quietDays: 20 });
const ask = (i: number) => ({ id: `q${i}`, workspaceId: "w1", agentId: null, questionId: `Q${i}`, title: say(200), where: say(200) });
const old = (over: object) => alert({ source: "follow-up", key: "still-needed", title: "40 tasks and 9 asks: still needed?", detail: "No change for 14+ days. Keep the ones you still want.", ...over });

/** Each item AlertRows can be handed, closed, at its longest. */
const ALERTS: Record<string, Alert> = {
  "another plugin's item": alert({ action: action() }),
  "a critical item whose button failed": alert({ severity: "critical", action: action(), failed: { at, text: say(300) } }),
  "an item with a field": alert({ action: action({ field: { name: "v", label: "Code", placeholder: "Paste the code" } }) }),
  "an item with an agent": alert({ agentId: "a1" }),
  "a secret request": alert({ source: "follow-up", key: secretRowKey("r1abcdef"), detail: say(ROW_DETAIL_MAX), action: action({ field: { name: "value", label: "ACME_TOKEN", placeholder: "Paste the value", secret: true, submitLabel: "Write" } }) }),
  "the deploy check": alert({ source: "follow-up", key: DEPLOY_CHECK_KEY, detail: say(ROW_DETAIL_MAX) }),
  "an approval": approvalAlert({ id: "p1", what: say(119), from: say(200), agentId: "a1", agentTitle: "Build agent", since: at, expiresAt: at, failed: say(300) } as never),
  "the sources invite": alert({ source: "follow-up", key: INVITE_KEY, title: INVITE_TITLE, detail: INVITE_DETAIL, action: action({ label: "Set up" }), canReply: false }),
  "Sources off since an update": alert({ source: "follow-up", key: SOURCES_OFF_KEY, title: SOURCES_OFF_TITLE, detail: SOURCES_OFF_DETAIL, action: action({ label: "Turn on" }), canReply: false }),
  "the archive review": review(),
  "a failed archive review": review({ state: "failed", reason: say(300), rows: [] }),
  "old tasks": old({ tasks: Array.from({ length: 40 }, (_, i) => task(i)) }),
  "old asks": old({ asks: Array.from({ length: 9 }, (_, i) => ask(i)) }),
};
const noop = () => {};
const issue = { key: "EX-7", title: say(120), url: null, due: null, raisedTo: 1, at, reasons: [{ from: "queue", line: say(200), source: "Linear queue", note: null }], canReply: true };
/** Everything drawn in Needs you's slots, by the component that draws it. */
const THINGS: Record<string, (p: Place) => [string, unknown][]> = {
  AlertRows: p => Object.entries(ALERTS).map(([name, a]) => [name, createElement(AlertRows, { theme, compact: p.compact, stacked: p.stacked, alerts: [a], onDismissed: noop, openAgent: noop, openShipping: noop, titleOf: () => null })]),
  NobodyRows: p => p.name === "sidebar" ? [] : [["a raised issue", createElement(NobodyRows, { theme, compact: p.compact, data: { needs: [issue], timeZone: "UTC", revision: "1" }, onDismissed: noop })]],
  NeedsRow: p => [["a fresh install's backlog", createElement(NeedsRow, { theme, compact: p.compact, stacked: p.stacked, icon: "Send", color: "#888", title: backlogTitle(120), line: backlogLine(40), lines: 2, open: false, onPress: noop })]],
  SetupOffer: p => p.name === "sidebar" ? [] : [["the setup offer", createElement(SetupOffer, { theme, compact: p.compact, view: { offer: true } })]],
};

/** Those that stand for a list: one row. */
const LISTS = new Set(["the archive review", "a failed archive review", "old tasks", "old asks", "a fresh install's backlog"]);
/** Drawn in the setup offer's shape: two lines and a chevron or an x. */
const SAME_ROW: Record<string, true> = { FinishSetupLine: true };

const measure = async (el: unknown, width: number) => {
  let r!: ReturnType<typeof create>; const kept = console.error; console.error = noop;
  try { await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, el)); }); } finally { console.error = kept; }
  try {
    // The width a real screen reports, so a row that goes narrow by itself does.
    await act(async () => { for (const n of r.root.findAll(n => typeof n.type === "string" && typeof n.props.onLayout === "function")) n.props.onLayout({ nativeEvent: { layout: { width, height: 0, x: 0, y: 0 } } }); });
    return Math.round(rowHeight(r.toJSON(), width));
  } finally { await act(async () => { r.unmount(); }); }
};
const list = (p: Place, n: number) => {
  const now = clock, tracked = Array.from({ length: n }, (_, i) => workspace({ id: `w${i}`, title: say(60), questions: [{ id: `Q${i}`, title: say(60), question: say(90), options: [{ letter: "A", label: "An hour" }, { letter: "B", label: "A day" }], askedBy: "main-1", at, via: "ask" }] as never, prs: [pr({ key: `example/app#${i + 1}`, number: i + 1, snapshot: snapshot({ title: "Retry the import" }) })] }));
  const model = buildHome({ rows: [], tracked, paseo: [], now });
  assert.equal(model.needs, n, "each one needs the developer");
  return createElement(HomeList, { model, theme, dense: p.stacked, touch: p.compact, selectedKey: null, menu: { build: () => [] }, onSelect: noop, onChip: noop });
};
/** How tall two workspace rows are there: a title, what it needs and its answers. */
const twoRows = async (p: Place) => 2 * (await measure(list(p, 2), p.width) - await measure(list(p, 1), p.width));

for (const p of PLACES) test(`nothing-opens-itself-in-needs-you: closed, nothing is over two workspace rows (${p.name}, ${p.width} px)`, async () => {
  const most = await twoRows(p), tall: string[] = [];
  assert.ok(most > 80 && most < 400, `two rows measure ${most}`);
  for (const f of Object.values(THINGS)) for (const [name, el] of f(p)) {
    const h = await measure(el, p.width);
    assert.ok(h >= 30, `${name} is drawn (${h})`);
    // A list is one row until it is opened; a single ask may take two, with its field and its reason.
    if (h > (LISTS.has(name) ? most / 2 : most)) tall.push(`${name}: ${h} of ${LISTS.has(name) ? most / 2 : most}`);
  }
  assert.deepEqual(tall, []);
});

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
test("nothing-opens-itself-in-needs-you: whatever is put in Needs you's slots is measured above", () => {
  for (const f of ["client/home.tsx", "client/sidebar-view.tsx"]) {
    const src = read(f), drawn = new Set<string>();
    for (const slot of ["raised", "suggested", "afterNeeds"]) {
      const at = src.search(new RegExp(`^\\s*${slot}=\\{`, "m")); if (at < 0) continue;
      let depth = 0, end = src.indexOf("{", at);
      for (; end < src.length; end++) { if (src[end] === "{") depth++; else if (src[end] === "}" && --depth === 0) break; }
      // `askDeps` draws inside the opened Still needed? row.
      for (const m of src.slice(at, end).replace(/askDeps=[^]*$/, x => x.slice(x.lastIndexOf("}} />") + 5)).matchAll(/<([A-Z]\w+)/g)) drawn.add(m[1]!);
    }
    assert.ok(drawn.has("AlertRows"), f);
    const missing = [...drawn].filter(name => !THINGS[name] && !SAME_ROW[name]);
    assert.deepEqual(missing, [], `${f}: add it to THINGS, closed and with its longest words`);
  }
  assert.match(read("client/home-list.tsx"), /case "backlog": return <NeedsRow /);
  assert.match(read("client/home-list.tsx"), /case "raised": return <>\{raised\}<\/>;\n\s*case "suggested": return <>\{suggested\}<\/>;/);
});

test("nothing-opens-itself-in-needs-you: a list an item can carry has its closed row here", () => {
  // What a plugin or the worker may put on an item. Lists and objects are what could open into many rows.
  const plain = ["source", "key", "workspaceId", "agentId", "title", "detail", "severity", "action", "since", "expiresAt", "failed", "canReply", "repliedAt"];
  const more = Object.keys((alertSchema as unknown as { shape: object }).shape).filter(k => !plain.includes(k));
  for (const k of more) assert.ok(Object.values(ALERTS).some(a => a[k as keyof Alert]), `${k}: add an item that carries it to ALERTS`);
  assert.deepEqual(more.sort(), ["asks", "review", "tasks"]);
});
