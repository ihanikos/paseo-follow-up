// Invariant `a-pr-opens-beside-its-context` (fork issue #7): a press that opens one PR's details, from any surface,
// draws them beside what the developer was reading. The view behind stays mounted, so its filter, scroll, selection and
// unsent words are there when the panel closes; only an explicit "Open full page" leaves for the Pull requests page.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { pr, snapshot, workspace } from "./fixtures";

const { useState } = await import("react");
const { KeyboardRoom } = await import("../client/keyboard");
const { QuestionContext } = await import("../client/question-context");
const link = await import("../client/pr-link");
const { PrsCard } = await import("../client/card-prs");
const { withPrPanel } = await import("../client/pr-panel");
const { PrSheet } = await import("../client/pr-sheet");
const { displayValues, publishDisplay } = await import("../client/display-store");
const { TextInput } = await import("./support/native/react-native.mjs" as string);
const { rpc } = await import("./support/native/plugin-client.mjs" as string);
// The reads stay out: what a press does never waits on GitHub.
rpc.reply = () => new Promise(() => undefined);
const { dockPlace, floatPlace, PANEL_MIN } = await import("../shared/pr-panel");

const URL_OF = (n: number) => `https://github.com/example/app/pull/${n}`;
const w = workspace({ prs: [pr({ key: "example/app#142", repo: "example/app", number: 142, snapshot: snapshot({ title: "Retry declined cards", url: URL_OF(142) }) })] });
const question = { id: "Q1", title: "Retry for 24 or 72 hours?", question: "Stop after 24 hours, or keep going?", background: "Support asked for three days.", prKey: "example/app#142", links: [{ label: "The limit on the usage page", url: URL_OF(215) }] };

/** The notification as a surface draws it, with a reply the developer is typing (state of the view itself). */
let mounts = 0;
function Notification({ children }: { children?: unknown }) {
  const [draft, setDraft] = useState(() => { mounts++; return ""; });
  return createElement("View", { testID: "notification" }, createElement(QuestionContext, { workspace: w, question, theme }), children,
    createElement(TextInput, { testID: "reply", value: draft, onChangeText: setDraft }));
}
const texts = (n: TestNode): string => n.children.map(c => typeof c === "string" ? c : texts(c)).join("");
const byId = (r: Rendered, id: string) => r.root.findAll(n => n.type === "View" && n.props.testID === id);
const byInput = (r: Rendered) => r.root.findAll(n => n.type === "TextInput" && n.props.testID === "reply")[0];
const panels = (r: Rendered) => byId(r, "follow-up-pr-panel");
/** A phone's panel is a sheet: closing it is what the sheet's own X, its drag and Android's Back all call. */
const closeSheet = async (r: Rendered) => { const sheet = r.root.findAll(n => typeof n.props.onOpenChange === "function" && n.props.open)[0]; assert.ok(sheet, "a sheet is open"); await act(async () => { sheet.props.onOpenChange(false); }); };
const press = async (n: TestNode | undefined, what: string) => { assert.ok(n, what); await act(async () => { n.props.onPress({ preventDefault() {}, stopPropagation() {} }); }); };
const named = (n: TestNode, label: RegExp) => n.findAll(x => typeof x.props.onPress === "function" && label.test(String(x.props.accessibilityLabel ?? x.props.title ?? "")))[0];
const pressLink = async (r: Rendered, words: RegExp) => {
  const run = r.root.findAll(n => n.type === "Text" && n.props.accessibilityRole === "link" && words.test(texts(n)))[0];
  assert.ok(run, `a link reads ${words}`);
  await act(async () => { run.props.onPress({ preventDefault() {}, stopPropagation() {} }); });
};
async function surface(run: (r: Rendered, pages: { key: string }[]) => Promise<void>, kids?: unknown) {
  const pages: { key: string }[] = []; mounts = 0;
  link.bindOpenPrPage(target => { pages.push(target); });
  let r!: Rendered;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(KeyboardRoom, { compact: false, theme }, createElement(Notification, null, kids)))); });
  try { await run(r, pages); } finally { await act(async () => { r.unmount(); }); link.bindOpenPrPage(null); }
}

/** The rule every route keeps: one panel with this PR, the view still mounted with its words, no page opened. */
function opensBeside(r: Rendered, pages: unknown[], ref: string) {
  assert.deepEqual(pages, [], "the press left the view for the Pull requests page");
  assert.equal(panels(r).length, 1, "one PR panel");
  assert.ok(texts(panels(r)[0]).includes(ref), `the panel shows ${ref}`);
  assert.equal(byId(r, "notification").length, 1, "the notification stays on screen");
}
async function closesBack(r: Rendered) {
  await closeSheet(r);
  assert.equal(panels(r).length, 0, "closed");
  assert.equal(byInput(r).props.value, "72 hours, but only if", "the unsent reply is still there");
  assert.equal(mounts, 1, "the view was never mounted again");
}
const draft = (r: Rendered) => act(async () => { byInput(r).props.onChangeText("72 hours, but only if"); });

test("About #142 opens the PR beside the notification: Follow-up stays where it is, and closing keeps the unsent reply", async () => {
  await surface(async (r, pages) => {
    await draft(r);
    await pressLink(r, /#142/);
    opensBeside(r, pages, "example/app #142");
    await closesBack(r);
  });
});

test("a question's link row that names a PR opens it beside the question", async () => {
  await surface(async (r, pages) => {
    await draft(r);
    await press(named(r.root, /The limit on the usage page/), "the link row");
    opensBeside(r, pages, "example/app #215");
    await closesBack(r);
  });
});

test("a card's row, whose own callback goes to the Pull requests page, opens its PR beside the card", async () => {
  const went: unknown[] = [];
  const card = createElement(PrsCard, { title: "Ready to review", blocks: [{ type: "prs", keys: ["example/app#151"] }], theme, compact: false, deps: { openPrs: (p: unknown) => { went.push(p); } } });
  await surface(async (r, pages) => {
    await draft(r);
    await press(r.root.findAll(n => n.props.accessibilityRole === "link" && typeof n.props.onPress === "function" && /#151/.test(String(n.props.accessibilityLabel)))[0], "the card's row");
    assert.deepEqual(went, [], "the card's callback to the page wasn't used");
    opensBeside(r, pages, "example/app #151");
    await closesBack(r);
    await press(r.root.findAll(n => n.props.icon === "ArrowUpRight" && typeof n.props.onPress === "function")[0], "Open all");
    assert.equal(went.length, 1, "the whole list is still the page");
    assert.equal(panels(r).length, 0);
  }, card);
});

test("another PR replaces the one open: never two panels", async () => {
  await surface(async (r, pages) => {
    await draft(r);
    await pressLink(r, /#142/);
    await act(async () => { link.openPrBeside({ key: "example/web#430", repo: "example/web", number: 430, url: "https://github.com/example/web/pull/430" }); });
    opensBeside(r, pages, "example/web #430");
    assert.ok(!texts(panels(r)[0]).includes("#142"), "the first PR is gone");
    await closesBack(r);
  });
});

test("a workspace's PR sheet is the one PR open: a PR link replaces it, and its owner hears it closed", async () => {
  const closed: string[] = [];
  function Sheet() {
    const [key, setKey] = useState<string | null>("example/app#142");
    return createElement(PrSheet, { workspace: w, prKey: key, intent: null, theme, compact: true, browserReady: false, onClose: () => { closed.push("sheet"); setKey(null); } });
  }
  await surface(async (r, pages) => {
    await draft(r);
    assert.equal(r.root.findAll(n => n.type === "Modal").length, 1, "the sheet");
    await press(named(r.root, /The limit on the usage page/), "the link row");
    assert.deepEqual(closed, ["sheet"]);
    assert.equal(r.root.findAll(n => n.type === "Modal").length, 1, "one PR on screen");
    opensBeside(r, pages, "example/app #215");
    await closesBack(r);
  }, createElement(Sheet, null));
});

test("Open full page goes to the Pull requests page, and the panel closes behind it", async () => {
  await surface(async (r, pages) => {
    await pressLink(r, /#142/);
    await press(named(panels(r)[0], /^Open full page$/), "Open full page");
    assert.deepEqual(pages.map(p => p.key), ["example/app#142"]);
    assert.equal(panels(r).length, 0);
  });
});

test("Cmd-click, Ctrl-click, Shift-click and the middle button stay the browser's", async () => {
  await surface(async (r, pages) => {
    for (const keys of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
      let browser = 0;
      await act(async () => { link.pressLink(URL_OF(142), () => { browser++; }, { nativeEvent: keys }); });
      assert.equal(browser, 1, JSON.stringify(keys));
    }
    assert.equal(panels(r).length, 0); assert.deepEqual(pages, []);
  });
});

test("with the Pull requests feature off a PR link is a browser link, and any other link always is", async () => {
  await surface(async r => {
    let browser = 0; const go = (url: string) => act(async () => { link.pressLink(url, () => { browser++; }); });
    await go("https://example.com/spec"); assert.equal(browser, 1);
    const was = displayValues();
    await act(async () => { publishDisplay({ ...was, enable_prs: false } as never); });
    try { await go(URL_OF(142)); assert.equal(browser, 2); assert.equal(panels(r).length, 0); } finally { await act(async () => { publishDisplay({ ...was, enable_prs: true } as never); }); }
  });
});

test("with no Follow-up surface on screen, a PR opens on its full page", () => {
  const pages: string[] = []; link.bindOpenPrPage(t => { pages.push(t.key); });
  try { assert.ok(link.openPrBeside({ key: "example/app#142", repo: "example/app", number: 142, url: URL_OF(142) })); assert.deepEqual(pages, ["example/app#142"]); } finally { link.bindOpenPrPage(null); }
});

test("a link in any row Follow-up draws in a chat opens beside the chat", async () => {
  let row: unknown = null;
  withPrPanel({ addTimelineRenderer: (i: { Component: unknown }) => { row = i.Component; } } as never).addTimelineRenderer({ Component: () => createElement(Notification, null) } as never);
  const pages: unknown[] = []; mounts = 0;
  link.bindOpenPrPage(target => { pages.push(target); });
  let r!: Rendered;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(row as never, { theme }))); });
  try { await draft(r); await pressLink(r, /#142/); opensBeside(r, pages, "#142"); await closesBack(r); }
  finally { await act(async () => { r.unmount(); }); link.bindOpenPrPage(null); }
});

test("docked, the pane the press came from keeps its width and stands beside the panel", () => {
  for (const [width, left, right] of [[1160, 677, 1160], [1720, 1000, 1720], [2280, 1320, 2280], [1160, 0, 677]] as const) {
    const d = dockPlace(width, { left, right })!;
    assert.equal(d.content, width, "the view lays out as it was");
    assert.ok(left - d.shift >= 0 && right - d.shift <= width - d.width, `${width}: the pane [${left}, ${right}] is clear of the panel: ${JSON.stringify(d)}`);
    assert.ok(d.width >= PANEL_MIN);
  }
  const one = dockPlace(1160, null)!;
  assert.equal(one.content + one.width, 1160, "a view with one column gives up the width");
  assert.equal(dockPlace(700, null), null, "too narrow to dock");
});

test("floating, the panel stands beside the surface it was opened from, never over it", () => {
  const at = { left: 1100, right: 1140 }, side = { left: 1040, right: 1440 }, page = { left: 0, right: 1440 };
  const beside = floatPlace([at, side, page], 1440);
  assert.ok(beside.left >= 8 && beside.left + beside.width <= side.left, "left of the side panel");
  const sidebar = { left: 0, right: 320 };
  assert.ok(floatPlace([sidebar, page], 1440).left >= sidebar.right, "right of the sidebar");
  const only = floatPlace([{ left: 200, right: 700 }], 900);
  assert.ok(only.left >= 8 && only.left + only.width <= 900, "with no room beside it, inside the window");
});
