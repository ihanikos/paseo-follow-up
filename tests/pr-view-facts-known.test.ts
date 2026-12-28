// What the pull request page can say from reads already made: how many approvals a PR still needs, and the title of an
// issue it is linked to. Neither is claimed when the forge or Linear didn't say it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { approvalsLeft, detailQuery, detailsQuery, parsePrNode, stackRules } from "../server/pr-inbox";
import { APPROVAL_RULES } from "../server/pr-approvals";
import { linkbacksOf } from "../server/pr-text-links";
import { emptyLinkedFile, prIssueLinks, type LinkedFile, type LinkedItem } from "../shared/linked";
import { landed, reviewWords, type InboxPr } from "../shared/pr-inbox";
import { afterWrite } from "../shared/pr-undo";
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

const node = (o: { rule?: number; owners?: boolean; rulesets?: number[]; reviews?: [string, boolean][]; decision?: string | null }) => ({
  reviewDecision: o.decision === undefined ? "REVIEW_REQUIRED" : o.decision,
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

test("a ruleset on trial or switched off asks for nothing", () => {
  const under = (...rules: [number, string?][]) => { const n = node({}); return { ...n, baseRef: { ...n.baseRef, rules: { nodes: rules.map(([count, enforcement]) => ({ ...(enforcement ? { repositoryRuleset: { enforcement } } : {}), parameters: { requiredApprovingReviewCount: count, requireCodeOwnerReview: count > 1 } })) } } }; };
  for (const off of ["EVALUATE", "DISABLED"]) {
    assert.equal(approvalsLeft(under([2, off])), null, off);
    assert.deepEqual(approvalsLeft(under([2, off], [1, "ACTIVE"])), { left: 1 }, `${off}: neither its number nor its code owners`);
    const low = { ...inList(51, "main", { decision: null }), baseRef: { ...under([2, off]).baseRef, associatedPullRequests: { nodes: [] } } };
    assert.equal(needsOf([low, inList(52, "part-51", { on: 51 })])[52], null, `${off}: nor for the PR stacked on it`);
  }
  assert.deepEqual(approvalsLeft(under([2])), { left: 2, owners: true }, "a rule that doesn't say counts");
  assert.match(APPROVAL_RULES, /repositoryRuleset \{ enforcement \}/, "the page asks for it");
});

test("no number is made up", () => {
  assert.equal(approvalsLeft(node({})), null);
  assert.equal(approvalsLeft({ reviewDecision: "REVIEW_REQUIRED" }), null, "a read without the fields");
  assert.equal(approvalsLeft(node({ rule: 1, owners: true, reviews: [["APPROVED", true]] })), null, "enough approvals and still required: something else is missing");
  assert.equal(approvalsLeft(node({ rule: 2, decision: "APPROVED" })), null);
});

// A PR as the list reads it: `on` is the open PR whose branch it is based on, which GitHub names. That branch has no rule
// of its own, and GitHub then sends no decision at all (null, read from real stacked PRs 2026-12-28), never REVIEW_REQUIRED.
const inList = (number: number, base: string, o: Parameters<typeof node>[0] & { on?: number; repo?: string; trunk?: string; state?: string } = {}) => {
  const n = node(o.on && o.rule === undefined && o.decision === undefined ? { ...o, decision: null } : o);
  return { ...n, number, state: o.state ?? "OPEN", title: "Water the ferns", baseRefName: base, headRefName: `part-${number}`,
    repository: { nameWithOwner: o.repo ?? "acme/garden", viewerPermission: "WRITE", defaultBranchRef: { name: o.trunk ?? "main" } },
    reviewRequests: { nodes: [KAI, DANA].map(({ login, name }) => ({ requestedReviewer: { __typename: "User", login, name } })) },
    baseRef: { ...n.baseRef, associatedPullRequests: { nodes: o.on ? [{ number: o.on, state: "OPEN" }] : [] } } };
};
const needsOf = (nodes: ReturnType<typeof inList>[]) => { const rule = stackRules(nodes); return Object.fromEntries(nodes.map(n => [n.number, parsePrNode(n, ME, new Set(), null, rule)?.needs ?? null])); };

test("a stacked PR takes the number of the branch its stack lands on", () => {
  const stack = [inList(51, "main", { rule: 1 }), inList(52, "part-51", { on: 51 }), inList(53, "part-52", { on: 52 })];
  assert.deepEqual(needsOf(stack), { 51: { left: 1 }, 52: { left: 1 }, 53: { left: 1 } });
  assert.deepEqual(lineOf(stack, 53), ["required", "1 approval needed: you or Dana"]);
  assert.deepEqual(needsOf([inList(60, "main", { rulesets: [2], decision: "APPROVED" }), inList(52, "part-51", { on: 51, reviews: [["APPROVED", true]] })])[52], { left: 1 }, "from any PR into the default branch when the one below isn't read, less its own approvals");
  assert.deepEqual(needsOf([inList(51, "main", { rule: 1, owners: true }), inList(52, "part-51", { on: 51 })])[52], { left: 1, owners: true });
  assert.deepEqual(needsOf([inList(51, "main", { rule: 2 }), inList(52, "part-51", { on: 51, rule: 1 })])[52], { left: 1 }, "a rule of its own base wins");
});

test("a stacked PR's number is never another branch's or another repository's", () => {
  assert.equal(needsOf([inList(51, "release", {}), inList(52, "part-51", { on: 51 }), inList(60, "main", { rule: 1 })])[52], null, "its stack lands on release, which gave no number");
  assert.equal(needsOf([inList(60, "main", { rule: 1, repo: "acme/shed" }), inList(52, "part-51", { on: 51 })])[52], null);
  assert.equal(needsOf([inList(60, "main", { rule: 1 }), inList(52, "dev")])[52], null, "a branch of its own, not a stack");
  assert.equal(needsOf([inList(61, "part-62", { on: 62 }), inList(62, "part-61", { on: 61 })])[61], null, "two PRs on each other end");
});

/** The rows as every reader gets them: parsed, then given what their stack needs. */
const rowsOf = (nodes: ReturnType<typeof inList>[]) => { const rule = stackRules(nodes); return landed(nodes.map(n => parsePrNode(n, ME, new Set(), null, rule)!), ME); };
const lineOf = (nodes: ReturnType<typeof inList>[], number: number) => { const p = rowsOf(nodes).find(x => x.number === number)!; return [p.decision, reviewWords(p, ME)]; };

test("a stacked PR GitHub gives no decision says its stack's count", () => {
  const base = inList(51, "main", { rule: 1 }), on = (o: object = {}) => inList(52, "part-51", { on: 51, ...o });
  assert.deepEqual(lineOf([base, on()], 52), ["required", "1 approval needed: you or Dana"]);
  assert.deepEqual(lineOf([inList(51, "main", { rule: 1, decision: "APPROVED", reviews: [["APPROVED", true]] }), on()], 52), ["required", "1 approval needed: you or Dana"], "the approval of the one below isn't its own");
  assert.deepEqual(lineOf([inList(51, "main", { rule: 1, decision: "CHANGES_REQUESTED" }), on()], 52), ["required", "1 approval needed: you or Dana"], "whatever the one below waits for");
  assert.deepEqual(lineOf([inList(60, "main", { rule: 1 }), on()], 52), ["required", "1 approval needed: you or Dana"], "the one below isn't read, another PR into main is");
});

test("one approval of two is not approved", () => {
  const by = { author: { __typename: "User", login: "omar-v", name: "Omar Vale" }, submittedAt: "2026-12-01T10:00:00Z" };
  const stack = (asks: number) => { const n = inList(52, "part-51", { on: 51, reviews: [["APPROVED", true]] }); Object.assign(n.latestReviews.nodes[0]!, by); return [inList(51, "main", { rule: asks }), n]; };
  assert.deepEqual(lineOf(stack(2), 52), ["required", "1 approval needed: you or Dana"]);
  assert.deepEqual(lineOf(stack(1), 52), ["approved", "Approved by Omar"]);
});

test("the developer's own approval counts at once, once, and Undo gives it back", () => {
  const OMAR = { author: { __typename: "User", login: "omar-v", name: "Omar Vale" }, submittedAt: "2026-12-01T10:00:00Z" }, MINE = { author: { __typename: "User", login: "kai-dev", name: "Kai Doe" }, submittedAt: "2026-12-01T11:00:00Z" };
  /** The stacked PR as read, `by` having approved it, in a stack whose branch asks for `asks`. */
  const read = (asks: number, by: object[] = [], decision?: string) => {
    const base = inList(51, "main", { rule: asks }), n = inList(52, "part-51", { on: 51, reviews: by.map(() => ["APPROVED", true]), ...(decision ? { decision } : {}) });
    n.latestReviews.nodes.forEach((r, i) => Object.assign(r, by[i])); if (by.includes(MINE)) n.reviewRequests.nodes.shift();
    return [base, n].map(x => parsePrNode(x, ME, new Set(), null, stackRules([base, n]))!);
  };
  const line = (rows: InboxPr[]) => { const p = landed(rows, ME)[1]!; return [p.decision, reviewWords(p, ME)]; };
  const press = (action: "approve" | "unapprove", rows: InboxPr[]) => rows.map((p, i) => i ? afterWrite(p, action, [], ME) : p);
  assert.deepEqual(line(press("approve", read(1))), ["approved", "Approved by you"]);
  assert.deepEqual(line(press("approve", read(2))), ["required", "1 approval needed: Dana"]);
  assert.deepEqual(line(press("approve", read(2, [OMAR]))), ["approved", "Approved by you and Omar"]);
  assert.deepEqual(line(press("approve", read(2, [MINE]))), ["required", "1 approval needed: Dana"], "the read counted it: not taken off again");
  assert.equal(press("unapprove", read(2))[1]!.needs?.left, 2, "taken back before a read counted it");
  assert.equal(press("unapprove", read(2, [MINE]))[1]!.needs?.left, 2, "and after one did");
  const asked = read(1, [], "REVIEW_REQUIRED"); assert.deepEqual(press("approve", asked)[1]!.needs, asked[1]!.needs, "where GitHub decides, its next answer does");
});

test("GitHub's own answer stays, and a branch that asks for nothing stays silent", () => {
  const base = inList(51, "main", { rule: 1 });
  assert.equal(needsOf([base, inList(52, "part-51", { on: 51, decision: "APPROVED" })])[52], null);
  assert.equal(needsOf([base, inList(52, "part-51", { on: 51, decision: "CHANGES_REQUESTED" })])[52], null);
  assert.equal(needsOf([base, inList(52, "part-51", { on: 51, state: "MERGED" })])[52], null, "a merged one needs nothing");
  assert.equal(needsOf([inList(60, "main", { rule: 1, decision: null })])[60], null, "no decision into a branch with a rule: GitHub asks nobody");
  // Our own repository's shape: its ruleset asks for a pull request, with no approvals.
  const free = [inList(51, "main", { rulesets: [0], decision: null }), inList(52, "part-51", { on: 51 })];
  assert.deepEqual([needsOf(free), rowsOf(free).map(p => p.decision)], [{ 51: null, 52: null }, ["none", "none"]]);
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
