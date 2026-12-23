// Invariant 485, `a-draft-sits-only-in-drafts`: an open draft PR is listed in Drafts and in no other built-in section,
// whatever else is true of it (changes asked, open threads, auto-merge, a review the developer left, a stack it sits
// in), and every count reads the lists. Invented data only: people, repositories, numbers and titles are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SECTION_IDS, buildInbox, inboxForAgent, linkedRow, reviewCount, searchInbox, sectionOf, type InboxPr, type SectionId } from "../shared/pr-inbox";
import { pr as basePr } from "./support/inbox-pr";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const H = 3_600_000;
const ME = ["kai-dev"];
const someone = { login: "rin-q", name: "Rin Quill" };

const pr = basePr;

// Every state a draft can be in that another section's rule reads first.
const drafts: InboxPr[] = [];
for (const mine of [true, false]) for (const decision of ["approved", "changes", "required", "none"] as const)
  for (const threads of [0, 2]) for (const merge of ["none", "auto", "queue"] as const) for (const reviewed of [null, "approved", "changes"] as const) {
    const n = 500 + drafts.length;
    drafts.push(pr({ number: n, draft: true, author: mine ? { login: "kai-dev", name: "Kai Doe" } : someone, decision,
      requested: mine ? null : "you", reviewers: mine ? [{ login: "rin-q", state: decision === "changes" ? "changes" : "waiting" }] : [{ login: "kai-dev", state: reviewed ?? "waiting" }],
      yourReview: !mine && reviewed ? { state: reviewed, at: NOW - H } : null,
      threads: { resolved: 0, total: threads, fromOthers: threads > 0 }, autoMerge: merge === "auto", inQueue: merge === "queue" }));
  }
// Stacks: a draft over a ready base, a ready PR over a draft base, a draft over a base with changes asked.
const stacks = [
  pr({ number: 900, decision: "approved", headRef: "s1" }), pr({ number: 901, draft: true, baseRef: "s1", headRef: "s1b", decision: "approved" }),
  pr({ number: 910, draft: true, headRef: "s2" }), pr({ number: 911, baseRef: "s2", headRef: "s2b", decision: "approved" }),
  pr({ number: 920, decision: "changes", headRef: "s3" }), pr({ number: 921, draft: true, baseRef: "s3", headRef: "s3b", threads: { resolved: 0, total: 1, fromOthers: true } }),
];
const prs = [...drafts, ...stacks, pr({ number: 990, decision: "changes" }), pr({ number: 991, author: someone, requested: "you" })];

test("a-draft-sits-only-in-drafts: an open draft is in Drafts and in no other built-in section", () => {
  const inbox = buildInbox({ prs, logins: ME, now: NOW });
  for (const s of inbox.sections) {
    if (!SECTION_IDS.includes(s.id as SectionId) || s.id === "drafts") continue;
    const leaked = s.rows.filter(r => r.pr.state === "OPEN" && r.pr.draft).map(r => `#${r.pr.number}`);
    assert.deepEqual(leaked, [], `${s.name} lists drafts`);
  }
  for (const r of inbox.rows.values()) if (r.pr.draft) assert.equal(r.section, "drafts", `#${r.pr.number} sits in ${r.section}`);
  // The developer's own drafts all show; nothing is dropped on the way to Drafts.
  const listed = new Set(inbox.sections.find(s => s.id === "drafts")!.rows.map(r => r.pr.number));
  for (const p of prs.filter(p => p.draft && p.author.login === "kai-dev")) assert.ok(listed.has(p.number), `#${p.number} is in no section`);
});

test("a-draft-sits-only-in-drafts: the classifier, the PR opened from a link and search all say Drafts", () => {
  for (const p of drafts) {
    const s = sectionOf(p, ME, NOW);
    assert.ok(s === null || s === "drafts", `#${p.number}: sectionOf says ${s}`);
    assert.equal(linkedRow(p, ME, NOW).section, "drafts", `#${p.number} opened from a link`);
  }
  const found = searchInbox(buildInbox({ prs, logins: ME, now: NOW }), "Change 9");
  for (const s of found.sections) if (SECTION_IDS.includes(s.id as SectionId) && s.id !== "drafts") assert.ok(!s.rows.some(r => r.pr.draft), `search puts a draft in ${s.name}`);
});

test("a-draft-sits-only-in-drafts: every count reads the lists (headers, All, the badge, pr_inbox)", () => {
  const inbox = buildInbox({ prs, logins: ME, now: NOW });
  for (const s of inbox.sections) assert.equal(s.count, s.rows.length, `${s.name}'s count`);
  assert.equal(reviewCount(inbox, NOW).count, inbox.sections.find(s => s.id === "review")!.rows.length);
  assert.ok(!inbox.sections.find(s => s.id === "review")!.rows.some(r => r.pr.draft), "the badge never counts a draft");
  const agent = inboxForAgent({ at: NOW, prs, logins: ME, error: null, outcomes: {}, seen: {} } as never, NOW) as { sections: { id: string; count: number; prs: { key: string }[] }[] };
  const draftKeys = new Set(prs.filter(p => p.draft).map(p => `${p.repo}#${p.number}`));
  for (const s of agent.sections) if (s.id !== "drafts" && !s.id.startsWith("custom:"))
    assert.ok(!s.prs.some(x => draftKeys.has(x.key)), `pr_inbox's ${s.id} lists a draft`);
});

test("a-draft-reads-at-a-glance: one glyph rule, GitHub's convention; the chip carries the draft and says it", async () => {
  const { prGlyph, isOpenDraft } = await import("../shared/pr-glyph");
  assert.equal(prGlyph({ state: "OPEN", draft: true }), "GitPullRequestDraft");
  assert.equal(prGlyph({ state: "OPEN", draft: false }), "GitPullRequest");
  assert.equal(prGlyph({ state: "MERGED", draft: true }), "GitMerge", "a merged PR is merged, never a draft");
  assert.equal(prGlyph({ state: "CLOSED", draft: true }), "GitPullRequestClosed");
  assert.equal(isOpenDraft(null), false);
  const { prChip, prChipSpoken, railKeeps } = await import("../shared/home");
  const { pr: wpr, snapshot, workspace } = await import("./fixtures");
  // A failing draft: the chip's tone says the failure, the mark still says draft.
  const failing = workspace({ prs: [wpr({ snapshot: snapshot({ draft: true, failedChecks: ["unit"] }) })] });
  const chip = prChip(failing)!;
  assert.equal(chip.draft, true);
  assert.match(prChipSpoken(chip), /, draft, /);
  const plain = workspace({ prs: [wpr({ snapshot: snapshot({ failedChecks: ["unit"] }) })] });
  assert.equal(prChip(plain)!.draft, false);
  // The rail keeps room for the word (the-rail-keeps-its-first-chip).
  const keeps = (w: typeof plain) => railKeeps({ badges: [], pr: prChip(w) } as never);
  assert.ok(keeps(failing) > keeps(plain), "the draft chip is wider by its word");
});

test("a-draft-reads-at-a-glance: every PR row, header, preview and chip draws the mark through one component", async () => {
  const src = async (f: string) => (await import("node:fs/promises")).readFile(f, "utf8");
  const prs = await src("client/prs.tsx");
  assert.ok((prs.match(/<DraftMark /g) ?? []).length >= 3, "wide row, narrow row and the pane's header");
  assert.doesNotMatch(prs, /<Icon name="GitPullRequest" /, "the page's PR icons read prGlyph");
  const link = await src("client/pr-link.tsx");
  assert.match(link, /<DraftMark /);
  assert.match(link, /prGlyph\(/);
  const home = await src("client/home-list.tsx");
  assert.match(home, /s\.pr\.draft \? "GitPullRequestDraft"/);
  assert.match(home, /ch\.pr\.draft \? "GitPullRequestDraft"/);
});

test("a-status-icon-says-what-it-is: each status icon names itself and its state, with the PR's counts", async () => {
  const { statusGlyphs } = await import("../shared/pr-inbox");
  const { statusTip } = await import("../shared/pr-status-tip");
  const tips = (o: Partial<InboxPr>) => { const p = pr({ number: 7, ...o }); return statusGlyphs(p, ME).map(g => statusTip(g, p, ME)); };
  const ok = { state: "passed" as const, passed: 11, failed: 0, running: 0, failedNames: [] };
  assert.deepEqual(tips({ checks: ok, decision: "required", mergeable: "conflicts" }), ["Checks: 11 passed", "Review: none yet, nobody asked", "Can't merge: conflicts with main"]);
  assert.deepEqual(tips({ checks: { state: "failed", passed: 4, failed: 2, running: 0, failedNames: ["unit", "lint"] }, decision: "approved", reviewers: [{ login: "kai-dev", state: "approved" }, { login: "rin-q", name: "Rin Quill", state: "approved" }], mergeable: "clean" }),
    ["Checks: 2 failed (unit, lint), 4 passed", "Review: approved by you, Rin", "Merge: can merge into main"]);
  assert.deepEqual(tips({ checks: { state: "running", passed: 3, failed: 0, running: 2, failedNames: [] }, decision: "changes", reviewers: [{ login: "dana-l", name: "Dana Lee", state: "changes" }], mergeable: "behind" }),
    ["Checks: 2 running, 3 passed", "Review: changes requested by Dana", "Can't merge yet: behind main, update the branch"]);
  assert.deepEqual(tips({ checks: { state: "none", passed: 0, failed: 0, running: 0, failedNames: [] }, decision: "none", mergeable: "blocked", blockedBy: "Required checks or rules" }),
    ["Checks: none on this pull request", "Review: not required here", "Can't merge yet: GitHub gives no reason"]);
  assert.equal(tips({ draft: true })[2], "Can't merge: still a draft");
  assert.equal(tips({ inQueue: true })[2], "Merge: in the merge queue");
  assert.equal(tips({ autoMerge: true, mergeable: "blocked" })[2], "Merge: merges by itself when ready (auto-merge on)");
  assert.equal(tips({ decision: "required", reviewers: [{ login: "dana-l", name: "Dana Lee", state: "waiting" }] })[1], "Review: waiting on Dana");
  const src = await (await import("node:fs/promises")).readFile("client/prs.tsx", "utf8");
  assert.match(src, /hoverTitle\(tip\)\.ref/, "the tip is its hover label (hoverTitle, invariant 1009: drawn by Follow-up, never a native title)");
  assert.match(src, /accessibilityLabel=\{tip\}/);
});
