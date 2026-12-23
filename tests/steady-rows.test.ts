// Invariant 489 (rows-never-move-under-the-pointer). 2026-12-15, the developer: the Pull requests page drew the
// worker's last list, the fresh search re-sorted it a moment later, and a Merge click landed on another PR.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clickRefusal, heldCounts, layoutChanges, movedRows, MOVED_HINT, MOVED_MS, steadySections, unconfirmedReason, type Placed } from "../shared/steady-rows";
import { Graphite, GRAPHITE_TIMEOUT_MS, GRAPHITE_UNCONFIRMED, GraphiteWriteError } from "../server/graphite";
import { tempDir } from "./support/store-temp-dir";

type R = { key: string; title: string; primary: string };
type S = { id: string; name: string; rows: R[]; count: number };
const row = (n: number, primary = "Merge", title = `Invented change ${n}`): R => ({ key: `acme/app#${n}`, title, primary });
const sec = (id: string, rows: R[], name = id): S => ({ id, name, rows, count: rows.length });
const placed = (ss: S[]): Placed[] => ss.flatMap(s => s.rows.map(r => ({ key: r.key, section: s.id, action: r.primary })));

// The load as it happened: the cached list first, then the fresh search a moment later.
const cached = [sec("review", [row(11, "Approve"), row(12, "Approve")]), sec("ready", [row(21), row(22), row(23)])];
const fresh = [sec("review", [row(12, "Approve")]), sec("ready", [row(23), row(21), row(11), row(22)])];
/** The PR whose Merge sits at a slot of Ready to merge (where the pointer is). */
const at = (ss: S[], slot: number) => ss.find(s => s.id === "ready")!.rows[slot]!.key;

test("the reproduction: the fresh read moves another PR under the pointer when nothing holds the list", () => {
  const aimed = at(cached, 0);
  assert.equal(aimed, "acme/app#21");
  const unheld = steadySections<R, S>(null, fresh).sections;
  assert.equal(at(unheld, 0), "acme/app#23", "the same slot now merges another PR: the bug");
});

test("held by the pointer, every row keeps its section and place, with its newest data", () => {
  const withTitles = fresh.map(s => ({ ...s, rows: s.rows.map(r => r.key === "acme/app#21" ? { ...r, title: "Renamed upstream" } : r) }));
  const { sections, waiting } = steadySections<R, S>(cached, withTitles);
  assert.deepEqual(sections.map(s => s.rows.map(r => r.key)), cached.map(s => s.rows.map(r => r.key)), "the layout drawn when the pointer arrived");
  assert.equal(at(sections, 0), "acme/app#21", "the click lands on the PR the developer saw");
  assert.equal(sections[1]!.rows[0]!.title, "Renamed upstream", "data updates in place");
  assert.ok(waiting > 0, "the quiet N updates says the read changed something");
  assert.equal(waiting, layoutChanges(cached, fresh));
});

test("a held list keeps a dropped PR drawn, keeps an added one back, and takes the developer's own section edits", () => {
  const next = [sec("review", [row(11, "Approve"), row(12, "Approve"), row(31, "Approve")], "Needs your review (renamed)"), sec("ready", [row(21), row(23)])];
  const { sections, waiting } = steadySections<R, S>(cached, next);
  assert.deepEqual(sections[0]!.rows.map(r => r.key), ["acme/app#11", "acme/app#12"], "a new PR waits: nothing is inserted above the pointer");
  assert.deepEqual(sections[1]!.rows.map(r => r.key), ["acme/app#21", "acme/app#22", "acme/app#23"], "a dropped PR keeps its slot until the pointer leaves");
  assert.equal(sections[0]!.name, "Needs your review (renamed)");
  assert.equal(waiting, 2, "#31 added, #22 dropped; #23 only slid up into #22's place, which is no change of its own");
  assert.deepEqual(steadySections<R, S>(null, next).sections, next, "nothing holds it: the read as it is");
});

test("a press on a row that took a new place within MOVED_MS is refused; after it, it runs", () => {
  const first = movedRows(null, placed(cached), 1_000);
  assert.ok([...first.values()].every(t => t === 0), "the first paint isn't a move");
  assert.equal(clickRefusal({ key: "acme/app#23", at: first, now: 1_050 }), null);
  const after = movedRows({ placed: placed(cached), at: first }, placed(fresh), 2_000);
  assert.equal(clickRefusal({ key: "acme/app#23", at: after, now: 2_100 }), MOVED_HINT, "moved to the top 100 ms ago");
  assert.equal(clickRefusal({ key: "acme/app#11", at: after, now: 2_100 }), MOVED_HINT, "moved to another section");
  assert.equal(clickRefusal({ key: "acme/app#23", at: after, now: 2_000 + MOVED_MS }), null);
  // Unchanged since: its time is kept, so a later read doesn't refresh it.
  const again = movedRows({ placed: placed(fresh), at: after }, placed(fresh), 9_000);
  assert.equal(again.get("ready|acme/app#23"), 2_000);
});

test("a row whose button now does something else counts as moved", () => {
  const before = [sec("ready", [row(21, "Merge")])]; const now = [sec("ready", [row(21, "Approve")])];
  const t = movedRows({ placed: placed(before), at: movedRows(null, placed(before), 0) }, placed(now), 5_000);
  assert.equal(clickRefusal({ key: "acme/app#21", at: t, now: 5_200 }), MOVED_HINT);
});

test("a press bound to another PR than the row under the pointer at pointerdown never runs", () => {
  const t = movedRows(null, placed(cached), 0);
  assert.equal(clickRefusal({ key: "acme/app#21", at: t, now: 10_000, downKey: "acme/app#22" }), MOVED_HINT);
  assert.equal(clickRefusal({ key: "acme/app#21", at: t, now: 10_000, downKey: "acme/app#21" }), null);
});

test("every row button on the Pull requests page goes through the guard, and the list holds under the pointer", async () => {
  const src = await readFile(join(import.meta.dirname, "..", "client", "prs.tsx"), "utf8");
  const body = (fn: string) => src.slice(src.indexOf(`function ${fn}(`), src.indexOf("\n}\n", src.indexOf(`function ${fn}(`)));
  assert.match(body("ActionCell"), /onPress=\{\(\) => ctx\.guard\(row\.key, \(\) => runPrimary\(/, "the row's primary (Merge, Approve, Add reviewers, Send fix…)");
  assert.match(body("ActionCell"), /title="Retry"[^\n]*ctx\.guard\(row\.key/, "Retry");
  assert.match(body("MoreButton"), /ctx\.guard\(row\.key, \(\) => ctx\.openMenu/, "the row menu");
  assert.match(body("Lead"), /ctx\.guard\(row\.key, \(\) => toggle\(row\.key\)\)/, "the checkbox a batch acts on");
  assert.match(body("ListColumn"), /\{\.\.\.hold\.props\}/, "the list's hold and pointerdown handlers");
  assert.match(body("PrsPageBody"), /useSteadySections\(drawnSections\(/, "the page draws the held layout");
  assert.match(body("PrsPageBody"), /const shownSections = steady\.sections;/);
});

test("a Graphite merge gets the time a stack takes, and one that never answered says it may have gone through", async t => {
  assert.ok(GRAPHITE_TIMEOUT_MS.merge >= 30_000 && GRAPHITE_TIMEOUT_MS["mergeability-status"] <= 8_000);
  const dir = await tempDir(t, "follow-graphite-merge-");
  await mkdir(join(dir, "config", "graphite"), { recursive: true });
  await writeFile(join(dir, "config", "graphite", "user_config"), JSON.stringify({ authToken: "synthetic-cli-token" }), { mode: 0o600 });
  const saved = { xdg: process.env.XDG_CONFIG_HOME, home: process.env.HOME, fetch: globalThis.fetch };
  t.after(() => { globalThis.fetch = saved.fetch; if (saved.xdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved.xdg; if (saved.home === undefined) delete process.env.HOME; else process.env.HOME = saved.home; });
  process.env.XDG_CONFIG_HOME = join(dir, "config"); process.env.HOME = dir;
  globalThis.fetch = (async () => { throw new TypeError("network reset after the request went out"); }) as typeof fetch;
  const err = await new Graphite().merge("acme/app", [21], "main").then(() => null, (e: unknown) => e);
  assert.ok(err instanceof GraphiteWriteError && err.uncertain, "uncertain, never a plain failure");
  assert.equal(err.message, GRAPHITE_UNCONFIRMED);
  assert.doesNotMatch(GRAPHITE_UNCONFIRMED, /fail/i);
});

test("the row says an unconfirmed merge is not confirmed, offers Check instead of Retry, and a merged read settles it", async () => {
  const src = await readFile(join(import.meta.dirname, "..", "client", "prs.tsx"), "utf8");
  assert.match(src, /o\.state === "uncertain" \? \{ unconfirmed: true \}/);
  assert.match(src, /o\.phase === "failed" && o\.unconfirmed\) return <SmallButton[^\n]*title={tr\("prs\.steady\.check"\)}/);
  assert.match(src, /o\.unconfirmed\s*\?\s*tr\("prs\.steady\.notConfirmed"/);
  const server = await readFile(join(import.meta.dirname, "..", "server", "pr-inbox.ts"), "utf8");
  assert.match(server, /if \(o\.action !== "merge" \|\| o\.state !== "uncertain"\) continue;[\s\S]{0,160}if \(p\.state === "MERGED"\) this\.outcomes\.set\(k, \{ \.\.\.o, state: "submitted"/);
});

// 2026-12-15, the renders of the fix (PR #812): the pill said "8 updates" for one approval and one re-sort, the sections
// column counted 5 beside a held card of 4, the pill sat on the column heads and the hint toast on the page title and
// the List/Stats tabs, and the unconfirmed reason was cut at two lines before its advice.

test("the pill counts PRs whose place changed, never rows that only slid", () => {
  const review = [row(10, "Approve"), row(15, "Approve"), row(18, "Approve")];
  const ready = [row(20), row(21), row(22), row(23), row(25)];
  const waiting = [row(7), row(34)];
  const was = [sec("review", review), sec("ready", ready), sec("waiting", waiting)];
  // The prs-steady fixture's read: #7 is approved and lands on top of Ready to merge, #15 re-sorts to the top of its section.
  const now = [sec("review", [review[1]!, review[0]!, review[2]!]), sec("ready", [row(7), ...ready]), sec("waiting", [row(34)])];
  assert.equal(layoutChanges(was, now), 2, "two PRs changed: #7 (to another section) and #15 (re-sorted)");
  assert.equal(layoutChanges(was, was), 0);
  assert.equal(layoutChanges(was, [sec("review", review), sec("ready", [row(99), ...ready]), sec("waiting", waiting)]), 1, "one added on top: the five below only slid");
  assert.equal(layoutChanges(was, [sec("review", review), sec("ready", ready.slice(1)), sec("waiting", waiting)]), 1, "one dropped: the rest only slid up");
  assert.equal(layoutChanges(was, [sec("review", review), sec("ready", [ready[4]!, ...ready.slice(0, 4)]), sec("waiting", waiting)]), 1, "the last to the top is one move, not five");
  assert.equal(layoutChanges(was, [sec("review", review), sec("ready", [...ready].reverse()), sec("waiting", waiting)]), 4, "a full reversal: all but one moved");
  // A PR drawn in two sections (a custom one) counts once.
  assert.equal(layoutChanges([...was, sec("mine", [row(7)])], [...now, sec("mine", [])]), 2);
});

test("while the list is held, the sections column and the count line hold with the cards", async () => {
  const live = [sec("review", [row(1)]), sec("ready", [row(2), row(3), row(4), row(5), row(6)])].map(s => ({ ...s, count: s.rows.length }));
  const held = new Map([["review", 1], ["ready", 4]]);
  assert.deepEqual(heldCounts(live, held).map(s => [s.id, s.count]), [["review", 1], ["ready", 4]], "5 beside a held card of 4 was the bug");
  assert.equal(heldCounts(live, null)[1]!.count, 5, "nothing held: the live counts");
  assert.equal(heldCounts(live, new Map())[1], live[1], "a section the hold never saw keeps its live count");
  const src = await readFile(join(import.meta.dirname, "..", "client", "prs.tsx"), "utf8");
  const body = (fn: string) => src.slice(src.indexOf(`function ${fn}(`), src.indexOf("\n}\n", src.indexOf(`function ${fn}(`)));
  assert.match(body("PrsPageBody"), /useSteadySections\(drawnSections\([^\n]*, inbox\.sections\)/, "the hook snapshots every section's count");
  assert.match(body("PrsPageBody"), /heldCounts\(inbox\.sections, steady\.counts\)/);
  assert.doesNotMatch(body("SectionsColumn"), /inbox\.sections/, "the sections column draws the held counts");
  assert.match(body("SectionsColumn"), /ctx\.navSections\.filter\(builtIn\)/);
  assert.match(body("ListColumn"), /countLine\(ctx\.navSections[,)]/, "the narrow count line too");
  const hook = await readFile(join(import.meta.dirname, "..", "client", "steady-rows.ts"), "utf8");
  assert.match(hook, /counts: counts\.current/);
});

test("the pill and the moved hint sit in a tray docked under the list: never over a row, the title, the tabs or the heads", async () => {
  const src = await readFile(join(import.meta.dirname, "..", "client", "prs.tsx"), "utf8");
  const body = (fn: string) => src.slice(src.indexOf(`function ${fn}(`), src.indexOf("\n}\n", src.indexOf(`function ${fn}(`)));
  const float = body("SteadyFloat");
  // 2026-12-15 review of #836: laid over the list at its bottom, the pill read as a cell of the row beneath it.
  assert.doesNotMatch(float, /position: "absolute"/, "docked in the layout, never laid over the rows");
  assert.doesNotMatch(float, /\btop:/);
  assert.match(float, /alignItems: "center"/, "centred over the list");
  assert.match(float, /shadowRadius: 12[^\n]*elevation: 6/, "raised: it reads as floating, not as a row's cell");
  assert.match(float, /testID="follow-up-prs-updates"/);
  assert.match(float, /testID="follow-up-prs-moved-hint"[\s\S]*>\{hint\}<\/Text>/, "the hint is drawn here");
  assert.match(body("PrsPageBody"), /setHint\(\{ text: tr\("prs\.steady\.movedHint"\) \}\)/, "a moved row's press sets it");
  assert.doesNotMatch(src, /toast\.show\(tr\("prs\.steady\.movedHint"\)/, "never Paseo's top toast, which covered the page title and the List/Stats tabs");
  // Desktop: after the scroll area, inside the hold's View (pressing the pill never leaves the hold).
  assert.match(body("ListColumn"), /\{\.\.\.hold\.props\}>\n\s*<ScrollView[\s\S]*<\/ScrollView>\n\s*<SteadyFloat /);
  // Phone: after the scroll area, or at the top of the batch bar when one shows.
  assert.match(body("PrsPageBody"), /<\/ScrollView>\n\s*\{!bar && <SteadyFloat /);
  assert.match(body("PrsPageBody"), /\.\.\.bottomInset\(true\) \}\}>\n\s*<SteadyFloat [^\n]*\/>\{bar\}/);
  // The rendered check (scripts/shots/prs-steady.mjs, --only prs-steady) measures both against every row's content and the
  // title, tabs and heads: at 1440 at the top, at the end of the full list and on a short one, and at 390.
  const shots = await readFile(join(import.meta.dirname, "..", "scripts", "shots", "prs-steady.mjs"), "utf8");
  assert.match(shots, /hold\.covers = await covers\(page, "follow-up-prs-updates"\)/, "the pill, at 1440");
  assert.match(shots, /end\.covers = await covers\(page, "follow-up-prs-updates"\)/, "the pill at the end of the full list");
  assert.match(shots, /short\.covers = await covers\(page, "follow-up-prs-updates"\)/, "the pill on a short list");
  assert.match(shots, /touch\.covers = await covers\(page, "follow-up-prs-moved-hint"\)/, "the hint, at 390");
  assert.match(shots, /refused\.covers = await covers\(page, "follow-up-prs-moved-hint"\)/, "the hint, at 1440");
  assert.match(shots, /row content/, "a row's buttons, icons and words count as covered");
});

test("an unconfirmed merge's line keeps its advice, once, and is never cut", async () => {
  const advice = "Check the PR before trying again.";
  assert.equal(unconfirmedReason(GRAPHITE_UNCONFIRMED, advice), GRAPHITE_UNCONFIRMED, "Graphite's own words already say it: not twice");
  assert.equal(unconfirmedReason("GitHub didn't confirm it", advice), "GitHub didn't confirm it. Check the PR before trying again.");
  assert.equal(unconfirmedReason("GitHub didn't confirm it.  ", advice), "GitHub didn't confirm it. Check the PR before trying again.");
  assert.equal(unconfirmedReason("", advice), advice);
  assert.equal(unconfirmedReason(undefined, "Check the MR before trying again."), "Check the MR before trying again.");
  assert.match(GRAPHITE_UNCONFIRMED, /check the PR before trying again\.$/i, "the advice ends the line, so it is never the part cut");
  const src = await readFile(join(import.meta.dirname, "..", "client", "prs.tsx"), "utf8");
  const fail = src.slice(src.indexOf("function FailLine("), src.indexOf("\n}\n", src.indexOf("function FailLine(")));
  assert.match(fail, /numberOfLines=\{o\.unconfirmed \? undefined : 2\}/, "drawn whole");
  assert.match(fail, /unconfirmedReason\(outcomeWord\(o\)\.text, tr\("prs\.steady\.checkAdvice"/);
});
