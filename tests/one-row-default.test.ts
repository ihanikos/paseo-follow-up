import test from "node:test";
import assert from "node:assert/strict";
import { displayPreferences } from "../shared/display";
import { SIDEBAR_CARD_ROWS, oneRowChosen, oneRowOn, rowRegistered } from "../shared/sidebar-rows";

/**
 * One row is the default (`one-sidebar-row`, 2.9.1): a developer who never chose gets Follow-up's one sidebar row.
 * Paseo's settings store saves the schema's output, defaults filled in, so 2.9.0's `enable_one_sidebar_row: false`
 * reached the disk of every developer who saved any Display field, chosen or not. The choice lives in a new key,
 * `sidebar_rows`, with no default; the old key is dropped on read.
 */
const ids = SIDEBAR_CARD_ROWS.map(r => r.id);
const shown = (values: Record<string, unknown> | null) => ids.filter(id => rowRegistered(id, { values, dispatch: true, prs: true }));
/** What Paseo's settings store saves and hands back: the schema's output. */
const stored = (values: Record<string, unknown>) => JSON.parse(JSON.stringify(displayPreferences.schema.parse(values))) as Record<string, unknown>;

test("a fresh developer with no Display values gets one row", () => {
  assert.equal(oneRowOn({}), true);
  assert.equal(oneRowOn(stored({})), true, "after Paseo fills the defaults in");
  assert.deepEqual(shown(stored({})), ["follow-up-overview"]);
  assert.equal(oneRowOn(null), true, "unread is the default too");
});

test("a developer who saved any Display field on 2.9.0 (enable_one_sidebar_row: false on disk) gets one row", () => {
  const was = stored({ home_sort: "recent", enable_one_sidebar_row: false });
  assert.equal("enable_one_sidebar_row" in was, false, "the old key is dropped on read");
  assert.equal(oneRowOn(was), true);
});

test("four rows only when the developer chose them, and the choice survives any other save", () => {
  const four = stored({ sidebar_rows: "four" });
  assert.equal(oneRowOn(four), false);
  assert.deepEqual(shown(four), ["follow-up-overview", "catch-up", "new", "prs"]);
  assert.equal(oneRowOn(stored({ ...four, home_sort: "recent" })), false);
  assert.equal(oneRowOn(stored({ sidebar_rows: "one" })), true);
});

test("saving any other Display field never writes a sidebar_rows the developer didn't choose", () => {
  assert.equal("sidebar_rows" in stored({ home_sort: "recent" }), false);
});

test("the one-row default never hides rows the developer kept on while Follow-up's own row is off", () => {
  // Turned off only Follow-up's row before 2.9.1 (sidebar_rows unset): one row has no row to hold its buttons, so
  // the rows the developer kept stay as rows.
  const homeOff = stored({ enable_follow_up_sidebar_row: false });
  assert.equal(oneRowOn(homeOff), false);
  assert.deepEqual(shown(homeOff), ["catch-up", "new", "prs"]);
  assert.deepEqual(shown(stored({ enable_follow_up_sidebar_row: false, enable_new_sidebar_row: false })), ["catch-up", "prs"]);
  // The choice itself is kept (Settings → Display → Sidebar still sets it) and applies once Follow-up's row is back.
  const chosen = stored({ enable_follow_up_sidebar_row: false, sidebar_rows: "one" });
  assert.equal(oneRowChosen(chosen), true);
  assert.deepEqual(shown(chosen), ["catch-up", "new", "prs"]);
  assert.deepEqual(shown({ ...chosen, enable_follow_up_sidebar_row: true }), ["follow-up-overview"]);
  assert.equal(oneRowChosen(stored({ enable_follow_up_sidebar_row: false, sidebar_rows: "four" })), false);
});
