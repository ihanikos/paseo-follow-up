import { test } from "node:test";
import assert from "node:assert/strict";
import { age, buildInbox, inboxForAgent, type PrInboxView, rowLabel, sortName, waitWords, type InboxPr } from "../shared/pr-inbox";
import { sectionMenu } from "../shared/pr-sections";
import { detailsQuery, parsePrNode } from "../server/pr-inbox";
import { H, NOW, pr } from "./support/inbox-pr";

// Since when a PR waits for the developer's review. Invented data only.
const at = (hours: number) => new Date(NOW - hours * H).toISOString();
const ME = ["kai-dev"], KEY = "example/app#4417";
const user = (login: string) => ({ __typename: "User", login }), team = (combinedSlug: string) => ({ __typename: "Team", combinedSlug });
const asks = (hours: number, requestedReviewer: object) => ({ __typename: "ReviewRequestedEvent", createdAt: at(hours), requestedReviewer });
const ready = (hours: number) => ({ __typename: "ReadyForReviewEvent", createdAt: at(hours) });
type O = { requests?: object[]; events?: object[]; pushes?: number[]; reviewed?: number; author?: string };
const read = ({ requests = [user("kai-dev")], events = [], pushes = [90], reviewed, author = "dana-l" }: O) => parsePrNode({
  number: 4417, title: "Retry failed webhook deliveries", url: "https://github.com/example/app/pull/4417", state: "OPEN", isDraft: false,
  createdAt: at(95), updatedAt: at(1), baseRefName: "main", headRefName: "feat/retry", headRefOid: "abc1234", author: { login: author },
  repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" }, reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED",
  commits: { nodes: [{ commit: { committedDate: at(pushes[pushes.length - 1]!) } }] },
  reviewRequests: { nodes: requests.map(requestedReviewer => ({ requestedReviewer })) }, queueEvents: { nodes: [...pushes.map(h => ({ __typename: "PullRequestCommit", commit: { committedDate: at(h) } })), ...events] },
  latestReviews: { nodes: reviewed === undefined ? [] : [{ state: "COMMENTED", submittedAt: at(reviewed), author: { login: "kai-dev" } }] },
}, ME, new Set([KEY]))!;
const waited = (o: O) => { const since = read(o).waitsSince; return since === undefined ? null : (NOW - since) / H; };

test("it waits since the newest request to the developer, whatever was pushed since", () => {
  assert.equal(waited({ events: [asks(70, user("kai-dev")), asks(50, user("Kai-Dev")), asks(20, user("mo-b"))], pushes: [90, 3] }), 50, "another reviewer's request isn't theirs");
});

test("a request to a team of theirs counts, another team's doesn't", () => {
  assert.equal(waited({ requests: [team("example/web")], events: [asks(40, team("example/web")), asks(10, team("example/ops"))] }), 40);
});

test("no request GitHub tells of: since it opened, or since it left draft", () => {
  assert.equal(waited({}), 95);
  assert.equal(waited({ events: [ready(30)] }), 30);
  assert.equal(waited({ events: [asks(60, user("mo-b")), ready(30)] }), 30);
  assert.equal(waited({ pushes: Array.from({ length: 90 }, (_, i) => 94 - i / 2) }), null, "a full list may have left the request out: no start is made up");
});

test("after their review it waits from the next request or the next push, whichever came first", () => {
  const first = asks(80, user("kai-dev"));
  assert.equal(waited({ events: [first, asks(20, user("kai-dev"))], reviewed: 40 }), 20, "asked again");
  assert.equal(waited({ events: [first], pushes: [90, 30, 12, 2], reviewed: 40 }), 30, "the first push after the review, not the newest");
  assert.equal(waited({ events: [first, asks(20, user("kai-dev"))], pushes: [90, 30], reviewed: 40 }), 30);
  assert.equal(waited({ events: [first], reviewed: 40 }), null, "nothing since their review: it doesn't wait");
  assert.equal(waited({ events: [first, asks(30, user("kai-dev")), asks(20, user("kai-dev"))], pushes: [90, 10], reviewed: 40 }), 30, "the first request after the review, not the newest");
});

test("after their review, with more events than are read: a start only when they reach back to the review", () => {
  const pushes = Array.from({ length: 90 }, (_, i) => 60 - i / 2);
  assert.equal(waited({ pushes, reviewed: 80 }), null, "an earlier push or request may have been left out");
  assert.equal(waited({ pushes, reviewed: 59.75 }), 59.5, "everything since the review was read");
  assert.equal(waited({ pushes: pushes.slice(1), reviewed: 80 }), 59.5, "a list that isn't full is all there is");
});

test("a removed request, or the developer's own PR, has no wait", () => {
  const removed = parsePrNode({ number: 4417, url: "", state: "OPEN", createdAt: at(95), updatedAt: at(1), author: { login: "dana-l" }, repository: { nameWithOwner: "example/app" },
    commits: { nodes: [] }, reviewRequests: { nodes: [] }, queueEvents: { nodes: [asks(50, user("kai-dev"))] } }, ME, new Set())!;
  assert.equal(removed.waitsSince, undefined);
  assert.equal(read({ author: "kai-dev", events: [asks(50, team("example/web"))] }).waitsSince, undefined);
});

test("review requests never push into the queue's events", () => {
  const p = read({ events: [{ __typename: "AddedToMergeQueueEvent", createdAt: at(5) }, asks(4, user("kai-dev"))] });
  assert.deepEqual(p.queueEvents, [{ kind: "added", at: at(5) }]);
  assert.equal(read({ events: [asks(4, user("kai-dev"))] }).queueEvents, undefined);
  assert.equal(detailsQuery.match(/timelineItems\(/g)!.length, 1, "one timeline list per PR: each more costs a full page a point (tests/pr-page-points.test.ts)");
});

const asked = (number: number, waits: number | undefined, updated: number, o: Partial<InboxPr> = {}) => pr({
  number, author: { login: "dana-l", name: "Dana Lee" }, decision: "required", requested: "you", reviewers: [{ login: "kai-dev", state: "waiting" }],
  headRef: `b${number}`, updatedAt: NOW - updated * H, ...(waits === undefined ? {} : { waitsSince: NOW - waits * H }), ...o });
const order = (prs: InboxPr[]) => buildInbox({ prs, logins: ME, now: NOW, sections: { custom: [], prefs: { review: { sort: "waiting" } } } }).sections.find(s => s.id === "review")!.rows.map(r => r.pr.number);

test("Waiting longest orders Needs your review by the wait, a stack by its longest", () => {
  assert.deepEqual(order([asked(61, 5, 40), asked(62, 50, 1), asked(63, 20, 2)]), [62, 63, 61]);
  assert.deepEqual(order([asked(71, 90, 1), asked(72, 2, 1, { baseRef: "b71", basePr: 71 }), asked(73, 60, 1)]), [72, 71, 73]);
  assert.deepEqual(order([asked(81, undefined, 30), asked(82, 10, 1)]), [81, 82], "where the forge doesn't say, its last activity");
});

test("a row there shows the wait, and says it with the last commit's age; another section's keeps its last activity", () => {
  const p = asked(91, 72, 5, { pushedAt: NOW - 4 * H });
  assert.equal(age(p, NOW, "review"), "waiting 3d");
  assert.equal(waitWords(p, NOW, "review"), "Waiting for you 3 days · last commit 4 hours ago");
  assert.equal(waitWords({ ...p, waitsSince: NOW - H, pushedAt: NOW - 60_000 }, NOW, "review"), "Waiting for you 1 hour · last commit 1 minute ago");
  assert.equal(age(p, NOW, "waiting"), "5h"); assert.equal(waitWords(p, NOW, "waiting"), null);
  const unsaid = asked(92, undefined, 5);
  assert.equal(age(unsaid, NOW, "review"), "5h"); assert.equal(waitWords(unsaid, NOW, "review"), null, "no wait is made up");
  const label = (x: InboxPr) => rowLabel(buildInbox({ prs: [x], logins: ME, now: NOW }).rows.get(`${x.repo}#${x.number}`)!, NOW);
  assert.match(label(p), /, Waiting for you 3 days · last commit 4 hours ago/); assert.match(label(unsaid), /, updated 5h ago/);
});

test("only Needs your review calls the order Waiting longest", () => {
  assert.equal(sortName("waiting", "review"), "Waiting longest"); assert.equal(sortName("waiting", "waiting"), "Oldest update"); assert.equal(sortName("title", "drafts"), "Title");
  const menu = (id: "review" | "drafts") => sectionMenu({ id, name: "", sort: "waiting", folded: false }, null)[0]!;
  assert.equal(menu("review").hint, "Waiting longest"); assert.equal(menu("drafts").hint, "Oldest update");
  assert.deepEqual(menu("drafts").children!.map(i => i.label), ["Updated", "Oldest update", "Title", "Changes"]);
});

test("pr_inbox tells an agent the same start", () => {
  const view = { prs: [asked(95, 72, 5), asked(96, undefined, 5)], logins: ME, at: NOW, error: null, seen: {}, sections: { custom: [], prefs: {} }, outcomes: {}, waitUntil: null } as unknown as PrInboxView;
  const rows = inboxForAgent(view, NOW).sections.find(s => s.id === "review")!.prs;
  assert.deepEqual(rows.map(r => [r.key, r.waitingForYouSince]).sort(), [["example/app#95", new Date(NOW - 72 * H).toISOString()], ["example/app#96", undefined]]);
});
