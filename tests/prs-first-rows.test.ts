// The Pull requests list shows as many rows as its window has room for (invariant `pr-pages-use-the-width`), and shows
// them from its first paint: rows added when onLayout comes would push the sections after them from under the pointer
// (invariant 489). Here no onLayout is ever sent, so what is drawn is what the first paint shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultScheduler, notifyManager, QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { PrInbox } from "../server/pr-inbox";
import { NOW } from "./support/inbox-pr";

const { PrsPage } = await import("../client/prs");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };
const { Platform } = await import("./support/native/react-native.mjs" as string) as { Platform: { OS: string } };

// Invented: a fictional repository, person and words.
const TOTAL = 12;
const node = (n: number) => ({
  number: n, title: `Sort the seed trays ${n};`, url: `https://github.com/example/app/pull/${n}`, state: "OPEN", isDraft: false,
  updatedAt: "2026-03-10T09:00:00Z", additions: 6, deletions: 2, changedFiles: 1, baseRefName: "main", headRefName: `feat/trays-${n}`, headRefOid: `fab${n}`,
  author: { login: "noa-dev", name: "Noa Park" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] },
});
const textOf = (n: TestNode | string): string => typeof n === "string" ? n : n.children.map(textOf).join("");
const rows = (r: Rendered) => new Set(textOf(r.root).match(/Sort the seed trays \d+;/g)).size;

async function firstPaint(t: import("node:test").TestContext, height: number) {
  const dir = await tempDir(t, "prs-first-rows-");
  const inbox = trackPersistence(dir, new PrInbox({
    dir, now: () => NOW, on: () => true, workspaceOf: async () => null,
    repoApi: checkedApi({ graphql: async () => { throw new Error("no GitHub read expected"); } }),
    api: checkedApi({ accounts: async () => ["noa-dev"], graphqlAs: async () => ({ data: { viewer: { login: "noa-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: Array.from({ length: TOTAL }, (_, i) => node(7300 + i)) }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
    act: async () => { throw new Error("nothing is pressed"); },
  }));
  const view = { ...await inbox.read({ wait: true }), outcomes: {}, reading: false };
  await inbox.close();
  const prior = rpc.reply, os = Platform.OS, orig = console.error;
  rpc.reply = name => name === "follow.pr-inbox" ? structuredClone(view) : null;
  Platform.OS = "web"; console.error = () => {};
  notifyManager.setScheduler(cb => cb());
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: Rendered;
  const mock = { createNodeMock: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 2560, bottom: height, width: 2560, height }), addEventListener() {}, removeEventListener() {}, style: {} }) };
  t.after(async () => { await act(() => { r.unmount(); }); client.clear(); rpc.reply = prior; Platform.OS = os; console.error = orig; notifyManager.setScheduler(defaultScheduler); });
  await act(() => { r = create(createElement(QueryClientProvider, { client }, createElement(PrsPage, { theme, compact: false, params: {}, deps: {} })), mock); });
  await act(async () => { await until(() => rows(r) > 0, "the page's list"); });
  return rows(r);
}

test("a tall window's list draws every row it has room for from the first paint", async t => {
  assert.equal(await firstPaint(t, 1400), TOTAL, "with no onLayout yet");
});
test("a short window's list draws five rows and Show all from the first paint", async t => {
  assert.equal(await firstPaint(t, 500), 5, "with no onLayout yet");
});
