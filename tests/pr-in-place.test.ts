// Invariant `a-pr-opens-beside-its-context` (fork issue #7): once chosen (Display `enable_pr_beside`), a press that opens
// one PR's details, from any surface, draws them beside what the developer was reading. The view behind stays mounted, so its filter, scroll, selection and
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
const { assistantRpc, resetAssistantHost } = await import("../client/assistant-host");
const { prDetailRpc, prImageRpc, prInboxRpc, prPatchRpc, prReviewActRpc, prReviewRpc, prThreadRpc } = await import("../shared/contracts");
const { TextInput } = await import("./support/native/react-native.mjs" as string);
const { rpc } = await import("./support/native/plugin-client.mjs" as string);
// The reads stay out: what a press does never waits on GitHub.
rpc.reply = () => new Promise(() => undefined);
const choose = (on: boolean | undefined) => publishDisplay({ ...displayValues(), enable_pr_beside: on } as never);
choose(true);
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

test("by default a PR link opens its page, a card's row keeps its own way, and any other site keeps the browser", async () => {
  const went: unknown[] = [];
  const card = createElement(PrsCard, { title: "Ready to review", blocks: [{ type: "prs", keys: ["example/app#151"] }], theme, compact: false, deps: { openPrs: (p: unknown) => { went.push(p); } } });
  for (const unset of [undefined, false]) {
    choose(unset); went.length = 0;
    try {
      await surface(async (r, pages) => {
        await pressLink(r, /#142/);
        assert.deepEqual(pages.map(p => p.key), ["example/app#142"], "the Pull requests page (invariant 462)");
        assert.ok(r.root.findAll(n => (n.type as unknown) === link.PrHover && n.props.url === URL_OF(215)).length, "a question's link row previews its PR either way (invariant 461)");
        await press(r.root.findAll(n => n.props.accessibilityRole === "link" && typeof n.props.onPress === "function" && /#151/.test(String(n.props.accessibilityLabel)))[0], "the card's row");
        assert.equal((went[0] as { item: string }).item, "example/app#151", "the card's own callback");
        let browser = 0;
        await act(async () => { link.pressBeside(URL_OF(142), () => { browser++; }); });
        assert.equal(browser, 1); assert.equal(pages.length, 1);
        assert.equal(panels(r).length, 0, "no panel");
      }, card);
    } finally { choose(true); }
  }
});

test("a Cmd-click on a daily message's line opens the browser, and a plain press opens the PR beside it", async () => {
  const { DailyMessageView } = await import("../client/daily-message");
  const { opened } = await import("./support/native/plugin-client.mjs" as string) as { opened: string[] };
  const { buildDailyMessage } = await import("../shared/daily-message");
  const message = buildDailyMessage({ now: Date.parse("2026-03-03T09:02:00Z"), timeZone: "UTC", trigger: "morning", linear: [], needs: [], others: [], nobody: [], meetings: [], cleared: { line: null, titles: [] }, chatLabel: null, sources: [], readAt: null, asks: null,
    merged: [{ title: "Line 142", number: 142, repo: "example/app", url: URL_OF(142), at: "2026-03-02T17:40:00Z" }], reviews: [{ title: "Line 151", number: 151, repo: "example/app", url: URL_OF(151), author: "Lee" }] } as never);
  const view = createElement(DailyMessageView, { theme, compact: false, view: { message, running: false, timeZone: "UTC", lastRegenAt: null }, regenerate: () => undefined, navigation: null, onRow: () => undefined } as never);
  await surface(async r => {
    await draft(r);
    for (const n of [142, 151]) {
      const row = () => r.root.findAll(x => typeof x.props.onPress === "function" && String(x.props.accessibilityLabel).includes(`Line ${n}`))[0]!;
      await act(async () => { row().props.onPress({ nativeEvent: { button: 0, metaKey: true } }); });
      assert.equal(opened.at(-1), URL_OF(n)); assert.equal(panels(r).length, 0, "the browser's");
      await act(async () => { row().props.onPress({ nativeEvent: { button: 0 } }); });
      assert.equal(panels(r).length, 1); await closesBack(r);
    }
  }, view);
});

test("a Cmd-click on Needs you's Open, a brief's Open PR and a row's PR chip opens the browser, and a plain press opens the PR beside it", async () => {
  const { opened } = await import("./support/native/plugin-client.mjs" as string) as { opened: string[] };
  const { NeedsYouList } = await import("../client/needs-you");
  const { BriefCard } = await import("../client/brief");
  const { ChipLine, useRowChipActions } = await import("../client/row-chips");
  const { briefSchema } = await import("../shared/brief");
  const deps = { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => w };
  const person = { kind: "person", key: "person:t1", taskKey: "t1", prKey: "example/app#142", review: false, part: true, title: "Part of the review feedback", detail: "", pr: { url: URL_OF(142), ref: "#142", label: "Open pull request #142" } };
  const brief = briefSchema.parse({ id: "brief:a1", source: "agent", kind: "review", ask: "Look at the retry limit", at: new Date().toISOString(), workspaceId: w.id, questionIds: [], decisions: [], moves: [{ kind: "open_pr", label: "Open PR", prKey: "example/app#142", url: URL_OF(142), agentId: null }] });
  const row = { key: "row", workspaceId: w.id, chips: { target: { kind: "brief", agentId: "main-agent", briefId: "b" }, chips: [{ kind: "openpr", label: "Open #142", url: URL_OF(142) }] } };
  function Chips() { const onChip = useRowChipActions(null, () => undefined); return createElement(ChipLine, { s: row, theme, layout: "wide", onChip } as never); }
  const sites: [string, unknown, RegExp][] = [
    ["Needs you", createElement(NeedsYouList, { workspace: w, theme, compact: false, actions: {}, rows: [person] } as never), /Open #142/],
    ["the brief", createElement(BriefCard, { item: { data: brief }, theme, layout: { compact: false }, agentId: "main-agent", deps } as never), /^Open PR/],
    ["the chip", createElement(Chips, null), /^Open pull request #142/],
  ];
  for (const [name, view, label] of sites) await surface(async r => {
    await draft(r);
    // A chip draws once its line is measured.
    await act(async () => { for (const n of r.root.findAll(x => typeof x.type === "string" && typeof x.props.onLayout === "function")) n.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 800, height: 24 } } }); });
    // The control itself, as the app presses it: every layer between it and the link has to hand the press on.
    const at = () => { const n = r.root.findAll(x => x.type === "Pressable" && label.test(String(x.props.accessibilityLabel ?? ""))); assert.equal(n.length, 1, `${name} draws its control`); return n[0]!; };
    const before = opened.length;
    await act(async () => { at().props.onPress({ nativeEvent: { button: 0, metaKey: true } }); });
    assert.equal(opened.length, before + 1, name); assert.match(opened.at(-1)!, /\/142$/, name); assert.equal(panels(r).length, 0, `${name}: the browser's`);
    await act(async () => { at().props.onPress({ nativeEvent: { button: 0 } }); });
    assert.equal(panels(r).length, 1, name); await closesBack(r);
  }, view);
});

test("a PR's details and comments go to the host whose workspace tracks it, else the Assistant's host", async () => {
  const calls: string[] = [];
  const copy = (host: string, tracks: string[]) => ({ workspaceIds: () => [], subscribe: () => () => undefined, knownHost: () => host, open: () => undefined, tracksPr: (k: string) => tracks.includes(k),
    rpc: (contract: { name: string }, input: { key?: string }) => { calls.push(`${host}:${contract.name}:${input.key}`); return new Promise(() => undefined); } });
  const page = globalThis as { __followUpAssistant?: unknown };
  const { registerSettingsCopy } = await import("../client/settings-host");
  const harbor = copy("harbor", []), kiln = copy("kiln", ["example/app#142"]);
  assert.equal(assistantRpc(), null);
  const registered = [harbor, kiln].map(c => registerSettingsCopy(c as never));
  (page.__followUpAssistant as { choice: unknown; copies: unknown }).choice = { hostId: "harbor", label: "harbor" };
  (page.__followUpAssistant as { copies: unknown }).copies = [{ hostId: "harbor", rpc: harbor.rpc }, { hostId: "kiln", rpc: kiln.rpc }];
  try {
    await surface(async r => {
      await pressLink(r, /#142/);
      assert.equal(panels(r).length, 1);
      assert.ok(calls.includes(`kiln:${prDetailRpc.name}:example/app#142`), calls.join());
      assert.ok(!calls.some(c => c.startsWith("harbor:")), `nothing about it goes to the other host: ${calls.join()}`);
      calls.length = 0;
      await press(named(r.root, /The limit on the usage page/), "the link row");
      assert.ok(calls.includes(`harbor:${prDetailRpc.name}:example/app#215`), `one nobody tracks goes to the Assistant's host: ${calls.join()}`);
    });
    // Every read and write about a PR, comments and reviews among them, takes the same way from any surface.
    const { usePrRpc } = await import("../client/prs-fleet");
    const about = [prThreadRpc, prReviewRpc, prReviewActRpc, prPatchRpc, prImageRpc];
    const sends: ((i: unknown) => unknown)[] = [];
    function Calls() { for (const [i, c] of about.entries()) sends[i] = usePrRpc(c as never, c === prImageRpc ? "example/app#142" : undefined) as never; return null; }
    await act(async () => { create(createElement(Calls, null)); });
    calls.length = 0;
    for (const [i, c] of about.entries()) void sends[i]!(c === prImageRpc ? { url: "https://example.com/a.png" } : { key: "example/app#142" });
    assert.deepEqual(calls.map(c => c.split(":").slice(0, 2).join(":")), about.map(c => `kiln:${c.name}`));
    // Its host out of reach: a plain read is the Assistant's host's to answer, or with that one out too the first that is
    // up. The rest stays with its host, which alone holds the unsent review comments. The merged page's too.
    const { createPrsFleet, PrsFleetRouter } = await import("../client/prs-fleet"), { refHost } = await import("./support/native/plugin-client.mjs" as string);
    const slate = copy("slate", []); registered.push(registerSettingsCopy(slate as never));
    const fleet = createPrsFleet([{ hostId: "harbor", rpc: harbor.rpc as never }, { hostId: "slate", rpc: slate.rpc as never }], () => "harbor");
    for (const [down, to] of [[["kiln"], "harbor"], [["kiln", "harbor"], "slate"], [[], "kiln"]] as const) for (const merged of [false, true]) {
      refHost.set({ hosts: ["harbor", "kiln", "slate"].map(serverId => ({ serverId, label: serverId, status: (down as readonly string[]).includes(serverId) ? "offline" : "online" })), workspaces: [], titles: {} });
      await act(async () => { create(createElement(PrsFleetRouter, { fleet: merged ? fleet : null, children: createElement(Calls, null) })); });
      calls.length = 0;
      for (const [i, c] of about.entries()) void sends[i]!(c === prImageRpc ? { url: "https://example.com/a.png" } : { key: "example/app#142" });
      assert.deepEqual(calls.map(c => c.split(":").slice(0, 2).join(":")), about.map(c => `${c === prPatchRpc || c === prImageRpc ? to : "kiln"}:${c.name}`), `${down.join(" and ") || "none"} down${merged ? ", on the merged page" : ""}`);
    }
    refHost.set({ hosts: [], workspaces: [], titles: {} });
  } finally { registered.forEach(r => r.remove()); resetAssistantHost(); }
});

test("a PR whose host went offline is still read, on another host, and its review and replies wait for its own", async () => {
  const { registerSettingsCopy } = await import("../client/settings-host"), { usePrRpc, createPrsFleet, PrsFleetRouter } = await import("../client/prs-fleet");
  const { refHost } = await import("./support/native/plugin-client.mjs" as string);
  const calls: string[] = [], KEY = "example/app#142"; let about = KEY;
  const never = rpc.reply; rpc.reply = async (name: string) => { calls.push(`here:${name}`); return { from: "here" }; };
  const listed = { prs: [{ repo: "example/app", number: 142, title: "Retry declined cards" }], logins: ["dana"], seen: {}, sections: { custom: [], prefs: {} }, customKeys: {}, at: 1, error: null, waitUntil: null, outcomes: {}, boot: "x" };
  // kiln drew no surface in this session, so its copy doesn't know which host it is: only its failed call shows it is out.
  let gone: () => Error = () => new Error("Paseo host is disconnected: srv_kiln");
  const copy = (host: string, tracks: string[]) => ({ workspaceIds: () => [], subscribe: () => () => undefined, knownHost: () => host === "kiln" ? null : host, open: () => undefined, tracksPr: (k: string) => tracks.includes(k),
    rpc: async (contract: { name: string }) => { calls.push(`${host}:${contract.name}`); if (host === "kiln") throw gone(); return contract.name === prInboxRpc.name ? listed : { from: host }; } });
  const harbor = copy("harbor", []), kiln = copy("kiln", [KEY]);
  const registered = [harbor, kiln].map(c => registerSettingsCopy(c as never));
  const page = globalThis as { __followUpAssistant?: unknown };
  assistantRpc();
  Object.assign(page.__followUpAssistant as object, { choice: { hostId: "harbor", label: "harbor" }, copies: [{ hostId: "harbor", rpc: harbor.rpc }] });
  refHost.set({ hosts: [{ serverId: "harbor", label: "harbor", status: "online" }, { serverId: "kiln", label: "kiln", status: "offline" }], workspaces: [], titles: {} });
  const plain = [prDetailRpc, prPatchRpc, prImageRpc], owners = [prReviewRpc, prReviewActRpc, prThreadRpc];
  const sends = new Map<string, (i: unknown) => Promise<unknown>>();
  function Calls() { for (const c of [...plain, ...owners]) sends.set(c.name, usePrRpc(c as never, about) as never); return null; }
  const fleet = createPrsFleet([{ hostId: "harbor", rpc: harbor.rpc as never }, { hostId: "slate", rpc: harbor.rpc as never }], () => "harbor");
  // The merged page reads only hosts that are up, so by its own list the PR is harbor's by now.
  await fleet!.read({});
  const lost = (code: string, more = {}) => () => Object.assign(new Error("Transport went away"), { code, ...more });
  try {
    for (const merged of [false, true]) for (const why of [() => new Error("Paseo host is disconnected: srv_kiln"), () => new Error("Transport not connected"), lost("DAEMON_CONNECTION_LOST")]) {
      gone = why;
      await act(async () => { create(createElement(PrsFleetRouter, { fleet: merged ? fleet : null, children: createElement(Calls, null) })); });
      for (const c of plain) assert.ok(await sends.get(c.name)!({ key: KEY }), `${c.name} is answered`);
      calls.length = 0;
      for (const c of owners) await assert.rejects(sends.get(c.name)!({ key: KEY, action: "submit", event: "approve" }), { message: "This pull request's host is offline. Try again when it's back." }, c.name);
      assert.deepEqual(calls, owners.map(c => `kiln:${c.name}`), "no review, no approval and no reply goes out from another host");
    }
    // What the host itself answered is the answer: nobody else is asked, and its words stay.
    await act(async () => { create(createElement(Calls, null)); });
    for (const why of [() => new Error("GitHub: not found"), lost("DAEMON_CONNECTION_LOST", { outcome: "unknown" })]) {
      gone = why; await assert.rejects(sends.get(prThreadRpc.name)!({ key: KEY }), { message: why().message });
    }
    gone = () => new Error("GitHub: not found"); calls.length = 0;
    await assert.rejects(sends.get(prPatchRpc.name)!({ key: KEY }), /not found/); assert.deepEqual(calls, [`kiln:${prPatchRpc.name}`]);
    // One nobody tracks is the Assistant's host's, also when that one is out and no copy is known to be it.
    Object.assign(page.__followUpAssistant as object, { choice: { hostId: "slate", label: "slate" }, copies: [] });
    calls.length = 0; about = "example/app#9";
    for (const merged of [false, true]) {
      await act(async () => { create(createElement(PrsFleetRouter, { fleet: merged ? fleet : null, children: createElement(Calls, null) })); });
      await assert.rejects(sends.get(prReviewActRpc.name)!({ key: about }), /host is offline/);
    }
    assert.deepEqual(calls, []);
  } finally { rpc.reply = never; registered.forEach(r => r.remove()); resetAssistantHost(); refHost.set({ hosts: [], workspaces: [], titles: {} }); }
});

test("a copy knows its host from its place in the merged list before any surface of it opened", async () => {
  const { copyHost, notedHost, noteFleetHost } = await import("../client/last-known");
  assert.equal(notedHost(), null);
  noteFleetHost("kiln"); assert.equal(copyHost(), "kiln"); assert.equal(notedHost(), null);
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

test("Open in Pull requests tells the sheet's owner once, however the sheet is drawn", async () => {
  for (const [on, compact] of [[false, true], [true, true], [true, false]] as const) {
    let closed = 0;
    function Sheet() { const [key, setKey] = useState<string | null>("example/app#142"); return createElement(PrSheet, { workspace: w, prKey: key, intent: null, theme, compact, browserReady: false, onClose: () => { closed++; setKey(null); } }); }
    choose(on);
    try { await surface(async (r, pages) => {
      await press(named(r.root, /in Pull requests$/), "Open in Pull requests");
      assert.deepEqual([closed, pages.map(p => p.key)], [1, ["example/app#142"]], `${on} ${compact}`);
    }, createElement(Sheet, null)); } finally { choose(true); }
  }
});

test("a PR card's row whose key names no repository opens the page, whatever the setting", async () => {
  for (const on of [false, true]) {
    const went: { item?: string }[] = []; choose(on);
    const card = createElement(PrsCard, { title: "Ready to review", blocks: [{ type: "prs", keys: ["an old key"] }], theme, compact: false, deps: { openPrs: (p: object) => { went.push(p); } } } as never);
    try { await surface(async r => { await press(r.root.findAll(n => n.props.accessibilityRole === "link" && typeof n.props.onPress === "function" && /an old key/.test(String(n.props.accessibilityLabel)))[0], "the row"); assert.equal(went[0]?.item, "an old key"); }, card); }
    finally { choose(true); }
  }
});

test("a PR link on screen says where a press goes as the setting is now", async () => {
  const { PrLinkButton } = await import("../client/kit");
  const { Card } = { Card: (await import("../client/card-blocks")).BlockView };
  const files = createElement(Card, { block: { type: "files", items: [{ url: URL_OF(142), label: "The change" }] }, ctx: { theme, compact: false, width: 600, workspaceId: w.id } } as never);
  await surface(async r => {
    const hints = () => ["Open #142", "The change"].map(l => r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityLabel === l)[0]?.props.accessibilityHint);
    const beside = "Opens it beside this view";
    assert.deepEqual(hints(), [beside, beside]);
    await act(async () => { choose(false); });
    assert.equal(hints()[0], "Opens it in Pull requests; hover to preview"); assert.match(String(hints()[1]), /in your browser$/);
    await act(async () => { choose(true); });
    assert.deepEqual(hints(), [beside, beside]);
  }, createElement("View", null, createElement(PrLinkButton, { link: { url: URL_OF(142), number: 142, ref: "#142", label: "Open #142" }, theme }), files));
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
  try { link.pressLink(URL_OF(142), () => pages.push("browser")); assert.deepEqual(pages, ["example/app#142"]); } finally { link.bindOpenPrPage(null); }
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
  assert.equal(floatPlace([], 10).width, 0, "never less than nothing, in a view as good as gone");
  assert.ok(only.left >= 8 && only.left + only.width <= 900, "with no room beside it, inside the window");
});
