import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildInbox, FORGE_ACTIONS, refuseWhy, type BatchKind, type InboxPr, type Row } from "../shared/pr-inbox";
import { PR_MENU_ACTIONS, prRowMenu, retryReviewers, sendWords, stackCopy, type PrMenuInput, type StackPr } from "../shared/pr-menu";
import { prBatchRpc } from "../shared/contracts";
import { featuresOff } from "../shared/agent-text.mjs";
import { ROW_ACTIONS } from "../shared/row-menu";
import { AGENT_TOOLS, PLANNED_TOOLS, TOOL_INPUT } from "../server/agent-actions";
import { RPC_TOOLS } from "../server/agent-parity";
import { NOW, pr } from "./support/inbox-pr";

// Invented data only: people, repositories, numbers and titles are made up.
const ME = ["kai-dev"];
const someone = { login: "rin-q", name: "Rin Quill" };

const rowOf = (p: InboxPr, logins = ME): Row => { const r = buildInbox({ prs: [p], logins, now: NOW }).rows.get(`${p.repo}#${p.number}`); assert.ok(r, `#${p.number} has a row`); return r!; };
const input = (row: Row, o: Partial<PrMenuInput> = {}): PrMenuInput => ({ row, workspace: false, dispatch: true, ...o });
const actions = (i: PrMenuInput) => prRowMenu(i).map(x => x.action);

const review = pr({ number: 3101, author: someone, requested: "you", reviewers: [{ login: "kai-dev", state: "waiting" }] });
const noReviewers = pr({ number: 3102, decision: "required", reviewers: [] });
const waiting = pr({ number: 3103, decision: "required", reviewers: [{ login: "rin-q", name: "Rin Quill", state: "waiting" }] });
const ready = pr({ number: 3104, decision: "approved", reviewers: [{ login: "rin-q", name: "Rin Quill", state: "approved" }] });
const draft = pr({ number: 3105, draft: true });

test("prs-row-menu: every row offers Open on its forge, Copy link and Send to an agent, in that order", () => {
  for (const p of [review, noReviewers, waiting, ready, draft]) {
    const a = actions(input(rowOf(p)));
    assert.deepEqual(a.slice(0, 3), ["pr_open", "pr_copy_link", "pr_send_agent"], `#${p.number}: ${a.join(", ")}`);
  }
  const items = prRowMenu(input(rowOf(review)));
  assert.equal(items[0]!.label, "Open on GitHub");
  assert.equal(items[1]!.arg, review.url, "Copy link copies the PR's own url");
});

test("prs-row-menu: a tracked PR offers Open workspace where an untracked one offers Send to an agent", () => {
  const a = actions(input(rowOf(review), { workspace: true }));
  assert.ok(a.includes("pr_open_workspace"));
  assert.ok(!a.includes("pr_send_agent"), "one way to put an agent on it, as the pane");
});

test("prs-row-menu: Send to an agent is left out while Dispatch is off (never a dead item)", () => {
  assert.ok(!actions(input(rowOf(review), { dispatch: false })).includes("pr_send_agent"));
});

test("prs-row-menu: each section adds its others from DESIGN.md's table, never its own primary", () => {
  assert.ok(actions(input(rowOf(noReviewers))).includes("pr_pick_reviewers"), "No reviewers yet: Pick reviewers…");
  assert.ok(actions(input(rowOf(noReviewers))).includes("pr_auto_merge"), "No reviewers yet: Auto-merge");
  assert.ok(!actions(input(rowOf(ready))).includes("pr_auto_merge"), "Ready to merge: it merges now, so no Auto-merge (pr_batch refuses it there)");
  assert.ok(actions(input(rowOf(waiting))).includes("pr_draft"), "Waiting on others: Mark as draft");
  assert.ok(!actions(input(rowOf(waiting))).includes("pr_auto_merge"), "Waiting on others: Auto-merge is the row's own button");
  // A phone has no hover, so Waiting on others' Auto-merge comes from the row menu (docs/prs.md, invariant 327).
  assert.ok(actions(input(rowOf(waiting), { noHover: true })).includes("pr_auto_merge"), "Waiting on others on a phone: Auto-merge in the menu");
  assert.ok(!actions(input(rowOf(review))).some(a => a === "pr_draft" || a === "pr_pick_reviewers" || a === "pr_auto_merge"), "someone else's PR: nothing of the author's");
  assert.deepEqual(actions(input(rowOf(draft))), ["pr_open", "pr_copy_link", "pr_send_agent"]);
  const on = prRowMenu(input(rowOf(pr({ number: 3106, decision: "approved", autoMerge: true }))));
  // Auto-merge on puts the row in Merging; its menu turns it off.
  assert.equal(on.find(i => i.action === "pr_auto_merge")?.label, "Turn off auto-merge");
  assert.equal(on.find(i => i.action === "pr_auto_merge")?.arg, "auto_merge_off");
});

test("prs-row-menu: only what the forge supports (FORGE_ACTIONS); a GitLab row reads GitLab's words", () => {
  const lab = (o: Partial<InboxPr> & { number: number }) => pr({ ...o, repo: "gitlab.example.com/group/app", url: `https://gitlab.example.com/group/app/-/merge_requests/${o.number}` });
  const w = prRowMenu(input(rowOf(lab({ number: 41, decision: "required", reviewers: [{ login: "rin-q", state: "waiting" }] }))));
  assert.equal(w[0]!.label, "Open on GitLab");
  assert.ok(!w.some(i => i.action === "pr_draft"), "draft isn't built for GitLab: absent");
  assert.ok(!FORGE_ACTIONS.gitlab.includes("draft"));
  assert.ok(prRowMenu(input(rowOf(lab({ number: 42, reviewers: [] })))).some(i => i.action === "pr_pick_reviewers"), "GitLab takes reviewers");
});

test("prs-row-menu: Send to an agent's words: Fix review comments on yours with comments to fix, Review this PR on someone else's (MR on GitLab)", () => {
  // Your own PR says "Fix review comments" only when there is something to fix: unresolved threads or changes requested.
  assert.equal(sendWords(rowOf(waiting)), "Work on this PR", "no threads, no changes requested");
  assert.equal(sendWords(rowOf(ready)), "Work on this PR", "Ready to merge with nothing open");
  assert.equal(sendWords(rowOf(pr({ number: 3110, decision: "changes", reviewers: [{ login: "rin-q", state: "changes" }] }))), "Fix review comments");
  assert.equal(sendWords(rowOf(pr({ number: 3111, decision: "required", threads: { resolved: 1, total: 3, fromOthers: true } }))), "Fix review comments");
  assert.equal(sendWords(rowOf(pr({ number: 3112, decision: "approved", threads: { resolved: 2, total: 2, fromOthers: true } }))), "Work on this PR", "every thread resolved");
  assert.equal(sendWords(rowOf(pr({ number: 3113, repo: "gitlab.example.com/group/app" }))), "Work on this MR");
  assert.equal(sendWords(rowOf(review)), "Review this PR");
  const mr = pr({ number: 43, repo: "gitlab.example.com/group/app", author: someone, requested: "you", reviewers: [{ login: "kai-dev", state: "waiting" }] });
  assert.equal(sendWords(rowOf(mr)), "Review this MR");
});

test("prs-copy-stack: Graphite's pasteable stack, one `[#N title](url) \`+a/-d\`` line per PR, head first, base last", () => {
  const a = pr({ number: 51, title: "Add the retry table", headRef: "a", additions: 120, deletions: 8 });
  const b = pr({ number: 52, title: "Retry failed deliveries", baseRef: "a", headRef: "b", additions: 4, deletions: 0 });
  assert.equal(stackCopy([a, b]).text, [
    "[#52 Retry failed deliveries](https://github.com/example/app/pull/52) `+4/-0`",
    "[#51 Add the retry table](https://github.com/example/app/pull/51) `+120/-8`",
  ].join("\n"));
});

test("prs-copy-stack: brackets, backticks and backslashes in a title are escaped, so the markdown stays one link", () => {
  const p = pr({ number: 7, title: "Fix [WIP] `retry` \\ path", additions: 1, deletions: 1 });
  assert.equal(stackCopy([p]).text, "[#7 Fix \\[WIP\\] \\`retry\\` \\\\ path](https://github.com/example/app/pull/7) `+1/-1`");
});

test("prs-copy-stack: missing counts leave the backtick part out", () => {
  const p: StackPr = { repo: "acme/web", number: 9, title: "No counts yet" };
  assert.equal(stackCopy([p]).text, "[#9 No counts yet](https://github.com/acme/web/pull/9)");
  assert.equal(stackCopy([p]).html, '<a href="https://github.com/acme/web/pull/9">#9 No counts yet</a>');
});

test("prs-copy-stack: a GitLab stack links its merge request pages, with GitLab's !N", () => {
  const lab = (n: number, t: string) => pr({ number: n, title: t, repo: "gitlab.example.com/group/app", additions: n, deletions: 1 });
  assert.equal(stackCopy([lab(7, "One"), lab(8, "Two")]).text, [
    "[!8 Two](https://gitlab.example.com/group/app/-/merge_requests/8) `+8/-1`",
    "[!7 One](https://gitlab.example.com/group/app/-/merge_requests/7) `+7/-1`",
  ].join("\n"));
});

test("prs-copy-stack: the text/html twin is the same list as links, head first, titles html-escaped", () => {
  const a = pr({ number: 51, title: "Add <retry> & [table]", headRef: "a", additions: 120, deletions: 8 });
  const b = pr({ number: 52, title: "Retry failed deliveries", baseRef: "a", headRef: "b", additions: 4, deletions: 0 });
  assert.equal(stackCopy([a, b]).html, [
    '<a href="https://github.com/example/app/pull/52">#52 Retry failed deliveries</a> <code>+4/-0</code><br>',
    '<a href="https://github.com/example/app/pull/51">#51 Add &lt;retry&gt; &amp; [table]</a> <code>+120/-8</code>',
  ].join("\n"));
});

test("prs-copy-link: the PR page's Copy link sits beside Open on (both heads) and reuses the menu's copy; one Copy stack path", async () => {
  const src = await readFile("client/prs.tsx", "utf8");
  assert.equal(src.match(/icon="ExternalLink" label=\{`Open on [^\n]*\n\s*<PaneCopyLink /g)?.length, 2, "PrPane's and LinkedPane's heads");
  assert.match(src, /const shown = \(ok: boolean\) => \{ if \(!ok\) return; setCopied\(true\); AccessibilityInfo\.announceForAccessibility/, "Copied only after the copy worked, said to screen readers");
  assert.match(src, /copyPrLink\(url, tr, \{ quiet: true \}\)\.then\(shown\)/, "a click: the Copied state, no toast");
  assert.match(src, /accessibilityLiveRegion="polite"[^\n]*\{copied \? done : ""\}/, "web screen readers hear it too");
  const actions = await readFile("client/row-actions.ts", "utf8");
  assert.match(actions, /runAction\(quiet \? \{ \.\.\.spec, success: null \} : said \? \{ \.\.\.spec, success: said \} : spec\)/, "the page's button click shows no success toast; the menu's still does, and the key's names its link");
  assert.match(actions, /case "pr_copy_link": return runAction\(copyLinkSpec\(item\.arg \?\? p\.url, t\)\);/, "the menu's copy is the same action, with the item's URL (Graphite's or GitHub's)");
  assert.match(actions, /function copyPrLink\([^)]*\)[^{]*\{[^}]*const spec = copyLinkSpec\(url, t\);/, "the page's copy is the menu's spec");
  for (const f of ["client/prs.tsx", "client/prs-stacks.tsx", "client/row-actions.ts"]) assert.doesNotMatch(await readFile(f, "utf8"), /stackLines|copyText\(stack/, `${f} copies a stack only through copyStack`);
  assert.match(src, /label=\{tr\("prs\.stack\.copy"\)\} onPress=\{\(\) => void copyStack\(prs, tr\)\}/, "the pane's stack rail");
  assert.match(await readFile("client/prs-stacks.tsx", "utf8"), /const copy = \(\) => void copyStack\(stack, tr\);/, "a stack's quiet line in a section (Group by stack)");
  assert.match(actions, /text\/html/);
});

test("prs-row-menu parity: every menu action names an agent tool or why it needs none, and the tools exist", () => {
  for (const id of PR_MENU_ACTIONS) assert.ok(id in ROW_ACTIONS, `${id} isn't in ROW_ACTIONS`);
  for (const id of PR_MENU_ACTIONS) {
    const e = ROW_ACTIONS[id] as { tool?: string; exempt?: string };
    if (e.tool) assert.ok((AGENT_TOOLS as readonly string[]).includes(e.tool), `${id}: ${e.tool}`);
  }
  assert.equal((ROW_ACTIONS.pr_send_agent as { tool: string }).tool, "pr_send_to_agent");
  for (const id of ["pr_auto_merge", "pr_draft", "pr_pick_reviewers"] as const) assert.equal((ROW_ACTIONS[id] as { tool: string }).tool, "pr_batch", `${id} runs through pr_batch`);
  assert.ok((PLANNED_TOOLS as readonly string[]).includes("pr_send_to_agent"), "Send to an agent is planned: dry run, then confirm: true");
  const batch = RPC_TOOLS.find(t => t.name === "pr_batch")!;
  assert.ok(batch.input.safeParse({ action: "add_reviewers", keys: ["example/app#3102"], reviewers: ["rin-q"] }).success, "pr_batch takes the picked reviewers");
  assert.ok(!batch.input.safeParse({ action: "merge", keys: ["example/app#3102"], reviewers: ["rin-q"] }).success, "reviewers only with add_reviewers");
});

test("prs-row-menu: the page draws the menu on its rows (⋯, right-click, long-press) and Send to an agent opens Dispatch, never starts it", async () => {
  const src = await readFile("client/prs.tsx", "utf8");
  assert.match(src, /useRowMenuTrigger\(/, "right-click, the menu key and long-press");
  assert.match(src, /<RowMenu /);
  assert.match(src, /prRowMenu\(/);
  const actions = await readFile("client/row-actions.ts", "utf8");
  const send = actions.slice(actions.indexOf('case "pr_send_agent"'));
  assert.match(send.slice(0, 400), /openNew\(\{ source: [^,]+, note: /, "Dispatch's form with the PR and the words");
  assert.doesNotMatch(send.slice(0, 400), /dispatchRpc|follow\.dispatch"/, "it never dispatches by itself");
});

test("prs-row-menu: every batch item the menu offers is one pr_batch takes for that row (never a refusal)", () => {
  const kinds = (i: PrMenuInput) => prRowMenu(i).flatMap(x => x.action === "pr_auto_merge" ? [x.arg as BatchKind] : x.action === "pr_draft" ? ["draft" as const] : x.action === "pr_pick_reviewers" ? ["add_reviewers" as const] : []);
  const all = [review, noReviewers, waiting, ready, draft, pr({ number: 3107, decision: "approved", autoMerge: true }), pr({ number: 3108, reviewers: [], autoMerge: true })];
  let offered = 0;
  for (const p of all) {
    const row = rowOf(p);
    for (const k of kinds(input(row))) { offered++; assert.equal(refuseWhy(k, row), null, `#${p.number} (${row.section}) offers ${k}`); }
  }
  assert.ok(offered >= 4, "the check saw the batch items");
});

test("prs-row-menu: Retry on a picked Add reviewers asks the picked logins again, never the saved list", async () => {
  assert.deepEqual(retryReviewers("add_reviewers", ["rin-q", "acme/web"]), ["rin-q", "acme/web"]);
  assert.equal(retryReviewers("add_reviewers", undefined), undefined, "the row's own Add reviewers asks the saved list");
  assert.equal(retryReviewers("merge", ["rin-q"]), undefined);
  assert.deepEqual(retryReviewers("add_labels", ["bug"]), ["bug"], "a refused label is asked again by name");
  for (const undo of ["remove_labels", "remove_assignees", "remove_reviewers"]) assert.deepEqual(retryReviewers(undo, ["bug"]), ["bug"], `a failed Undo names what to take back again: ${undo}`);
  const src = await readFile("client/prs.tsx", "utf8");
  assert.match(src, /title="Retry"[^\n]*ctx\.retry\(row, o\.action\)/, "Retry goes through ctx.retry");
  assert.match(src, /retryReviewers\(action, pickedLogins\.current\[row\.key\]\)/);
  // The picker sits in the pane's Reviewers fact, part of the one PR detail (invariant 377).
  assert.match(await readFile("client/pr-detail.tsx", "utf8"), /<ReviewerPicker key=\{`\$\{row\.key\} \$\{kind\}`\}/, "each PR's picker starts from its own choices");
  assert.match(src, /saveReviewers\(\{ repo, reviewers \}\)\.then\(data => \{ cache\.setQueryData\(reviewerSettingsKey, data\); setReviewerConfig\(data\.config\)/, "Remember updates the saved list the next picker reads");
});

test("prs-row-menu: picked reviewers take the same login bounds as the picker (a long org/team slug)", () => {
  const team = "acme/" + "a".repeat(96);
  assert.ok(prBatchRpc.input.safeParse({ action: "add_reviewers", keys: ["example/app#3102"], reviewers: [team] }).success, "follow.pr-batch");
  assert.ok(RPC_TOOLS.find(t => t.name === "pr_batch")!.input.safeParse({ action: "add_reviewers", keys: ["example/app#3102"], reviewers: [team] }).success, "pr_batch");
  assert.ok(!prBatchRpc.input.safeParse({ action: "add_reviewers", keys: ["example/app#3102"], reviewers: ["not a login!"] }).success);
});

test("pr_send_to_agent: the dry run needs key, the confirm is confirm=true and planId alone; off with Dispatch", () => {
  const schema = TOOL_INPUT.pr_send_to_agent;
  assert.ok(schema.safeParse({ key: "example/app#3101" }).success, "dry run");
  assert.ok(!schema.safeParse({}).success, "a dry run without key is refused");
  assert.ok(schema.safeParse({ confirm: true, planId: "00000000-0000-4000-8000-000000000001" }).success, "the plan's next line: confirm=true and planId");
  assert.ok(featuresOff({ enable_dispatch: false }).includes("pr_send_to_agent"), "Dispatch off takes it away, before any inbox read");
  assert.ok(featuresOff({ enable_prs: false }).includes("pr_send_to_agent"));
});

test("prs-row-menu: Pick reviewers only where pr_batch takes add_reviewers (a stacked child with its own reviewer has none)", () => {
  const base = pr({ number: 3121, title: "Add the roles table", headRef: "kai/roles-1", reviewers: [] });
  const child = pr({ number: 3122, title: "Backfill the roles", baseRef: "kai/roles-1", headRef: "kai/roles-2", decision: "approved", reviewers: [{ login: "rin-q", name: "Rin Quill", state: "approved" }] });
  const inbox = buildInbox({ prs: [base, child], logins: ME, now: NOW });
  const b = inbox.rows.get("example/app#3121")!, c = inbox.rows.get("example/app#3122")!;
  assert.equal(c.section, "noreviewers", "the child sits in its base's section");
  assert.ok(actions(input(b)).includes("pr_pick_reviewers"), "the reviewer-less base keeps Pick reviewers…");
  assert.ok(!actions(input(c)).includes("pr_pick_reviewers"), "the child already has a reviewer: no Pick reviewers…");
  assert.equal(refuseWhy("add_reviewers", c), "has reviewers");
});
