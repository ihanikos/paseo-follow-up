import test from "node:test";
import assert from "node:assert/strict";
import { approvalCovers, startApproval, workRefs } from "../shared/overseer";

// Invariant 417 an-approval-covers-what-was-proposed: "start them" approves the work the Assistant just proposed, of
// either kind. Work from a GitHub issue has no Linear key, so an approval that held only Linear-shaped words (from
// the Assistant's own prose, such as a quoted refusal) could never cover it, and every start was refused.

const proposal = [
  "I can start a workspace for each of these:",
  "1. https://github.com/example/app/issues/12 (retry the upload queue)",
  "2. https://github.com/example/app/issues/13 (flaky login test)",
  "3. example/app#14",
  "The last attempt was refused because the gate looked for keys such as TASK-7.",
].join("\n");

test("417: workRefs reads GitHub issue and PR links, owner/repo#N and a bare #N", () => {
  assert.deepEqual(workRefs(["see https://github.com/Example/App/issues/12 and https://github.com/example/app/pull/3, example/app#14 or #15"]),
    ["example/app#12", "example/app#3", "example/app#14", "#15"]);
  assert.deepEqual(workRefs(["no refs here, a heading: ## Plan, and a fragment page#top"]), []);
});

test("417: 'start them' after a list of GitHub issues covers each of them, even beside key-shaped prose", () => {
  for (const message of ["start them", "Start all three now", "yes"]) {
    const a = startApproval(message, proposal, []);
    assert.ok(a, message);
    for (const key of ["Example/App#12", "example/app#13", "example/app#14"]) assert.ok(approvalCovers(a!, key), `${message}: ${key}`);
    assert.ok(!approvalCovers(a!, "example/app#99"), `${message}: an issue nobody proposed stays out`);
  }
});

test("417: a bare #N in the proposal covers that issue in its repository", () => {
  const a = startApproval("go ahead with both", "Shall I start #21 and #22?", []);
  assert.ok(a && approvalCovers(a, "example/app#21") && approvalCovers(a, "example/app#22"));
  assert.ok(!approvalCovers(a!, "example/app#23"));
});

test("417: the developer naming a GitHub issue approves it, and 'not' declines it", () => {
  const a = startApproval("start https://github.com/example/app/issues/31 but not example/app#32", "", []);
  assert.ok(a);
  assert.ok(approvalCovers(a!, "example/app#31"));
  assert.ok(!approvalCovers(a!, "example/app#32"));
});

test("417: Linear keys work as before", () => {
  const a = startApproval("start them", "I'd start ACME-41 and ACME-42.", ["ACME"]);
  assert.ok(a && approvalCovers(a, "ACME-41") && approvalCovers(a, "acme-42") && !approvalCovers(a, "ACME-43"));
});

test("417: a GitHub reference approves only as the verb's object, as a Linear key does", () => {
  for (const message of ["start https://github.com/example/app/pull/12", "start example/app#12", "start: example/app#12", "please start #12"]) {
    assert.ok(startApproval(message, "", []), message);
  }
  // The object here is "the tests", not the PR: no approval, as "start the tests for ACME-12" in the corpus.
  for (const message of ["start the tests for https://github.com/example/app/pull/12", "start the tests for example/app#12", "kick off the checks on #12"]) {
    assert.equal(startApproval(message, "", []), null, message);
  }
});
