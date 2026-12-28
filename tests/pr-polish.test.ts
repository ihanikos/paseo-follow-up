// The Pull requests page review before 2.8.0 (fu-406, PR A): each fact said once and the same way everywhere, the
// developer never named as someone else, colours that mean what DESIGN.md says, and a batch bar that says each reason once.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildInbox, compactRef, foldedFacts, issueStateWord, issueTone, mergeWhenReadyShown, refusedLine, reviewerStateWord, rowLabel, rowSubLine, sheetReviewers,
  threadsShort, threadsTone, threadsWords, type InboxPr,
} from "../shared/pr-inbox";
import { NOW, pr } from "./support/inbox-pr";

// Invented data only: people, repositories, numbers and titles are made up.
const ME = ["kai-dev"];

const DANA = { login: "dana-l", name: "Dana Lee" };
const RIN = { login: "rin-q", name: "Rin Quill" };

test("a linked issue's state is a plain word in sentence case, drawn muted or green, never the merged purple", () => {
  assert.equal(issueStateWord("In Progress"), "In progress");
  assert.equal(issueStateWord("In Review"), "In review");
  assert.equal(issueStateWord("Done"), "Done");
  assert.equal(issueStateWord("QA Ready"), "QA ready", "an acronym keeps its capitals");
  assert.equal(issueStateWord(null), null);
  assert.equal(issueTone("done"), "approved");
  for (const t of ["active", "todo", "cancelled", null] as const) assert.equal(issueTone(t), "muted", `${t} reads as pending`);
});

test("the pane's reviewers never say the review decision again: whom the decision names shows no state word", () => {
  const approved = pr({ number: 1, author: DANA, decision: "approved", reviewers: [{ ...RIN, state: "approved" }, { login: "mo-ops", name: "Mo Park", state: "waiting" }] });
  assert.equal(reviewerStateWord(approved.reviewers[0]!, approved), null, "Approved by Rin is the Status line's");
  assert.equal(reviewerStateWord(approved.reviewers[1]!, approved), "Requested");
  const changes = pr({ number: 2, decision: "changes", reviewers: [{ ...DANA, state: "changes" }, { ...RIN, state: "commented" }] });
  assert.equal(reviewerStateWord(changes.reviewers[0]!, changes), null);
  assert.equal(reviewerStateWord(changes.reviewers[1]!, changes), "Commented");
  const none = pr({ number: 3, decision: "none", reviewers: [{ ...DANA, state: "changes" }] });
  assert.equal(reviewerStateWord(none.reviewers[0]!, none), "Changes requested", "written in full, never a clipped \"Changes\"");
  // The folded line lists only the rest with their state; with nobody else, the names alone (never "Nobody asked yet").
  const line = (p: InboxPr, me: string[] = []) => foldedFacts(p, undefined, me).find(f => f.id === "reviewers")!.text;
  assert.equal(line(approved), "Rin · Mo requested");
  assert.equal(line(pr({ number: 4, author: DANA, decision: "approved", reviewers: [{ ...RIN, state: "approved" }] })), "Rin");
  assert.equal(line(pr({ number: 5, author: DANA, decision: "required", requested: "you", reviewers: [{ login: "kai-dev", name: "Kai Doe", state: "waiting" }] }), ME), "You");
});

test("comments read the same everywhere: resolved of all, drawn short and said in full", () => {
  const p = pr({ number: 6, threads: { resolved: 1, total: 3, fromOthers: true } });
  assert.deepEqual([threadsShort(p), threadsWords(p), threadsTone(p)], ["1/3", "1 of 3 comments resolved", "warning"]);
  const done = pr({ number: 7, threads: { resolved: 3, total: 3, fromOthers: true } });
  assert.deepEqual([threadsShort(done), threadsWords(done), threadsTone(done)], ["3/3", "3 of 3 comments resolved", "muted"]);
  assert.equal(threadsWords(pr({ number: 8, threads: { resolved: 0, total: 1, fromOthers: true } })), "0 of 1 comment resolved");
  const inbox = buildInbox({ prs: [p], logins: ME, now: NOW });
  assert.match(rowLabel(inbox.rows.get("example/app#6")!, NOW), /1 of 3 comments resolved/);
});

test("the developer's own PR leaves its author out of the row's second line; someone else's names them", () => {
  const inbox = buildInbox({ prs: [pr({ number: 8 }), pr({ number: 9, author: DANA, requested: "you", reviewers: [{ login: "kai-dev", name: "Kai Doe", state: "waiting" }] })], logins: ME, now: NOW });
  const mine = inbox.rows.get("example/app#8")!; const theirs = inbox.rows.get("example/app#9")!;
  assert.equal(rowSubLine(mine, false), "example/app #8");
  assert.equal(rowSubLine(mine, true), "#8");
  assert.equal(rowSubLine(theirs, false), "Dana Lee · example/app #9");
  assert.equal(rowSubLine(theirs, true, "Workspace · Billing"), "Workspace · Billing · Dana Lee · #9");
  assert.match(rowLabel(mine, NOW), /by you/);
});

test("a compact row keeps a short repository name when the page mixes repositories", () => {
  assert.equal(compactRef(pr({ number: 318, repo: "example/web" }), false), "web#318");
  assert.equal(compactRef(pr({ number: 318, repo: "example/web" }), true), "#318");
  assert.equal(compactRef(pr({ number: 41, repo: "gitlab.example.com/group/sub/api" }), false), "api!41");
});

test("Merge when ready shows on the developer's own PR, or someone else's only while it is on (so it can go off)", () => {
  const inbox = buildInbox({ prs: [pr({ number: 10, decision: "approved" }), pr({ number: 11, author: DANA, requested: "you" }), pr({ number: 12, author: DANA, requested: "you", autoMerge: true }), pr({ number: 13, draft: true })], logins: ME, now: NOW });
  const at = (n: number) => mergeWhenReadyShown(inbox.rows.get(`example/app#${n}`)!);
  assert.equal(at(10), true);
  assert.equal(at(11), false, "a reviewer never sees a switch to auto-merge the author's PR");
  assert.equal(at(12), true);
  assert.equal(at(13), false, "a draft can't");
});

test("the batch bar says each reason once, with the PRs it skips", () => {
  assert.equal(refusedLine({ action: "auto_merge", refused: [{ key: "example/app#318", why: "someone else's PR" }, { key: "example/app#2215", why: "someone else's PR" }] }),
    "Auto-merge skips #318, #2215 (not yours)");
  assert.equal(refusedLine({ action: "approve", refused: [{ key: "example/app#2201", why: "your own PR" }, { key: "example/app#2210", why: "already reviewed" }] }),
    "Approve skips #2201 (yours), #2210 (already reviewed)");
  assert.equal(refusedLine({ action: "merge", refused: [] }), null);
});

test("the sheet names reviewers as the page does: a name where the read knows one, and their state", () => {
  const people = sheetReviewers({ author: "kai-dev", requested: ["rin-q"], teams: ["web"], reviewed: ["dana-l", "rin-q"], complete: true },
    { assignees: [{ login: "rin-q", name: "Rin Quill" }], threads: [{ comments: [{ author: "dana-l", name: "Dana Lee" }] }] });
  assert.deepEqual(people, [
    { login: "rin-q", name: "Rin Quill", state: "requested", team: false },
    { login: "web", name: "web", state: "requested", team: true },
    { login: "dana-l", name: "Dana Lee", state: "reviewed", team: false },
  ]);
  assert.deepEqual(sheetReviewers({ author: null, requested: ["mo-ops"], teams: [], reviewed: [], complete: true }, undefined), [{ login: "mo-ops", name: "mo-ops", state: "requested", team: false }]);
  assert.deepEqual(sheetReviewers({ author: null, requested: ["mo-ops"], teams: [], reviewed: [], complete: false }, undefined), [], "an incomplete read names nobody");
});
