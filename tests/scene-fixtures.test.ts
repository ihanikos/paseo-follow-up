// What a kept scene waits for is what its fixture produces (invariant scene-fixtures-match-the-app). 2026-12-16: three
// kept scenes had rotted unseen, because nothing ran them. prs-gitlab and restart passed on their own and failed only
// beside brief-design, whose seed-narrowing trait dropped their workspaces; brief-design waited for its stored headline
// exactly, though the page has drawn it with "· N need you" since #884. These checks run without a daemon or a browser.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { NARROWS_SEED, RIDES_ON_SEED, loadScenes, seedConflict } from "../scripts/shots/index.mjs";
import { drawnHeadline } from "../scripts/ui-home.mjs";
import { askStepName } from "../scripts/view-ask.mjs";
import { withNeeds } from "../shared/daily-message.ts";
import { questionRowName } from "../scripts/ui-question-card.mjs";
import { questionSpoken } from "../shared/question-title.ts";
import { answerDraft } from "../shared/questions.ts";

test("scene fixtures: every trait that empties the shared seed is in NARROWS_SEED", () => {
  const text = readFileSync("scripts/screenshots.mjs", "utf8");
  const narrowing = [...text.matchAll(/if \(wants\("([a-z0-9-]+)"\)\) specs\.splice\(0, specs\.length\b/g)].map(m => m[1]);
  assert.ok(narrowing.length >= 1, "found the seed's narrowing traits");
  assert.deepEqual([...new Set(narrowing)].sort(), [...NARROWS_SEED].sort(), "a trait that empties the seed must be in NARROWS_SEED (scripts/shots/index.mjs)");
  assert.match(text, /seedConflict\(only, /, "scripts/screenshots.mjs refuses a run that shares a narrowed seed");
});

test("scene fixtures: a seed-narrowing scene runs on its own", () => {
  const traits: Record<string, string[]> = { "brief-design": ["overseer-provider", "seed-audit-billing-email"], "prs-gitlab": ["prs-api"], restart: [] };
  const of = (n: string) => traits[n] ?? [];
  assert.equal(seedConflict(["brief-design"], of), null);
  assert.equal(seedConflict(["prs-gitlab", "restart"], of), null);
  assert.match(seedConflict(["activity", "brief-design", "prs-gitlab", "restart"], of) ?? "", /^brief-design narrows the shared seed .* not with activity, prs-gitlab, restart$/);
  // dictation-boxes rides on the set it names and uses that set's seed as it is (docs/testing.md).
  assert.deepEqual(RIDES_ON_SEED, ["dictation-boxes"]);
  const withPanel = (n: string) => n === "overseer-panel" ? ["seed-audit-billing-email"] : of(n);
  assert.equal(seedConflict(["dictation-boxes", "overseer-panel"], withPanel), null);
  assert.match(seedConflict(["dictation-boxes", "brief-design", "prs-gitlab"], of) ?? "", /^brief-design narrows the shared seed .* not with prs-gitlab$/);
});

test("scene fixtures: every scene file's names are accepted by --only", async () => {
  // The beta cut renders every scene by name (docs/releasing.md); a scene the name check refuses never renders.
  // 2026-12-17: overseer-pane had no review flag, so --only overseer-pane failed as an unknown shot.
  const text = readFileSync("scripts/screenshots.mjs", "utf8");
  const known = text.match(/^const REVIEW_SHOTS = \[.*\];$/m)?.[0] ?? "";
  assert.match(known, /\.\.\.SCENES\.flatMap\(s => s\.names\)\]/, "REVIEW_SHOTS takes every scene file's names, not only review ones");
  assert.ok((await loadScenes()).some(s => s.names.includes("overseer-pane")));
});

test("scene fixtures: scenes wait for today's headline as the page draws it", () => {
  const stored = "2 asks from Slack, ACME-431 raised to Urgent";
  for (const needs of [0, 1, 2, 12]) assert.match(withNeeds(stored, needs), drawnHeadline(stored), `with ${needs} waiting`);
  // Still exact: another headline, or the Assistant row's dated line, is not today's headline.
  assert.doesNotMatch("Nothing new since yesterday", drawnHeadline(stored));
  assert.doesNotMatch(`Wed, Mar 4 · ${stored}`, drawnHeadline(stored));
  assert.match(withNeeds("A (b) [c] + d?", 3), drawnHeadline("A (b) [c] + d?"), "regex characters in a headline");
});

test("scene fixtures: no scene waits for a headline exactly", () => {
  // 2026-12-17 (#926 scan, class 4): day-message, overseer-panel, overseer-panel-rows and pane-width still matched the
  // stored headline with { exact: true } after brief-design moved to drawnHeadline, and timed out the same way.
  const files = ["scripts/screenshots.mjs", ...readdirSync("scripts/shots").filter(f => f.endsWith(".mjs")).map(f => `scripts/shots/${f}`)];
  const hits = files.flatMap(f => readFileSync(f, "utf8").split("\n").map((l, i) => /getByText\([\w.]*\.headline, \{ exact: true \}\)/.test(l) ? `${f}:${i + 1}` : null).filter(Boolean));
  assert.deepEqual(hits, [], "wait for a headline with drawnHeadline(headline) from scripts/ui-home.mjs");
});

test("scene fixtures: a scene that connects a source turns Sources on through kit.sourcesOn", async () => {
  // A fresh install's worker start turns Sources off once without waiting (server/source-setup.ts freshDefault). A scene
  // that turned it on itself raced that write, and one that never did hit "Sources is turned off" (2026-12-17 scan,
  // class 7: compass, compass-readers, compass-suggest, morning-brief). kit.sourcesOn waits for the default first.
  const main = readFileSync("scripts/screenshots.mjs", "utf8");
  assert.match(main, /async function sourcesOn\(call, home\) \{\n\s+await until\("the fresh install's Sources default"/, "sourcesOn waits for the fresh default");
  for (const s of await loadScenes()) {
    const text = readFileSync(`scripts/shots/${s.file}`, "utf8");
    if (/sources-fixture\.json"\), JSON\.stringify\(\{ compass: true/.test(text)) assert.match(text, /kit\.sourcesOn\(call, home\)/, `${s.file} connects a source and must turn Sources on with kit.sourcesOn`);
    assert.doesNotMatch(text, /freshOffAt/, `${s.file}: wait for the fresh default through kit.sourcesOn, not its own copy`);
    // Summaries left on its default runs on the harness's fixture, where Compass never reads: put it back on the fake claude.
    assert.doesNotMatch(text, /role: "about", entry: null/, `${s.file} resets Summaries to the fixture; use kit.SUMMARIES_ON_CLAUDE`);
  }
  assert.match(main, /if \(summariesOnClaude\) await call\("follow\.set-agent-setting", \{ role: "about", entry: SUMMARIES_ON_CLAUDE \}\)/, "a run with a model-answering fake claude pins Summaries to it");
});

test("scene fixtures: no scene waits for Home's removed brief pane", async () => {
  // 2.8.0 (f4ada8132) folded Home's brief pane into the Assistant panel: no "Morning brief" row, no Since block
  // ("… · your Linear queue"), no "Needs you today". Five scenes still waited for them (2026-12-17 scan, class 6).
  for (const file of ["scripts/screenshots.mjs", ...(await loadScenes()).map(s => `scripts/shots/${s.file}`)]) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /getByText\("Morning brief", \{ exact: true \}\)/, `${file} clicks the removed Morning brief row`);
    assert.doesNotMatch(text, /your Linear queue\$\//, `${file} waits for the removed Since block`);
    assert.doesNotMatch(text, /Needs you today · /, `${file} waits for the removed brief's Needs you today`);
  }
});

test("scene fixtures: openAsk's step matcher reads the Overview card's step label", async () => {
  // The side panel and a phone draw the Overview's Needs-you card, not ask rows (invariant 343); its steps speak as
  // "Ask 2 of 6: <title>, Q2" (client/view-r.tsx; "Running: <title>" while its command runs). scripts/view-ask.mjs finds a step by that label (2026-12-17, class 5).
  const view = readFileSync("client/view-r.tsx", "utf8");
  assert.match(view, /accessibilityLabel=\{`\$\{r\.quiet \? runs : `Ask \$\{j \+ 1\} of \$\{count\}`\}: \$\{r\.number \? questionSpoken\(\{ id: r\.number, title: r\.title \}\) : r\.title\}`\}/, "the card's step label");
  assert.match(view, /testID="follow-up-board-needs"/, "the card's test id");
  const { questionSpoken } = await import("../shared/question-title.ts");
  const label = `Ask 2 of 6: ${questionSpoken({ id: "Q2", title: "Retry every failure?" })}`;
  for (const re of [/, Q2(,|$)/, /Retry every failure\?/, /^Retry every/]) assert.match(label, askStepName(re));
  assert.doesNotMatch(label, askStepName(/, Q1(,|$)/));
});

// 2026-12-17 (scene classes 13, 17): seven scenes rotted on question selectors the app had moved past: `/^Q1,/` rows
// (the number has followed the title since ccb2bd6d8), the chat card's one-tap "Answer A:" and "Add note" (the chat
// draws the question block since e5e3cc04a), a note placeholder that changed, and a chat-question tool output with an
// invented requestId the moment card could never match. The drives now go through scripts/ui-question-card.mjs, pinned here.
test("scene fixtures: a question row is found by its reference, as the row speaks it", () => {
  const spoken = `${questionSpoken({ id: "Q1", title: "Retry declined cards?" })}. Waiting for you. Open`;
  assert.match(spoken, questionRowName("Q1"));
  assert.doesNotMatch(spoken, questionRowName("Q12"));
  assert.doesNotMatch(`${questionSpoken({ id: "Q12", title: "Retry?" })}. Open`, questionRowName("Q1"));
});

test("scene fixtures: the question card's note field is labelled as the drives find it", () => {
  const q = { id: "Q3", options: [{ letter: "A", label: "UTF-8" }, { letter: "B", label: "Latin-1" }] };
  assert.match(answerDraft(q, { choice: "B", words: "", noteOpen: true }).label, /^Note for the agent, sent with [A-E] on Q\d+, optional$/);
});

test("scene fixtures: no scene drives a question by a selector the app no longer draws", () => {
  const files = ["scripts/screenshots.mjs", ...loadScenesFiles()];
  const stale = [/name: \/\^Q\d+,/, /\/\^Answer A: \//, /requestId: "ctx-[0-9a-f]+"/];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const re of stale) assert.doesNotMatch(text, re, `${f} drives a question by ${re} (use scripts/ui-question-card.mjs, or {{rpc.requestId}})`);
  }
});

test("scene fixtures: a card in a finished turn is reached by opening the turn, never past it", () => {
  // Paseo 0.17+ folds a finished turn behind its summary row ("Collapse turns"); the chat-card scenes open it first.
  for (const f of ["scripts/shots/chat-questions.mjs", "scripts/shots/question-number.mjs", "scripts/shots/put-in-chat.mjs"]) assert.match(readFileSync(f, "utf8"), /openTurnsFor\(page, /, `${f} opens the finished turn (scripts/ui-turns.mjs)`);
  assert.match(readFileSync("scripts/ui-turns.mjs", "utf8"), /data-testid="turn-summary"\] \[role="button"\]/);
});

function loadScenesFiles(): string[] {
  return readdirSync("scripts/shots").filter(f => f.endsWith(".mjs") && f !== "index.mjs").map(f => `scripts/shots/${f}`);
}

test("scene fixtures: new's Dispatch shots keep their wide copies, and a repeated drive changes nothing it depends on", () => {
  // 2026-12-20 (#1046 review): fail-worktree, fail-agent and new-row-off/on skipped the wide re-drive (noWide), so a
  // default --wide run drew no wide copy of them. A re-drive is safe when the Undo row's shot comes before the failed
  // dispatches (Home shows the newest 3) and the switch shots set the switch to a state instead of flipping it.
  const text = readFileSync("scripts/shots/new.mjs", "utf8");
  assert.doesNotMatch(text, /noWide/, "every desktop shot in new.mjs keeps its wide copy");
  const at = (s: string) => text.indexOf(s);
  assert.ok(at('name("home-row")') >= 0 && at('name("home-row")') < at('name("fail-worktree")'), "home-row is shot before the failed dispatches");
  // Each shot's own body, so swapped arguments fail: new-row-off up to new-row-on, new-row-on up to the new.json write.
  const off = text.slice(at("`new-row-off-"), at("`new-row-on-")), on = text.slice(at("`new-row-on-"), at('"new.json"'));
  assert.ok(off.length > 0 && on.length > 0, "new-row-off comes before new-row-on, and both before the new.json write");
  assert.match(off, /setRowSwitch\(page, false\)/, "new-row-off sets the switch off");
  assert.doesNotMatch(off, /setRowSwitch\(page, true\)/, "new-row-off never sets the switch on");
  assert.match(on, /setRowSwitch\(page, true\)/, "new-row-on sets the switch on");
  assert.doesNotMatch(on, /setRowSwitch\(page, false\)/, "new-row-on never sets the switch off");
});
