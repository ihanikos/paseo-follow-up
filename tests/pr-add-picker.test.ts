// The picker the + opens beside Labels and Assignees (invariant 1468), drawn: what is picked stays picked whenever the
// reviewer settings arrive, and a label keeps the name it was typed with.
// Invented data only: people, repositories and labels are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { readFileSync } from "node:fs";
import { emptyReviewerConfig, LABELS_READ } from "../shared/reviewers";

const { ReviewerPicker } = await import("../client/reviewers");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };

/** The picker with reviewer settings that answer only once `arrive` is called. */
async function picker(t: import("node:test").TestContext, props: object, suggestions: object[] | Promise<object> = []) {
  const prior = rpc.reply; let arrive!: () => void; const wait = new Promise<void>(done => { arrive = done; });
  rpc.reply = (name: string) => name === "follow.reviewer-settings" ? wait.then(() => ({ config: { ...emptyReviewerConfig(), repos: { "example/app": [{ login: "lev-q", name: null }] } }, noReview: [], lastAsked: {} })) : Array.isArray(suggestions) ? { suggestions, error: null } : suggestions;
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); const asked: string[][] = [];
  let r!: Rendered;
  await act(() => { r = create(createElement(QueryClientProvider, { client }, createElement(ReviewerPicker, { repo: "example/app", author: null, theme, compact: false, busy: false, onCancel() {}, onRequest: (p: { login: string }[]) => { asked.push(p.map(x => x.login)); }, ...props }))); });
  t.after(async () => { await act(() => { r.unmount(); }); client.clear(); rpc.reply = prior; });
  // As long as it takes: a set number of rounds runs out on a busy machine. Each look is its own act, which draws what came.
  const drawnWhen = (check: () => boolean, what: string) => until(async () => { await act(async () => { await new Promise(done => setImmediate(done)); }); return check(); }, what);
  // An answer that is read isn't drawn yet, so the button may come a little after `settle`.
  const press = async (label: string) => {
    const button = () => r.root.findAll(n => typeof n.type !== "string" && n.props.accessibilityLabel === label && !!n.props.onPress)[0];
    await drawnWhen(() => !!button(), `a button ${label}`); const b = button(); await act(async () => { b!.props.onPress(); });
  };
  const field = () => r.root.findAll(n => typeof n.type !== "string" && !!n.props.onChangeText)[0]!;
  const drawn = () => r.root.findAll(n => typeof n.type !== "string" && /^Add /.test(n.props.accessibilityLabel ?? "") && !/^Add labels/.test(n.props.accessibilityLabel) && "aria-selected" in n.props && !!n.props.onPress);
  const names = () => [...new Set(drawn().map(n => (n.props.accessibilityLabel as string).slice(4)))];
  const shown = (least: number) => drawnWhen(() => names().length >= least, `${least} suggestions in the list`);
  return { asked, press,
    focus: async () => { await act(async () => { field().props.onFocus(); }); if (Array.isArray(suggestions)) await shown(Math.min(1, suggestions.length)); },
    enter: async () => { await act(async () => { field().props.onSubmitEditing(); }); },
    names, shown, ownsEnter: () => field().props.dataSet?.ownEnter === "1",
    marked: () => { const [m] = drawn().filter(n => n.props["aria-selected"]); return m ? (m.props.accessibilityLabel as string).slice(4) : null; },
    key: async (key: string) => { await act(async () => { field().props.onKeyPress({ nativeEvent: { key }, preventDefault() {} }); }); },
    says: (words: string) => r.root.findAll(n => n.children.some(c => c === words)).length > 0,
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

const label = (login: string) => ({ login, name: null, kind: "label" }), user = (login: string, name: string | null = null) => ({ login, name, kind: "user" });

test("matches come first, the best one on top, and Enter picks it; an exact name always wins", async t => {
  const p = await picker(t, { kind: "labels" }, [label("nodebug"), label("rebuild"), label("needs design"), label("Bug"), label("bug report"), label("docs")]);
  await p.focus();
  assert.deepEqual(p.names(), ["nodebug", "rebuild", "needs design", "Bug", "bug report", "docs"], "nothing typed: the repository's own, as it lists them");
  await p.type("bug"); assert.deepEqual(p.names(), ["Bug", "bug report", "nodebug"]);
  await p.enter();
  await p.type("de"); assert.equal(p.names()[0], "needs design", "a word that starts with it is over one with it inside"); await p.enter();
  await p.settle(); await p.press("Add labels Bug, needs design");
  assert.deepEqual(p.asked, [["Bug", "needs design"]]);
});

test("what is typed is the last row, only when no row has exactly that name; alone, Enter picks it", async t => {
  const p = await picker(t, { kind: "assignees" }, [user("lin-dana"), user("dana-l"), user("omar-s", "Omar")]);
  await p.focus();
  await p.type("da"); assert.deepEqual(p.names(), ["dana-l", "lin-dana", "da"]);
  await p.type("dana-l"); assert.deepEqual(p.names(), ["dana-l"]);
  await p.type("omar"); assert.deepEqual(p.names(), ["Omar"], "a person's own name counts as theirs");
  await p.type("da"); await p.enter();
  await p.type("@mira-v"); assert.deepEqual(p.names(), ["mira-v"]); await p.enter();
  await p.type("not a login"); assert.deepEqual(p.names(), [], "a name GitHub can't have is no row"); await p.enter(); await p.type("");
  await p.settle(); await p.press("Assign dana-l, mira-v");
  assert.deepEqual(p.asked, [["dana-l", "mira-v"]]);
});

test("a label the repository doesn't have is no row once its whole list is read: the picker says so", async t => {
  const few = await picker(t, { kind: "labels", taken: ["ops"] }, [label("ops"), label("docs")]);
  await few.focus(); await few.type("zz");
  assert.deepEqual([few.names(), few.says("No label with that name")], [[], true]); await few.enter();
  await few.type("ops"); assert.deepEqual([few.names(), few.says("No label with that name")], [[], false], "one the PR has already is there, only not to add");
  await few.type("do"); assert.deepEqual([few.names(), few.says("No label with that name")], [["docs"], false]);
});

test("past the labels read, one that wasn't read can still be typed", async t => {
  const many = await picker(t, { kind: "labels" }, Array.from({ length: LABELS_READ }, (_, i) => label(`area/${i}`)));
  await many.focus(); await many.type("zz"); assert.deepEqual([many.names(), many.says("No label with that name")], [["zz"], false]);
});

test("Enter before the names are read picks nothing; once a read failed, what is typed counts", async t => {
  let answer!: (r: object) => void; const read = new Promise<object>(done => { answer = done; });
  const p = await picker(t, { kind: "assignees" }, read);
  await p.focus(); await p.type("da");
  assert.deepEqual(p.names(), []); await p.enter();
  answer({ suggestions: [user("dana-l")], error: null }); await p.shown(1);
  assert.deepEqual(p.names(), ["dana-l", "da"]); await p.enter();
  await p.settle(); await p.press("Assign dana-l"); assert.deepEqual(p.asked, [["dana-l"]], "never the half-typed name");
  for (const failed of [async () => ({ suggestions: [], error: "Couldn't read this repository's labels from GitHub." }), async () => { throw new Error("offline"); }]) {
    const answer = failed(); answer.catch(() => undefined);
    const f = await picker(t, { kind: "labels" }, answer); await f.focus(); await f.type("ops"); await f.shown(1);
    assert.deepEqual(f.names(), ["ops"]); await f.enter(); await f.settle(); await f.press("Add labels ops"); assert.deepEqual(f.asked, [["ops"]]);
  }
});

test("the row Enter picks is marked, and the arrow keys move the mark round", async t => {
  const p = await picker(t, { kind: "labels" }, [label("docs"), label("docs/api"), label("old docs")]);
  await p.focus(); assert.equal(p.marked(), null, "nothing typed, nothing marked: Enter adds nothing by accident"); await p.enter();
  await p.type("docs"); assert.equal(p.marked(), "docs");
  await p.key("ArrowDown"); assert.equal(p.marked(), "docs/api");
  await p.key("ArrowDown"); await p.key("ArrowDown"); assert.equal(p.marked(), "docs");
  await p.key("ArrowUp"); assert.equal(p.marked(), "old docs");
  await p.enter(); await p.type("docs"); assert.equal(p.marked(), "docs", "typing starts from the best match again");
  await p.settle(); await p.press("Add labels old docs"); assert.deepEqual(p.asked, [["old docs"]]);
});

test("after a pick the list is closed: the first arrow key opens it with a row marked", async t => {
  const p = await picker(t, { kind: "labels" }, [label("docs"), label("bug"), label("security")]);
  await p.focus(); await p.type("docs"); await p.enter(); assert.deepEqual(p.names(), []);
  await p.key("ArrowDown"); assert.equal(p.marked(), "bug"); assert.equal(p.ownsEnter(), true, "or Enter would send the first pick alone");
  await p.enter(); await p.key("ArrowUp"); assert.equal(p.marked(), "security");
});

test("Enter is the field's own while it can pick, or waits for the names; in the empty field it sends what is picked", async t => {
  const p = await picker(t, { kind: "labels" }, [label("docs")]);
  await p.focus(); assert.equal(p.ownsEnter(), false);
  await p.key("ArrowDown"); assert.equal(p.ownsEnter(), true, "an arrow key marked a row");
  await p.type("do"); assert.equal(p.ownsEnter(), true); await p.enter(); assert.equal(p.ownsEnter(), false, "picked: the next Enter sends");
  await p.type("zz"); assert.equal(p.ownsEnter(), true, "a name with no row never sends the rest");
  const slow = await picker(t, { kind: "labels" }, new Promise<object>(() => {}));
  await slow.focus(); await slow.type("do"); assert.equal(slow.ownsEnter(), true, "still reading");
  assert.match(readFileSync(new URL("../client/kit.tsx", import.meta.url), "utf8"), /own: t\?\.getAttribute\?\.\("data-own-enter"\) === "1"/);
});

test("the reviewer fields in Settings are this same field", () => {
  const source = readFileSync(new URL("../client/reviewers.tsx", import.meta.url), "utf8");
  assert.equal(source.match(/<AddReviewer /g)!.length, 2, "the picker's and a Settings list's");
  assert.equal(source.match(/pickRows\(/g)!.length, 1);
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
