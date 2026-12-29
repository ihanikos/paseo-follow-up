// Assistant cards, polish round (docs/assistant-cards.md): accessible names that say which PR, one verb pair (Add on
// the button, Asked for the outcome), the bulk slot that never goes away under the developer, merged drawn purple, and
// the toasts that say who. Invented data only: people, repositories, numbers and titles are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildInbox, type InboxPr } from "../shared/pr-inbox";
import { emptyReviewerConfig, type ReviewerConfig } from "../shared/reviewers";
import { askedMessage, prsRow, prsView, removedToast } from "../shared/card-prs";
import { undoFlow, undoToast } from "../shared/pr-undo";
import { composerBox, toastPlace } from "../client/toast-place";
import { pr as basePr } from "./support/inbox-pr";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const H = 3_600_000;
const ME = ["kai-dev"];
const pr = (o: Partial<InboxPr> & { number: number }): InboxPr => basePr({ mergeable: "blocked", ...o });
const cfg = (patch: Partial<ReviewerConfig> = {}): ReviewerConfig => ({ ...emptyReviewerConfig(), ...patch });
const people = cfg({ defaults: [{ login: "ana-p", name: "Ana Park" }, { login: "ben-i", name: "Ben Ito" }] });
const keys = ["example/app#11", "example/app#12", "example/web#7"];
const prs = [pr({ number: 11 }), pr({ number: 12 }), pr({ number: 7, repo: "example/web" })];
const inbox = buildInbox({ prs, logins: ME, now: NOW, reviewers: people });

test("P1-1: the bulk button's accessible name says whom it asks and on how many PRs", () => {
  const v = prsView({ keys, all: "add_reviewers" }, inbox, {});
  assert.equal(v.all?.state, "ask");
  assert.equal(v.all?.a11y, "Ask Ana Park and Ben Ito to review 3 pull requests");
});

test("P1-1, P1-2: the card names each row's button by its PR and the title link by where it goes", async () => {
  const src = await readFile("client/card-prs.tsx", "utf8");
  assert.match(src, /accessibilityLabel=\{row\.button\.a11y\}/, "the row button reads its a11y name, never just its label");
  assert.match(src, /title=\{all\.label\} accessibilityLabel=\{all\.a11y\}/, "the bulk button too");
  assert.doesNotMatch(src, /row\.ref\} · \$\{tr\("cards\.prs\.openAll"\)/, "the title link never announces Open all");
  assert.match(src, /tr\("cards\.prs\.openOne"/);
  const kit = await readFile("client/pr-detail.tsx", "utf8");
  assert.match(kit, /accessibilityLabel=\{accessibilityLabel \?\? title\}/, "SmallButton takes an accessible name apart from its label");
});

test("P1-3: once the card asked, the bulk slot stays as a status (running, then done), never a gap", () => {
  const running = Object.fromEntries(keys.map(k => [k, { action: "add_reviewers" as const, phase: "running" as const }]));
  const busy = prsView({ keys, all: "add_reviewers" }, inbox, running);
  assert.equal(busy.all?.state, "running");
  const done = Object.fromEntries(keys.map(k => [k, { action: "add_reviewers" as const, phase: "done" as const }]));
  const after = prsView({ keys, all: "add_reviewers" }, inbox, done);
  assert.deepEqual(after.all && { state: after.all.state, label: after.all.label, keys: after.all.keys }, { state: "done", label: "Asked Ana, Ben on 3", keys });
  // One row asked through the card, one left: still the status slot, never the button's absence.
  const two = prsView({ keys: keys.slice(0, 2), all: "add_reviewers" }, inbox, { [keys[0]!]: { action: "add_reviewers", phase: "done" } });
  assert.equal(two.all?.state, "done");
  assert.equal(two.all?.label, "Asked Ana, Ben on 1");
  // Nothing asked through the card and nothing left to ask: no slot (the live re-read's case).
  const merged = buildInbox({ prs: prs.map(p => ({ ...p, state: "MERGED" as const, mergedAt: NOW - H })), logins: ME, now: NOW, reviewers: people });
  assert.equal(prsView({ keys, all: "add_reviewers" }, merged, {}).all, null);
});

test("P2-2: merged rows are drawn in the merged colour; the changed edge is never the accent", async () => {
  const merged = buildInbox({ prs: [pr({ number: 11, state: "MERGED", mergedAt: NOW - H })], logins: ME, now: NOW, reviewers: people });
  assert.equal(prsRow("example/app#11", merged, undefined).tone, "merged");
  const src = await readFile("client/card-prs.tsx", "utf8");
  assert.doesNotMatch(src, /borderLeftColor: row\.changed \? withAlpha\(c\.accent/);
  assert.match(src, /mergedColor\(c\)/);
});

test("P2-3: one verb pair: Add on the button, Asked on the row and in the toast, naming the people", () => {
  assert.equal(prsRow("example/app#11", inbox, { action: "add_reviewers", phase: "done" }).word, "Asked Ana, Ben");
  assert.equal(prsRow("example/app#11", inbox, undefined).button?.label, "Add Ana, Ben");
  const name = (l: string) => ({ "ana-p": "Ana Park", "ben-i": "Ben Ito" })[l] ?? l;
  const ok = (key: string) => ({ key, state: "submitted", result: "ok", reviewers: ["ana-p", "ben-i"] });
  assert.equal(askedMessage([ok("example/app#2241")], name), "Asked Ana, Ben to review #2241");
  assert.equal(askedMessage(keys.map(ok), name), "Asked Ana, Ben to review 3 PRs");
  // The card's toast takes those words through undoToast/undoFlow; the page's own stays as it was.
  assert.equal(undoToast("add_reviewers", [ok("example/app#2241")], done => askedMessage(done, name))!.message, "Asked Ana, Ben to review #2241");
  assert.equal(undoToast("add_reviewers", [ok("example/app#2241")])!.message, "Reviewers asked on #2241");
  const pushed: string[] = [];
  const flow = undoFlow("add_reviewers", ["example/app#2241"], { push: m => { pushed.push(m); return 1; }, update: () => undefined, dismiss: () => undefined, run: () => undefined }, done => askedMessage(done, name));
  flow.settle([ok("example/app#2241")]);
  assert.deepEqual(pushed, ["Asked Ana, Ben to review #2241"]);
});

test("P2-4: Undo's remove ends in a plain toast that says who left, or an error with Retry", () => {
  const name = (l: string) => ({ "ana-p": "Ana Park", "ben-i": "Ben Ito" })[l] ?? l;
  const ok = (key: string) => ({ key, state: "submitted", result: "ok" });
  assert.deepEqual(removedToast(["example/app#2241"], ["ana-p", "ben-i"], [ok("example/app#2241")], name), { tone: "info", message: "Removed Ana, Ben from #2241", retry: [] });
  assert.deepEqual(removedToast(keys, ["ana-p", "ben-i"], keys.map(ok), name).message, "Removed Ana, Ben from 3 PRs");
  const failed = removedToast(keys, ["ana-p", "ben-i"], [ok(keys[0]!), { key: keys[1]!, state: "failed", result: "no access" }], name);
  assert.equal(failed.tone, "error");
  assert.equal(failed.message, "Couldn't remove Ana, Ben from #12: no access");
  assert.deepEqual(failed.retry, [keys[1]!, keys[2]!], "a key with no reply is retried too");
});

test("cant: a draft says it is one, so the row says why it has no Add", () => {
  const drafts = buildInbox({ prs: [pr({ number: 20, draft: true, checks: { state: "none", passed: 0, failed: 0, running: 0, failedNames: [] } })], logins: ME, now: NOW, reviewers: people });
  const row = prsRow("example/app#20", drafts, undefined);
  assert.equal(row.state, "cant");
  assert.equal(row.word, "Draft · no checks");
});

test("P2-6: mixed presets: the bulk button says each PR's suggested reviewers and names them, or counts past three", () => {
  const split = buildInbox({ prs, logins: ME, now: NOW, reviewers: cfg({ ...people, repos: { "example/web": [{ login: "cy-r", name: "Cy Reed" }] } }) });
  const w = prsView({ keys, all: "add_reviewers" }, split, {});
  assert.equal(w.all?.label, "Add each PR's suggested reviewers (Ana, Ben and Cy)");
  assert.equal(w.all?.a11y, "Ask each pull request's own reviewers (Ana Park, Ben Ito and Cy Reed) to review 3 pull requests");
  const wide = buildInbox({ prs, logins: ME, now: NOW, reviewers: cfg({ ...people, repos: { "example/web": [{ login: "cy-r", name: "Cy Reed" }, { login: "di-o", name: "Di Ono" }] } }) });
  assert.equal(prsView({ keys, all: "add_reviewers" }, wide, {}).all?.label, "Add each PR's suggested reviewers to all 3");
});

test("P2-1: a card's toast on desktop sits above the composer, over the chat column; no composer keeps the top", () => {
  const box = (top: number, left: number, right: number, height = 40) => ({ getBoundingClientRect: () => ({ top, bottom: top + height, left, right, height }), parentElement: null });
  const doc = { querySelectorAll: (sel: string) => sel.split(",").includes("textarea") ? [box(820, 400, 1100)] : [] };
  assert.deepEqual(composerBox(doc, 900, 1440), { top: 820, left: 400, right: 1100 });
  assert.equal(composerBox({ querySelectorAll: () => [] }, 900, 1440), null);
  // Paseo 0.23's composer is a contenteditable editor, with no textarea in it.
  const editor = { querySelectorAll: (sel: string) => sel.split(",").includes("[data-prompt-editor]") ? [box(820, 400, 1100)] : [] };
  assert.deepEqual(composerBox(editor, 900, 1440), { top: 820, left: 400, right: 1100 });
  // Paseo 0.21: the textarea's own parent has no box; the composer card above it does.
  const card = { getBoundingClientRect: () => ({ top: 768, bottom: 884, left: 336, right: 864, height: 116 }), parentElement: null };
  const empty = { getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, height: 0 }), parentElement: card };
  const field = { getBoundingClientRect: () => ({ top: 785, bottom: 831, left: 353, right: 847, height: 46 }), parentElement: empty };
  assert.deepEqual(composerBox({ querySelectorAll: (sel: string) => sel.split(",").includes("textarea") ? [field] : [] }, 900, 1440), { top: 768, left: 336, right: 864 });
  const above = toastPlace({ web: true, compact: false, near: true, composer: { top: 820, left: 400, right: 1100 }, height: 900, width: 1440, hostBottom: 0, hostTop: 0 });
  assert.deepEqual(above, { bottom: 900 - 820 + 8, left: 400, right: 1440 - 1100 });
  const top = toastPlace({ web: true, compact: false, near: true, composer: null, height: 900, width: 1440, hostBottom: 0, hostTop: 0 });
  assert.deepEqual(top, { top: 44, left: 16, right: 16 });
  const other = toastPlace({ web: true, compact: false, near: false, composer: { top: 820, left: 400, right: 1100 }, height: 900, width: 1440, hostBottom: 0, hostTop: 0 });
  assert.deepEqual(other, { top: 44, left: 16, right: 16 }, "the page's own toasts keep their place");
});

test("P3: phone repo heads in sentence case; the phone toast's Undo is a 44 px target; desktop card buttons are 32 px", async () => {
  const card = await readFile("client/card-prs.tsx", "utf8");
  assert.match(card, /\{ \.\.\.t\.section, /, "repo heads use the kit's section style (sentence case on phones)");
  assert.doesNotMatch(card, /textTransform: "uppercase"/, "never uppercase on every size");
  const toasts = await readFile("client/toasts.tsx", "utf8");
  assert.match(toasts, /minHeight: compact \? 44 : 20, minWidth: compact \? 44 : undefined/);
  assert.match(card, /height=\{compact \? undefined : 32\}/);
});

test("P2-1: on desktop only Paseo's own scroll button lifts a card's toast, never a guessed button (the turn footer)", async () => {
  const toasts = await readFile("client/toasts.tsx", "utf8");
  assert.match(toasts, /composerNear\(doc, false\)/, "the desktop composer box skips the guess");
  assert.match(toasts, /if \(out < top \|\| !guess\) return out;/);
});

test("a pick row's button opens the Pull requests page, so it never wears Add's icon", async () => {
  const src = await readFile("client/card-prs.tsx", "utf8");
  assert.match(src, /row\.state === "pick" \|\| row\.state === "check" \? "ArrowUpRight" : "UserPlus"/);
});

test("r3: on phones, Open all in Pull requests is the same secondary button as the desktop's, never bare text", async () => {
  const src = await readFile(new URL("../client/card-prs.tsx", import.meta.url), "utf8");
  const buttons = src.match(/<SmallButton[^>]*title=\{tr\("cards\.prs\.openAll"\)\}[^>]*\/>/g) ?? [];
  assert.equal(buttons.length, 2, "desktop head and phone foot both draw a SmallButton");
  assert.ok(buttons.some(b => /\scompact\s/.test(b)), "the phone one is compact (44 px)");
  assert.doesNotMatch(src, /<Text[^>]*>\{tr\("cards\.prs\.openAll"\)\}<\/Text>/, "no bare-text Open all");
});
