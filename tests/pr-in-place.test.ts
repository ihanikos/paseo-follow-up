// Invariant `a-pr-opens-beside-its-context` (fork issue #7): once chosen (Display `enable_pr_beside`), a press that opens
// one PR's details, from any surface, draws them beside what the developer was reading. The view behind stays mounted, so its filter, scroll, selection and
// unsent words are there when the panel closes; only an explicit "Open full page" leaves for the Pull requests page.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { pr, snapshot, workspace } from "./fixtures";
import { until } from "./support/until";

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
    // Every read and write that stores nothing on a host takes the same way from any surface.
    const { usePrRpc } = await import("../client/prs-fleet");
    const about = [prThreadRpc, prPatchRpc, prImageRpc];
    const sends: ((i: unknown) => unknown)[] = [];
    function Calls() { for (const [i, c] of about.entries()) sends[i] = usePrRpc(c as never, c === prImageRpc ? "example/app#142" : undefined) as never; return null; }
    await act(async () => { create(createElement(Calls, null)); });
    calls.length = 0;
    for (const [i, c] of about.entries()) void sends[i]!(c === prImageRpc ? { url: "https://example.com/a.png" } : { key: "example/app#142" });
    assert.deepEqual(calls.map(c => c.split(":").slice(0, 2).join(":")), about.map(c => `kiln:${c.name}`));
  } finally { registered.forEach(r => r.remove()); resetAssistantHost(); }
});

/** What index.client.tsx gives the merged page's router: the hosts it lists, and the first of them. */
const routed = (fleet: import("../client/prs-fleet").PrsFleet | null) => ({ fleet, ...(fleet ? { alone: fleet.hosts.split("|")[0] } : {}) });
/** Three hosts' copies: harbor is the Assistant's, kiln's workspace tracks #142 while `tracked`, slate is where the developer looks. */
async function threeHosts(run: (t: { calls: string[]; down: Set<string>; known: Set<string>; drafts: Record<string, string[]>; tracked: { on: boolean }; error: { of: (host: string) => Error }; mount(merged: boolean): Promise<import("../client/prs-fleet").PrsFleet | null>; send(c: { name: string }, input?: object): Promise<unknown> }) => Promise<void>) {
  const { registerSettingsCopy } = await import("../client/settings-host"), { usePrRpc, createPrsFleet, PrsFleetRouter } = await import("../client/prs-fleet");
  const { refHost } = await import("./support/native/plugin-client.mjs" as string);
  const calls: string[] = [], down = new Set<string>(), known = new Set(["harbor", "kiln", "slate"]), drafts: Record<string, string[]> = { harbor: [], kiln: [], slate: [] }, tracked = { on: true };
  const error = { of: (host: string) => new Error(`Paseo host is disconnected: srv_${host}`) };
  const answer = (host: string) => async (contract: { name: string }, input: { op?: string; key?: string }) => {
    if (down.has(host)) throw error.of(host);
    if (contract.name === prInboxRpc.name) return { prs: [{ repo: "example/app", number: 142, ...(host === "kiln" && tracked.on ? { workspace: "ws-1" } : {}) }], logins: ["dana"], seen: {}, sections: { custom: [], prefs: {} }, customKeys: {}, at: 1, error: null, waitUntil: null, outcomes: {}, boot: "x" };
    calls.push(`${host}:${contract.name}`);
    if (contract.name === prReviewActRpc.name && input.op === "submit") drafts[host] = [];
    const review = { key: "", summary: "", head: "", onGithub: 0, comments: drafts[host]!.map(id => ({ id })) };
    return contract.name === prReviewRpc.name ? review : contract.name === prReviewActRpc.name ? { review } : contract.name === prDetailRpc.name ? { key: "example/app#142", body: "Retries each delivery.", images: {}, threads: [], threadsTotal: 0, threadsCursor: null, files: [], filesTotal: 0, filesCursor: null, assignees: [], linked: [], checks: [], checksTotal: 0, mine: false } : { from: host };
  };
  const copies = ["harbor", "kiln", "slate"].map(host => ({ host, workspaceIds: () => [], subscribe: () => () => undefined, knownHost: () => known.has(host) ? host : null, open: () => undefined, tracksPr: (k: string) => host === "kiln" && tracked.on && k === "example/app#142", rpc: answer(host) }));
  const registered = copies.map(c => registerSettingsCopy(c as never)), reply = rpc.reply;
  const here = answer("slate"); rpc.reply = (name: string, input: object) => here({ name }, input);
  assistantRpc();
  Object.assign((globalThis as { __followUpAssistant?: object }).__followUpAssistant!, { choice: { hostId: "harbor", label: "harbor" }, copies: [{ hostId: "harbor", rpc: copies[0]!.rpc }] });
  const all = [prDetailRpc, prPatchRpc, prImageRpc, prThreadRpc, prReviewRpc, prReviewActRpc], sends = new Map<string, (i: unknown) => Promise<unknown>>();
  function Calls() { for (const c of all) sends.set(c.name, usePrRpc(c as never, c === prImageRpc ? "example/app#142" : undefined) as never); return null; }
  const mount = async (merged: boolean) => {
    refHost.set({ hosts: ["harbor", "kiln", "slate"].map(serverId => ({ serverId, label: serverId, status: down.has(serverId) ? "offline" : "online" })), workspaces: [], titles: {} });
    // The merged page lists only hosts that are up.
    const listed = ["harbor", "kiln", "slate"].filter(h => !down.has(h)).map(h => ({ hostId: h, rpc: copies.find(c => c.knownHost() === h || c.host === h)!.rpc as never })), fleet = merged ? createPrsFleet(listed, () => "harbor") : null;
    await fleet?.read({});
    await act(async () => { create(createElement(PrsFleetRouter, { ...routed(fleet), children: createElement(Calls, null) })); });
    return fleet;
  };
  try { await run({ calls, down, known, drafts, tracked, error, mount, send: (c, input = {}) => sends.get(c.name)!(c === prImageRpc ? { url: "https://example.com/a.png" } : { key: "example/app#142", ...input }) }); }
  finally { rpc.reply = reply; registered.forEach(r => r.remove()); resetAssistantHost(); refHost.set({ hosts: [], workspaces: [], titles: {} }); choose(true); }
}

test("with two hosts and with three, a PR is asked of the host that tracks it, before and after every host has its place", async () => {
  // The copies as index.client.tsx makes them: each proves its host by its own workspaces alone (invariant 881).
  const { createPaseoWorkspaces, HostWorkspaces } = await import("../client/home-data"), { registerSettingsCopy, useHostCopies } = await import("../client/settings-host");
  const { usePrRpc, usePrsFleet, PrsFleetRouter } = await import("../client/prs-fleet"), { refHost } = await import("./support/native/plugin-client.mjs" as string), reply = rpc.reply;
  const orders = (names: string[]): string[][] => names.length < 2 ? [names] : names.flatMap(n => orders(names.filter(x => x !== n)).map(rest => [n, ...rest]));
  const rows = (n: string) => [0, 1].map(i => ({ kind: "workspace", key: `srv_${n}:${n}-${i}`, hostId: `srv_${n}`, id: `${n}-${i}`, name: `${n} ${i}`, title: `${n} ${i}` }));
  for (const all of [["harbor", "kiln"], ["harbor", "kiln", "slate"]]) for (const names of orders(all)) for (const first of all) for (const mounted of all) {
    const said = `${names.join(", ")} registered, ${first} loaded first, ${mounted} on screen`, asked: string[] = [], keyOf = (n: string) => `example/app#${142 + all.indexOf(n)}`;
    const show = (from: string[]) => refHost.set({ hosts: all.map(n => ({ serverId: `srv_${n}`, label: n, status: "online" })), workspaces: from.flatMap(rows), titles: {} });
    show([first]);
    rpc.reply = async (_: string, i: { key?: string }) => { asked.push(`${i.key} on the screen's own copy`); return {}; };
    const copies = names.map(n => {
      const list = async (o: { page?: { limit?: number } } = {}) => ({ entries: rows(n).slice(0, o.page?.limit ?? 99), pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } });
      const paseo = createPaseoWorkspaces({ paseo: { workspaces: { subscribe: () => () => undefined, list, ref: () => ({ refresh: async () => null }) } } } as never);
      const answer = async (c: { name: string }, i: { key?: string }) => { if (c.name === prInboxRpc.name) return { prs: all.map(x => ({ repo: "example/app", number: 142 + all.indexOf(x), ...(x === n ? { workspace: `${n}-0` } : {}) })), logins: ["dana"], seen: {}, sections: { custom: [], prefs: {} }, customKeys: {}, at: 1, error: null, waitUntil: null, outcomes: {}, boot: n }; asked.push(`${i.key} on ${n}`); return {}; };
      return { n, paseo, copy: registerSettingsCopy({ workspaceIds: paseo.ids, subscribe: paseo.subscribe, knownHost: () => n === mounted ? `srv_${n}` : null, tracksPr: (k: string) => k === keyOf(n), open: () => undefined, rpc: answer } as never) };
    });
    let fleet: import("../client/prs-fleet").PrsFleet | null = null, placed: string[] = [], send!: (i: unknown) => Promise<unknown>;
    const Calls = () => { send = usePrRpc(prDetailRpc as never) as never; return null; };
    const Away = ({ on }: { on: boolean }) => { const list = useHostCopies({ key: copies.find(c => c.n === mounted)!.copy.key, hostId: `srv_${mounted}` }); placed = list.map(c => c.hostId).sort(); fleet = usePrsFleet(list, null);
      return createElement(PrsFleetRouter, { ...(on ? { fleet, alone: list[0]?.hostId } : { fleet: null }), children: createElement(Calls, null) }); };
    const draw = (on: boolean) => createElement("View", null, ...copies.map(c => createElement(HostWorkspaces, { key: c.n, paseo: c.paseo })), createElement(Away, { key: "page", on }));
    const each = async (when: string) => { for (const n of all) { asked.length = 0; await send({ key: keyOf(n) }); assert.deepEqual(asked, [`${keyOf(n)} on ${n}`], `${said}: ${when}`); } };
    let r!: Rendered; await act(async () => { r = create(draw(false)); });
    try {
      await each("before the other hosts loaded");
      show(all); await act(async () => { await until(() => copies.every(c => c.paseo.ids().length > 0), `${said}: each copy's workspaces`); });
      await act(async () => { r.update(draw(false)); }); await each("with every host's workspaces, off the page");
      assert.deepEqual(placed, all.map(n => `srv_${n}`), `${said}: every host is in the merged list`);
      await act(async () => { await fleet!.read({}); r.update(draw(true)); }); await each("on the merged page");
    } finally { await act(async () => { r.unmount(); }); for (const c of copies) { c.copy.remove(); await c.paseo.stop(); } rpc.reply = reply; refHost.set({ hosts: [], workspaces: [], titles: {} }); }
  }
});

test("every call about a PR is answered while any host is up, and an unsent review is where main has it", async () => {
  // On main the panel, a sheet and a preview ask the host the developer looks at (slate, up in every row), and the merged
  // page a host it lists (all up): each of these calls works there in every row, so each has to work here.
  const free = [prDetailRpc, prPatchRpc, prImageRpc, prThreadRpc];
  let rows = 0;
  for (const setting of [true, false]) for (const tracked of [true, false]) for (const ownerUp of [true, false]) for (const leadUp of [true, false]) for (const merged of [true, false]) for (const placed of [true, false])
    await threeHosts(async t => {
      choose(setting); t.tracked.on = tracked;
      if (!ownerUp) t.down.add("kiln"); if (!leadUp) t.down.add("harbor");
      if (!placed) t.known.clear();
      const row = JSON.stringify({ setting, tracked, ownerUp, leadUp, merged, placed }); rows++;
      await t.mount(merged);
      const preferred = tracked && ownerUp ? "kiln" : leadUp ? "harbor" : null;
      const at = async (c: { name: string }, input?: object) => { t.calls.length = 0; await t.send(c, input); assert.equal(t.calls.length, 1, `${row}: once`); return t.calls[0]!.split(":")[0]!; };
      for (const c of free) { const host = await at(c, { action: "reply" }); if (merged) continue; if (placed && preferred) assert.equal(host, preferred, `${row}: ${c.name}`); else assert.ok(!t.down.has(host), `${row}: ${c.name}`); }
      // Main: the merged page's owner (the tracking host it lists, else the Assistant's, else the first), elsewhere the view's own host.
      const main = !merged ? "slate" : preferred ?? (ownerUp ? "kiln" : "slate");
      if (merged) for (const c of free) assert.equal(await at(c, { action: "reply" }), main, `${row}: ${c.name}, as the review`);
      assert.equal(await at(prReviewRpc), main, row);
      for (const op of ["add", "summary", "submit"]) assert.equal(await at(prReviewActRpc, { op, event: "approve" }), main, `${row}: ${op}`);
    });
  assert.equal(rows, 64);
});

test("comments written in a view stay in its box and go with its review, whichever host tracks the PR and after a reload", async () => {
  for (const setting of [true, false]) for (const before of [true, false]) for (const down of [[], ["kiln"], ["harbor", "kiln"]]) await threeHosts(async t => {
    // Written before this version, or before the change below: they are on the view's own host.
    choose(setting); t.drafts.slate = ["c1", "c2"]; t.tracked.on = before; await t.mount(false);
    const shown = async () => ((await t.send(prReviewRpc)) as { comments: { id: string }[] }).comments.map(c => c.id);
    assert.deepEqual(await shown(), ["c1", "c2"]);
    // Another workspace tracks the PR, hosts come and go, the app loads anew.
    t.tracked.on = !before; for (const h of down) t.down.add(h); await t.mount(false);
    assert.deepEqual(await shown(), ["c1", "c2"]);
    t.calls.length = 0; await t.send(prReviewActRpc, { op: "submit", event: "approve", shown: ["c1", "c2"] });
    assert.deepEqual(t.calls, [`slate:${prReviewActRpc.name}`]); assert.deepEqual(t.drafts.slate, []);
  });
});

test("on the merged page, and in a panel opened from it, a PR's words and its review are asked of the page's one owner", async () => {
  const { PrsFleetRouter } = await import("../client/prs-fleet");
  await threeHosts(async t => {
    // The page's list said kiln tracks the PR; kiln's own copy no longer does, so away from the page it is harbor's.
    const fleet = await t.mount(true); t.tracked.on = false;
    for (const c of [prDetailRpc, prPatchRpc, prImageRpc, prThreadRpc, prReviewRpc, prReviewActRpc]) { t.calls.length = 0; await t.send(c, { action: "reply", op: "add" }); assert.deepEqual(t.calls, [`kiln:${c.name}`]); }
    // As index.client.tsx draws the page: the router around its room, whose panel a link on the page opens.
    const page = createElement("Pressable", { accessibilityLabel: "a row in Stats", onPress: () => link.pressLink(URL_OF(142), () => undefined) });
    let r!: Rendered; choose(true); t.calls.length = 0;
    await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(PrsFleetRouter, { ...routed(fleet), children: createElement(KeyboardRoom, { compact: false, theme } as never, page) }))); });
    await press(named(r.root, /a row in Stats/), "a PR link on the page");
    assert.equal(panels(r).length, 1);
    const asked = (name: string) => t.calls.filter(c => c.endsWith(`:${name}`));
    await act(() => until(() => asked(prReviewRpc.name).length > 0 && asked(prDetailRpc.name).length > 0));
    assert.deepEqual([...new Set(t.calls)].sort(), [`kiln:${prDetailRpc.name}`, `kiln:${prReviewRpc.name}`].sort());
    await act(async () => { r.unmount(); });
  });
  // A listed host that never got a call that stores nothing passes it to the page's own; a review waits for its host.
  await threeHosts(async t => {
    await t.mount(true); t.down.add("kiln"); t.calls.length = 0;
    await t.send(prThreadRpc, { action: "reply" }); assert.deepEqual(t.calls, [`slate:${prThreadRpc.name}`]);
    await assert.rejects(t.send(prReviewRpc)); assert.equal(t.calls.length, 1);
  });
  // With this view's own host away as well, the one still up answers.
  const { noteFleetHost } = await import("../client/last-known"); noteFleetHost("slate");
  for (const merged of [true, false]) await threeHosts(async t => {
    t.down.add("slate"); await t.mount(merged); t.down.add("kiln"); t.calls.length = 0;
    await t.send(prThreadRpc, { action: "reply" }); assert.deepEqual(t.calls, [`harbor:${prThreadRpc.name}`], `merged: ${merged}`);
  });
});

test("a call that may have been done is not made twice, and a host's own answer stands", async () => {
  await threeHosts(async t => {
    const lost = (more: object) => () => Object.assign(new Error("Connection timed out"), { code: "DAEMON_CONNECTION_LOST", ...more });
    t.known.clear(); await t.mount(false); t.down.add("kiln");
    for (const [of, again] of [[lost({}), true], [() => new Error("Transport not connected (status: disconnected)"), true], [lost({ outcome: "unknown" }), false], [() => new Error("GitHub: not found"), false]] as const) {
      t.error.of = of; t.calls.length = 0;
      if (again) await t.send(prThreadRpc, { action: "reply" }); else await assert.rejects(t.send(prThreadRpc, { action: "reply" }), { message: of().message });
      assert.equal(t.calls.length, again ? 1 : 0, of().message);
    }
  });
});

test("this copy registers with the host it was told by any way, and with its merged and closed PRs too", async () => {
  const { readFile } = await import("node:fs/promises");
  const line = (await readFile("index.client.tsx", "utf8")).split("\n").find(l => l.includes("registerSettingsCopy({"));
  assert.match(await readFile("index.client.tsx", "utf8"), /<PrsFleetRouter fleet=\{usePrsFleet\(copies, useAssistantHostId\(\)\)\} alone=\{copies\[0\]\?\.hostId\}>/, "what `routed` gives the router");
  assert.match(line ?? "", /knownHost: copyHost, tracksPr: key => sources\.live\.all\(\)\.some\(w => !!findPr\(linkablePrs\(w\), key\)\)/);
});

test("a copy knows its host from its place in the merged list before any surface of it opened", async () => {
  const { copyHost, notedHost, noteFleetHost } = await import("../client/last-known");
  assert.equal(notedHost(), null);
  noteFleetHost("kiln"); assert.equal(copyHost(), "kiln"); assert.equal(notedHost(), null);
  // So an unsent review read there says whose it is, before the first word is written.
  const { usePrRpc } = await import("../client/prs-fleet"), was = rpc.reply; let read!: (i: unknown) => Promise<{ host?: string }>, r!: Rendered;
  rpc.reply = () => Promise.resolve({ key: "example/app#142", comments: [], summary: "" });
  function Read() { read = usePrRpc(prReviewRpc as never) as never; return null; }
  await act(async () => { r = create(createElement(Read, null)); });
  // And an answer this copy gives for an owner that never got the call says that it is this copy's.
  const { registerSettingsCopy } = await import("../client/settings-host"); let detail!: (i: unknown) => Promise<{ pr: { host?: string } }>;
  const copies = ["harbor", "kiln"].map(host => registerSettingsCopy({ workspaceIds: () => [], subscribe: () => () => undefined, knownHost: () => host, open: () => undefined, tracksPr: () => host === "harbor", rpc: async () => { throw new Error("Paseo host is disconnected: srv_harbor"); } } as never));
  function Detail() { detail = usePrRpc(prDetailRpc as never) as never; return null; }
  try {
    assert.equal((await read({ key: "example/app#142" })).host, "kiln");
    rpc.reply = () => Promise.resolve({ pr: { key: "example/app#142" } }); await act(async () => { r.update(createElement(Detail, null)); });
    assert.equal((await detail({ key: "example/app#142" })).pr.host, "kiln");
  } finally { copies.forEach(c => c.remove()); rpc.reply = was; await act(async () => { r.unmount(); }); }
});

test("with this copy's host down and the Assistant's host not chosen yet, a PR is read from a host that is up", async () => {
  const { copyHost, noteFleetHost } = await import("../client/last-known"), was = copyHost();
  noteFleetHost("slate");
  try {
    for (const down of [["slate"], ["slate", "harbor"], []]) await threeHosts(async t => {
      resetAssistantHost(); t.tracked.on = false; for (const h of down) t.down.add(h); await t.mount(false); t.calls.length = 0;
      await t.send(prDetailRpc);
      assert.deepEqual(t.calls, [`${["slate", "harbor", "kiln"].find(h => !down.includes(h))}:${prDetailRpc.name}`], `down: ${down.join()}`);
    });
  } finally { noteFleetHost(was ?? "kiln"); }
});

test("a PR the page's list doesn't hold has its head and the developer's name from its own read: a comment on its code finds its line after a push", async () => {
  const { askLine, askDone } = await import("../client/thread-keys"), { PRS_KEY } = await import("../client/prs-entry"), { PrDetailBody } = await import("../client/pr-detail");
  const key = "example/app#142", reply = rpc.reply, row = { repo: "example/app", number: 142, title: "Retry declined cards", url: URL_OF(142), author: { login: "dana", name: "Dana" }, state: "OPEN", draft: false, baseRef: "main", headRef: "retry", headSha: "sha2", pushedAt: 1, updatedAt: 1, additions: 1, deletions: 0, files: 1,
    threads: { resolved: 0, total: 0, fromOthers: false }, reviewers: [], requested: null, yourReview: null, decision: "required", checks: { state: "none", passed: 0, failed: 0, running: 0, failedNames: [] }, mergeable: "clean", canMerge: true, autoMerge: false, inQueue: false };
  const comment = { id: "c1", body: "Why 72?", at: 1, line: { path: "a.ts", side: "new", line: 1, code: ["return 72;"], head: "sha1" } };
  // One host with the page not visited yet; several, whose merged list is kept under a name of its own. The panel, and a link's preview.
  for (const several of [false, true]) for (const beside of [true, false]) {
    const asks: { was: string; now: string }[] = []; choose(beside);
    rpc.reply = (name: string, input: { was: string; now: string }) => {
      if (name === "follow.pr-line-now") { asks.push(input); return Promise.resolve({ first: null }); }
      if (name === prDetailRpc.name) return Promise.resolve({ key, title: row.title, state: "OPEN", pr: row, logins: ["dana"], body: "Retries.", images: {}, threads: [], threadsTotal: 0, threadsCursor: null, files: [{ path: "a.ts", additions: 1, deletions: 0, status: "modified" }], filesTotal: 1, filesCursor: null, assignees: [], linked: [], checks: [], checksTotal: 0, mine: true });
      if (name === prReviewRpc.name) return Promise.resolve({ key, summary: "", head: "sha1", comments: [comment], onGithub: 0, onCode: true });
      return name === prPatchRpc.name ? Promise.resolve({ path: "a.ts", head: "sha2", patch: "@@ -0,0 +1,1 @@\n+return 24;" }) : new Promise(() => undefined);
    };
    const client = testQueryClient(); if (several) client.setQueryData([...PRS_KEY, "fleet", "harbor|kiln"], { prs: [row], logins: ["dana"] });
    let r!: Rendered, props!: { onLongPress?: () => void; preview: unknown };
    function Line() { props = link.usePrLink(URL_OF(142), { current: null }, () => undefined) as never; return props.preview as never; }
    try {
      askLine(key, "c1");
      await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(KeyboardRoom, { compact: false, theme }, createElement(Line, null)))); });
      await act(async () => { if (beside) link.pressLink(URL_OF(142), () => undefined); else props.onLongPress!(); });
      await act(() => until(() => asks.length > 0));
      assert.deepEqual([asks[0]!.was, asks[0]!.now], ["sha1", "sha2"], JSON.stringify({ several, beside }));
      const s = r.root.findAll(n => (n.type as unknown) === PrDetailBody)[0]!.props.s as { me: string[] }; assert.deepEqual(s.me, ["dana"], "their own words read You");
    } finally { askDone(); await act(async () => { r.unmount(); }); client.clear(); rpc.reply = reply; choose(true); }
  }
});

test("the open PR pressed again under its name in another case is still that PR: nothing of it starts over", async () => {
  await surface(async r => {
    const at = (repo: string) => act(async () => { link.openPrBeside({ key: `${repo}#430`, repo, number: 430, url: `https://github.com/${repo}/pull/430` }); });
    // What the body keeps (its tab, folds, drafts) and reads goes by the name it was opened under.
    for (const [press, shows] of [["example/web", "example/web #430"], ["Example/Web", "example/web #430"], ["example/api", "example/api #430"]] as const) { await at(press); assert.ok(texts(panels(r)[0]).includes(shows), `${press}: ${texts(panels(r)[0])}`); }
  });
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

test("a press on a link row closes its hover preview, whatever the setting", async () => {
  const heard: Record<string, (e: unknown) => void> = {}, { Platform } = await import("./support/native/react-native.mjs" as string), os = Platform.OS; Platform.OS = "web"; // a preview on hover
  const node = { getBoundingClientRect: () => ({ left: 10, top: 10, right: 110, bottom: 30, width: 100, height: 20 }), addEventListener: (t: string, f: (e: unknown) => void) => { heard[t] ??= f; }, removeEventListener() {}, contains: () => false, focus() {} };
  for (const on of [false, true]) {
    choose(on); let went = 0, r!: Rendered; for (const k of Object.keys(heard)) delete heard[k];
    const row = createElement(link.PrHover, { url: URL_OF(142), browser: () => undefined, children: createElement("Text", null, "the limit") });
    await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(KeyboardRoom, { compact: false, theme }, row)), { createNodeMock: () => node }); });
    const previews = () => r.root.findAll(n => (n.type as unknown) === "View" && !!(n.props.dataSet as { followPrPreview?: unknown } | undefined)?.followPrPreview).length;
    try {
      await act(async () => { heard.mouseenter!({}); }); await until(async () => { await act(async () => {}); return previews() === 1; }, "the preview");
      assert.equal(previews(), 1, `${on}: up`);
      await act(async () => { link.pressBeside(URL_OF(142), () => { went++; }); });
      assert.deepEqual([previews(), went], [0, on ? 0 : 1], `${on}`);
    } finally { await act(async () => { r.unmount(); }); choose(true); }
  }
  Platform.OS = os;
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
    const beside = "Opens its details here";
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

test("on a phone a PR opened from a chat's row stays open when Paseo drops that row, and goes with the chat", async () => {
  const got = new Map<string, unknown>(), take = (k: string) => (i: { Component: unknown }) => { got.set(k, i.Component); };
  const client = withPrPanel({ addTimelineRenderer: take("row"), addComposerPillItem: take("composer") } as never) as unknown as Record<string, (i: object) => void>;
  client.addTimelineRenderer!({ Component: () => createElement(Notification, null) }); client.addComposerPillItem!({ Component: () => null });
  let show!: (what: { row: boolean; composer: boolean }) => void, r!: Rendered;
  function Chat() { const [on, set] = useState({ row: true, composer: true }); show = set; return createElement("View", null, on.composer ? createElement(got.get("composer") as never, { theme }) : null, on.row ? createElement(got.get("row") as never, { theme }) : null); }
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(Chat, null))); });
  try {
    await pressLink(r, /#142/); assert.equal(panels(r).length, 1);
    await act(async () => { show({ row: false, composer: true }); }); assert.equal(panels(r).length, 1, "the row went, its chat didn't");
    await closeSheet(r); assert.equal(panels(r).length, 0);
    await act(async () => { show({ row: true, composer: true }); }); await pressLink(r, /#142/); assert.equal(panels(r).length, 1);
    await act(async () => { show({ row: false, composer: false }); }); assert.equal(panels(r).length, 0, "gone with its chat");
  } finally { await act(async () => { r.unmount(); }); }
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
