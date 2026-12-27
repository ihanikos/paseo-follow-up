import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { PrInbox, OPEN_MS } from "../server/pr-inbox";
import { filesForAgent, FILES_PAGE } from "../shared/pr-inbox";
import { prViewedRpc } from "../shared/contracts";

// viewed-is-githubs-mark: the Viewed box on a file is GitHub's own mark. Invented data only.
const KEY = "example/app#2140";
const A = "src/webhooks/retry.ts", B = "src/webhooks/queue.ts", C = "docs/old.md";

/** A fake GitHub that keeps the marks, and what it was asked. */
function github(dir: string, o: { pages?: string[][]; refuse?: string; slow?: () => Promise<void> } = {}) {
  const pages = o.pages ?? [[A, B, C]];
  const marks = new Map(pages.flat().map(p => [p, "UNVIEWED"]));
  const asked: string[] = [];
  let now = Date.parse("2026-03-10T12:00:00Z");
  const conn = (i: number) => ({ totalCount: pages.flat().length, pageInfo: { hasNextPage: i < pages.length - 1, endCursor: `CUR${i + 1}` }, nodes: pages[i]!.map(path => ({ path, additions: 1, deletions: 1, changeType: "MODIFIED", viewerViewedState: marks.get(path) })) });
  const inbox = trackPersistence(dir, new PrInbox({
    dir, now: () => now, on: () => true, workspaceOf: async () => null, api: { accounts: async () => ["kai-dev"] }, act: async () => ({ state: "submitted", result: "ok" }),
    repoApi: checkedApi({
      rest: async () => [],
      graphql: async (_repo: string, query: string, v: Record<string, string>) => {
        const field = /\b(un)?markFileAsViewed\b/.exec(query);
        if (field) {
          asked.push(`${field[0]} ${v.path}`); assert.equal(v.pr, "PR_node");
          if (v.path === o.refuse) return { data: { [field[0]]: null }, errors: [{ message: "Must have read access." }] };
          marks.set(v.path!, field[1] ? "UNVIEWED" : "VIEWED");
          return { data: { [field[0]]: { pullRequest: { id: "PR_node" } } } };
        }
        const page = v.filesAfter ?? /after: "([^"]+)"/.exec(query)?.[1], i = page ? Number(page.slice(3)) : 0;
        const whole = /bodyHTML/.test(query);
        asked.push(whole ? "detail" : v.filesAfter ? "more files" : "marks");
        const files = conn(i);
        if (!whole) await o.slow?.();
        return { data: { repository: { pullRequest: { id: "PR_node", body: "Retries.", bodyHTML: "<p>Retries.</p>", headRefOid: "abc1234", reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, files } } } };
      },
    }),
  }));
  return { inbox, marks, asked, later: (ms: number) => { now += ms; } };
}

test("viewed-is-githubs-mark: the marks ride the pane's one read, the pushed-to one apart, and agents read them", async t => {
  const dir = await tempDir(t, "pr-files-viewed-"), g = github(dir);
  g.marks.set(A, "VIEWED"); g.marks.set(B, "DISMISSED");
  const d = await g.inbox.detail(KEY);
  assert.deepEqual(d.files.map(f => f.viewed), [true, "changed", false]);
  assert.deepEqual(filesForAgent(d).files.map(f => f.viewed), [true, "changed", false]);
  const out = await g.inbox.viewed(KEY);
  assert.deepEqual(prViewedRpc.output.parse(out), { viewed: { [A]: true, [B]: "changed", [C]: false } });
  assert.deepEqual(g.asked, ["detail"], "opening the view right after asks GitHub nothing more");
});

test("viewed-is-githubs-mark: a press writes one mark on GitHub, and the kept read holds it", async t => {
  const dir = await tempDir(t, "pr-files-viewed-"), g = github(dir, { refuse: C });
  await g.inbox.detail(KEY);
  assert.equal((await g.inbox.viewed(KEY, A, true)).viewed[A], true);
  assert.equal((await g.inbox.detail(KEY)).files[0]!.viewed, true, "the pane reopened shows it with no read");
  assert.equal((await g.inbox.viewed(KEY, A, false)).viewed[A], false);
  await assert.rejects(g.inbox.viewed(KEY, C, true), /Must have read access/);
  assert.equal((await g.inbox.viewed(KEY)).viewed[C], false, "a refused one stays as it was");
  await assert.rejects(g.inbox.viewed(KEY, "src/elsewhere.ts", true), /isn't in #2140/, "only a file the read listed");
  assert.deepEqual(g.asked, ["detail", `markFileAsViewed ${A}`, `unmarkFileAsViewed ${A}`, `markFileAsViewed ${C}`]);
});

test("viewed-is-githubs-mark: a mark made on github.com shows on the next ask, one read a minute at most", async t => {
  const dir = await tempDir(t, "pr-files-viewed-"), g = github(dir);
  await g.inbox.detail(KEY);
  g.marks.set(B, "VIEWED"); g.later(OPEN_MS);
  assert.equal((await g.inbox.viewed(KEY)).viewed[B], true);
  await g.inbox.viewed(KEY); await g.inbox.viewed(KEY);
  assert.deepEqual(g.asked, ["detail", "marks"]);
});

test("viewed-is-githubs-mark: a read that began before a press never undoes it", async t => {
  let go = () => {};
  const dir = await tempDir(t, "pr-files-viewed-"), g = github(dir, { slow: () => new Promise<void>(r => { go = r; }) });
  await g.inbox.detail(KEY); g.later(OPEN_MS);
  const reading = g.inbox.viewed(KEY); // GitHub answers with no mark, late
  await g.inbox.viewed(KEY, A, true); go();
  assert.equal((await reading).viewed[A], true);
});

test("viewed-is-githubs-mark: past a hundred files, the pages already shown are read and no more", async t => {
  const page = (n: number) => Array.from({ length: FILES_PAGE }, (_, i) => `src/p${n}/f${i}.ts`);
  const dir = await tempDir(t, "pr-files-viewed-"), g = github(dir, { pages: [page(0), page(1), page(2)] });
  await g.inbox.detail(KEY); await g.inbox.filesPage(KEY, "CUR1");
  g.marks.set("src/p1/f7.ts", "VIEWED"); g.later(OPEN_MS);
  assert.equal((await g.inbox.viewed(KEY)).viewed["src/p1/f7.ts"], true);
  assert.deepEqual(g.asked, ["detail", "more files", "marks", "marks"]);
});
