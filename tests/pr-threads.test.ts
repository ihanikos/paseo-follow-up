import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence, fileTempDir } from "./support/store-temp-dir";
import { until } from "./support/until";
import { PrInbox, detailQuery, threadsOf, type PrInboxDeps } from "../server/pr-inbox";
import { conversation, threadWhere, threadRefusal, threadsForAgent, prDetailSchema, type ReviewThread } from "../shared/pr-inbox";
import { DEVELOPER, agentActor } from "../shared/actor";
import { checkedApi } from "./support/checked-graphql";
import { UnsettledError } from "../server/github-api";
/** PrInbox saves under its data dir; never the working directory (invariant 498). */
const DIR = fileTempDir("pr-threads-");

// Invented data only: the pane's review threads (invariants 329 and 330).
const NOW = Date.parse("2026-03-10T12:00:00Z");
const KEY = "example/app#2140";

const comment = (id: string, login: string, body: string, at: string) => ({ id, body, createdAt: at, url: `https://github.com/example/app/pull/2140#discussion_${id}`, author: { login, name: login === "rin-q" ? "Rin Quill" : "Kai Doe" } });
const threadNode = (o: Record<string, unknown> = {}) => ({
  id: "PRRT_one", isResolved: false, isOutdated: false, path: "src/webhooks/retry.ts", line: 42, originalLine: 40,
  viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: false,
  comments: { totalCount: 2, nodes: [comment("c1", "rin-q", "Should this back off **exponentially**?", "2026-03-09T10:00:00Z"), comment("c2", "kai-dev", "Good catch, doing it.", "2026-03-09T11:00:00Z")] },
  ...o,
});
const detailReply = (threads: unknown[], more = false) => ({ data: { repository: { pullRequest: {
  body: "Retries a failed delivery.", bodyHTML: "<p>Retries a failed delivery.</p>", headRefOid: "abc1234",
  reviewThreads: { totalCount: threads.length + (more ? 60 : 0), pageInfo: { hasNextPage: more, endCursor: more ? "CUR1" : null }, nodes: threads },
} } } });

type Call = { query: string; variables: Record<string, string> };
function deps(o: { calls: Call[]; threads?: unknown[]; mode?: "reply" | "fix" | "off" } & Partial<PrInboxDeps>): PrInboxDeps {
  const threads = o.threads ?? [threadNode(), threadNode({ id: "PRRT_two", isResolved: true, path: "src/webhooks/queue.ts", line: null, isOutdated: true, viewerCanUnresolve: true, comments: { totalCount: 1, nodes: [comment("c3", "rin-q", "Rename this.", "2026-03-08T09:00:00Z")] } })];
  return {
    dir: DIR, now: () => NOW, on: () => true, workspaceOf: async () => null,
    api: { accounts: async () => ["kai-dev"] },
    act: async () => ({ state: "submitted", result: "ok" }),
    reviewComments: () => o.mode ?? "reply",
    repoApi: checkedApi({ graphql: async (_repo: string, query: string, variables: Record<string, string>) => {
      o.calls.push({ query, variables });
      if (query.includes("addPullRequestReviewThreadReply")) return { data: { addPullRequestReviewThreadReply: { comment: comment("c9", "kai-dev", variables.body!, "2026-03-10T12:00:00Z") } } };
      if (query.includes("unresolveReviewThread")) return { data: { unresolveReviewThread: { thread: { id: variables.thread, isResolved: false } } } };
      if (query.includes("resolveReviewThread")) return { data: { resolveReviewThread: { thread: { id: variables.thread, isResolved: true } } } };
      if (query.includes("node(id:")) return { data: { node: null } };
      if (variables.after) return detailReply([threadNode({ id: "PRRT_page2" })]);
      return detailReply(threads, o.threads === undefined ? false : threads.length >= 2);
    } }),
    ...Object.fromEntries(Object.entries(o).filter(([k]) => !["calls", "threads", "mode"].includes(k))),
  };
}

test("pr-threads-ride-the-description-read: the pane's threads come in the description's one request", async t => {
  const dir = await tempDir(t, "pr-threads-");
  const calls: Call[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, calls })));
  const d = await inbox.detail(KEY);
  assert.equal(calls.length, 1, "one request for the description and its threads");
  assert.match(calls[0]!.query, /reviewThreads\(first: 50/);
  assert.match(detailQuery(2140), /bodyHTML/);
  assert.match(calls[0]!.query, /pullRequest\(number: 2140\)/, "the number is in the query: GitHub refuses a string for an Int");
  assert.deepEqual(calls[0]!.variables, { owner: "example", name: "app" });
  assert.equal(d.threads.length, 2);
  assert.deepEqual(d.threads[0], {
    id: "PRRT_one", path: "src/webhooks/retry.ts", line: 42, resolved: false, outdated: false, canReply: true, canResolve: true, canUnresolve: false, more: 0,
    comments: [
      { id: "c1", author: "rin-q", name: "Rin Quill", body: "Should this back off **exponentially**?", at: Date.parse("2026-03-09T10:00:00Z"), url: "https://github.com/example/app/pull/2140#discussion_c1" },
      { id: "c2", author: "kai-dev", name: "Kai Doe", body: "Good catch, doing it.", at: Date.parse("2026-03-09T11:00:00Z"), url: "https://github.com/example/app/pull/2140#discussion_c2" },
    ],
  });
  assert.equal(prDetailSchema.parse(d).threads.length, 2, "the RPC's schema carries every field");
  await inbox.detail(KEY);
  assert.equal(calls.length, 1, "kept for the same head");
});

test("pr-threads-ride-the-description-read: past 50 threads pages on ask, never on open", async t => {
  const dir = await tempDir(t, "pr-threads-");
  const calls: Call[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, calls, threads: [threadNode(), threadNode({ id: "PRRT_x" })] })));
  const d = await inbox.detail(KEY);
  assert.equal(d.threadsCursor, "CUR1");
  assert.equal(d.threadsTotal, 62);
  const page = await inbox.threadsPage(KEY, "CUR1");
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.variables.after, "CUR1");
  assert.doesNotMatch(calls[1]!.query, /\{ body bodyHTML headRefOid|files\(/, "a page reads threads only (their comments' words and images, invariant 443), never the description or files");
  assert.deepEqual(page.threads.map(t => t.id), ["PRRT_page2"]);
});

test("only GitHub's own refusal says that a reply wasn't posted; something that went wrong or timed out doesn't", async t => {
  const posted = async (answer: () => unknown, thread = "PRRT_one") => {
    const dir = await tempDir(t, "pr-threads-"), calls: Call[] = [], d = deps({ dir, calls }), api = d.repoApi;
    const inbox = trackPersistence(dir, new PrInbox({ ...d, repoApi: checkedApi({ ...api, graphql: async (repo: string, query: string, variables: never) => /^\s*mutation/.test(query) ? answer() : api.graphql(repo, query, variables) } as typeof api) }));
    return await inbox.threadAct(KEY, thread, "reply", "Done.", DEVELOPER).then(() => "went", (e: { posted?: boolean }) => e.posted);
  };
  const says = (error: object) => () => ({ data: { addPullRequestReviewThreadReply: null }, errors: [error] });
  assert.equal(await posted(says({ type: "FORBIDDEN", message: "You are blocked." })), false);
  assert.equal(await posted(says({ type: "UNPROCESSABLE", message: "Body is too long" })), false);
  assert.equal(await posted(() => { throw new UnsettledError("None of the accounts can see it. Nothing was sent."); }), false);
  assert.equal(await posted(() => assert.fail("nothing is written"), "PRRT_elsewhere"), false);
  assert.equal(await posted(says({ message: "Something went wrong while executing your query. This may be the result of a timeout, or it could be a GitHub bug." })), undefined);
  assert.equal(await posted(says({ type: "SERVICE_UNAVAILABLE", message: "Timeout" })), undefined);
  assert.equal(await posted(() => { throw new Error("socket hang up"); }), undefined);
});

test("a-thread-write-names-a-thread-it-read: reply, resolve and unresolve act on a thread the read returned", async t => {
  const dir = await tempDir(t, "pr-threads-");
  const calls: Call[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, calls })));
  await inbox.detail(KEY);
  const replied = await inbox.threadAct(KEY, "PRRT_one", "reply", "Done in the next push.", DEVELOPER);
  assert.match(calls.at(-1)!.query, /addPullRequestReviewThreadReply/);
  assert.equal(calls.at(-1)!.variables.thread, "PRRT_one");
  assert.equal(replied.comments.at(-1)!.body, "Done in the next push.");
  const resolved = await inbox.threadAct(KEY, "PRRT_one", "resolve", undefined, DEVELOPER);
  assert.equal(resolved.resolved, true);
  const after = await inbox.detail(KEY);
  assert.equal(after.threads.find(x => x.id === "PRRT_one")!.resolved, true, "the kept read shows the write");
  assert.equal(after.threads.find(x => x.id === "PRRT_one")!.comments.length, 3);
  const reopened = await inbox.threadAct(KEY, "PRRT_two", "unresolve", undefined, DEVELOPER);
  assert.equal(reopened.resolved, false);
  const before = calls.length;
  await assert.rejects(inbox.threadAct(KEY, "PRRT_elsewhere", "resolve", undefined, DEVELOPER), /isn't on #2140/);
  assert.ok(calls.slice(before).every(c => !/mutation/.test(c.query)), "an unknown thread writes nothing");
  await assert.rejects(inbox.threadAct(KEY, "PRRT_one", "reply", "   ", DEVELOPER), /Write a reply/);
});

test("a-thread-write-names-a-thread-it-read: a resolve that changes nothing writes nothing", async t => {
  const dir = await tempDir(t, "pr-threads-");
  const calls: Call[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, calls })));
  await inbox.detail(KEY);
  const n = calls.length;
  const same = await inbox.threadAct(KEY, "PRRT_two", "resolve", undefined, DEVELOPER);
  assert.equal(same.resolved, true);
  assert.equal(calls.length, n);
});

test("a thread that was reopened on GitHub is resolved again, also when the kept read still says resolved", async t => {
  const dir = await tempDir(t, "pr-threads-"), calls: Call[] = [], d = deps({ dir, calls }), kept = d.repoApi.graphql;
  d.repoApi = checkedApi({ ...d.repoApi, graphql: async (...a) => a[1].includes("nodes(ids:")
    ? (calls.push({ query: a[1], variables: {} }), { data: { repository: { pullRequest: { state: "OPEN" } }, nodes: [{ id: "PRRT_two", isResolved: false, viewerCanReply: true, viewerCanResolve: true, comments: { nodes: [comment("c3", "rin-q", "Rename this.", "2026-03-08T09:00:00Z")] } }] } }) : kept(...a) } as typeof d.repoApi);
  const inbox = trackPersistence(dir, new PrInbox(d));
  await inbox.detail(KEY);
  assert.equal((await inbox.threadTails(KEY, ["PRRT_two"])).threads.get("PRRT_two")!.resolved, false);
  assert.equal((await inbox.threadAct(KEY, "PRRT_two", "resolve", undefined, DEVELOPER)).resolved, true);
  assert.match(calls.at(-1)!.query, /resolveReviewThread/, "GitHub was told");
});

test("the read before an answer goes out says which comments this account wrote; what GitHub doesn't say isn't known", async t => {
  const dir = await tempDir(t, "pr-threads-"), d = deps({ dir, calls: [] }), kept = d.repoApi.graphql, asked: string[] = [];
  const three = [true, false, undefined].map((mine, i) => ({ ...comment(`c${i}`, "rin-q", "Renamed.", "2026-03-08T09:00:00Z"), ...(mine === undefined ? {} : { viewerDidAuthor: mine }) }));
  d.repoApi = checkedApi({ ...d.repoApi, graphql: async (...a: Parameters<typeof kept>) => a[1].includes("nodes(ids:")
    ? (asked.push(a[1]), { data: { repository: { pullRequest: { state: "OPEN" } }, nodes: [{ id: "PRRT_one", isResolved: false, viewerCanReply: true, viewerCanResolve: true, comments: { nodes: three } }] } }) : kept(...a) } as typeof d.repoApi);
  const inbox = trackPersistence(dir, new PrInbox(d));
  assert.deepEqual((await inbox.threadTails(KEY, ["PRRT_one"])).threads.get("PRRT_one")!.comments.map(c => c.own), [true, false, undefined]);
  assert.match(asked[0]!, /comments\(last: \d+\) \{ nodes \{[^}]*\bviewerDidAuthor\b/, "GitHub is asked for it");
});

test("a read of a thread that ends after a write on it doesn't bring the older state back", async t => {
  const dir = await tempDir(t, "pr-threads-"), d = deps({ dir, calls: [] }), kept = d.repoApi.graphql;
  let go = () => {}, reading = false; const held = new Promise<void>(r => { go = r; });
  d.repoApi = checkedApi({ ...d.repoApi, graphql: async (...a: Parameters<typeof kept>) => {
    if (!a[1].includes("nodes(ids:")) return kept(...a);
    reading = true; await held;
    return { data: { repository: { pullRequest: { state: "OPEN" } }, nodes: [{ id: "PRRT_one", isResolved: false, viewerCanReply: true, viewerCanResolve: true, comments: { nodes: [] } }] } };
  } } as typeof d.repoApi);
  const inbox = trackPersistence(dir, new PrInbox(d)); await inbox.detail(KEY);
  const read = inbox.threadTails(KEY, ["PRRT_one"]); await until(() => reading, "the read is on its way");
  await inbox.threadAct(KEY, "PRRT_one", "resolve", undefined, DEVELOPER); go(); await read;
  assert.equal((await inbox.detail(KEY)).threads.find(x => x.id === "PRRT_one")!.resolved, true);
});

test("a-thread-write-names-a-thread-it-read: an agent's write is planned first and follows Review comments", async t => {
  const dir = await tempDir(t, "pr-threads-");
  const calls: Call[] = [];
  const agent = agentActor("agent-7", "Fixer");
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, calls })));
  const plan = await inbox.threadPlan(KEY, "PRRT_one", "reply", "Fixed.", agent);
  assert.deepEqual(plan, { key: KEY, thread: "PRRT_one", where: "src/webhooks/retry.ts:42", action: "reply", resolved: false, last: { author: "kai-dev", text: "Good catch, doing it." }, newest: "c2", body: "Fixed.", refused: null });
  assert.ok(calls.every(c => !/mutation/.test(c.query)), "the dry run writes nothing");

  const fixOnly = trackPersistence(dir, new PrInbox(deps({ dir, calls: [], mode: "fix" })));
  const refused = await fixOnly.threadPlan(KEY, "PRRT_one", "reply", "Fixed.", agent);
  assert.match(refused.refused ?? "", /Review comments/);
  await assert.rejects(fixOnly.threadAct(KEY, "PRRT_one", "resolve", undefined, agent), /Review comments/);
  assert.equal((await fixOnly.threadAct(KEY, "PRRT_one", "resolve", undefined, DEVELOPER)).resolved, true, "the developer's own click is theirs");
});

test("an-answer-goes-out-once: a comment that the kept read lacks brings the next read from GitHub, and only that one", async t => {
  const dir = await tempDir(t, "pr-threads-"), calls: Call[] = [], d = deps({ dir, calls }), api = d.repoApi.graphql, said = [comment("c1", "rin-q", "Should this back off?", "2026-03-09T10:00:00Z")];
  const node = () => threadNode({ comments: { totalCount: said.length, nodes: [...said] } });
  d.repoApi = checkedApi({ ...d.repoApi, graphql: async (...a: Parameters<typeof api>) => {
    if (/mutation/.test(a[1])) return api(...a);
    calls.push({ query: a[1], variables: {} });
    return a[1].includes("nodes(ids:") ? { data: { repository: { pullRequest: { state: "OPEN" } }, nodes: [node()] } } : detailReply([node()]);
  } } as typeof d.repoApi);
  const inbox = trackPersistence(dir, new PrInbox(d)), agent = agentActor("agent-7", "Fixer"), reads = () => calls.filter(c => c.query.includes("bodyHTML headRefOid")).length;
  const newest = async () => (await inbox.threadPlan(KEY, "PRRT_one", "reply", "It does now.", agent)).newest;
  assert.equal(await newest(), "c1");
  await inbox.threadTails(KEY, ["PRRT_one"]); await inbox.detail(KEY); assert.equal(reads(), 1, "nothing new: the kept read stands");
  said.push(comment("c2", "kai-dev", "And with a limit, please.", "2026-03-10T11:59:00Z"));
  await inbox.threadTails(KEY, ["PRRT_one"]);
  assert.equal(await newest(), "c1", "a dry run alone says what the agent could read");
  assert.deepEqual((await inbox.detail(KEY)).threads[0]!.comments.map(c => c.id), ["c1", "c2"]);
  assert.equal(await newest(), "c2"); await inbox.detail(KEY); assert.equal(reads(), 2);
});

test("an-answer-goes-out-once: the dry run on a long thread names its newest comment, or none when that couldn't be read", async t => {
  const dir = await tempDir(t, "pr-threads-"), d = deps({ dir, calls: [], threads: [threadNode({ comments: { totalCount: 60, nodes: [comment("c1", "rin-q", "Should this back off?", "2026-03-09T10:00:00Z")] } })] }), api = d.repoApi.graphql; let down = false;
  d.repoApi = checkedApi({ ...d.repoApi, graphql: async (...a: Parameters<typeof api>) => {
    if (!a[1].includes("nodes(ids:")) return api(...a);
    if (down) throw new Error("socket hang up");
    return { data: { repository: { pullRequest: { state: "OPEN" } }, nodes: [threadNode({ comments: { nodes: [comment("c60", "kai-dev", "Still open for me.", "2026-03-10T11:00:00Z")] } })] } };
  } } as typeof d.repoApi);
  const inbox = trackPersistence(dir, new PrInbox(d)), plan = () => inbox.threadPlan(KEY, "PRRT_one", "reply", "It does now.", agentActor("agent-7", "Fixer"));
  const p = await plan(); assert.deepEqual([p.newest, p.last?.text], ["c60", "Still open for me."]);
  down = true; const q = await plan(); assert.deepEqual([q.newest, q.last?.text], [undefined, "Should this back off?"]);
});

test("the pane's conversation: open threads first, oldest first; resolved ones fold", () => {
  const th = (id: string, resolved: boolean, at: string, line: number | null = 3, outdated = false): ReviewThread => ({ id, path: "src/a.ts", line, resolved, outdated, canReply: true, canResolve: true, canUnresolve: true, more: 0, comments: [{ id: `${id}c`, author: "rin-q", body: "x", at: Date.parse(at), url: "" }] });
  const c = conversation([th("r1", true, "2026-03-01T00:00:00Z"), th("o2", false, "2026-03-05T00:00:00Z"), th("o1", false, "2026-03-02T00:00:00Z")]);
  assert.deepEqual(c.open.map(t => t.id), ["o1", "o2"]);
  assert.deepEqual(c.resolved.map(t => t.id), ["r1"]);
  assert.equal(threadWhere(th("a", false, "2026-03-01T00:00:00Z", 12)), "src/a.ts:12");
  assert.equal(threadWhere(th("a", false, "2026-03-01T00:00:00Z", null, true)), "src/a.ts · outdated");
  assert.equal(threadRefusal({ ...th("a", false, "2026-03-01T00:00:00Z"), canReply: false }, "reply"), "You can't reply on this thread.");
  assert.equal(threadRefusal({ ...th("a", false, "2026-03-01T00:00:00Z"), canResolve: false }, "resolve"), "Only someone with write access can resolve this thread.");
  assert.equal(threadRefusal(th("a", false, "2026-03-01T00:00:00Z"), "resolve"), null);
});

test("pr_detail gives an agent the open threads whole and the resolved ones as a line each, bounded", () => {
  const long = "word ".repeat(1000);
  const open: ReviewThread = { id: "PRRT_o", path: "src/a.ts", line: 3, resolved: false, outdated: false, canReply: true, canResolve: true, canUnresolve: false, more: 4,
    comments: Array.from({ length: 14 }, (_, i) => ({ id: `c${i}`, author: "rin-q", body: i === 13 ? long : `note ${i}`, at: NOW - (14 - i) * 60_000, url: "" })) };
  const done: ReviewThread = { ...open, id: "PRRT_r", resolved: true, more: 0 };
  const v = threadsForAgent({ key: KEY, body: "", images: {}, threads: [done, open], threadsTotal: 2, threadsCursor: null, reviews: [], files: [], filesTotal: 0, filesCursor: null, assignees: [], linked: [], checks: [], checksTotal: 0 });
  assert.equal(v.open.length, 1);
  assert.equal(v.open[0]!.id, "PRRT_o");
  assert.equal(v.open[0]!.comments.length, 10, "the newest 10 comments");
  assert.equal(v.open[0]!.earlier, 8, "the rest counted");
  assert.ok(v.open[0]!.comments.at(-1)!.body.length <= 1501);
  assert.deepEqual(v.resolved, [{ id: "PRRT_r", where: "src/a.ts:3", comments: 14 }]);
  assert.ok(JSON.stringify(v).length < 20_000);
});

test("threads-stand-on-their-line: the read says each thread's side and lines, and what the code was once it is gone", () => {
  const hunk = "@@ -5,3 +5,4 @@ x\n context\n-old one\n+new one\n+new two\n+new three\n\\ No newline at end of file";
  const place = (o: Record<string, unknown>) => { const { side, from, was } = threadsOf({ nodes: [threadNode({ originalLine: 8, first: { nodes: [{ diffHunk: hunk }] }, ...o })] }).threads[0]!; return { side, from, was }; };
  assert.deepEqual(place({ diffSide: "RIGHT", startLine: 40 }), { side: "new", from: 40, was: undefined });
  assert.deepEqual(place({ diffSide: "LEFT", startLine: 42 }), { side: "old", from: undefined, was: undefined }, "one line has no first of several");
  assert.deepEqual(place({ line: null, isOutdated: true, diffSide: "RIGHT", originalStartLine: 7 }), { side: "new", from: undefined, was: { from: 7, lines: ["new two", "new three"] } });
  assert.deepEqual(place({ line: null, isOutdated: true, diffSide: "LEFT", originalLine: 6 }), { side: "old", from: undefined, was: { from: 6, lines: ["old one"] } });
  assert.deepEqual(place({ line: null, diffSide: "RIGHT", originalLine: null }).was, undefined, "a comment on the whole file is about no line");
  assert.match(detailQuery(2140), /startLine diffSide/);
});
