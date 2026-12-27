import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInbox, changesWidth, facesWidth, inboxForAgent, reviewersWidth, type InboxPr, type PrInboxView } from "../shared/pr-inbox";
import { stackTip } from "../shared/pr-stacks";
import { plainTitle, sharedPhrase, sharedPrefix, stackLabel } from "../shared/stack-name";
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
    assert.equal(stackLabel(stack(...refs.map((r, i) => [r, ["Draw the orchard map", "Smoke test", "Write it down"][i]!] as [string, string]))), "Draw the orchard map", refs.join(", "));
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
  assert.equal(stackLabel([{ ...a, issue }, { ...b, issue }]), issue.title);
  assert.equal(stackLabel([{ ...a, issue }, b]), "Draw the map", "an issue only some of them are about is not the stack's");
  assert.equal(stackLabel([{ ...a, issue }, { ...b, issue: { key: "ACME-121", title: "Other" } }]), "Draw the map");
  assert.equal(stackLabel(stack(["s1", "feat(map): Orchard map: tiles"], ["s2", "Orchard map: labels"])), "Orchard map");
  assert.equal(stackLabel(stack(["acme-120", "ACME-120"], ["acme-121", "ACME-121: Smoke test"])), "Smoke test", "a title that is only a key is passed over");
  assert.equal(stackLabel(stack(["acme-120", "ACME-120"], ["acme-121", "acme_121"])), "#5101", "nothing but keys: the bottom PR's number");
  assert.equal(stackLabel([]), "");
  assert.equal(plainTitle("Phase 2 of the map"), "Phase 2 of the map");
  assert.equal(sharedPhrase(["Add the map", "Add the smoke test"]), null, "'Add the' is no name");
  assert.equal(sharedPhrase(["Exports: rows", "Exports: columns"]), "Exports");
});

test("prs-group-by-stack: a registered name wins, unless it is only an issue key", () => {
  const prs = stack(["acme-120-map", "Draw the map"], ["acme-120-smoke", "Smoke test"]);
  assert.equal(stackLabel(prs.map(p => ({ ...p, stackName: "Harvest rework" }))), "Harvest rework");
  assert.equal(stackLabel(prs.map(p => ({ ...p, stackName: "acme-120" }))), "Draw the map");
});

test("prs-group-by-stack: the place's hover and pr_inbox say the same name", () => {
  const prs = stack(["acme-120-map", "Draw the map"], ["acme-120-smoke", "Smoke test"]).map(p => ({ ...p, decision: "approved" as const }));
  const inbox = buildInbox({ prs, logins: ["kai-dev"], now: NOW });
  const row = inbox.rows.get("example/app#5102")!;
  assert.match(stackTip(row, inbox.stacks.get(row.key)!.prs), /^Stack Draw the map · /);
  const view = { prs, logins: ["kai-dev"], seen: {}, sections: { custom: [], prefs: {} }, customKeys: {}, at: NOW, error: null, waitUntil: null, outcomes: {} } as unknown as PrInboxView;
  const rows = inboxForAgent(view, NOW).sections.flatMap(s => s.prs) as { stackName?: string }[];
  assert.deepEqual(rows.map(r => r.stackName), ["Draw the map", "Draw the map"]);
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
