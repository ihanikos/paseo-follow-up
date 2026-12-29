// Open workspace on a PR's page opens the workspace on the host that tracks it, however the page got its rows: from the
// cache an earlier page filled, after the Assistant's host was chosen, or from the list kept from the last session. It
// asked the page's own read, so in all three it opened another host's workspace on this one and nothing happened.
// Two hosts, invented data only.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { notifyManager, defaultScheduler, QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { LAST_KNOWN_PREFIX } from "../shared/last-known";
import { prBatchRpc, prInboxRpc } from "../shared/contracts";
import type { PrInboxView } from "../shared/pr-inbox";

const { KEY, baseView, keptRecord, labelled, withReviewers, withStorage } = await import("./support/slow-prs-page");
const { PrsPage } = await import("../client/prs");
const { createPrsFleet, PrsFleetRouter, prsPageKey, usePrsFleet } = await import("../client/prs-fleet");
const { PRS_KEY } = await import("../client/prs-entry");

async function twoHosts(t: TestContext) {
  await withReviewers(t);
  const store = withStorage(t);
  const base = await baseView(t);
  const views: Record<string, PrInboxView> = { harbor: base, kiln: { ...base, prs: base.prs.map(p => ({ ...p, workspace: "ws-k" })) } };
  const batches: string[] = [];
  // A page's own read never answers here: what it draws came from somewhere else.
  const copy = (hostId: string, answers: boolean) => ({ hostId, rpc: (async (contract: unknown, input: { keys?: string[] }) => {
    if (contract === prInboxRpc) return answers ? structuredClone(views[hostId]) : new Promise(() => {});
    if (contract === prBatchRpc) { batches.push(hostId); return { results: (input.keys ?? []).map(key => ({ key, state: "submitted", result: "" })), refused: [], batch: "b1", boot: "w1" }; }
    return null;
  }) as never });
  const copies = ["harbor", "kiln"].map(h => copy(h, false));
  const earlier = createPrsFleet(["harbor", "kiln"].map(h => copy(h, true)), () => "harbor")!;
  const merged = await earlier.read({});
  const client = testQueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  notifyManager.setScheduler(cb => cb()); t.after(() => notifyManager.setScheduler(defaultScheduler));
  const orig = console.error; console.error = () => {}; t.after(() => { console.error = orig; });
  const opened: [string, string | null | undefined][] = [];
  // The router stands around the page, as the screen draws it (index.client.tsx's PrsHosts).
  const Hosts = ({ lead }: { lead: string | null }) => createElement(PrsFleetRouter, { fleet: usePrsFleet(copies, lead), children: createElement(PrsPage, { theme, compact: false, params: { item: KEY },
    deps: { openWorkspace: (id: string, host?: string | null) => { opened.push([id, host]); } } }) });
  const page = (lead: string | null) => createElement(QueryClientProvider, { client }, createElement(Hosts, { lead }));
  const mount = async (lead: string | null) => {
    let r!: Rendered;
    await act(() => { r = create(page(lead)); });
    t.after(async () => { await act(() => { r.unmount(); }); client.clear(); });
    return r;
  };
  const press = async (r: Rendered) => {
    const [button] = labelled(r, "Open workspace");
    assert.ok(button, "the pane offers Open workspace");
    await act(async () => { button.props.onPress({}); });
  };
  return { store, merged, client, opened, page, mount, press, cached: () => client.setQueryData(prsPageKey(PRS_KEY, earlier), merged) };
}

test("a page drawn from the cached list opens another host's workspace there", async t => {
  const h = await twoHosts(t);
  h.cached();
  await h.press(await h.mount("harbor"));
  assert.deepEqual(h.opened, [["ws-k", "kiln"]]);
});

test("the Assistant's host chosen after the read changes nothing", async t => {
  const h = await twoHosts(t);
  h.cached();
  const r = await h.mount(null);
  await act(() => { r.update(h.page("harbor")); });
  await h.press(r);
  assert.deepEqual(h.opened, [["ws-k", "kiln"]]);
});

test("the list kept from the last session opens it there too", async t => {
  const h = await twoHosts(t);
  h.store.setItem(LAST_KNOWN_PREFIX + "prs", keptRecord(h.merged, "harbor|kiln"));
  await h.press(await h.mount("harbor"));
  assert.deepEqual(h.opened, [["ws-k", "kiln"]]);
});
