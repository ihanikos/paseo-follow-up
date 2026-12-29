// Settings → Dispatch (client/new-settings.tsx, shared/new-settings.ts): what each action row says, the learned-team
// offers, the category's line, and the screen under the strict native stand-in: opening it reads only New's own
// settings (no Linear, no timer), and every control sends the change the agent tools send. Fixtures are fictional
// (ACME, OPS, acme/web, example/app).
import test from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_ACTIONS, effectiveActions, type DispatchAction } from "../shared/dispatch";
import { actionRows, dropPlace, isEdited, learnedTeams, projectLabels, newWorkSummary, teamKey, type SettingsView } from "../shared/new-settings";
import { settingsIndex } from "../client/settings-hints";
import { english } from "../shared/i18n";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme } from "./support/render";

const view = (over: Partial<SettingsView> = {}): SettingsView => ({
  rules: [{ team: "ACME", projectId: "p-web", project: "acme/web" }], bases: [{ projectId: "p-web", project: "acme/web", base: "develop" }],
  noTeam: "last", lastProjectId: "p-web", learned: { OPS: { "p-app": 4, "p-web": 1 }, ACME: { "p-web": 9 }, WEB: { "p-app": 1 } },
  projects: [{ id: "p-web", name: "acme/web", repo: "acme/web", worktree: true }, { id: "p-app", name: "example/app", repo: "example/app", worktree: true }, { id: "p-notes", name: "notes", repo: null, worktree: false }],
  ...over,
});

test("action rows: ⌘↵, ⌥↵ and ⌥⇧↵ follow New's own order, hidden and PR-only actions don't take a key", () => {
  const rows = actionRows(effectiveActions(null));
  assert.deepEqual(rows.map(r => [r.name, r.key]), [["Create PR", "⌘↵"], ["Plan as artifact", "⌥↵"], ["Investigate", "⌥⇧↵"], ["Just open", null], ["Check out PR", null], ["Do the work", null], ["Send as is", null]]);
  assert.equal(rows.find(r => r.id === "checkout")!.scope, "PRs only");
  assert.ok(rows.find(r => r.id === "open")!.hidden);
  assert.ok(rows[0].first && !rows[0].last && rows.at(-1)!.last);
  // Hiding Create PR moves ⌘↵ to the next shown one.
  const hid = actionRows(effectiveActions(null).map(a => a.id === "pr" ? { ...a, hidden: true } : a));
  assert.deepEqual(hid.filter(r => r.key).map(r => [r.id, r.key]), [["plan", "⌘↵"], ["investigate", "⌥↵"], ["as-is", "⌥⇧↵"]]);
});

test("action rows: an edited built-in offers Reset, Show/Hide alone isn't an edit, an agent's action offers Delete", () => {
  const pr = BUILTIN_ACTIONS[0];
  assert.equal(isEdited({ ...pr, hidden: true, by: "developer" }), false, "hiding is not an edit");
  const edited: DispatchAction = { ...pr, instructions: pr.instructions + "\nRun the linter too.", by: "agent:a-1" };
  const custom: DispatchAction = { ...pr, id: "triage", name: "Triage", builtin: undefined, by: "agent:a-2" };
  delete (custom as { builtin?: unknown }).builtin;
  const rows = actionRows([edited, custom]);
  assert.deepEqual(rows.map(r => [r.origin, r.canReset, r.canDelete]), [["Edited", true, false], ["Added by an agent", false, true]]);
});

test("learned teams: only a clear history without a rule is offered, most starts first", () => {
  assert.deepEqual(learnedTeams(view()), [{ team: "OPS", projectId: "p-app", project: "example/app", count: 4 }]);
  assert.deepEqual(learnedTeams(view({ rules: [] })).map(l => l.team), ["ACME", "OPS"]);
  assert.equal(teamKey(" acme-1 "), "ACME1");
});

test("the category's line counts what's set", () => {
  assert.equal(newWorkSummary(effectiveActions(null), view()), "5 actions shown · 1 team rule · 1 base");
  assert.equal(newWorkSummary(null, view({ rules: [], bases: [] })), "No team rules");
  assert.equal(newWorkSummary(null, null), null);
});

test("a dragged row lands where it is let go, whatever is open", () => {
  assert.deepEqual([-50, -10, 0, 10, 20, 50, 500].map(by => dropPlace([30, 30, 30, 30], 1, by)), [0, 1, 1, 1, 2, 3, 3]);
  // The dragged one is open: twice as tall as those it passes.
  assert.deepEqual([10, 30, 60, 90].map(by => dropPlace([60, 30, 30, 30], 0, by)), [0, 1, 2, 3]);
  assert.deepEqual([-30, -60].map(by => dropPlace([30, 30, 60], 2, by)), [1, 0]);
  // One on the way is open: it takes that much more to pass.
  assert.deepEqual([20, 40, 60, 90].map(by => dropPlace([30, 60, 30, 30], 0, by)), [0, 1, 1, 2]);
  assert.deepEqual([-20, -40].map(by => dropPlace([30, 60, 30], 2, by)), [2, 1]);
});

test("two projects never share a label", () => {
  const p = (id: string, name: string, repo: string | null) => ({ id, name, repo });
  const labels = projectLabels([p("a", "web", "acme/web"), p("b", "web", "acme/web"), p("c", "web", "example/web"), p("d", "web", null), p("e", "docs", "acme/docs")]);
  assert.deepEqual([...labels.values()], ["web (acme/web, a)", "web (acme/web, b)", "web (example/web)", "web (d)", "docs"]);
});

test("the sections' info words stay in Settings search", () => {
  assert.match(english("settings.actions.whatOffersForAnIssueALink", { dispatch: "Dispatch" }), /from the third on they are under More/);
  const hint = (id: string) => settingsIndex(english).find(e => e.id === id)?.hint ?? "";
  assert.match(hint("new.what-it-offers-in-this-order"), /in this order/);
  assert.match(hint("display.sidebar"), /To reorder these rows/);
});

type Node = { type: unknown; props: Record<string, unknown> };
const { rpcCalls, rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpcCalls: { name: string; input: Record<string, unknown> }[]; rpc: { reply: (name: string, input: unknown) => unknown } };
const { QueryClientProvider } = await import("@tanstack/react-query");
const { NewWorkCategory } = await import("../client/new-settings");

rpc.reply = (name: string) => {
  if (name === "follow.dispatch-actions") return { actions: effectiveActions(null), edited: false };
  if (name === "follow.set-dispatch-actions") return { actions: effectiveActions(null) };
  if (name === "follow.dispatch-settings" || name === "follow.set-dispatch-settings") return view();
  return {};
};
const byLabel = (r: ReturnType<typeof create>, label: string | RegExp) => r.root.findAll(n => typeof n.type === "string" && typeof n.props.accessibilityLabel === "string" && (typeof label === "string" ? n.props.accessibilityLabel === label : label.test(n.props.accessibilityLabel as string)));
const tick = () => act(async () => { await new Promise(res => setTimeout(res, 20)); });

test("the screen on a phone: reads New's own settings only, and Hide, Move and Add rule send the agent tools' changes", async () => {
  rpcCalls.length = 0;
  let r!: ReturnType<typeof create>;
  const orig = console.error; console.error = () => {};
  try {
    await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(NewWorkCategory, { theme, compact: true }))); });
    await tick();
  } finally { console.error = orig; }
  assert.deepEqual([...new Set(rpcCalls.map(c => c.name))].sort(), ["follow.dispatch-actions", "follow.dispatch-settings", "follow.features"], "opening reads New's settings and its switch, never Linear");
  rpcCalls.length = 0;
  const show = byLabel(r, "Show Plan as artifact in Dispatch")[0];
  await act(async () => { (show.props.onValueChange as ((v: boolean) => void) | undefined)?.(false) ?? (show.props.onPress as () => void)(); }); await tick();
  assert.deepEqual(rpcCalls.at(-1), { name: "follow.set-dispatch-actions", input: { change: { op: "hide", id: "plan", hidden: true } } });
  // On a phone a row opens to its moves; there is no handle to drag.
  const press = async (label: string) => { await act(async () => { (byLabel(r, label)[0].props.onPress as () => void)(); }); await tick(); };
  assert.equal(byLabel(r, /^Drag to move/).length, 0);
  await press("Show Investigate's settings"); await press("Show Create PR's settings");
  await act(async () => { (byLabel(r, "Move Investigate up")[0].props.onPress as () => void)(); }); await tick();
  assert.deepEqual(rpcCalls.at(-1), { name: "follow.set-dispatch-actions", input: { change: { op: "move", id: "investigate", to: 1 } } });
  assert.equal(byLabel(r, "Move Create PR up")[0].props.disabled, true, "the first can't move up");
  // The learned team's offer makes the rule in one click.
  const make = r.root.findAll(n => n.props.title === "Make it a rule" && typeof n.props.onPress === "function")[0];
  assert.ok(make, "OPS's history is offered as a rule");
  await act(async () => { (make.props.onPress as () => void)(); }); await tick();
  assert.deepEqual(rpcCalls.at(-1), { name: "follow.set-dispatch-settings", input: { rules: { OPS: "p-app" } } });
  // Adding a team opens to its key, its project and Add rule; a name is never cut, so the project is a row of its own.
  await press("A Linear team");
  assert.ok(r.root.findAll(n => n.props.label === "Its project")[0]); assert.ok(byLabel(r, "Team key").length);
  assert.ok(r.root.findAll(n => n.props.title === "Add rule").length);
  // Only projects with a branch of their own are listed; the search offers the other git projects.
  await press("Another project");
  assert.equal(byLabel(r, "Pick notes").length, 0, "a project without a git repository isn't offered");
  if (!byLabel(r, "Base for acme/web").length) await press("Pick acme/web");
  assert.equal(byLabel(r, "Base for acme/web").length, 1);
  r.unmount();
});

test("removing a rule and resetting every action each ask in place first; nothing is sent on the first press", async () => {
  rpc.reply = (name: string) => {
    if (name === "follow.dispatch-actions") return { actions: effectiveActions(null), edited: true };
    if (name === "follow.set-dispatch-actions") return { actions: effectiveActions(null) };
    if (name === "follow.dispatch-settings" || name === "follow.set-dispatch-settings") return view();
    return {};
  };
  let r!: ReturnType<typeof create>;
  const orig = console.error; console.error = () => {};
  try { await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(NewWorkCategory, { theme, compact: true }))); }); await tick(); } finally { console.error = orig; }
  const press = async (n: Node) => { await act(async () => { (n.props.onPress as () => void)(); }); await tick(); };
  rpcCalls.length = 0;
  await press(byLabel(r, "Remove ACME's rule")[0]);
  assert.deepEqual(rpcCalls, [], "the first press only asks");
  await press(r.root.findAll(n => n.props.title === "Remove ACME's rule" && typeof n.props.onPress === "function")[0]);
  assert.deepEqual(rpcCalls.at(-1), { name: "follow.set-dispatch-settings", input: { rules: { ACME: null } } });
  rpcCalls.length = 0;
  await press(r.root.findAll(n => n.props.title === "Reset all" && typeof n.props.onPress === "function")[0]);
  assert.deepEqual(rpcCalls, [], "Reset all asks first");
  await press(r.root.findAll(n => n.props.title === "Reset all" && typeof n.props.onPress === "function")[0]);
  assert.deepEqual(rpcCalls.at(-1), { name: "follow.set-dispatch-actions", input: { change: { op: "reset-all" } } });
  r.unmount();
});

test("on a computer an action drags by its handle, and the arrow keys on it move it; hidden ones keep their place", async () => {
  const list = effectiveActions(null).map(a => a.id === "plan" ? { ...a, hidden: true } : a);
  rpc.reply = (name: string) => name === "follow.dispatch-actions" ? { actions: list, edited: false } : name === "follow.set-dispatch-actions" ? { actions: list } : name.includes("dispatch-settings") ? view() : {};
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(NewWorkCategory, { theme, compact: false }))); }); await tick();
  const ids = list.map(a => a.id), shown = list.filter(a => !a.hidden);
  // The keys as this computer writes them (the tests run as Linux), on the rows and in the section's info.
  const words = (text: string) => r.root.findAll(n => typeof n.type === "string" && n.props.children === text).length;
  assert.ok(words("Ctrl ↵") && !words("⌘↵"), "never a Mac's key on another computer");
  assert.match(String(r.root.findAll(n => n.props.title === "What it offers, in this order")[0]!.props.info), /shown for an issue is Ctrl ↵, the second Alt ↵, the third Alt ⇧↵\.$/);
  const handle = (name: string) => byLabel(r, `Drag to move ${name}`)[0]!.props as Record<string, (e: unknown) => void>;
  const sent = () => rpcCalls.filter(c => c.name === "follow.set-dispatch-actions").map(c => (c.input as { change: unknown }).change);
  const key = (k: string) => ({ key: k, preventDefault() {} }), at = (clientY: number) => ({ button: 0, pointerId: 1, clientY, preventDefault() {}, currentTarget: {} });
  rpcCalls.length = 0;
  await act(async () => { handle(shown[1]!.name).onKeyDown!(key("ArrowUp")); }); await tick();
  assert.deepEqual(sent().at(-1), { op: "move", id: shown[1]!.id, to: ids.indexOf(shown[0]!.id) }, "past the hidden one, to the shown one's place");
  const tall = async (name: string, height: number) => {
    const row = r.root.findAll(n => typeof n.type === "string" && typeof n.props.onLayout === "function" && n.findAll(x => x.props.accessibilityLabel === `Drag to move ${name}`).length > 0).at(-1)!;
    await act(async () => { (row.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { height } } }); });
  };
  for (const a of shown) await tall(a.name, 30);
  for (const [ev, y] of [["onPointerDown", 10], ["onPointerMove", 50], ["onPointerUp", 70]] as const) await act(async () => { handle(shown[0]!.name)[ev]!(at(y)); });
  await tick();
  assert.deepEqual(sent().at(-1), { op: "move", id: shown[0]!.id, to: ids.indexOf(shown[2]!.id) }, "two rows down");
  const n = sent().length;
  for (const [ev, y] of [["onPointerDown", 10], ["onPointerUp", 13]] as const) await act(async () => { handle(shown[0]!.name)[ev]!(at(y)); });
  assert.equal(sent().length, n, "a press that goes nowhere sends nothing");
  const dragged = async (i: number, by: number) => { for (const [ev, y] of [["onPointerDown", 10], ["onPointerMove", 12], ["onPointerUp", 10 + by]] as const) await act(async () => { handle(shown[i]!.name)[ev]!(at(y)); }); await tick(); return sent().at(-1); };
  await tall(shown[0]!.name, 60); // the dragged one is open
  assert.deepEqual(await dragged(0, 60), { op: "move", id: shown[0]!.id, to: ids.indexOf(shown[2]!.id) }, "past two closed rows");
  await tall(shown[0]!.name, 30); await tall(shown[1]!.name, 60); // one on its way is open
  assert.deepEqual(await dragged(0, 60), { op: "move", id: shown[0]!.id, to: ids.indexOf(shown[1]!.id) }, "past the open row only");
  r.unmount();
});

test("a project whose branch is cleared keeps its row until the page closes", async () => {
  let bases = view().bases;
  rpc.reply = (name: string, input: unknown) => {
    if (name === "follow.set-dispatch-settings") { const sent = (input as { bases: Record<string, string | null> }).bases; bases = bases.filter(b => sent[b.projectId] !== null); }
    return name.includes("dispatch-settings") ? view({ bases }) : { actions: effectiveActions(null), edited: false };
  };
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(NewWorkCategory, { theme, compact: true }))); }); await tick();
  const rest = () => ["Every project", "Everywhere else"].filter(t => JSON.stringify(r.toJSON()).includes(`"${t}"`));
  assert.deepEqual(rest(), ["Everywhere else"], "beside a project with a branch of its own");
  const field = () => r.root.findAll(n => typeof n.type !== "string" && n.props.accessibilityLabel === "Base for acme/web" && typeof n.props.onChangeText === "function")[0];
  await act(async () => { (field()!.props.onChangeText as (v: string) => void)(""); });
  await act(async () => { (field()!.props.onSubmitEditing as () => void)(); }); await tick(); await tick();
  assert.deepEqual(bases, [], "it was cleared");
  assert.ok(field(), "its row is still there");
  assert.equal(field()!.props.value, "");
  r.unmount();
  // Opened again it is the only row: there is no "else".
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(NewWorkCategory, { theme, compact: true }))); }); await tick();
  assert.deepEqual([field(), rest()], [undefined, ["Every project"]]);
  r.unmount();
});
