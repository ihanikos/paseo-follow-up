import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInbox, changesWidth, facesWidth, inboxForAgent, reviewersWidth, type InboxPr, type PrInboxView } from "../shared/pr-inbox";
import { stackTip } from "../shared/pr-stacks";
import { plainTitle, sharedPhrase, sharedPrefix, nameOfStack, nameStacks } from "../shared/stack-name";
import { NOW, pr } from "./support/inbox-pr";

// Invented data only: people, repositories, issue keys, numbers and titles are made up.
/** A stack from its base up: each branch on the one before. */
const stack = (...of: [head: string, title: string, more?: Partial<InboxPr>][]): InboxPr[] =>
  of.map(([headRef, title, more], i) => pr({ number: 5101 + i, headRef, title, baseRef: i ? of[i - 1]![0] : "main", ...more }));

test("prs-group-by-stack: the letters of an issue key never name a stack, whatever the key's shape or separator", () => {
  const branches = [
    ["acme-120-orchard-map", "acme-120-smoke", "acme-120-docs"], ["acme-120", "acme-120-smoke"], ["acme-120", "acme-121"], ["acme-1", "acme-2"],
    ["ACME-120-map", "acme-120-smoke"], ["acme_120_map", "acme_120_smoke"], ["acme/120/map", "acme/120/smoke"], ["acme.120.map", "acme.120.smoke"],
    ["acme120-map", "acme120-smoke"], ["kai/acme-120-map", "kai/acme-120-smoke"], ["kai/acme-120", "kai/acme-121"], ["feat/acme-120-a", "feat/acme-121-b"],
    ["fix-acme-120", "fix-acme-121"], ["a2b-12-map", "a2b-12-smoke"], ["feat/map", "feat/smoke"], ["fix-map", "fix-smoke"],
  ];
  for (const refs of branches) {
    assert.equal(sharedPrefix(refs), null, refs.join(", "));
    const label = nameOfStack(stack(...refs.map((r, i) => [r, ["Draw the orchard map", "Smoke test", "Write it down"][i]!] as [string, string])));
    assert.equal(label.replace(/^(?:ACME|A2B)-\d+: /, ""), "Draw the orchard map", refs.join(", "));
  }
});

test("prs-group-by-stack: what branches share beside the key still names the stack", () => {
  assert.equal(sharedPrefix(["kai/web-totals-1", "kai/web-totals-2"]), "kai/web-totals");
  assert.equal(sharedPrefix(["kai/roles-table", "kai/roles-page"]), "kai/roles");
  assert.equal(sharedPrefix(["kai/acme-120-orchard-map-api", "kai/acme-120-orchard-map-ui"]), "orchard-map");
  assert.equal(sharedPrefix(["orchard-acme-120", "orchard-acme-121"]), "orchard");
  assert.equal(sharedPrefix(["kai/roles", "kai/route"]), null, "only the owner's folder names nothing");
  assert.equal(sharedPrefix(["12-17-a", "12-17-b"]), null, "a date names nothing");
  assert.equal(sharedPrefix(["one"]), null);
  assert.equal(sharedPrefix(["", ""]), null);
});

test("prs-group-by-stack: the issue's title, then what the titles share, then the bottom PR's title without its key", () => {
  const issue = { key: "ACME-120", title: "Orchard map on the harvest page" };
  const [a, b] = stack(["acme-120-map", "ACME-120: Draw the map"], ["acme-120-smoke", "[ACME-120] Smoke test"]) as [InboxPr, InboxPr];
  assert.equal(nameOfStack([{ ...a, issue }, { ...b, issue }]), `ACME-120: ${issue.title}`);
  assert.equal(nameOfStack([{ ...a, issue }, b]), "ACME-120: Draw the map", "an issue only some of them are about is not the stack's");
  assert.equal(nameOfStack([{ ...a, issue }, { ...b, issue: { key: "ACME-121", title: "Other" } }]), "ACME-120: Draw the map");
  assert.equal(nameOfStack(stack(["s1", "feat(map): Orchard map: tiles"], ["s2", "Orchard map: labels"])), "Orchard map");
  assert.equal(nameOfStack(stack(["acme-120", "ACME-120"], ["acme-121", "ACME-121: Smoke test"])), "Smoke test", "a title that is only a key is passed over");
  assert.equal(nameOfStack(stack(["acme-120", "ACME-120"], ["acme-121", "acme_121"])), "#5101", "nothing but keys: the bottom PR's number");
  assert.equal(nameOfStack([]), "");
  assert.equal(plainTitle("Phase 2 of the map"), "Phase 2 of the map");
  assert.equal(sharedPhrase(["Add the map", "Add the smoke test"]), null, "'Add the' is no name");
  assert.equal(sharedPhrase(["Exports: rows", "Exports: columns"]), "Exports");
});

test("prs-group-by-stack: a registered name wins, unless it is only an issue key", () => {
  const prs = stack(["acme-120-map", "Draw the map"], ["acme-120-smoke", "Smoke test"]);
  assert.equal(nameOfStack(prs.map(p => ({ ...p, stackName: "Harvest rework" }))), "ACME-120: Harvest rework");
  assert.equal(nameOfStack(prs.map(p => ({ ...p, stackName: "acme-120" }))), "ACME-120: Draw the map");
});

test("prs-group-by-stack: what every PR's title has is in the stack's name, the issue key first", () => {
  const named = (...titles: string[]) => nameOfStack(stack(...titles.map((x, i) => [`s${i}`, x] as [string, string])));
  assert.equal(named("ACME-120: Draw the map", "ACME-120: Smoke test"), "ACME-120: Draw the map");
  assert.equal(named("ACME-120: Brisk orchard 2 #18 - tiles", "ACME-120: Brisk orchard 2 #19 - labels"), "ACME-120: Brisk orchard 2");
  assert.equal(named("[ACME-120] Draw the map", "feat(map): ACME-120 Smoke test"), "ACME-120: Draw the map");
  assert.equal(named("feat(ACME-120): Draw the map", "Smoke test (ACME-120)"), "ACME-120: Draw the map");
  assert.equal(named("#412: Draw the map", "#412: Smoke test"), "#412: Draw the map");
  assert.equal(named("ACME-120: Draw the map", "ACME-121: Smoke test"), "Draw the map", "a key only some have is left out");
  assert.equal(named("ACME-120: Draw the map", "Smoke test"), "Draw the map");
  assert.equal(named("ACME-120, WEB-7: Draw the map", "WEB-7 ACME-120: Smoke test"), "ACME-120, WEB-7: Draw the map", "every shared key, in the titles' order");
  assert.equal(named("ACMEFIELDS-120001, HARVESTERS-120002: Draw", "ACMEFIELDS-120001, HARVESTERS-120002: Test"), "ACMEFIELDS-120001: Draw", "too long together: the first");
  assert.equal(named("ACME-120", "ACME-120"), "ACME-120");
});

test("prs-group-by-stack: a key every branch has stands in front when the titles lack it, and never twice", () => {
  const T = ["Draw the map", "Smoke test"] as const;
  const named = (a: string, b: string, more: Partial<InboxPr> = {}) => nameOfStack(stack([a, T[0], more], [b, T[1], more]));
  for (const [a, b] of [["acme-120-map", "acme-120-smoke"], ["kai/ACME_120_map", "kai/acme-120-smoke"], ["feat/acme-120", "fix-acme-120-b"], ["acme-120/map", "acme-120/smoke"], ["03-14-acme-120_map", "03-15-acme-120_smoke"]] as const) assert.equal(named(a, b), "ACME-120: Draw the map", a);
  for (const [a, b] of [["phase-2-map", "phase-2-smoke"], ["kai/120-map", "kai/120-smoke"], ["fix-12-map", "fix-12-smoke"], ["acme-120-map", "acme-121-smoke"], ["acme-120-map", "acme-1201-smoke"]] as const) assert.equal(named(a, b), "Draw the map", a);
  assert.equal(named("acme-120-map", "acme-120-smoke", { stackName: "acme-120-new-map" }), "acme-120-new-map");
  assert.equal(named("acme-120-map", "acme-120-smoke", { stackName: "Harvest (ACME-120)" }), "Harvest (ACME-120)");
  assert.equal(named("acme-120-map", "acme-120-smoke", { stackName: "Harvest ACME-1201" }), "ACME-120: Harvest ACME-1201");
});

test("prs-group-by-stack: a word and a number that is no issue key is never taken for one", () => {
  const named = (...of: [string, string][]) => nameOfStack(stack(...of));
  assert.equal(named(["s1", "SHA-256 for tiles"], ["s2", "SHA-256 for labels"]), "SHA-256 for tiles");
  assert.equal(named(["s1", "UTF-8 names in exports"], ["s2", "UTF-8 names in imports"]), "UTF-8 names");
  assert.equal(named(["s1", "Hash the tiles (SHA-256)"], ["s2", "Check labels (SHA-256)"]), "Hash the tiles (SHA-256)");
  assert.equal(named(["s1", "Mid-10 rows first"], ["s2", "Mid-10 labels"]), "Mid-10 rows first", "words, not capitals");
  assert.equal(named(["s1", "ACME-120 Draw the map"], ["s2", "acme-120: Smoke test"]), "ACME-120: Draw the map");
  assert.equal(plainTitle("SHA-256"), "SHA-256");
  assert.equal(plainTitle("feat: UTF-8 names"), "UTF-8 names");
  assert.equal(named(["kai/tiles-2-a", "Draw tiles"], ["kai/tiles-2-b", "Smoke test"]), "Draw tiles");
  assert.equal(named(["kai/sha-256-a", "Draw tiles"], ["kai/sha-256-b", "Smoke test"]), "Draw tiles");
  assert.equal(named(["kai/acme-120-map", "Draw tiles"], ["kai/acme-120-smoke", "Smoke test"]), "ACME-120: Draw tiles", "two digits or more need nothing else");
});

test("prs-group-by-stack: a branch's one-digit key counts once a title or a linked issue on the page has its letters", () => {
  const two = stack(["kai/acme-7-map", "Draw tiles"], ["kai/acme-7-smoke", "Smoke test"]);
  const labels = (more: InboxPr[]) => nameStacks([...two, ...more]).slice(0, 2).map(p => p.stackLabel);
  const other = pr({ number: 5190, headRef: "kai/other", title: "Other" });
  assert.deepEqual(labels([other]), ["Draw tiles", "Draw tiles"]);
  assert.deepEqual(labels([{ ...other, title: "ACME-31: Other" }]), ["ACME-7: Draw tiles", "ACME-7: Draw tiles"]);
  assert.deepEqual(labels([{ ...other, issue: { key: "ACME-31", title: "Other" } }]), ["ACME-7: Draw tiles", "ACME-7: Draw tiles"]);
});

test("prs-group-by-stack: the place's hover and pr_inbox say the same name", () => {
  const prs = nameStacks(stack(["acme-120-map", "Draw the map"], ["acme-120-smoke", "Smoke test"]).map(p => ({ ...p, decision: "approved" as const })));
  const inbox = buildInbox({ prs, logins: ["kai-dev"], now: NOW });
  const row = inbox.rows.get("example/app#5102")!;
  assert.match(stackTip(row, inbox.stacks.get(row.key)!.prs), /^Stack ACME-120: Draw the map · /);
  const view = { prs, logins: ["kai-dev"], seen: {}, sections: { custom: [], prefs: {} }, customKeys: {}, at: NOW, error: null, waitUntil: null, outcomes: {} } as unknown as PrInboxView;
  const rows = inboxForAgent(view, NOW).sections.flatMap(s => s.prs) as { stackName?: string }[];
  assert.deepEqual(rows.map(r => r.stackName), ["ACME-120: Draw the map", "ACME-120: Draw the map"]);
});

test("a roomy row's reviewers fit whole or draw as faces alone, and Changes is as wide as its longest count", () => {
  assert.ok(reviewersWidth(["Dana", "Rin", "Eli"], 0) <= 200, "three short names fit the column");
  assert.ok(reviewersWidth(["Dana", "Rin", "Ravi"], 1) > 200, "with a +1 they don't: the column grows into free room, else the row draws faces");
  assert.equal(facesWidth(2), 72, "faces alone keep the column's old width");
  assert.equal(facesWidth(3), 72);
  assert.ok(facesWidth(4) >= 66 + 3 + 14 && facesWidth(15) > facesWidth(4), "three faces and a whole +1 or +12");
  assert.equal(changesWidth([{ additions: 140, deletions: 12 }]), 72);
  assert.ok(changesWidth([{ additions: 6240, deletions: 3170 }, { additions: 1, deletions: 0 }]) >= 81);
});
