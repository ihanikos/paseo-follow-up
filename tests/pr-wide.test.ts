// The Pull requests page on large screens: at 2560 the title takes the free room, the other columns stand together, a
// tall window shows more rows, the conversation stands beside the description, and the
// workspace PR sheet is wide enough on a large screen for its facts to stand beside the reading.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildInbox, mergeState, namedReviewers, peopleFirst, PREVIEW, previews, reviewWords, shareRoom, wideLayout } from "../shared/pr-inbox";
import { NOW, pr } from "./support/inbox-pr";
import { PAGE } from "../shared/paged";
import { prSheetFacts, prSheetWidth, SHEET_MAX, SHEET_WIDE_FROM } from "../shared/dialog-fit";

test("a roomy list names its reviewers, and gives a mixed page its repository column", () => {
  assert.deepEqual(wideLayout(2010, true), { roomy: true, repo: true }, "2560: names and the repository");
  assert.deepEqual(wideLayout(2010, false), { roomy: true, repo: false }, "one repository: no column to repeat it");
  assert.deepEqual(wideLayout(1360, true), { roomy: false, repo: false }, "1920: the columns as they were");
  assert.deepEqual(wideLayout(880, true), { roomy: false, repo: false }, "1440");
});

// What the columns at their narrowest leave of the list, with Paseo's sidebar closed (its sections column and padding off).
const AT_2560 = 1580, AT_1920 = 940;
const title = (free: number) => { const s = shareRoom(free, 4); return free - s.reviewers - s.action - 4 * s.each; };
test("a roomy row shares its free room: a title of about 110 letters, then no single hole", () => {
  const { reviewers, each } = shareRoom(AT_2560, 4);
  assert.ok(title(AT_2560) >= 1000 && title(AT_2560) < 1004, `the title stops at about 1,000 px: ${title(AT_2560)}`);
  assert.ok(reviewers > 4 * each && each > 40, `Reviewers takes the largest part, the rest the same each: ${reviewers}, ${each}`);
  assert.equal(namedReviewers(["Dana", "Rin", "Omar", "Mira", "Jonas"], 92 + reviewers), 5, "five whole names");
  assert.equal(namedReviewers(["Dana", "Rin", "Omar"], 92 + shareRoom(AT_1920, 4).reviewers), 3, "1920 names three, as it did");
  assert.ok(title(AT_1920) >= 800, "and its title keeps its room");
  assert.deepEqual(shareRoom(700, 4), { reviewers: 0, action: 0, each: 0 }, "a narrower one keeps the title's room first");
  for (let free = 400; free < 3000; free += 13) { const s = shareRoom(free, 4); assert.ok(s.reviewers >= 0 && s.each >= 0 && title(free) >= Math.min(free, 800), String(free)); }
});

test("a cell names as many reviewers as fit whole, then +N, and draws faces alone when three don't", () => {
  const names = ["Dana", "Rin", "Omar", "Mira", "Jonas", "Ravi", "Eli"];
  assert.equal(namedReviewers(names, 440), 5, "five at most, then +2");
  assert.equal(namedReviewers(names, 230), 3);
  assert.equal(namedReviewers(names, 120), 0, "never one name and +6");
  assert.equal(namedReviewers(["Dana"], 92), 1);
  assert.equal(namedReviewers([], 92), 0);
});

test("a roomy list's columns come from its width alone: a filter or a refresh moves none", () => {
  const src = readFileSync(new URL("../client/prs.tsx", import.meta.url), "utf8");
  const grid = src.slice(src.indexOf("function pageGrid("), src.indexOf("/** A section's count beside its name"));
  assert.match(grid, /layout\.roomy \? \[\.\.\.COLUMNS\]/, "a column no row in view fills keeps its place");
  assert.match(grid, /wideLayout\(listWidth, ctx\.inbox\.repos\.length > 1\)/, "a repository filter keeps the Repository column");
  const roomy = grid.slice(grid.indexOf("if (layout.roomy)"), grid.indexOf("return { cols")).replace(/\/\/.*/g, "");
  assert.match(roomy, /shareRoom\(listWidth/);
  assert.doesNotMatch(roomy, /rows/, "nothing is measured from the rows in view");
});

const section = (id: string, n: number, folded = false) => ({ id, folded, rows: Array.from({ length: n }) });
test("a tall window shows more than five rows, the top sections first, and never fewer than five", () => {
  const page = [section("review", 9), section("ready", 14), section("drafts", 12), section("merging", 30, true)];
  const short = previews(page, 700);
  assert.deepEqual([...short.values()], [PREVIEW, PREVIEW, PREVIEW], "a short window: as before");
  assert.deepEqual([...previews(page, 0).values()], [PREVIEW, PREVIEW, PREVIEW], "not measured yet, and a phone");
  const tall = previews(page, 1180);
  assert.equal(tall.get("review"), 9, "the top section whole");
  assert.ok(tall.get("ready")! >= PREVIEW && tall.get("ready")! < 14, "the next takes what is left");
  assert.equal(tall.get("drafts"), PREVIEW);
  assert.equal(tall.has("merging"), false, "a folded section draws no rows");
  assert.equal(previews([section("all", 400)], 9_000).get("all"), PAGE.size, "never more than a page");
});

test("the rows a taller window adds fit in it", () => {
  for (let h = 600; h <= 2000; h += 37) {
    const page = [section("a", 11), section("b", 23), section("c", 3)];
    const px = (m: ReadonlyMap<string, number>) => page.reduce((n, s) => { const shown = m.get(s.id)!, all = s.rows.length <= shown + PAGE.slack; return n + 52 + 49 * (all ? s.rows.length : shown) + (all ? 0 : 36); }, 0);
    const five = px(previews(page, 0)), now = px(previews(page, h));
    assert.ok(now <= Math.max(five, h + 49 * PAGE.slack), `${h}: ${now}`);
  }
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

test("the wide sheet's facts column is wide enough for its states and leaves the reading room", () => {
  for (const w of [1200, 1440, 1920, 2560]) {
    const sheet = prSheetWidth(w)!;
    const facts = prSheetFacts(sheet);
    assert.ok(facts >= 320 && facts <= 360, `${w}: facts ${facts}`);
    assert.ok(sheet - 2 * 20 - 24 - facts >= 420, `${w}: the reading keeps ${sheet - 64 - facts} px`);
  }
});

test("the Reviewers column shows people first, then teams, then review bots, each in the forge's order", () => {
  const r = (login: string, o: object = {}) => ({ login, state: "waiting" as const, ...o });
  const asked = [r("tidy-bot", { bot: true }), r("@acme/web", { team: true }), r("rin-q"), r("lint-bot", { bot: true }), r("dana-l")];
  assert.deepEqual(peopleFirst(asked).map(x => x.login), ["rin-q", "dana-l", "@acme/web", "tidy-bot", "lint-bot"]);
  assert.equal(asked[0]!.login, "tidy-bot", "the PR's own list is left as it was");
});

test("the row's and the pane's words name people before bots too", () => {
  const bot = (login: string) => ({ login, bot: true, state: "waiting" as const }), person = (login: string, name: string) => ({ login, name, state: "waiting" as const });
  const p = pr({ number: 31, decision: "required", reviewers: [bot("tidy-bot"), bot("lint-bot"), person("rin-q", "Rin Quill"), person("dana-l", "Dana Lee")] });
  assert.equal(reviewWords(p), "Review required from Rin, Dana +2");
  assert.equal(mergeState(buildInbox({ prs: [p], logins: ["kai-dev"], now: NOW }).rows.get("example/app#31")!).text, "Review required from Rin, Dana +2");
  assert.equal(buildInbox({ prs: [p], logins: ["kai-dev"], now: NOW }).rows.get("example/app#31")!.word.text, "Waiting on Rin, Dana");
});
