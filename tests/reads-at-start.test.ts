// one-read-per-key-at-mount (invariant 142). 2026-12-24, a big install: opening the app read the asks (377 KB) beside
// the home feed that already carries them, the Pull requests badge twice (266 KB each) and every release note's words
// (261 KB) though nothing showed them. Fixtures are fictional.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { bundleStores, fakeHost, settle } from "./client-stores";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { pr as reviewPr } from "./support/inbox-pr";
import { until } from "./support/until";
import { NOTES_SEEN_KEY, releaseNotesViewSchema, versionsOnly, type ReleaseNotesView } from "../shared/changelog";
import { releaseNotesRpc } from "../shared/contracts";

const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: unknown }[] };
const { useWindowDimensions } = await import("react-native" as string) as { useWindowDimensions(): { height: number } };
const { WhatsNewGate, ReleaseNotesSheet } = await import("../client/release-notes");
const { contributePrsRow } = await import("../client/prs-entry");
const { publishDisplay } = await import("../client/display-store");
const { resetSharedReads } = await import("../client/shared-read");
const { freeWait, FREE_WAIT_MAX_MS } = await import("../client/kept-large");
const { deviceStorage, localViewStorage, setViewStatus } = await import("../shared/settings-nav");
setViewStatus("none");

const HOME = { priorities: [], rank: { running: false }, overseer: null, usage: null, usageLive: true, queue: { needs: [], timeZone: "UTC", revision: "q1" } };
const ASK = { id: "ctx-1", state: "answered", readAt: null };

async function extras(run: (o: { host: ReturnType<typeof fakeHost>; x: { refreshContext(): Promise<void>; context(): unknown[] }; asks: () => number }) => Promise<void>, refused = false) {
  const stores = await bundleStores(); stores.resetSharedReads();
  const host = fakeHost(true, { "follow.context-list": { requests: [ASK] } });
  if (refused) host.setMode(() => "refuse");
  const x = stores.createHomeExtras(host.client as never) as never as Parameters<typeof run>[0]["x"] & { stop(): Promise<void> };
  try { await run({ host, x, asks: () => host.calls.filter(c => c.name === "follow.context-list").length }); } finally { await x.stop(); }
}

test("the asks come with the home feed: a question card or Catch up reads none while it is up, and reads once it is down", { timeout: 60_000 }, () => extras(async ({ host, x, asks }) => {
  await x.refreshContext(); await settle();
  assert.equal(asks(), 0, "before the feed's first value: it brings them");
  host.push("follow.home-feed", { ...HOME, context: [ASK] }); await settle();
  await x.refreshContext(); await settle();
  assert.equal(asks(), 0); assert.equal(x.context().length, 1);
  host.closeAll(); await settle();
  await x.refreshContext(); await settle();
  assert.equal(asks(), 1, "the feed is down");
}));

test("the asks are read when the feed brings none: an older worker, or one that refuses the feed", { timeout: 60_000 }, async () => {
  await extras(async ({ host, x, asks }) => {
    await x.refreshContext();
    host.push("follow.home-feed", HOME); await settle();
    assert.equal(asks(), 1, "asked for before the first value"); assert.equal(x.context().length, 1);
    await x.refreshContext(); await settle();
    assert.equal(asks(), 2);
  });
  await extras(async ({ x, asks }) => {
    await x.refreshContext(); await settle();
    assert.equal(asks(), 1); assert.equal(x.context().length, 1);
  }, true);
});

const view = (over: Partial<ReleaseNotesView> = {}): ReleaseNotesView => ({ version: "4.1.0", name: "Follow-up", installKind: "npm", previous: "4.0.0", updatedAt: null, hostSeen: null, enable_whats_new: true,
  notes: [{ version: "4.1.0", date: "2031-04-02", items: ["The kettle whistles."], full: [{ area: "Kettle", text: "Whistles" }] }, { version: "4.0.0", date: "2031-03-02", items: ["The first kettle."] }], releases: null, ...over });
const words = (r: Rendered) => r.root.findAll(n => n.type === "Text" && typeof n.props.children === "string").map(n => n.props.children as string);
const reads = (start: boolean) => rpcCalls.filter(c => c.name === "follow.release-notes" && !!(c.input as { start?: boolean }).start === start).length;
const forget = () => { delete (globalThis as Record<symbol, unknown>)[Symbol.for("paseo-follow-up.whats-new")]; for (const s of [deviceStorage, localViewStorage]) s.set(NOTES_SEEN_KEY, undefined as never); rpcCalls.length = 0; };
const mount = async (node: unknown) => {
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, node as never)); });
  return { r, close: async () => { await act(async () => { r.unmount(); }); client.clear(); } };
};
const turn = () => act(async () => { await settle(); });
const serve = (full: ReleaseNotesView, whole: () => unknown = () => full) => { rpc.reply = (name, input) =>
  name === "follow.release-notes" ? ((input as { start?: boolean }).start ? { ...full, notes: versionsOnly(full.notes) } : whole())
  : name === "follow.onboarding" ? { install: "existing", status: "done", step: "connect", show: false, offer: false, holdsAutoSends: false, closed: false, reopened: false } : {}; };

test("start reads the notes' versions only, and an unread What's new still opens by itself with its words", async () => {
  forget(); serve(view());
  const { r, close } = await mount(createElement(WhatsNewGate, { surface: "home", theme, compact: true }));
  try {
    await until(async () => { await turn(); return words(r).includes("The kettle whistles."); }, "What's new opens by itself");
    assert.deepEqual([reads(true), reads(false)], [1, 1]);
  } finally { await close(); }
  forget(); serve(view({ previous: "4.1.0" }));
  const seen = await mount(createElement(WhatsNewGate, { surface: "home", theme, compact: true }));
  try { await until(async () => { await turn(); return reads(true) > 0; }, "the start read, after the first paint"); await turn(); assert.deepEqual([reads(true), reads(false)], [1, 0], "nothing new: no words read"); assert.deepEqual(words(seen.r), []); } finally { await seen.close(); }
});

test("release notes opened by hand draw on the press, then their words, or why there are none", async () => {
  forget(); let answer!: (v: unknown) => void; serve(view(), () => new Promise(done => { answer = done; }));
  const { r, close } = await mount(createElement(ReleaseNotesSheet, { theme, compact: false, onClose: () => undefined }));
  try {
    await turn();
    assert.ok(words(r).includes("What's new in Follow-up"), "open before the answer");
    // 2026-12-24, the harness at 1440x900: eight lines made a 311 px sheet that jumped to 724 px as the words arrived.
    const placeholder = r.root.findAll(n => n.type === "View" && n.props.accessibilityLabel === "Reading the release notes")[0]!;
    const tall = (placeholder.props.children as { props: { style: { height: number } } }[]).reduce((sum, line) => sum + line.props.style.height, 0);
    assert.ok(tall >= useWindowDimensions().height * 0.85, `the placeholder fills the sheet (${tall} px)`);
    answer(view());
    await until(async () => { await turn(); return words(r).includes("The kettle whistles."); }, "then its words");
  } finally { await close(); }
  forget(); serve(view(), () => Promise.reject(new Error("the host is away")));
  const failed = await mount(createElement(ReleaseNotesSheet, { theme, compact: false, onClose: () => undefined }));
  try { await until(async () => { await turn(); return words(failed.r).some(t => t.startsWith("Couldn't read the release notes")); }, "it says so"); } finally { await failed.close(); }
});

test("the start read is a valid view, and small: versions and dates", () => {
  const start = { ...view(), notes: versionsOnly(view().notes) };
  assert.deepEqual(releaseNotesViewSchema.parse(start), start);
  assert.deepEqual(start.notes, [{ version: "4.1.0", date: "2031-04-02", items: [] }, { version: "4.0.0", date: "2031-03-02", items: [] }]);
  assert.deepEqual(releaseNotesRpc.input.parse({}), {}, "an agent's read is the whole");
});

test("the Pull requests badge reads once for its row and its count, and the row draws the right count", async () => {
  resetSharedReads();
  const now = Date.now();
  const pr = reviewPr({ number: 1, author: { login: "nia-v", name: "Nia Vale" }, requested: "you", reviewers: [{ login: "kai-dev", name: "Kai Doe", state: "waiting" }], mergeable: "blocked", createdAt: new Date(now - 3_600_000).toISOString(), pushedAt: new Date(now - 3_600_000).toISOString() } as never);
  const answer = { at: now, prs: [pr], logins: ["kai-dev"], seen: {}, turn: { a: now } };
  let asked = 0; rpcCalls.length = 0;
  rpc.reply = name => name === "follow.pr-inbox-badge" ? answer : {};
  let Row: unknown;
  const stop = contributePrsRow({ rpc: async () => { asked++; return answer; }, addSidebarHeaderItem: (item: { Component: unknown }) => { Row = item.Component; return () => undefined; } } as never, () => undefined);
  try {
    publishDisplay({ sidebar_rows: "four" } as never);
    await until(async () => { await settle(); return !!Row; }, "the row is offered");
    const { r, close } = await mount(createElement(Row, { openScreen: () => undefined, theme, layout: { compact: false } }));
    try {
      await until(async () => { await turn(); return words(r).includes("1"); }, "the count");
      assert.equal(asked + rpcCalls.filter(c => c.name === "follow.pr-inbox-badge").length, 1);
    } finally { await close(); }
  } finally { stop(); }
});

test("a hidden tab, whose short timers take a second each, waits no longer than the limit", () => {
  mock.timers.enable({ apis: ["Date"], now: 0 });
  const g = globalThis as unknown as { setTimeout: unknown }; const was = g.setTimeout;
  let next: (() => void) | null = null; g.setTimeout = (run: () => void) => { next = run; return 0; };
  try {
    let done = false, waited = 0; freeWait(500, () => { done = true; });
    while (!done) { mock.timers.tick(1_000); waited += 1_000; next!(); }
    assert.equal(waited, FREE_WAIT_MAX_MS);
  } finally { g.setTimeout = was; mock.timers.reset(); }
});
