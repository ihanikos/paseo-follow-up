import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInbox, reviewCount, type InboxPr, type Section, type SortKey } from "../shared/pr-inbox";
import { connectStacks, railLinks, stackElsewhere } from "../shared/pr-stacks";
import { H, NOW, pr } from "./support/inbox-pr";

// Invariant 1101 (prs-stacks-in-sections). Invented data only: people, repositories, numbers and titles are made up.
const ME = ["kai-dev"];
const asked = [{ login: "dana-l", state: "waiting" as const }];

/**
 * Waiting on others holds: a stack of three (4101 base, 4103 head) whose base waits longest and whose head's title
 * sorts first, two lone PRs (4200 newest, 4307 the largest) and a stack of two in acme/api (51, 52).
 */
function fixture(): InboxPr[] {
  return [
    pr({ number: 4101, title: "Seed the ledger tables", headRef: "s1", reviewers: asked, updatedAt: NOW - 30 * H, additions: 20, deletions: 0 }),
    pr({ number: 4102, title: "Post ledger entries", baseRef: "s1", headRef: "s2", reviewers: asked, updatedAt: NOW - 6 * H, additions: 40, deletions: 0 }),
    pr({ number: 4103, title: "Audit the ledger nightly", baseRef: "s2", headRef: "s3", reviewers: asked, updatedAt: NOW - 5 * H, additions: 30, deletions: 0 }),
    pr({ number: 4200, title: "Rename the export flag", reviewers: asked, updatedAt: NOW - 1 * H, additions: 5, deletions: 1 }),
    pr({ number: 4307, title: "Move tax rules to config", reviewers: asked, updatedAt: NOW - 11 * H, additions: 1111, deletions: 91 }),
    pr({ repo: "acme/api", number: 51, title: "Zone the rate limits", headRef: "x1", reviewers: asked, updatedAt: NOW - 8 * H, additions: 60, deletions: 0 }),
    pr({ repo: "acme/api", number: 52, title: "Paginate the keys list", baseRef: "x1", headRef: "x2", reviewers: asked, updatedAt: NOW - 2 * H, additions: 700, deletions: 0 }),
  ];
}

const sorted = (sort: SortKey, prs = fixture()) => buildInbox({ prs, logins: ME, now: NOW, sections: { custom: [], prefs: { waiting: { sort } } } });
const waitingOf = (sections: Section[]) => sections.find(s => s.id === "waiting")!;
const nums = (s: Section) => s.rows.map(r => r.pr.number);

test("prs-stacks-in-sections: a stack's rows sit together in its section under every sort", () => {
  for (const sort of ["updated", "waiting", "title", "changes"] as const) {
    const inbox = sorted(sort);
    const rows = waitingOf(connectStacks(inbox)).rows;
    for (const id of new Set(rows.flatMap(r => r.stack ? [r.stack.id] : []))) {
      const at = rows.flatMap((r, i) => r.stack?.id === id ? [i] : []);
      assert.equal(at[at.length - 1]! - at[0]!, at.length - 1, `${sort}: stack ${id} is one block`);
    }
  }
});

test("prs-stacks-in-sections: a block sits where its best PR sorts, its rows head first", () => {
  // Waiting longest: the base #4101 waits longest (30 h), so its whole stack leads, head first.
  assert.deepEqual(nums(waitingOf(connectStacks(sorted("waiting")))), [4103, 4102, 4101, 4307, 52, 51, 4200]);
  // Updated: #4200 is the newest; the acme/api stack's #52 (2 h) is next, then the ledger stack by #4103 (5 h).
  assert.deepEqual(nums(waitingOf(connectStacks(sorted("updated")))), [4200, 52, 51, 4103, 4102, 4101, 4307]);
  // Title: "Audit the ledger nightly" (#4103) is first, so the ledger stack leads; "Paginate the keys list" (#52) places acme/api.
  assert.deepEqual(nums(waitingOf(connectStacks(sorted("title")))), [4103, 4102, 4101, 4307, 52, 51, 4200]);
  // Changes: #4307 (1202 lines) leads; #52 (700) places acme/api before the ledger stack's largest (#4102, 40).
  assert.deepEqual(nums(waitingOf(connectStacks(sorted("changes")))), [4307, 52, 51, 4103, 4102, 4101, 4200]);
});

test("prs-stacks-in-sections: off, each PR is its own row in the section's sort, as on main (the switch is what joins them)", () => {
  assert.deepEqual(nums(waitingOf(sorted("title").sections)), [4103, 4307, 52, 4102, 4200, 4101, 51]);
  assert.deepEqual(nums(waitingOf(sorted("changes").sections)), [4307, 52, 51, 4102, 4103, 4101, 4200]);
  // Updated and Waiting longest kept a stack whole on main already; off leaves them exactly so.
  assert.deepEqual(nums(waitingOf(sorted("waiting").sections)), [4103, 4102, 4101, 4307, 52, 51, 4200]);
});

test("prs-stacks-in-sections: every section holds the same PRs and counts as the flat list", () => {
  for (const sort of ["updated", "waiting", "title", "changes"] as const) {
    const inbox = sorted(sort);
    const on = connectStacks(inbox);
    assert.deepEqual(on.map(s => s.id), inbox.sections.map(s => s.id), "the same sections, in the same order");
    on.forEach((s, i) => {
      const flat = inbox.sections[i]!;
      assert.equal(s.count, flat.count, `${s.id} counts the same`);
      assert.deepEqual([...s.rows.map(r => r.key)].sort(), [...flat.rows.map(r => r.key)].sort(), `${s.id} holds the same PRs`);
      assert.ok(!s.id.startsWith("stack:"), "no stack cards");
    });
  }
});

test("prs-stacks-in-sections: ties keep a stable order", () => {
  const same = fixture().map(p => ({ ...p, title: "Same title", additions: 10, deletions: 0, updatedAt: NOW - 4 * H }));
  for (const sort of ["updated", "waiting", "title", "changes"] as const) {
    const a = nums(waitingOf(connectStacks(sorted(sort, same))));
    const b = nums(waitingOf(connectStacks(sorted(sort, [...same].reverse()))));
    assert.deepEqual(a, b, `${sort}: the input's order never decides a tie`);
    assert.deepEqual(a, nums(waitingOf(connectStacks(sorted(sort, same)))), `${sort}: the same read draws the same order`);
  }
});

test("prs-stacks-in-sections: a stack split across sections says where its other PRs are", () => {
  // #4102 came back with changes: it sits in Returned to you, its stack's base and head stay in Waiting on others.
  const prs = fixture().map(p => p.number === 4102 ? { ...p, decision: "changes" as const, reviewers: [{ login: "dana-l", state: "changes" as const }] } : p);
  const inbox = sorted("waiting", prs);
  const on = connectStacks(inbox);
  assert.deepEqual(nums(waitingOf(on)).slice(0, 2), [4103, 4101], "the members here stay together");
  assert.ok(on.find(s => s.id === "returned")!.rows.some(r => r.pr.number === 4102));
  const id = inbox.rows.get("example/app#4101")!.stack!.id;
  assert.deepEqual(stackElsewhere(on, "waiting", id).map(x => [x.section, x.refs]), [["returned", ["#4102"]]]);
  assert.deepEqual(stackElsewhere(on, "returned", id).map(x => [x.section, x.refs]), [["waiting", ["#4103", "#4101"]]]);
  assert.deepEqual(stackElsewhere(on, "waiting", inbox.rows.get("acme/api#51")!.stack!.id), [], "a whole stack has nothing elsewhere");
});

/** Dana's stack of five on main: the developer approved the lowest `approved`, the rest ask for their review. */
const danas = (approved: number): InboxPr[] => Array.from({ length: 5 }, (_, i) => pr({
  number: 4401 + i, title: `Archive old exports, part ${i + 1}`, author: { login: "dana-l", name: "Dana Lind" }, canMerge: false,
  baseRef: i ? `d${i}` : "main", headRef: `d${i + 1}`, decision: i ? "none" : approved ? "approved" : "required", updatedAt: NOW - (20 - i) * H, pushedAt: NOW - 30 * H,
  ...(i < approved ? { yourReview: { state: "approved" as const, at: NOW - 4 * H }, reviewers: [{ login: ME[0]!, state: "approved" as const }] } : { requested: "you", reviewers: [{ login: ME[0]!, state: "waiting" as const }] }),
}));
const inboxOf = (prs: InboxPr[]) => buildInbox({ prs, logins: ME, now: NOW });
const held = (sections: Section[], id: string) => nums(sections.find(s => s.id === id)!);

test("a colleague's stack: each PR sits by what it asks of the developer, whatever the ones under it do", () => {
  // Tom, 2026-12-27: "why are these waiting for author in our plugin, instead of needs your review like in graphite?"
  const inbox = inboxOf(danas(2)), on = connectStacks(inbox);
  assert.deepEqual([held(on, "review"), held(on, "author")], [[4405, 4404, 4403], [4402, 4401]]);
  assert.equal(reviewCount(inbox, NOW).count, 3, "the sidebar's count");
  for (const n of [4403, 4404, 4405]) assert.equal(inbox.rows.get(`example/app#${n}`)!.primary?.action, "approve", `#${n} offers Approve`);
  // One already reviewed doesn't come back because the PR under it still asks.
  const upper = danas(0).map((p, i) => i === 1 ? { ...danas(2)[1]! } : p), above = inboxOf(upper);
  assert.deepEqual([held(above.sections, "review"), held(above.sections, "author")], [[4405, 4404, 4403, 4401], [4402]]);
  // Each PR sits as it would alone.
  for (const prs of [danas(2), upper]) for (const p of prs) assert.equal(inboxOf(prs).rows.get(`example/app#${p.number}`)!.section, inboxOf([p]).rows.get(`example/app#${p.number}`)!.section, `#${p.number}`);
});

test("a colleague's stack over two sections: the line joins each part's own rows, and each part says where the rest is", () => {
  const inbox = inboxOf(danas(2)), on = connectStacks(inbox), id = inbox.rows.get("example/app#4401")!.stack!.id;
  const links = (section: string) => { const rows = on.find(s => s.id === section)!.rows, l = railLinks(rows); return rows.map(r => { const x = l.get(r.key)!; return `${r.stack!.at}/${r.stack!.of}${x.up ? " up" : ""}${x.down ? " down" : ""}`; }); };
  assert.deepEqual(links("review"), ["5/5 down", "4/5 up down", "3/5 up"]);
  assert.deepEqual(links("author"), ["2/5 down", "1/5 up"]);
  assert.deepEqual(stackElsewhere(on, "review", id).map(x => [x.section, x.refs]), [["author", ["#4402", "#4401"]]]);
  assert.deepEqual(stackElsewhere(on, "author", id).map(x => [x.section, x.refs]), [["review", ["#4405", "#4404", "#4403"]]]);
});

test("the developer's own stack still sits whole in its lowest open PR's section", () => {
  const mine = [pr({ number: 4501, headRef: "m1", decision: "approved" }), pr({ number: 4502, baseRef: "m1", headRef: "m2", reviewers: asked }), pr({ number: 4503, baseRef: "m2", headRef: "m3" })];
  assert.deepEqual(held(inboxOf(mine).sections, "ready"), [4503, 4502, 4501]);
});
