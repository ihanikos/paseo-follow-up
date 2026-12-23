// Invariant 379 (search-on-the-pull-requests-page). "/" opens one field over the page: it matches a PR's title, number,
// author, repository and the name of the Paseo workspace connected to it, with the matcher every other search uses
// (filterItems, tokenMatch), and filters the sections in place with their counts following. pr_inbox takes the same
// query through the same function. A custom section's PRs stay in their built-in sections, and the section's gear says
// so under Edit filter…. Invented data only: people, repositories, numbers, titles and workspaces are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { buildInbox, drawnSections, inboxForAgent, searchInbox, type PrInboxView, type PrSections } from "../shared/pr-inbox";
import { sectionMenu } from "../shared/pr-sections";
import { PRS_KEYS, prsKey, prsKeysSheet } from "../shared/prs-keys";
import { HOME_KEYS } from "../shared/home-keys";
import { PASEO_BOUND } from "../shared/search-key";
import { normalizeCombos } from "../shared/paseo-keys";
import { RPC_TOOLS } from "../server/agent-parity";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { NOW, pr } from "./support/inbox-pr";

const ME = ["kai-dev"];
const rin = { login: "rin-q", name: "Rin Quill" };

// #5101 ready to merge; #5102 asks the developer's review; #5103 waits on Rin and is connected to the workspace "Ledger
// cleanup"; #5104 lives in another repository. Billing (label:billing) holds #5101.
const PRS = [
  pr({ number: 5101, title: "Retry invoice export", decision: "approved" }),
  pr({ number: 5102, title: "Invoice totals rounding", author: rin, requested: "you", reviewers: [{ login: "kai-dev", state: "waiting" }] }),
  pr({ number: 5103, title: "Tidy settings copy", reviewers: [{ login: "rin-q", state: "waiting" }], workspace: "ws-7", workspaceTitle: "Ledger cleanup" }),
  pr({ repo: "example/ledger-api", number: 5104, title: "Add health route", reviewers: [{ login: "rin-q", state: "waiting" }] }),
];
const SECTIONS: PrSections = { custom: [{ id: "billing", name: "Billing", filter: "label:billing" }], prefs: {} };
const inbox = buildInbox({ prs: PRS, logins: ME, now: NOW, sections: SECTIONS, customKeys: { billing: ["example/app#5101"] } });
const keysIn = (i: ReturnType<typeof searchInbox>, id: string) => i.sections.find(s => s.id === id)!.rows.map(r => r.pr.number);
const countOf = (i: ReturnType<typeof searchInbox>, id: string) => i.sections.find(s => s.id === id)!.count;

test("a query filters every section in place, and each count follows (invariant 379)", () => {
  const hit = searchInbox(inbox, "invoice");
  assert.deepEqual(keysIn(hit, "ready"), [5101]);
  assert.deepEqual(keysIn(hit, "review"), [5102]);
  assert.deepEqual(keysIn(hit, "waiting"), []);
  assert.equal(countOf(hit, "ready"), 1);
  assert.equal(countOf(hit, "waiting"), 0, "a section with no match counts 0");
  assert.equal(countOf(hit, "all"), 2, "All counts the matches too");
  assert.equal(searchInbox(inbox, "  "), inbox, "no query: the page as it was");
});

test("it matches the title, the number, the author and the repository", () => {
  const found = (q: string) => searchInbox(inbox, q).sections.find(s => s.id === "all")!.rows.map(r => r.pr.number).sort();
  assert.deepEqual(found("#5102"), [5102]);
  assert.deepEqual(found("5102"), [5102]);
  assert.deepEqual(found("quill"), [5102], "the author's name");
  assert.deepEqual(found("rin-q"), [5102], "the author's login");
  assert.deepEqual(found("ledger-api"), [5104], "the repository");
  assert.deepEqual(found("invoce"), [5101, 5102], "one typo, as Home's search allows");
});

test("it matches the name of the Paseo workspace connected to the PR, and nothing else carries that name", () => {
  const found = (q: string) => searchInbox(inbox, q).sections.find(s => s.id === "all")!.rows.map(r => r.pr.number).sort();
  assert.deepEqual(found("cleanup"), [5103], "only the workspace's name says cleanup");
  assert.deepEqual(found("ledger"), [5103, 5104], "the workspace's name and another repository");
  // A row found by a field it doesn't show says which, as Home's search does (invariant 15).
  assert.equal(searchInbox(inbox, "cleanup").matchedBy?.get("example/app#5103"), "Workspace · Ledger cleanup");
  assert.equal(searchInbox(inbox, "invoice").matchedBy?.get("example/app#5101"), undefined, "a title match needs no line");
});

test("a custom section's PR stays in its built-in section, and the gear says so under Edit filter…", () => {
  const hit = searchInbox(inbox, "invoice");
  assert.deepEqual(keysIn(hit, "custom:billing"), [5101]);
  assert.deepEqual(keysIn(hit, "ready"), [5101], "the same PR, in both");
  const billing = inbox.sections.find(s => s.id === "custom:billing")!;
  const filter = sectionMenu(billing, { index: 0, of: 1 }).find(i => i.key === "filter")!;
  assert.equal(filter.label, "Edit filter…");
  assert.equal(filter.hint, "label:billing · its PRs also show in the sections above");
  const ready = inbox.sections.find(s => s.id === "ready")!;
  assert.ok(!sectionMenu(ready, null).some(i => i.hint?.includes("also show")), "only a custom section's gear says it");
});

test("pr_inbox takes the same query and answers with the same matches", () => {
  const view: PrInboxView = { prs: PRS, logins: ME, seen: {}, sections: SECTIONS, customKeys: { billing: ["example/app#5101"] }, at: NOW, error: null, waitUntil: null, outcomes: {} };
  const out = inboxForAgent(view, NOW, "cleanup");
  assert.equal(out.query, "cleanup");
  assert.deepEqual(out.sections.flatMap(s => s.prs.map(p => p.key)), ["example/app#5103"]);
  assert.equal(out.sections.find(s => s.id === "custom:billing")!.count, 0, "a custom section still shows, with 0");
  assert.equal(out.sections.flatMap(s => s.prs)[0]!.workspaceTitle, "Ledger cleanup");
  assert.equal(inboxForAgent(view, NOW).query, undefined);
  const tool = RPC_TOOLS.find(t => t.name === "pr_inbox")!;
  const args = tool.input.parse({ query: "cleanup" }) as Record<string, unknown>;
  assert.deepEqual(tool.toRpc!(args), { wait: true }, "the query never goes to the server: the answer is filtered");
  assert.throws(() => tool.input.parse({ query: "x".repeat(201) }), "a bounded query");
});

test("\"/\" searches the page: it is in the sheet, never Paseo's, and means search on Home too", () => {
  const k = PRS_KEYS.find(x => x.action === "search")!;
  assert.ok(k.combos.includes("/"));
  assert.equal(prsKey({ key: "/" }, false), "search");
  assert.equal(prsKey({ key: "/" }, true), null, "a slash typed in a field stays text");
  assert.equal(prsKey({ key: "/", metaKey: true }, false), null);
  assert.ok(!new Set(normalizeCombos(PASEO_BOUND)).has("/"));
  assert.equal(HOME_KEYS.find(x => x.key === "/")?.what, "Search", "Home's / is its search: the same meaning");
  const sheet = (rows: number) => prsKeysSheet({ rows, sections: 2, pane: false, selected: 0, merge: null, approve: null, cursor: null }).flatMap(g => g.keys.map(x => x.key));
  assert.ok(sheet(3).includes("⌘F or /"), "the sheet lists it, with ⌘F (tests/pr-find-key.test.ts)");
  assert.ok(!sheet(0).includes("⌘F or /"), "never with nothing to search");
});

const node = (number: number) => ({
  number, title: `Change ${number}`, url: `https://github.com/example/app/pull/${number}`, state: "OPEN", isDraft: false,
  updatedAt: "2026-03-10T09:00:00Z", additions: 4, deletions: 1, changedFiles: 1, baseRefName: "main", headRefName: `b-${number}`, headRefOid: `sha${number}`,
  author: { login: "kai-dev", name: "Kai Doe" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] },
});

test("the server names the workspace a PR is connected to, from the workspace the row already links", async t => {
  const dir = await tempDir(t, "pr-search-");
  const reply = { data: {
    viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 2, resetAt: "2026-03-10T13:00:00Z" },
    open: { nodes: [node(5201), node(5202)] }, merged: { nodes: [] }, requested: { nodes: [] },
  } };
  const d = {
    dir, now: () => NOW, on: () => true,
    workspaceOf: async (key: string) => key === "example/app#5201" ? "ws-9" : null,
    workspaceTitle: async (id: string) => id === "ws-9" ? "Ledger cleanup" : null,
    repoApi: checkedApi({ graphql: async () => ({ data: {} }) }),
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => reply }),
    act: async () => ({ state: "submitted", result: "ok" }),
  } as PrInboxDeps;
  const box = trackPersistence(dir, new PrInbox(d));
  const v = await box.read({ wait: true, fresh: true });
  const by = new Map(v.prs.map(p => [p.number, p]));
  assert.equal(by.get(5201)!.workspace, "ws-9");
  assert.equal(by.get(5201)!.workspaceTitle, "Ledger cleanup");
  assert.equal(by.get(5202)!.workspaceTitle, undefined);
});

test("a search draws each hit once: All stays out unless it is the focused section, as without a search", () => {
  const ids = (q: string, focus: string | null = null) => drawnSections(searchInbox(inbox, q), focus, q).map(s => s.id);
  assert.deepEqual(ids(""), drawnSections(inbox, null, "").map(s => s.id));
  assert.ok(!ids("").includes("all"), "no search: All is the sections column's, not a card");
  assert.deepEqual(ids("cleanup"), ["waiting"], "one hit, one card");
  assert.ok(!ids("invoice").includes("all"));
  assert.ok(ids("invoice").includes("custom:billing"), "a custom section with a hit still shows");
  assert.deepEqual(ids("invoice", "all"), ["all"], "All focused: its hits");
});
