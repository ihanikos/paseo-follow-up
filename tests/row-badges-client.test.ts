// Invariant 113 (row-badges-replace-sidebar-labels), the client half: on a Paseo with workspace-row badges Follow-up
// registers exactly one item (Done, its own Show-menu toggle) fed by the live store it already has; on an older
// Paseo nothing registers, so the worker's Done label is the only Done on the row.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create } from "./support/render";

const { contributeRowBadges } = await import("../client/row-badges");
const { listEntry } = await import("../shared/list");
const { clock, workspace, pr, snapshot } = await import("./fixtures");

const done = workspace({ id: "w-done", prs: [pr({ snapshot: snapshot({ state: "MERGED" }) })], completion: { summary: "Shipped", declaredAt: new Date(clock).toISOString() } });
const open = workspace({ id: "w-open" });

function liveStore(rows: ReturnType<typeof workspace>[]) {
  let map = new Map(rows.map(w => [w.id, listEntry(w)]));
  const listeners = new Set<() => void>();
  return {
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    get: (id: string) => map.get(id),
    set(rows: ReturnType<typeof workspace>[]) { map = new Map(rows.map(w => [w.id, listEntry(w)])); for (const l of listeners) l(); },
  };
}

/** The inbox the badges read; `push` is the worker's feed. */
function inboxStore() {
  let rows: unknown[] = []; const listeners = new Set<() => void>();
  return { rows: () => rows as never, subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; }, push(next: unknown[]) { rows = next; for (const l of listeners) l(); }, listening: () => listeners.size };
}

test("an older Paseo gets no row badge item", () => {
  const remove = contributeRowBadges({} as never, liveStore([]) as never, inboxStore());
  assert.equal(typeof remove, "function");
  remove();
});

test("a Paseo with row badges gets a Done item that shows only on Done rows, and the Waiting item (463)", async t => {
  const items: { id: string; title: string; icon: string; Component: (p: { workspaceId: string }) => unknown }[] = [];
  let removed = 0;
  const store = liveStore([done, open]), inbox = inboxStore();
  const remove = contributeRowBadges({ addWorkspaceRowBadgeItem: (c: never) => { items.push(c); return () => { removed++; }; } } as never, store as never, inbox);
  assert.deepEqual(items.map(({ id, title, icon }) => ({ id, title, icon })), [{ id: "done", title: "Follow-up: Finished", icon: "CircleCheck" }, { id: "waiting", title: "Follow-up: Waiting", icon: "Clock" }]);
  const Done = items[0].Component as never;
  const badges = (r: ReturnType<typeof create>) => r.root.findAll(n => typeof n.type === "string" && n.props.testID === "row-badge").map(n => n.props.accessibilityLabel);
  let a!: ReturnType<typeof create>, b!: ReturnType<typeof create>, c!: ReturnType<typeof create>;
  t.after(() => act(() => { for (const r of [a, b, c]) r?.unmount(); }));
  await act(() => { a = create(createElement(Done, { workspaceId: "w-done" })); b = create(createElement(Done, { workspaceId: "w-open" })); c = create(createElement(Done, { workspaceId: "not-followed" })); });
  assert.deepEqual(badges(a), ["Follow-up: Finished"]);
  assert.deepEqual(badges(b), []);
  assert.deepEqual(badges(c), []);
  // An agent's open ask takes the badge off its workspace the moment the inbox hears of it; the answer brings it back.
  const askedAt = new Date().toISOString();
  await act(() => { inbox.push([{ agentId: "a", workspaceId: "w-done", workspaceTitle: "Signup form", status: "idle", snooze: null, brief: null, needs: { since: askedAt, reasons: [{ reason: "permission", at: askedAt, detail: "Run it?", dedupeKey: "p" }] } }]); });
  assert.deepEqual(badges(a), []);
  await act(() => { inbox.push([]); });
  assert.deepEqual(badges(a), ["Follow-up: Finished"]);
  // The store's next push (the worker's feed) moves the badge with no read of its own.
  await act(() => { store.set([{ ...done, completion: null }, { ...open, prs: done.prs, completion: done.completion }]); });
  assert.deepEqual(badges(a), []);
  assert.deepEqual(badges(b), ["Follow-up: Finished"]);
  remove();
  assert.equal(removed, 2, "both items removed");
});
