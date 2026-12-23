// The Pull requests page on a slow host with a list kept from the last visit: shared by tests/prs-last-known.test.ts and
// tests/prs-held-press.test.ts. Invented data only.
import { defaultScheduler, notifyManager, QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./render";
import { testQueryClient } from "./query-client";
import { tempDir, trackPersistence } from "./store-temp-dir";
import { checkedApi } from "./checked-graphql";
import { emptyReviewerConfig, reviewerConfig, setReviewerConfig } from "../../shared/reviewers";
import { encodeLastKnown } from "../../shared/last-known";
import { PrInbox, type PrInboxDeps } from "../../server/pr-inbox";
import type { PrInboxView } from "../../shared/pr-inbox";
import { NOW } from "./inbox-pr";

const { PrsPage } = await import("../../client/prs");
export const { rpc, rpcCalls } = await import("./native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: any }[] };

export const KEY = "example/app#7312";
export const node = (n: number) => ({
  number: n, title: `Trim the sync queue ${n}`, url: `https://github.com/example/app/pull/${n}`, state: "OPEN", isDraft: false,
  updatedAt: "2026-03-10T09:00:00Z", additions: 6, deletions: 2, changedFiles: 1, baseRefName: "main", headRefName: `feat/trim-${n}`, headRefOid: `fab${n}`,
  author: { login: "noa-dev", name: "Noa Park" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] },
});
const deps = (dir: string, nodes = [node(7312)]): PrInboxDeps => ({
  dir, now: () => NOW, on: () => true, workspaceOf: async () => null,
  repoApi: checkedApi({ graphql: async () => { throw new Error("no GitHub read expected"); } }),
  api: checkedApi({ accounts: async () => ["noa-dev"], graphqlAs: async () => ({ data: { viewer: { login: "noa-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
  act: async () => { throw new Error("no batch expected from the worker"); },
});

/** One real worker read, for the page's view shape. */
export async function baseView(t: import("node:test").TestContext, nodes?: ReturnType<typeof node>[]): Promise<PrInboxView> {
  const dir = await tempDir(t, "prs-last-known-");
  const inbox = trackPersistence(dir, new PrInbox(deps(dir, nodes)));
  const v = await inbox.read({ wait: true });
  await inbox.close();
  return { ...v, outcomes: {}, reading: false };
}

export function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => m.get(k) ?? null,
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); }, clear: () => m.clear(),
  };
}
export function withStorage(t: import("node:test").TestContext): Storage {
  const g = globalThis as { localStorage?: Storage };
  const before = g.localStorage; const s = memoryStorage(); g.localStorage = s;
  t.after(async () => { g.localStorage = before; (await import("../../client/prs-kept")).resetKeptPrs(); });
  return s;
}
export async function withReviewers(t: import("node:test").TestContext) {
  const saved = reviewerConfig(); t.after(() => setReviewerConfig(saved));
  setReviewerConfig({ ...emptyReviewerConfig(), repos: { "example/app": [{ login: "lev-q", name: null }] } });
}

export const textOf = (n: TestNode | string): string => typeof n === "string" ? n : n.children.map(textOf).join("");
export const labelled = (r: Rendered, label: string) => r.root.findAll(n => n.props.accessibilityRole === "button" && (n.props.accessibilityLabel === label || n.props.title === label) && typeof n.type !== "string");
export const pageText = (r: Rendered) => textOf(r.root);

/** The page, whose follow.pr-inbox answers only once `release` is called (a slow host). */
export async function slowPage(t: import("node:test").TestContext, served: PrInboxView | Error, page: { compact?: boolean; params?: object } = {}) {
  const prior = rpc.reply;
  rpcCalls.length = 0;
  let release!: () => void; const gate = new Promise<void>(res => { release = res; });
  rpc.reply = (name, _input) => name === "follow.pr-inbox" ? gate.then(() => { if (served instanceof Error) throw served; return structuredClone(served); })
    : name === "follow.pr-batch" ? { batch: "b1", boot: "w1", refused: [], results: [{ key: KEY, state: "submitted", result: "" }] }
    : name === "follow.set-pr-sections" ? (_input as { sections?: unknown }).sections ?? _input
    : null;
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  notifyManager.setScheduler(cb => cb()); t.after(() => notifyManager.setScheduler(defaultScheduler));
  const orig = console.error; console.error = () => {};
  let r!: Rendered;
  await act(() => { r = create(createElement(QueryClientProvider, { client }, createElement(PrsPage, { theme, compact: page.compact ?? false, params: page.params ?? {}, deps: {} }))); });
  t.after(async () => { release(); await act(() => { r.unmount(); }); client.clear(); rpc.reply = prior; console.error = orig; });
  return { r, client, release };
}

export const keptRecord = (view: PrInboxView, hosts: string | null = null) => encodeLastKnown({ hosts, view }, Date.now())!;

