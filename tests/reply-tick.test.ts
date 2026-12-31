import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DispatchService, DispatchStore, type DispatchInput } from "../server/dispatch";
import { openThreads } from "../server/open-threads";
import { THREADS_CHUNK } from "../server/pr-inbox";
import { theirOwn } from "../server/start-workspace";
import type { Actor } from "../shared/actor";
import { AS_IS, dispatchInputSchema, REPLY_LINE, type OpenThread } from "../shared/dispatch";
import { dispatchRpc } from "../shared/contracts";
import { noneThere } from "./support/keyed-paseo";
import { tempDir, testStore } from "./support/store-temp-dir";

// a-pr-step-needs-permission, the tick "Reply to them too" in New: what the press allows, for which agent, and who can't
// give it. And the read it stands on: each open thread's newest comment, all of them or an error. Invented data only.

const NOW = Date.parse("2026-12-20T10:00:00.000Z"), PR = "https://github.com/example/app/pull/318", NOTE = "Keep the tests short";
const DEVELOPER: Actor = { kind: "developer" }, AGENT = { kind: "agent", agentId: "agent-9" } as Actor;
const OPEN: OpenThread[] = [{ id: "thread-a", last: "comment-3" }, { id: "thread-b", last: "comment-8" }];

async function setup(t: TestContext, threads: (key: string) => Promise<OpenThread[]> = async () => OPEN, asksReplies?: (key: string) => Promise<boolean>) {
  const prompts: string[] = [], asked: string[] = [], store = testStore(DispatchStore, await tempDir(t, "reply-tick-"));
  const none = async () => ({ status: "ok" as const, issues: [], at: NOW, more: false });
  const service = new DispatchService({
    store, linear: { list: none, get: async () => null, search: none },
    projects: async () => [{ id: "web", name: "web", repo: "example/app", worktree: true, path: "/work/web" }],
    learned: async () => ({}), existing: async () => null, defaultBase: async () => "main", multiplicity: async () => true,
    agent: async () => ({ config: { provider: "claude" }, label: "Claude" }), now: () => NOW, asksReplies, openThreads: key => { asked.push(key); return threads(key); },
    paseo: async () => ({ workspaces: { create: async () => ({ id: `ws-${prompts.length + 1}`, agents: { create: async (a: { prompt?: unknown }) => { prompts.push(String(a.prompt)); return { id: `ag-${prompts.length}` }; } } }), archive: async () => ({ archivedAt: "now" }), ref: noneThere.workspaces.ref }, agents: noneThere.agents }) as never,
  });
  t.after(() => service.stop());
  const start = async (input: Partial<DispatchInput>, actor = DEVELOPER) => { const out = await service.dispatch({ source: PR, projectId: "web", ...input }, actor); await service.settle(); return { ...out, agent: `ag-${prompts.length}`, prompt: prompts.at(-1)! }; };
  return { service, store, start, asked };
}

test("a ticked start allows replies on the threads open right then, for its own agent, and tells it so", async t => {
  const f = await setup(t), a = await f.start({ reply: true });
  assert.deepEqual(await f.service.allowedFor(a.agent), { step: "reply", pr: "example/app#318", threads: OPEN });
  assert.deepEqual(f.asked, ["example/app#318"], "one read a press");
  assert.ok(a.prompt.endsWith(REPLY_LINE)); assert.equal(a.replyAsks, undefined);
  assert.equal(await f.service.allowedFor("ag-other"), null);
  assert.equal("allows" in (await f.service.records())[0]!, false, "the app and agents read the record without it");
  await f.service.undo(a.dispatchId);
  assert.equal(await f.service.allowedFor(a.agent), null, "undone");
});

test("Send as is with the tick: it may reply, and its message is only what they wrote", async t => {
  const f = await setup(t), a = await f.start({ reply: true, actionId: AS_IS, note: "Fix the review comments and reply to them", typed: ["note"] });
  assert.deepEqual(await f.service.allowedFor(a.agent), { step: "reply", pr: "example/app#318", threads: OPEN });
  assert.equal(a.prompt, `${PR}\n\nFix the review comments and reply to them`);
});

test("no tick, no permission, whatever the note says", async t => {
  const f = await setup(t), a = await f.start({ note: "Fix the review comments and reply to them" });
  assert.equal(await f.service.allowedFor(a.agent), null);
  assert.deepEqual(f.asked, []); assert.equal(a.prompt.includes(REPLY_LINE), false);
});

test("the threads can't be read, or none is open: the agent starts, isn't told it may, and the press hears that it asks", async t => {
  for (const threads of [async () => { throw new Error("GitHub is away"); }, async () => []]) {
    const f = await setup(t, threads), a = await f.start({ reply: true });
    assert.equal(a.agent, "ag-1"); assert.equal(await f.service.allowedFor(a.agent), null);
    assert.equal(a.prompt.includes(REPLY_LINE), false); assert.equal(a.replyAsks, true);
  }
});

test("the form offers the tick only where agents ask before they reply, and reads no thread for it", async t => {
  const offers = async (asks?: (key: string) => Promise<boolean>, actor: Actor = DEVELOPER, source = PR) => { const f = await setup(t, undefined, asks), plan = await f.service.preview({ source, projectId: "web" }, actor); assert.deepEqual(f.asked, []); return plan.mayReply; };
  assert.equal(await offers(async key => key === "example/app#318"), true);
  for (const asks of [undefined, async () => false, async () => { throw new Error("away"); }]) assert.equal(await offers(asks), undefined);
  assert.equal(await offers(async () => true, AGENT), undefined, "an agent's dry run");
  assert.equal(await offers(async () => true, DEVELOPER, "Tidy the login page"), undefined, "no pull request");
});

test("an agent's start, a held plan and one another host handed over never get it", async t => {
  const f = await setup(t);
  for (const [more, actor] of [[{}, AGENT], [{ id: "held-1" }, DEVELOPER], [{ id: "handed:other-1" }, DEVELOPER], [{ start: { goal: "g", ask: null, words: "w" } }, DEVELOPER], [{ instructions: "Do it", id: "held-2" }, DEVELOPER]] as [Partial<DispatchInput>, Actor][]) {
    const a = await f.start({ reply: true, ...more }, actor);
    assert.equal(await f.service.allowedFor(a.agent), null, JSON.stringify([more, actor.kind]));
  }
  assert.deepEqual(f.asked, []);
  // An older host gets a queued start without the hand-over's id, so the start itself can't hold it: agents' input and the
  // queue share one schema, and it refuses the field.
  assert.equal(dispatchInputSchema.safeParse({ source: PR, reply: true }).success, false);
  assert.equal((dispatchRpc.input as unknown as typeof dispatchInputSchema).safeParse({ source: PR, reply: true }).success, true);
});

test("only a pull request has review comments to answer", async t => {
  const f = await setup(t), a = await f.start({ source: "Fix the login test", reply: true });
  assert.equal(await f.service.allowedFor(a.agent), null); assert.deepEqual(f.asked, []); assert.equal(a.replyAsks, true);
});

test("the note they typed is still theirs with the line after it, and the line never is", async t => {
  const f = await setup(t), a = await f.start({ reply: true, note: NOTE, typed: ["note"] });
  const sources = { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false, typed: (id: string, text: string, at: number) => f.service.typedFor(id, text, at) };
  assert.equal(await theirOwn({ type: "user_message", text: a.prompt, messageId: "8f14e45f-ceea-467f-a0e6-9d2c1f3b7a55" }, NOW, a.agent, sources), NOTE);
});

// ---------- the read ----------

type Thread = { id: string; isResolved: boolean; comments: string[] };
/** GitHub's answer for the query's own page size and `last: 1`. */
function github(all: Thread[], broken: (page: number, reply: any) => any = (_p, r) => r) {
  const queries: string[] = [];
  const graphql = async (_repo: string, query: string) => {
    queries.push(query);
    const first = Number(/reviewThreads\(first: (\d+)/.exec(query)![1]), from = Number(/after: "(\d+)"/.exec(query)?.[1] ?? 0), last = Number(/comments\(last: (\d+)\)/.exec(query)![1]);
    const page = all.slice(from, from + first), more = from + first < all.length;
    return broken(queries.length, { data: { repository: { pullRequest: { reviewThreads: { totalCount: all.length, pageInfo: { hasNextPage: more, endCursor: String(from + first) }, nodes: page.map(t => ({ id: t.id, isResolved: t.isResolved, comments: { nodes: t.comments.slice(-last).map(id => ({ id })) } })) } } } } });
  };
  return { graphql, queries };
}
const thread = (id: string, comments: number, isResolved = false): Thread => ({ id, isResolved, comments: Array.from({ length: comments }, (_, i) => `${id}-comment-${i + 1}`) });

test("a thread of 31 comments gives the 31st, and all threads take one request", async () => {
  const g = github([thread("long", 31), thread("short", 1), thread("done", 4, true)]);
  assert.deepEqual(await openThreads("example/app#318", g.graphql), [{ id: "long", last: "long-comment-31" }, { id: "short", last: "short-comment-1" }]);
  assert.equal(g.queries.length, 1); assert.match(g.queries[0]!, /pullRequest\(number: 318\)/);
});

test("more threads than a page holds are read to the end", async () => {
  const g = github(Array.from({ length: 2 * THREADS_CHUNK + 30 }, (_, i) => thread(`t${i}`, 2)));
  const got = await openThreads("example/app#318", g.graphql);
  assert.equal(got.length, 2 * THREADS_CHUNK + 30); assert.equal(got.at(-1)!.last, `t${got.length - 1}-comment-2`); assert.equal(g.queries.length, 3);
});

test("anything missing is an error, never a part that looks whole", async () => {
  const all = Array.from({ length: THREADS_CHUNK + 30 }, (_, i) => thread(`t${i}`, 1)), at = (r: any) => r.data.repository.pullRequest.reviewThreads;
  const breaks: Record<string, (page: number, reply: any) => any> = {
    "the second page fails": (p, r) => { if (p === 2) throw new Error("502"); return r; },
    "the second page is empty": (p, r) => p === 2 ? { data: { repository: null } } : r,
    "an error beside the data": (_p, r) => ({ ...r, errors: [{ message: "partly" }] }),
    "a thread is null": (_p, r) => { at(r).nodes[3] = null; return r; },
    "an open thread without its comment": (_p, r) => { at(r).nodes[3].comments = { nodes: [] }; return r; },
    "fewer threads than it counts": (_p, r) => { at(r).totalCount++; return r; },
    "a cursor that stands still": (_p, r) => { at(r).pageInfo = { hasNextPage: true, endCursor: String(THREADS_CHUNK) }; return r; },
  };
  for (const [name, broken] of Object.entries(breaks)) await assert.rejects(openThreads("example/app#318", github(all, broken).graphql), name);
  await assert.rejects(openThreads("gitlab.com/example/app#318", github(all).graphql), /can't be read this way/, "GitHub only");
  await assert.rejects(openThreads("nonsense", github(all).graphql));
});
