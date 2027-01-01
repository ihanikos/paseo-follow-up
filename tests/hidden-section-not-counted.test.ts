// Invariant 375: a section hidden on the Pull requests page isn't counted in the sidebar either. The Pull requests row
// counted Needs your review by its rows alone, so a hidden section's number stayed for good, over PRs the page never
// drew. Shown again, it is counted again at once, on one host and over several, with the page open or just closed.
// Invented data only.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { defaultScheduler, notifyManager, QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { NOW, pr } from "./support/inbox-pr";
import { buildInbox, drawnSections, reviewCount, type PrInboxView, type PrSections } from "../shared/pr-inbox";
import { prInboxRpc, setPrSectionsRpc } from "../shared/contracts";

const { baseView, labelled, rpc, textOf, withReviewers, withStorage } = await import("./support/slow-prs-page");
const { PrsPage } = await import("../client/prs");
const { BADGE_KEY, PrsSidebarRow, PRS_KEY } = await import("../client/prs-entry");
const { PrsFleetRouter, usePrsFleet } = await import("../client/prs-fleet");

const DAY = 24 * 3_600_000;
const asked = (number: number, pushedAt: number) => pr({ number, author: { login: "nia-v", name: "Nia Vale" }, requested: "you", reviewers: [{ login: "kai-dev", name: "Kai Doe", state: "waiting" }], mergeable: "blocked", canMerge: false, pushedAt });
const HIDDEN: PrSections = { custom: [], prefs: { review: { hidden: true } } };
const SHOWN: PrSections = { custom: [], prefs: { review: { hidden: false } } };

test("a hidden Needs your review counts nothing and is never late; shown again it counts as before", () => {
  const prs = [asked(6201, NOW - 2 * DAY), asked(6202, NOW - DAY / 2)];
  const built = (sections?: PrSections) => buildInbox({ prs, logins: ["kai-dev"], now: NOW, ...(sections ? { sections } : {}) });
  assert.deepEqual(reviewCount(built(), NOW), { count: 2, overDay: true });
  assert.deepEqual(reviewCount(built(HIDDEN), NOW), { count: 0, overDay: false });
  assert.deepEqual(reviewCount(built(SHOWN), NOW), { count: 2, overDay: true });
  // Folded is still on the page, with its number: only hiding takes it out.
  assert.equal(reviewCount(built({ custom: [], prefs: { review: { folded: true } } }), NOW).count, 2);
  for (const s of [HIDDEN, SHOWN]) assert.equal(reviewCount(built(s), NOW).count > 0, drawnSections(built(s), null, "").some(x => x.id === "review"), "the sidebar counts what the page draws");
});

/** The page beside the sidebar's row, over a worker that keeps the sections it is sent. */
async function pageAndRow(t: TestContext, hosts: string[]) {
  await withReviewers(t); withStorage(t);
  const base = await baseView(t);
  const worker = { sections: HIDDEN, turn: 1 };
  const view = (): PrInboxView => structuredClone({ ...base, prs: [asked(6201, NOW), asked(6202, NOW)], logins: ["kai-dev"], sections: worker.sections, turn: { w1: ++worker.turn } });
  const save = (input: unknown) => { worker.sections = structuredClone((input as { sections?: PrSections }).sections ?? input as PrSections); return structuredClone(worker.sections); };
  const prior = rpc.reply;
  rpc.reply = (name, input) => name === "follow.pr-inbox" || name === "follow.pr-inbox-badge" ? view() : name === "follow.set-pr-sections" ? save(input) : null;
  const read = new Set<string>();
  const copies = hosts.map(hostId => ({ hostId, rpc: (async (contract: unknown, input: unknown) => contract === prInboxRpc ? (read.add(hostId), view()) : contract === setPrSectionsRpc ? save(input) : null) as never }));
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  notifyManager.setScheduler(cb => cb()); t.after(() => notifyManager.setScheduler(defaultScheduler));
  const orig = console.error; console.error = () => {}; t.after(() => { console.error = orig; });
  const Row = PrsSidebarRow(() => undefined);
  // The router stands around the page, as the screen draws it (index.client.tsx's PrsHosts).
  const Hosts = () => createElement(PrsFleetRouter, { fleet: usePrsFleet(copies, hosts[0] ?? null), children: createElement(PrsPage, { theme, compact: false, params: {}, deps: {} }) });
  const drawn = (open: boolean) => createElement(QueryClientProvider, { client },
    createElement(Row as never, { key: "row", openScreen: () => undefined, theme }),
    open ? createElement(Hosts, { key: "page" }) : null);
  let r!: Rendered;
  await act(() => { r = create(drawn(true)); });
  t.after(async () => { await act(() => { r.unmount(); }); client.clear(); rpc.reply = prior; });
  const settle = () => act(async () => { await new Promise(res => setImmediate(res)); });
  const number = () => r.root.findAll(n => typeof n.type === "string" && /need your review$/.test(String(n.props.accessibilityLabel ?? ""))).map(textOf)[0] ?? null;
  const show = () => labelled(r, "Needs your review, 2, hidden. Show it")[0];
  await until(async () => { await settle(); return !!show() && !!client.getQueryData(BADGE_KEY); }, "the hidden section in the sections column, and the sidebar's own read");
  assert.deepEqual([...read].sort(), [...hosts].sort(), "every host is read");
  return { client, number, settle, show, close: () => act(() => { r.update(drawn(false)); }) };
}

for (const [name, hosts] of [["one host", []], ["two hosts", ["harbor", "kiln"]]] as const) {
  test(`${name}: the sidebar has no number for the hidden section, and has it again once it is shown`, async t => {
    const h = await pageAndRow(t, [...hosts]);
    assert.equal(h.number(), null, "hidden: not counted");
    await act(async () => { h.show()!.props.onPress({}); });
    for (let i = 0; i < 5; i++) await h.settle();
    assert.equal(h.number(), "2", "shown again: counted without waiting for the sidebar's next read");
    // A closed page's list is let go a few minutes later: the sidebar's own copy knows the section is shown too.
    await h.close();
    h.client.removeQueries({ queryKey: PRS_KEY });
    for (let i = 0; i < 5; i++) await h.settle();
    assert.equal(h.number(), "2", "the page closed: still counted");
  });
}
