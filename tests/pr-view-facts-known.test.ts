// What the pull request page can say from reads already made: how many approvals a PR still needs, and the title of an
// issue it is linked to. Neither is claimed when the forge or Linear didn't say it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { approvalsLeft, detailQuery, detailsQuery } from "../server/pr-inbox";
import { linkbacksOf } from "../server/pr-text-links";
import { emptyLinkedFile, prIssueLinks, type LinkedFile, type LinkedItem } from "../shared/linked";
import { reviewWords, type InboxPr } from "../shared/pr-inbox";
import { pr } from "./support/inbox-pr";

// Invented data only: people, repositories, keys, numbers and titles are made up.
const ME = ["kai-dev"];
const KAI = { login: "kai-dev", name: "Kai Doe", state: "waiting" as const }, DANA = { login: "dana-l", name: "Dana Lee", state: "waiting" as const }, RIN = { login: "rin-q", name: "Rin Quill", state: "waiting" as const };
const said = (reviewers: InboxPr["reviewers"], needs?: InboxPr["needs"]) => reviewWords(pr({ number: 42, author: { login: "omar-v", name: "Omar Vale" }, decision: "required", reviewers, ...(needs ? { needs } : {}) }), ME);

test("the review line says how many approvals are needed, and of whom", () => {
  assert.equal(said([KAI, DANA], { left: 1 }), "1 approval needed: you or Dana");
  assert.equal(said([KAI, DANA, RIN], { left: 1 }), "1 approval needed: you, Dana +1");
  assert.equal(said([KAI, DANA], { left: 2 }), "2 approvals needed: you and Dana");
  assert.equal(said([DANA], { left: 1 }), "1 approval needed: Dana");
  assert.equal(said([], { left: 1 }), "1 approval needed");
  assert.equal(said([KAI], { left: 1 }), "Needs your review", "yours alone is the plainer line");
});

test("people asked are never named as enough when they may not be", () => {
  assert.equal(said([KAI, DANA], { left: 1, owners: true }), "1 approval needed, asked you and Dana", "a code owner must be among them");
  assert.equal(said([DANA], { left: 2 }), "2 approvals needed, asked Dana");
  assert.equal(said([KAI], { left: 2 }), "2 approvals needed, asked you");
});

test("with no number from the forge the line stays as it is", () => {
  assert.equal(said([KAI, DANA]), "Review required from you and Dana");
  assert.equal(said([]), "Review required");
  assert.equal(said([KAI]), "Needs your review");
});

const node = (o: { rule?: number; owners?: boolean; rulesets?: number[]; reviews?: [string, boolean][]; decision?: string }) => ({
  reviewDecision: o.decision ?? "REVIEW_REQUIRED",
  baseRef: { refUpdateRule: o.rule === undefined ? null : { requiredApprovingReviewCount: o.rule, requiresCodeOwnerReviews: !!o.owners }, rules: { nodes: [{ parameters: null }, { parameters: {} }, ...(o.rulesets ?? []).map(n => ({ parameters: { requiredApprovingReviewCount: n, requireCodeOwnerReview: false } }))] } },
  latestReviews: { nodes: (o.reviews ?? []).map(([state, authorCanPushToRepository]) => ({ state, authorCanPushToRepository })) },
});

test("GitHub's number is the strictest of the branch's rule and its rulesets, less the approvals that count", () => {
  assert.deepEqual(approvalsLeft(node({ rule: 1 })), { left: 1 });
  assert.deepEqual(approvalsLeft(node({ rule: 1, rulesets: [2, 1] })), { left: 2 });
  assert.deepEqual(approvalsLeft(node({ rulesets: [2], reviews: [["APPROVED", true], ["COMMENTED", true]] })), { left: 1 });
  assert.deepEqual(approvalsLeft(node({ rulesets: [2], reviews: [["APPROVED", false]] })), { left: 2 }, "an approval from someone who can't write doesn't count");
  assert.deepEqual(approvalsLeft(node({ rule: 1, owners: true })), { left: 1, owners: true });
});

test("no number is made up", () => {
  assert.equal(approvalsLeft(node({})), null);
  assert.equal(approvalsLeft({ reviewDecision: "REVIEW_REQUIRED" }), null, "a read without the fields");
  assert.equal(approvalsLeft(node({ rule: 1, owners: true, reviews: [["APPROVED", true]] })), null, "enough approvals and still required: something else is missing");
  assert.equal(approvalsLeft(node({ rule: 2, decision: "APPROVED" })), null);
});

test("the number and Linear's comment ride the reads the page already makes", () => {
  for (const q of [detailQuery(12), detailsQuery]) assert.match(q, /baseRef \{ refUpdateRule \{/);
  assert.match(detailQuery(12), /linkbacks: comments\(first: 5\)/);
  assert.doesNotMatch(detailsQuery, /linkbacks/, "never on the list's read");
});

const back = (body: string, login = "linear-code", __typename = "Bot") => [{ author: { __typename, login }, body: `<!-- linear-linkback -->\n${body}` }];
const link = (key: string, words: string) => `<p><a href="https://linear.app/acme/issue/${key}/some-words">${words}</a></p>`;

test("Linear's own comment gives an issue its title; nobody else's does", () => {
  assert.deepEqual(linkbacksOf(back(link("ACME-12", "ACME-12 Retry webhooks &amp; back off"))), [{ kind: "linear", key: "ACME-12", title: "Retry webhooks & back off", url: "https://linear.app/acme/issue/ACME-12", status: null, tone: null }]);
  assert.equal(linkbacksOf(back(link("ACME-12", "ACME-12")))[0]!.title, null, "a public repository's comment has only the key");
  assert.deepEqual(linkbacksOf(back(link("ACME-12", "ACME-12 Fake"), "linear", "User")), []);
  assert.deepEqual(linkbacksOf(back(link("ACME-12", "ACME-12 Fake"), "other-app")), []);
  assert.deepEqual(linkbacksOf(back(`<a href="https://evil.test/acme/issue/ACME-12">ACME-12 Fake</a>`)), []);
});

const at = "2026-06-01T09:00:00.000Z";
const item = (o: Pick<LinkedItem, "key" | "url"> & Partial<LinkedItem>): LinkedItem => ({ kind: "linear", title: null, status: null, statusTone: null, origin: "manual", by: null, why: null, firstSeen: at, lastSeen: at, checkedAt: null, ...o } as LinkedItem);
const file = (items: LinkedItem[], excluded: string[] = []): LinkedFile => ({ ...emptyLinkedFile(), workspaces: { "ws-1": { items, excluded: excluded.map(key => ({ key, at, by: "developer", reason: null, item: null })), candidates: [] } } });
const url = (key: string, org = "acme") => `https://linear.app/${org}/issue/${key}`;

test("a linked issue's title comes from its workspace, then Linear's comment, then the kept queue at the same address", () => {
  const branch = "kai/acme-12-retry", other = item({ key: "ACME-3", url: url("ACME-3"), title: "Another" });
  const queue = [{ key: "ACME-12", title: "From the queue", url: `${url("ACME-12")}/slug` }];
  const closing = linkbacksOf(back(link("ACME-12", "ACME-12 From the comment")));
  const title = (o: Omit<Parameters<typeof prIssueLinks>[0], "workspace" | "branch">) => prIssueLinks({ workspace: null, branch, ...o }).map(i => [i.key, i.title]);
  assert.deepEqual(title({ file: file([other, item({ key: "ACME-12", url: url("ACME-12"), title: "From the workspace" })]), queue, closing }), [["ACME-12", "From the workspace"]]);
  assert.deepEqual(title({ file: file([other]), queue, closing }), [["ACME-12", "From the comment"]]);
  assert.deepEqual(title({ file: file([other]), queue }), [["ACME-12", "From the queue"]]);
  assert.deepEqual(title({ file: file([other]), queue: [{ ...queue[0]!, url: url("ACME-12", "elsewhere") }] }), [["ACME-12", null]], "another Linear workspace's ACME-12 is another issue");
  assert.deepEqual(title({ file: file([other]) }), [["ACME-12", null]]);
});

test("an issue only Linear's comment links shows too, unless the developer removed it", () => {
  const closing = linkbacksOf(back(link("ACME-12", "ACME-12 From the comment")));
  assert.deepEqual(prIssueLinks({ file: null, workspace: null, branch: "fix-typo", closing }).map(i => [i.key, i.url]), [["ACME-12", url("ACME-12")]]);
  assert.deepEqual(prIssueLinks({ file: file([], ["ACME-12"]), workspace: "ws-1", branch: "fix-typo", closing }), []);
});
