// New's dialog (client/new.tsx) under the strict native stand-in (client-renders-under-native-rules): the phone's list
// screen and preview, the sheet closing on a pick with a toast that follows the dispatch (starting, started, failed); and new-reads-nothing-while-closed (a closed New
// makes no request). Fixtures are fictional (ACME, acme/web).
import test from "node:test";
import assert from "node:assert/strict";
import { until } from "./support/until";
import { act, colors, create, createElement, theme } from "./support/render";

type Node = { type: unknown; props: Record<string, unknown> };
const { rpcCalls, rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpcCalls: { name: string; input: Record<string, unknown> }[]; rpc: { reply: (name: string, input: unknown) => unknown } };
const { NewHost, NewDialog, DispatchRows, openNew, closeNew } = await import("../client/new");

const phone = { compact: true } as never;

const issue = { id: "u-142", key: "ACME-142", title: "Retry failed charges", state: "In Progress", stateType: "started", priority: null, updatedAt: new Date().toISOString(), team: "ACME", teamName: null, url: null, assigneeIsMe: true, branchName: "alice/acme-142-retry", description: null };
const plan = {
  source: { kind: "linear", key: "ACME-142", title: "Retry failed charges", url: null, body: "Charges that fail are never retried.", team: "ACME", repo: null, number: null, branchHint: null, state: "In Progress", read: true },
  action: { id: "pr", name: "Create PR" }, actions: [{ id: "pr", name: "Create PR", icon: "git-pull-request", description: "" }, { id: "plan", name: "Plan as artifact", icon: "file-text", description: "" }, { id: "investigate", name: "Investigate", icon: "search", description: "" }],
  where: { projectId: "web", projectName: "acme/web", how: "learned", reason: "9 ACME workspaces started here", guess: false, candidates: [] },
  base: { name: "main", reason: "The repository's default branch" }, branch: "alice/acme-142-retry", title: "ACME-142 Retry failed charges", workspace: "worktree", takesWorktree: true,
  agent: "Claude", agentPick: { picked: { provider: "claude", mode: "bypassPermissions" }, isDefault: true }, instructions: "Work on ACME-142.", hash: "h", existing: null, blockers: [],
};
const record = (over: Record<string, unknown>) => ({ id: "d1", at: new Date().toISOString(), by: "developer", source: { kind: "linear", key: "ACME-142", title: "Retry failed charges", url: null }, actionId: "pr", actionName: "Create PR", projectId: "web", projectName: "acme/web", workspace: "worktree", base: "main", branch: "acme-142", prNumber: null, title: "ACME-142 Retry failed charges", agentLabel: "Claude", agent: null, promptHash: "h", prompt: null, state: "queued", step: null, workspaceId: null, agentId: null, error: null, leftBehind: null, attempts: 0, nextTryAt: null, undoUntil: null, ...over });

let records: unknown[] = [];
let recordsFail = 0; let recordsHang = 0;
rpc.reply = (name: string) => {
  if (name === "follow.dispatch-records" && recordsHang > 0) { recordsHang--; return new Promise(() => {}); }
  if (name === "follow.dispatch-records" && recordsFail > 0) { recordsFail--; throw new Error("Follow-up is busy"); }
  if (name === "follow.dispatch-sources") return { linear: { status: "ok", issues: [issue], at: Date.now(), more: false }, routes: { "ACME-142": { project: "acme/web", guess: false, existing: null } }, recent: [] };
  if (name === "follow.dispatch-preview") return plan;
  if (name === "follow.dispatch") return { dispatchId: "d1", record: record({}), plan };
  if (name === "follow.dispatch-records") return { records };
  return {};
};

async function render(el: unknown) {
  let r: ReturnType<typeof create> | undefined; let error: unknown = null;
  const orig = console.error; console.error = () => {};
  try { await act(async () => { r = create(el); }); await act(async () => { await new Promise(res => setTimeout(res, 20)); }); } catch (e) { error = e; } finally { console.error = orig; }
  return { r: r!, error };
}
const press = async (n: Node) => { await act(async () => { (n.props.onPress as () => void)(); await new Promise(res => setTimeout(res, 20)); }); };
const byLabel = (r: Awaited<ReturnType<typeof render>>["r"], label: string | RegExp) => r.root.findAll(n => typeof n.type === "string" && typeof n.props.accessibilityLabel === "string" && (typeof label === "string" ? n.props.accessibilityLabel === label : label.test(n.props.accessibilityLabel as string)));

test("closed, New makes no request: a host with nothing open renders nothing and reads nothing", async () => {
  closeNew(); rpcCalls.length = 0;
  const { r, error } = await render(createElement(NewHost, { theme, layout: phone }));
  assert.equal(error, null);
  assert.equal(r.root.findAll(n => n.props.role === "dialog").length, 0);
  await act(async () => { await new Promise(res => setTimeout(res, 50)); });
  assert.deepEqual(rpcCalls, [], "no RPC while New is closed");
  r.unmount();
});

test("open on a phone: the list screen with its bar, then the preview, under the phone's rules; one list read and one preview", async t => {
  rpcCalls.length = 0;
  const { r, error } = await render(createElement(NewHost, { theme, layout: phone }));
  t.after(() => { closeNew(); r.unmount(); });
  await act(async () => { openNew(); await new Promise(res => setTimeout(res, 30)); });
  await act(async () => { await new Promise(res => setTimeout(res, 30)); });
  assert.equal(error, null, `crashed on a phone: ${(error as Error)?.message}`);
  assert.equal(r.root.findAll(n => n.props.role === "dialog" && typeof n.type === "string").length, 1);
  assert.deepEqual(rpcCalls.map(c => c.name), ["follow.dispatch-sources", "follow.dispatch-preview"]);
  assert.ok(byLabel(r, /^ACME-142 Retry failed charges/).length, "the issue row");
  assert.ok(byLabel(r, "Create PR").length, "the bar's primary");
  await press(byLabel(r, /^ACME-142 Retry failed charges/)[0]);
  assert.ok(byLabel(r, /^Project: acme\/web/).length, "the preview's Project chip");
  assert.ok(byLabel(r, /^Agent Claude · bypassPermissions/).length, "the agent and its mode are on screen before the click");
});

const { toastsNow, dismissToast } = await import("../client/toast-store");
const { onDispatchSettled } = await import("../client/dispatch-toast");
/** Lets the follow's beat and React run; `ms` is the window when time itself is the point (a read that must not end it). */
const settle = async (ms = 0) => { await act(async () => { await new Promise(res => setTimeout(res, ms)); }); };
const clearToasts = () => { for (const t of [...toastsNow()]) dismissToast(t.id); };
const toastText = () => toastsNow().map(t => [t.tone, t.message, t.actions.map(x => x.label)]);
const created = () => record({ state: "created", workspaceId: "ws-1", agentId: "a-1", undoUntil: new Date(Date.now() + 600_000).toISOString() });

for (const layout of [{ name: "phone", l: phone }, { name: "desktop", l: { compact: false } as never }]) {
  test(`${layout.name}: picking an action closes Dispatch at once; a toast follows it from Starting to Started (Open workspace, Undo)`, async () => {
    clearToasts(); records = [record({ state: "creating" })];
    let closed = 0; const opened: string[] = [];
    let settledCalls = 0; const off = onDispatchSettled(() => { settledCalls++; });
    const { r, error } = await render(createElement(NewDialog, { request: {}, theme, layout: layout.l, onClose: () => { closed++; }, navigation: { openWorkspace: (i: { workspaceId: string }) => opened.push(i.workspaceId) } }));
    assert.equal(error, null, `${layout.name}: ${(error as Error)?.message}`);
    await press(byLabel(r, /^Create PR/)[0]);
    assert.equal(closed, 1, "the sheet closes as soon as the dispatch is accepted, before it finishes");
    r.unmount();
    assert.deepEqual(toastText(), [["info", "Starting ACME-142…", []]]);
    records = [created()];
    await until(async () => { await settle(); return toastsNow().some(t => t.tone === "success"); }, "Started");
    assert.deepEqual(toastText(), [["success", "Started ACME-142", ["Open workspace", "Undo"]]], "one toast, updated in place");
    assert.equal(settledCalls, 1, "Home hears once that the dispatch settled (its row re-reads on a Paseo without feeds)");
    toastsNow()[0].actions[0].onPress();
    assert.deepEqual(opened, ["ws-1"]);
    off(); clearToasts();
  });
}

test("a failed dispatch's toast says why with its remedy, which reopens Dispatch on the source with that field open", async () => {
  clearToasts(); closeNew(); records = [record({ state: "starting", workspaceId: "ws-1" })];
  const { r } = await render(createElement(NewDialog, { request: {}, theme, layout: phone, onClose: () => {} }));
  await press(byLabel(r, "Create PR")[0]);
  r.unmount();
  records = [record({ state: "failed", error: "Provider claude isn't available.", leftBehind: "The workspace was archived again; nothing is left behind." })];
  await until(async () => { await settle(); return toastsNow().some(t => t.tone === "warning"); }, "the failure toast");
  assert.deepEqual(toastText(), [["warning", "ACME-142 didn't start: Provider claude isn't available.", ["Change agent"]]]);
  const { newRequestNow } = await import("../client/new");
  toastsNow()[0].actions[0].onPress();
  assert.deepEqual([newRequestNow()?.source, newRequestNow()?.reopen], ["ACME-142", "agent"]);
  closeNew(); clearToasts();
});

test("a failed, hung or unchanged record read doesn't end the toast's polling: it still reaches Started; then nothing reads", async () => {
  clearToasts(); records = [record({ state: "creating" })]; recordsHang = 1; recordsFail = 1;
  const { r } = await render(createElement(NewDialog, { request: {}, theme, layout: phone, onClose: () => {} }));
  await press(byLabel(r, "Create PR")[0]);
  r.unmount();
  await settle(3200);
  assert.deepEqual(toastText(), [["info", "Starting ACME-142…", []]], "still starting after a hung, a failed and an unchanged read");
  records = [created()];
  await until(async () => { await settle(); return toastsNow().some(t => t.tone === "success"); }, "Started");
  rpcCalls.length = 0;
  await settle(2200);
  assert.deepEqual(rpcCalls, [], "new-reads-nothing-while-closed: once the dispatch has settled, nothing reads");
  clearToasts();
});

test("Home's row never toasts a dispatch the toast already follows", async () => {
  clearToasts(); records = [record({ state: "creating" })];
  const d = await render(createElement(NewDialog, { request: {}, theme, layout: phone, onClose: () => {} }));
  await press(byLabel(d.r, "Create PR")[0]);
  d.r.unmount();
  const rows = await render(createElement(DispatchRows, { theme, compact: true, records: [record({ state: "creating" })] }));
  records = [created()];
  await act(async () => { rows.r.update(createElement(DispatchRows, { theme, compact: true, records: [created()] })); });
  await until(async () => { await settle(); return toastsNow().some(t => t.tone === "success"); }, "Started");
  await settle(50);
  assert.equal(toastsNow().filter(t => /Started/.test(t.message)).length, 1, "one Started toast, not two");
  rows.r.unmount(); clearToasts();
});

test("Home's dispatch rows render under the phone's rules and offer Undo only inside the window", async () => {
  const { r, error } = await render(createElement(DispatchRows, { theme, compact: true, records: [record({ id: "a", state: "created", workspaceId: "ws-1", undoUntil: new Date(Date.now() + 300_000).toISOString() }), record({ id: "b", state: "creating" })] }));
  assert.equal(error, null);
  assert.equal(byLabel(r, /^Undo /).length, 1);
  r.unmount();
});

test("on a phone an action's name is never cut: the alternates' rows wrap and no button is squeezed below its name", async () => {
  const { ActionRow } = await import("../client/action-row");
  const btn = (id: string, name: string) => ({ id, name, icon: "file-text", key: null });
  const bars = [
    { kind: "existing", workspaceId: "ws-1", title: "ACME-142 Retry failed charges", others: [btn("plan", "Plan as artifact"), btn("investigate", "Investigate")], more: [btn("open", "Just open")], disabled: null },
    { kind: "actions", primary: btn("pr", "Create PR"), second: btn("plan", "Plan as artifact"), more: [btn("investigate", "Investigate")], disabled: null },
  ];
  for (const bar of bars) {
    const { r, error } = await render(createElement(ActionRow, { bar, c: colors, compact: true, onAction: () => {}, onOpen: () => {} }));
    assert.equal(error, null, `${bar.kind}: ${(error as Error)?.message}`);
    const flat = (s: unknown): Record<string, unknown> => Object.assign({}, ...[typeof s === "function" ? s({}) : s].flat(Infinity).filter(Boolean));
    for (const b of r.root.findAll(n => n.props.accessibilityRole === "button")) assert.notEqual(flat(b.props.style).flexBasis, 0, `${bar.kind}: ${b.props.accessibilityLabel} isn't squeezed to a share of the row`);
    const rows = r.root.findAll(n => typeof n.type === "string" && flat(n.props.style).flexDirection === "row" && (n as unknown as { findAll(f: (m: Node) => boolean): Node[] }).findAll(m => m.props.accessibilityRole === "button").length > 1);
    assert.ok(rows.length, `${bar.kind}: a row holds the alternates`);
    for (const row of rows) assert.equal(flat(row.props.style).flexWrap, "wrap", `${bar.kind}: the alternates' row wraps`);
    r.unmount();
  }
});

test("typing never blanks the preview: the last one stays until the next arrives, and nothing re-mounts per keystroke", async t => {
  rpcCalls.length = 0;
  const desktop = { compact: false } as never;
  const { r, error } = await render(createElement(NewDialog, { request: { token: 1, source: null }, theme, layout: desktop, onClose: () => undefined }));
  t.after(() => r.unmount());
  assert.equal(error, null);
  const field = () => r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityLabel === "Task" && typeof n.props.onChangeText === "function")[0];
  const type = async (text: string, wait: number) => { await act(async () => { (field().props.onChangeText as (v: string) => void)(text); await new Promise(res => setTimeout(res, wait)); }); };
  await type("Make the invoice page faster", 300); await act(async () => { await new Promise(res => setTimeout(res, 300)); });
  assert.ok(byLabel(r, /^Project: acme\/web/).length, "the first preview is up");
  const words = " for accounts with many invoices";
  let blank = 0;
  for (let i = 1; i <= words.length; i += 4) {
    await type("Make the invoice page faster" + words.slice(0, i), 15);
    if (!byLabel(r, /^Project: acme\/web/).length || byLabel(r, "Reading the source").length) blank++;
  }
  assert.equal(blank, 0, "every keystroke kept the preview on screen");
  await act(async () => { await new Promise(res => setTimeout(res, 400)); });
  const previews = rpcCalls.filter(c => c.name === "follow.dispatch-preview").length;
  assert.ok(previews <= 3, `typing asks for the preview once it settles, not per keystroke (${previews})`);
});

test("D-P2-1: on a phone, an unknown project is asked in the dock on the list screen, and a chip there picks it", async () => {
  const ambiguous = { ...plan, where: { projectId: null, projectName: null, how: "ambiguous", reason: "Which project for ACME? Your pick is saved for ACME.", guess: false, candidates: [{ id: "web", name: "acme/web", lastUsed: false }, { id: "app", name: "acme/app", lastUsed: false }] } };
  const before = rpc.reply;
  const asked: Record<string, unknown>[] = [];
  rpc.reply = (name: string, input?: unknown) => {
    if (name === "follow.dispatch-preview") { asked.push(input as Record<string, unknown>); return (input as { projectId?: string })?.projectId ? plan : ambiguous; }
    return before(name, input as never);
  };
  // Words an earlier test typed are kept across mounts (useKept); this one opens on an empty field.
  const { forgetKept } = await import("../client/kept");
  forgetKept("dispatch:");
  let r: Awaited<ReturnType<typeof render>>["r"] | undefined;
  try {
    const out = await render(createElement(NewDialog, { request: {}, theme, layout: phone, onClose: () => {} }));
    r = out.r;
    assert.equal(out.error, null);
    const texts = r.root.findAll(n => typeof n.type === "string" && typeof n.props.children === "string").map(n => n.props.children as string);
    assert.ok(texts.includes("Which project for ACME?"), "the dock asks the question on the list screen");
    assert.ok(!texts.includes("Pick a project first; the actions start there."), "never \"Pick a project first\" with no picker in view");
    assert.ok(byLabel(r, /^ACME-142 Retry failed charges/).length, "still the list screen");
    await press(byLabel(r, "Start in acme/web")[0]);
    await act(async () => { await new Promise(res => setTimeout(res, 200)); });
    assert.equal(asked.at(-1)?.projectId, "web", "the dock's chip picks the project for the preview");
    assert.ok(byLabel(r, /^ACME-142 Retry failed charges, .*→ acme\/web$/).length, "the selected row says the picked project at once");
  } finally { rpc.reply = before; r?.unmount(); }
});

test("the switch that allows replies is off again once another pull request is pasted over the first", async () => {
  const before = rpc.reply, sent: Record<string, unknown>[] = [], previewed: unknown[] = [], pr = (n: number) => `https://github.com/example/app/pull/${n}`;
  rpc.reply = (name: string, input?: unknown) => {
    if (name === "follow.dispatch-preview") { previewed.push((input as { source: unknown }).source); return { ...plan, mayReply: true }; }
    if (name === "follow.dispatch") sent.push(input as Record<string, unknown>);
    return before(name, input as never);
  };
  const { forgetKept } = await import("../client/kept");
  forgetKept("dispatch:");
  let r: Awaited<ReturnType<typeof render>>["r"] | undefined;
  try {
    r = (await render(createElement(NewDialog, { request: { source: pr(318) }, theme, layout: { compact: false } as never, onClose: () => {} }))).r;
    const tick = () => r!.root.findAll(n => typeof n.props.onChange === "function" && n.props.accessibilityLabel === "Reply to them too")[0]!;
    const paste = async (value: string) => { await act(async () => { (r!.root.findAll(n => typeof n.props.onChangeText === "function" && n.props.nativeID)[0]!.props.onChangeText as (v: string) => void)(value); }); await until(async () => { await settle(); return previewed.at(-1) === value; }, "its preview"); await settle(); };
    await until(async () => { await settle(); return !!tick(); }, "the switch");
    await act(async () => { (tick().props.onChange as (on: boolean) => void)(true); });
    assert.equal(tick().props.value, true);
    await paste(pr(319));
    assert.equal(tick().props.value, false, "the press was about the first one");
    await press(byLabel(r, "Create PR")[0]);
    await until(async () => { await settle(); return sent.length > 0; }, "the start");
    assert.deepEqual(sent.map(s => [s.source, s.reply]), [[pr(319), undefined]]);
  } finally { rpc.reply = before; closeNew(); r?.unmount(); }
});

test("Dispatch's keys run this render's actions, never the ones from when it opened", async () => {
  // The desktop key listener is bound once per open ([compact]), so an action it calls directly is the first render's
  // closure: Enter would start the source and choices on screen when Dispatch opened. Every action goes through `live`.
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../client/new.tsx", import.meta.url), "utf8");
  const at = src.indexOf("const onKey = (e: DomKey) =>");
  assert.ok(at > 0, "Dispatch's key listener");
  const body = src.slice(at, src.indexOf("doc.addEventListener(\"keydown\", onKey", at));
  const live = src.slice(src.lastIndexOf("live.current = {", at), at);
  for (const action of ["start", "search", "openWorkspace"]) {
    assert.match(live, new RegExp(`\\b${action}\\b`), `${action} is on the live ref`);
    assert.doesNotMatch(body, new RegExp(`(?<![.\\w])${action}\\(`), `the listener calls a stale ${action}`);
  }
});
