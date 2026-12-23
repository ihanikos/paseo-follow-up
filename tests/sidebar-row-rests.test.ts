// sidebar-row-rests-while-its-count-holds. 2026-12-23, a big install: Follow-up's sidebar row counts Needs you from
// Home's model, so every change anywhere drew the row again, with What's new, setup's popup and the toasts mounted in
// it. An open What's new drew its whole list again several times a second.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { createElement as ce } from "react";
import { workspace } from "./fixtures";
import { listEntry } from "../shared/list";
import { DEFAULT_HOME_VIEW } from "../shared/home-arrange";

register("./support/native/hooks.mjs", import.meta.url);
const createElement = (type: unknown, props: unknown) => ce(type as never, props as never);
type Rendered = { unmount(): void };
const { create, act } = await import("react-test-renderer" as string) as { create: (el: unknown) => Rendered; act: (f: () => Promise<void> | void) => Promise<void> };
const { QueryClientProvider } = await import("@tanstack/react-query");
const { testQueryClient } = await import("./support/query-client");
const { sidebarItem } = await import("../client/live");
const { homeBuilds } = await import("../client/home-data");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function store<T extends object>(values: T) {
  const listeners = new Set<() => void>(); let version = 0;
  return Object.assign(values, { subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; }, version: () => version, bump() { version++; for (const l of listeners) l(); } });
}
const asking = (id: string) => listEntry(workspace({ id, title: id, mainAgentId: `a-${id}`, questions: [{ id: `q-${id}`, title: "Ship the export?", status: "open", text: "", options: [{ letter: "A", label: "Ship it" }, { letter: "B", label: "Hold" }], recommend: "A", askedAt: "2026-12-23T08:00:00.000Z" }] as never }));

test("sidebar-row-rests-while-its-count-holds: a change that moves no count draws nothing but the count", async () => {
  let tracked = [listEntry(workspace({ id: "w1", title: "One" }))];
  const live = store({ all: () => tracked, get: (id: string) => tracked.find(w => w.id === id) });
  const inbox = store({ rows: () => [] }), paseo = store({ all: () => [], get: () => undefined, adopt: () => () => undefined });
  const none: never[] = [], compass = {}, context: never[] = [], usage = { resources: null }, queue = { needs: [] };
  const extras = store({ view: () => DEFAULT_HOME_VIEW, sort: () => "attention", sidebarSort: () => "attention", active: () => ({ home: "any", sidebar: "any" }), priorities: () => none, overseer: () => null, usage: () => usage, queue: () => queue, compass: () => compass, context: () => context, alerts: () => none });
  // The row and each popup in it are handed `compact` whenever the row draws.
  let reads = 0;
  const theme = { colors: new Proxy({}, { get: () => "#888888" }) };
  const props = { currentScreen: null, openScreen: () => undefined, theme, layout: { get compact() { reads++; return false; } } };
  const Item = sidebarItem({ inbox, live, paseo, extras } as never, "home");
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: Rendered;
  await act(async () => { r = create(ce(QueryClientProvider, { client } as never, createElement(Item, props))); });
  try {
    assert.ok(reads > 0, "the row draws");
    const builds = homeBuilds(); reads = 0;
    for (let i = 0; i < 5; i++) { tracked = [listEntry(workspace({ id: "w1", title: `One ${i}` }))]; await act(() => { live.bump(); }); }
    assert.equal(homeBuilds() - builds, 5, "the count followed each change");
    assert.equal(reads, 0, "the row, its popups and its toasts did not draw again");
    tracked = [...tracked, asking("w2")];
    await act(() => { live.bump(); });
    assert.ok(reads > 0, "a count that moved draws");
  } finally { await act(() => r.unmount()); client.clear(); }
});
