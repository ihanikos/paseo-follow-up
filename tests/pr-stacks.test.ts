import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInbox, countLine, type InboxPr } from "../shared/pr-inbox";
import { GROUP_STACK, connectStacks, railLinks, stackTip } from "../shared/pr-stacks";
import { VIEW_CHOICES, mergeViewChoices, viewChoice } from "../shared/view-choices";
import { H, NOW, pr } from "./support/inbox-pr";

// Invented data only: people, repositories, numbers and titles are made up.
const ME = ["kai-dev"];
const approved = (o: Partial<InboxPr> & { number: number }) => pr({ decision: "approved", ...o });

/** A Graphite-style stack of three (base 3101 on main), a lone PR, and a stack in another repository. */
function fixture(): InboxPr[] {
  return [
    approved({ number: 3101, headRef: "s1", updatedAt: NOW - 4 * H }),
    approved({ number: 3102, baseRef: "s1", headRef: "s2", updatedAt: NOW - 2 * H }),
    pr({ number: 3103, baseRef: "s2", headRef: "s3", reviewers: [{ login: "dana-l", state: "waiting" }], updatedAt: NOW - 1 * H }),
    pr({ number: 3200, reviewers: [{ login: "dana-l", state: "waiting" }] }),
    pr({ repo: "acme/api", number: 41, headRef: "x1", reviewers: [{ login: "rin-q", state: "waiting" }] }),
    pr({ repo: "acme/api", number: 42, baseRef: "x1", headRef: "x2", reviewers: [{ login: "rin-q", state: "waiting" }] }),
  ];
}

test("prs-group-by-stack: not grouped, a stack's rows sit head first and its rail joins them", () => {
  const inbox = buildInbox({ prs: fixture(), logins: ME, now: NOW });
  const ready = inbox.sections.find(s => s.id === "ready")!;
  assert.deepEqual(ready.rows.map(r => r.pr.number), [3103, 3102, 3101]);
  const links = railLinks(ready.rows);
  assert.deepEqual(links.get("example/app#3103"), { up: false, down: true });
  assert.deepEqual(links.get("example/app#3102"), { up: true, down: true });
  assert.deepEqual(links.get("example/app#3101"), { up: true, down: false });
  const waiting = inbox.sections.find(s => s.id === "waiting")!;
  assert.equal(railLinks(waiting.rows).get("example/app#3200"), undefined, "a lone PR has no rail");
  const row = inbox.rows.get("example/app#3102")!;
  assert.equal(stackTip(row, inbox.stacks.get(row.key)!.prs), "Stack Change 3101 · 2 of 3 open, counting from the base · on #3101 · under #3103");
});

test("prs-group-by-stack: the choice is a kept view choice (invariant 500)", () => {
  assert.ok(VIEW_CHOICES.prs_group(GROUP_STACK));
  assert.ok(!VIEW_CHOICES.prs_group("sections"));
  assert.deepEqual(mergeViewChoices({}, { prs_group: GROUP_STACK }), { prs_group: "stack" });
  assert.deepEqual(mergeViewChoices({ prs_group: "stack" }, { prs_group: null }), {});
  // A choice saved by 2.9.0 (the stack cards) carries over: the same key and value read as on.
  assert.equal(viewChoice({ view_choices: { prs_group: "stack" } }, "prs_group"), GROUP_STACK);
  assert.equal(viewChoice({ view_choices: {} }, "prs_group"), undefined, "absent: off, 2.9.0's default");
  assert.deepEqual(mergeViewChoices({ prs_group: "stack", prs_view: "list" }, {}), { prs_view: "list", prs_group: "stack" });
});

test("prs-stacks-in-sections: the one-line index keeps the sections, grouped or not", () => {
  const inbox = buildInbox({ prs: fixture(), logins: ME, now: NOW });
  assert.deepEqual(countLine(connectStacks(inbox)), countLine(inbox.sections));
});
