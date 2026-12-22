// The Pull requests page on large screens (fu-406, PR B): the row's columns sit near its title at 2560, and the
// workspace PR sheet is wide enough on a large screen for its facts to stand beside the reading.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wideLayout, TITLE_MAX, slackBefore } from "../shared/pr-inbox";

test("a roomy list caps the title and gives the width to real columns: reviewer names, and the repository on a mixed page", () => {
  assert.deepEqual(wideLayout(2010, true), { titleMax: TITLE_MAX, names: true, repo: true }, "2560: names and the repository");
  assert.deepEqual(wideLayout(2010, false), { titleMax: TITLE_MAX, names: true, repo: false }, "one repository: no column to repeat it");
  assert.deepEqual(wideLayout(1360, true), { titleMax: TITLE_MAX, names: false, repo: false }, "1920: the columns as they were");
  assert.deepEqual(wideLayout(880, true), { titleMax: TITLE_MAX, names: false, repo: false }, "1440");
  assert.ok(TITLE_MAX >= 720 && TITLE_MAX <= 960, "a title still reads on one line at its cap");
});

test("a roomy row's leftover width goes before its actions, so the actions end at the card's right padding", () => {
  assert.equal(slackBefore(["reviewers", "status", "changes", "updated", "action"]), "action", "rows read edge to edge: no empty band after Approve/Merge");
  assert.equal(slackBefore(["reviewers", "status", "changes", "updated"]), "end", "no action column: the ⋯ still ends the row");
});
