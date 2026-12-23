// sidebar-row-rests-while-its-count-holds. 2026-12-23, a big install: Follow-up's sidebar row counts Needs you from
// Home's model, so every change anywhere drew the row again, with What's new, setup's popup and the toasts mounted in
// it. An open What's new drew its whole list again several times a second.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { createElement as ce } from "react";
import { workspace } from "./fixtures";
import { listEntry } from "../shared/list";
import { pr as reviewPr } from "./support/inbox-pr";
import { DEFAULT_HOME_VIEW } from "../shared/home-arrange";

register("./support/native/hooks.mjs", import.meta.url);
const createElement = (type: unknown, props: unknown) => ce(type as never, props as never);
type Rendered = { unmount(): void };
const { create, act } = await import("react-test-renderer" as string) as { create: (el: unknown) => Rendered; act: (f: () => Promise<void> | void) => Promise<void> };
const { QueryClientProvider } = await import("@tanstack/react-query");
const { testQueryClient } = await import("./support/query-client");
const { sidebarItem } = await import("../client/live");
const { BADGE_KEY, PRS_KEY, notePrsOffered } = await import("../client/prs-entry");
const { homeBuilds } = await import("../client/home-data");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function store<T extends object>(values: T) {
  const listeners = new Set<() => void>(); let version = 0;
  return Object.assign(values, { subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; }, version: () => version, bump() { version++; for (const l of listeners) l(); } });
}
const asking = (id: string) => listEntry(workspace({ id, title: id, mainAgentId: `a-${id}`, questions: [{ id: `q-${id}`, title: "Ship the export?", status: "open", text: "", options: [{ letter: "A", label: "Ship it" }, { letter: "B", label: "Hold" }], recommend: "A", askedAt: "2026-12-23T08:00:00.000Z" }] as never }));

function home() {
  const held = { tracked: [listEntry(workspace({ id: "w1", title: "One" }))] };
  const live = store({ all: () => held.tracked, get: (id: string) => held.tracked.find(w => w.id === id) });
  const inbox = store({ rows: () => [] }), paseo = store({ all: () => [], get: () => undefined, adopt: () => () => undefined });
  const none: never[] = [], compass = {}, context: never[] = [], usage = { resources: null }, queue = { needs: [] };
  const extras = store({ view: () => DEFAULT_HOME_VIEW, sort: () => "attention", sidebarSort: () => "attention", active: () => ({ home: "any", sidebar: "any" }), priorities: () => none, overseer: () => null, usage: () => usage, queue: () => queue, compass: () => compass, context: () => context, alerts: () => none });
  return { held, live, sources: { inbox, live, paseo, extras } as never };
}

test("sidebar-row-rests-while-its-count-holds: a change that moves no count draws nothing but the count", async () => {
  const { held, live, sources } = home();
  // The row and each popup in it are handed `compact` whenever the row draws.
  let reads = 0;
  const theme = { colors: new Proxy({}, { get: () => "#888888" }) };
  const props = { currentScreen: null, openScreen: () => undefined, theme, layout: { get compact() { reads++; return false; } } };
  const Item = sidebarItem(sources, "home");
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: Rendered;
  await act(async () => { r = create(ce(QueryClientProvider, { client } as never, createElement(Item, props))); });
  try {
    assert.ok(reads > 0, "the row draws");
    const builds = homeBuilds(); reads = 0;
    for (let i = 0; i < 5; i++) { held.tracked = [listEntry(workspace({ id: "w1", title: `One ${i}` }))]; await act(() => { live.bump(); }); }
    assert.equal(homeBuilds() - builds, 5, "the count followed each change");
    assert.equal(reads, 0, "the row, its popups and its toasts did not draw again");
    held.tracked = [...held.tracked, asking("w2")];
    await act(() => { live.bump(); });
    assert.ok(reads > 0, "a count that moved draws");
  } finally { await act(() => r.unmount()); client.clear(); }
});

// 2026-12-23, review of this change: the Pull requests button's number was read from the page's copy without following
// it, so it had stayed current only because the row was drawn on every update.
const HOUR = 3_600_000, NOW = Date.parse("2026-12-23T08:00:00.000Z");
const waiting = (number: number, pushedAt: number) => reviewPr({ number, author: { login: "nia-v", name: "Nia Vale" }, requested: "you", reviewers: [{ login: "kai-dev", name: "Kai Doe", state: "waiting" }], mergeable: "blocked", canMerge: false, pushedAt });
const page = (at: number, prs: unknown[]) => ({ at, prs, logins: ["kai-dev"], seen: {}, turn: { a: at } });
test("sidebar-row-rests-while-its-count-holds: with Needs you still, the review count follows the page's read and turns amber on time", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: NOW });
  const { sources } = home();
  let draws = 0;
  const theme = { colors: new Proxy({}, { get: (_, k) => String(k) }) };
  const props = { currentScreen: null, openScreen: () => undefined, theme, layout: { get compact() { draws++; return false; } } };
  notePrsOffered(true);
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(BADGE_KEY, page(NOW - HOUR, [waiting(1, NOW - HOUR)]));
  const Item = sidebarItem(sources, "home", { openPrs: () => undefined });
  let r!: Rendered & { root: { findAll(f: (n: { type: unknown; props: Record<string, unknown> }) => boolean): { props: Record<string, unknown> }[] } };
  await act(async () => { r = create(ce(QueryClientProvider, { client } as never, createElement(Item, props))) as typeof r; });
  /** The Pull requests button's name, with its count, and whether anything on it is amber. */
  const button = () => { const [n] = r.root.findAll(x => x.type === "Pressable" && x.props.testID === "follow-up-one-row-prs") as unknown as { props: Record<string, unknown>; findAll(f: (x: { props: { style?: unknown } }) => boolean): unknown[] }[]; return { label: String(n!.props.accessibilityLabel), amber: n!.findAll(x => [x.props.style].flat(9).some(y => !!y && typeof y === "object" && Object.values(y).includes("statusWarning"))).length > 0 }; };
  const tick = async (ms: number) => { for (let t = 0; t < ms; t += 60_000) await act(async () => { mock.timers.tick(60_000); }); };
  try {
    assert.deepEqual(button(), { label: "Pull requests, 1 need your review", amber: false }, "the badge's own read");
    await act(async () => { client.setQueryData(PRS_KEY, page(NOW, [waiting(1, NOW - HOUR), waiting(2, NOW - 24 * HOUR + 5 * 60_000)])); await new Promise(done => setImmediate(done)); });
    assert.deepEqual(button(), { label: "Pull requests, 2 need your review", amber: false }, "the page's newer read shows at once");
    draws = 0;
    await tick(4 * 60_000);
    assert.equal(button().amber, false); assert.equal(draws, 0, "a minute that changes nothing draws nothing");
    await tick(2 * 60_000);
    assert.equal(button().amber, true, "one has waited over a day");
  } finally { await act(() => r.unmount()); client.clear(); mock.timers.reset(); }
});
