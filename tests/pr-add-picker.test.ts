// The picker the + opens beside Labels and Assignees (invariant 1468), drawn: what is picked stays picked whenever the
// reviewer settings arrive, and a label keeps the name it was typed with.
// Invented data only: people, repositories and labels are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { emptyReviewerConfig } from "../shared/reviewers";

const { ReviewerPicker } = await import("../client/reviewers");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };

/** The picker with reviewer settings that answer only once `arrive` is called. */
async function picker(t: import("node:test").TestContext, props: object, suggestions: object[] = []) {
  const prior = rpc.reply; let arrive!: () => void; const wait = new Promise<void>(done => { arrive = done; });
  rpc.reply = (name: string) => name === "follow.reviewer-settings" ? wait.then(() => ({ config: { ...emptyReviewerConfig(), repos: { "example/app": [{ login: "lev-q", name: null }] } }, noReview: [], lastAsked: {} })) : { suggestions, error: null };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); const asked: string[][] = [];
  let r!: Rendered;
  await act(() => { r = create(createElement(QueryClientProvider, { client }, createElement(ReviewerPicker, { repo: "example/app", author: null, theme, compact: false, busy: false, onCancel() {}, onRequest: (p: { login: string }[]) => { asked.push(p.map(x => x.login)); }, ...props }))); });
  t.after(async () => { await act(() => { r.unmount(); }); client.clear(); rpc.reply = prior; });
  const press = async (label: string) => { const [b] = r.root.findAll(n => typeof n.type !== "string" && n.props.accessibilityLabel === label && !!n.props.onPress); assert.ok(b, `a button ${label}`); await act(async () => { b!.props.onPress(); }); };
  const field = () => r.root.findAll(n => typeof n.type !== "string" && !!n.props.onChangeText)[0]!;
  const rows = () => [...new Set(r.root.findAll(n => typeof n.type !== "string" && /^Add /.test(n.props.accessibilityLabel ?? "") && !!n.props.onPress).map(n => n.props.accessibilityLabel as string))];
  return { asked, press,
    focus: async () => { await act(async () => { field().props.onFocus(); }); for (let i = 0; i < 50 && rows().length < 2; i++) await act(async () => { await new Promise(done => setImmediate(done)); }); },
    enter: async () => { await act(async () => { field().props.onSubmitEditing(); }); },
    rows,
    type: async (words: string) => { const [f] = r.root.findAll(n => typeof n.type !== "string" && !!n.props.onChangeText); await act(async () => { f!.props.onChangeText(words); }); },
    settle: async () => { arrive(); await act(async () => { await until(() => !client.isFetching(), "the reviewer settings"); }); } };
}

test("a label picked before the reviewer settings arrive stays picked, by its own name with its @", async t => {
  const p = await picker(t, { kind: "labels", taken: ["ops"] });
  await p.type("@ops"); await p.press("Add @ops");
  await p.settle();
  await p.press("Add labels @ops");
  assert.deepEqual(p.asked, [["@ops"]]);
});

test("Assignees starts from the developer at once, and a second pick before the settings arrive stays; a login loses its @", async t => {
  const p = await picker(t, { kind: "assignees", suggested: [{ login: "kai-dev", name: null }] });
  await p.type("@rin-q"); await p.press("Add rin-q");
  await p.settle();
  await p.press("Assign kai-dev, rin-q");
  assert.deepEqual(p.asked, [["kai-dev", "rin-q"]]);
});

test("Reviewers still starts from the repository's saved list, once it is read", async t => {
  const p = await picker(t, { kind: "reviewers" });
  await p.settle();
  await p.press("Request lev-q");
  assert.deepEqual(p.asked, [["lev-q"]]);
});

test("the typed name is the first row to pick and Enter picks it: there is no second Add beside the field", async t => {
  const label = (login: string) => ({ login, name: null, kind: "label" });
  const p = await picker(t, { kind: "labels" }, [label("ui-debug"), label("Bug"), label("docs")]);
  await p.focus();
  assert.deepEqual(p.rows(), ["Add ui-debug", "Add Bug", "Add docs", "Add labels nobody"], "nothing typed: the repository's own");
  await p.type("bu");
  assert.deepEqual(p.rows(), ["Add bu", "Add ui-debug", "Add Bug", "Add labels nobody"]);
  await p.type("bug");
  assert.deepEqual(p.rows(), ["Add Bug", "Add ui-debug", "Add labels nobody"], "one the repository has is that row, spelled its way");
  await p.enter();
  await p.type("area/new"); await p.press("Add area/new");
  await p.settle(); await p.press("Add labels Bug, area/new");
  assert.deepEqual(p.asked, [["Bug", "area/new"]]);
});

test("a name GitHub can't have is no row, and Enter adds nothing", async t => {
  const p = await picker(t, { kind: "assignees" });
  await p.type("not a login"); assert.deepEqual(p.rows().filter(l => l.includes("login")), []);
  await p.enter(); assert.deepEqual(p.asked, []);
  await p.type("@rin-q"); await p.enter(); await p.press("Assign rin-q");
  assert.deepEqual(p.asked, [["rin-q"]]);
});

test("beside the text the picker floats over the page; folded into lines it opens in its line", async t => {
  const { Facts } = await import("../client/pr-detail"), { FloatingSurface } = await import("../client/floating-surface");
  const { buildInbox } = await import("../shared/pr-inbox"), { pr, NOW } = await import("./support/inbox-pr");
  const inbox = buildInbox({ prs: [pr({ number: 31, labels: ["ops"] })], logins: ["kai-dev"], now: NOW }), row = inbox.rows.get("example/app#31")!;
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); t.after(() => client.clear());
  const detail = { key: row.key, assignees: [], linked: [], checks: [], checksTotal: 0 };
  for (const kind of ["reviewers", "labels", "assignees"]) for (const folded of [false, true]) {
    const ctx = { theme, compact: false, now: NOW, inbox, outcomes: {}, picking: kind === "reviewers" ? row.key : `${row.key} ${kind}`, setPicking() {}, openLink() {}, act() {}, pickReviewers() {}, refresh() {}, refreshing: false };
    let r!: Rendered;
    await act(() => { r = create(createElement(QueryClientProvider, { client }, createElement(Facts, { ctx, row, state: { text: "", tone: "muted" }, compact: false, folded, detail }))); });
    const pickers = r.root.findAllByType(ReviewerPicker), floats = r.root.findAllByType(FloatingSurface);
    assert.deepEqual([pickers.length, floats.length], [1, folded ? 0 : 1], `${kind}, ${folded ? "folded" : "beside the text"}`);
    if (!folded) assert.equal(floats[0]!.findAllByType(ReviewerPicker).length, 1, "the one picker is in the popover");
    await act(() => { r.unmount(); });
  }
});
