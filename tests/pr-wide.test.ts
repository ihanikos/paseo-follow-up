// The Pull requests page on large screens (fu-406, PR B): the row's columns sit near its title at 2560, and the
// workspace PR sheet is wide enough on a large screen for its facts to stand beside the reading.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wideLayout, TITLE_MAX, slackBefore } from "../shared/pr-inbox";
import { prSheetFacts, prSheetWidth, SHEET_MAX, SHEET_WIDE_FROM } from "../shared/dialog-fit";

test("a roomy list caps the title and gives the width to real columns: reviewer names, and the repository on a mixed page", () => {
  assert.deepEqual(wideLayout(2010, true), { titleMax: TITLE_MAX, names: true, repo: true }, "2560: names and the repository");
  assert.deepEqual(wideLayout(2010, false), { titleMax: TITLE_MAX, names: true, repo: false }, "one repository: no column to repeat it");
  assert.deepEqual(wideLayout(1360, true), { titleMax: TITLE_MAX, names: false, repo: false }, "1920: the columns as they were");
  assert.deepEqual(wideLayout(880, true), { titleMax: TITLE_MAX, names: false, repo: false }, "1440");
  assert.ok(TITLE_MAX >= 720 && TITLE_MAX <= 960, "a title still reads on one line at its cap");
});

test("the PR sheet crosses 680 px of reading on a large screen, and keeps the host's dialog below it", () => {
  const facts = 680 + 2 * 20; // the facts go beside the reading in a box 680 px and over (docs/prs.md), inside the sheet's 20 px inset
  for (const w of [1440, 1920, 2560]) {
    const width = prSheetWidth(w);
    assert.ok(width !== null && width >= facts, `${w}: ${width}`);
    assert.ok(width! <= SHEET_MAX && width! <= w - 96, `${w}: never past its cap or the window`);
  }
  assert.equal(prSheetWidth(SHEET_WIDE_FROM - 1), null, "a smaller window keeps the host's dialog");
  assert.equal(prSheetWidth(844), null, "a landscape phone keeps the host's dialog");
});

test("a roomy row's leftover width goes before its actions, so the actions end at the card's right padding", () => {
  assert.equal(slackBefore(["reviewers", "status", "changes", "updated", "action"]), "action", "rows read edge to edge: no empty band after Approve/Merge");
  assert.equal(slackBefore(["reviewers", "status", "changes", "updated"]), "end", "no action column: the ⋯ still ends the row");
});

test("the wide sheet's facts column is wide enough for its states and leaves the reading room", () => {
  for (const w of [1200, 1440, 1920, 2560]) {
    const sheet = prSheetWidth(w)!;
    const facts = prSheetFacts(sheet);
    assert.ok(facts >= 320 && facts <= 360, `${w}: facts ${facts}`);
    assert.ok(sheet - 2 * 20 - 24 - facts >= 420, `${w}: the reading keeps ${sheet - 64 - facts} px`);
  }
});
