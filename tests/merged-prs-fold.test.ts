import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { completionBlockers } from "../shared/model";
import * as presentation from "../shared/presentation";
import { stackBar } from "../shared/attention";
import * as viewRows from "../shared/view-r";
import { clock, pr, snapshot, workspace } from "./fixtures";

/**
 * A finished PR is always behind a toggle in the Pull requests section (`finished-prs-fold`). 2026-12-22, the
 * developer saw whole merged stacks above the open PRs: with a deploy check that reads "unknown", a merged PR never
 * counted as settled, so it stayed in the list for good.
 */
const { foldedPr, notDeployedWords, orderedStacks, settledForDisplay } = presentation;
const { loneFold, stackRows } = viewRows;
type Deploy = "deployed" | "pending" | "partial" | "unknown";
const at = () => new Date().toISOString();
const make = (n: number, stack: string, state: "OPEN" | "MERGED" | "CLOSED", deploy?: Deploy, observedAt = at()) => pr({ key: `acme/app#${n}`, repo: "acme/app", number: n, stack,
  snapshot: snapshot({ state, observedAt, ...(deploy ? { deployment: { state: deploy, environment: "production", commits: [], evidence: "", observedAt } } : {}) }) });

test("invariant finished-prs-fold: a merged PR folds whatever its deploy says, and only its display changes", () => {
  for (const deploy of [undefined, "unknown", "pending", "partial", "deployed"] as const) assert.equal(foldedPr(make(1, "Shipped", "MERGED", deploy)), true, `${deploy}`);
  assert.equal(foldedPr(make(2, "Dropped", "CLOSED", "unknown")), true);
  assert.equal(foldedPr(make(3, "Live", "OPEN")), false);
  assert.equal(foldedPr({ ...make(4, "Live", "OPEN"), snapshot: snapshot({ state: "OPEN", draft: true }) }), false, "a draft is open");
  // The Done gate and the header's counts still wait for the deploy.
  const waiting = make(5, "Shipped", "MERGED", "pending");
  assert.equal(settledForDisplay(waiting), false);
  assert.match(completionBlockers(workspace({ prs: [waiting] }), Date.now())[0]!, /to reach production/);
  assert.equal(stackBar(workspace({ prs: [waiting, make(6, "Live", "OPEN")] }), clock).total, 2);
});

test("a PR whose status is not known stays in view, unless its agent recorded it merged", () => {
  const unread = { ...make(1, "Live", "OPEN"), snapshot: null };
  assert.equal(foldedPr(unread), false);
  assert.equal(foldedPr({ ...make(2, "Live", "MERGED"), snapshot: snapshot({ state: "MERGED", complete: false }) }), false, "a read that never completed");
  assert.equal(foldedPr({ ...unread, recordedState: "MERGED" as const }), true);
});

test("a merged stack with an unknown deploy sits after every stack with an open PR", () => {
  const prs = [make(1, "Shipped", "MERGED", "unknown"), make(2, "Shipped", "MERGED", "unknown"), make(3, "Half done", "MERGED", "unknown"), make(4, "Half done", "OPEN"), { ...make(5, "Unread", "OPEN"), snapshot: null }];
  assert.deepEqual(orderedStacks(prs, foldedPr).map(s => s.name), ["Unread", "Half done", "Shipped"]);
  assert.equal(stackRows(prs).map(r => r.kind === "stack" ? r.stack : r.pr.stack).at(-1), "Shipped", "the new workspace view too");
});

test("the fold says how many aren't deployed yet, and nothing for an unknown or old deploy read", () => {
  const old = new Date(Date.now() - 600_000).toISOString();
  assert.equal(notDeployedWords([make(1, "S", "MERGED", "pending"), make(2, "S", "MERGED", "partial"), make(3, "S", "MERGED", "deployed")]), " · 2 not deployed yet");
  assert.equal(notDeployedWords([make(1, "S", "MERGED", "unknown"), make(2, "S", "MERGED"), make(3, "S", "CLOSED", "pending"), make(4, "S", "MERGED", "pending", old)]), "");
});

test("the new view's All pull requests: a finished PR outside a stack goes behind one toggle, a stack stays where it is", () => {
  const prs = [make(1, "Alone, merged", "MERGED", "pending"), make(2, "Shipped", "MERGED"), make(3, "Shipped", "MERGED"), make(4, "Alone, open", "OPEN"), make(5, "Half done", "MERGED"), make(6, "Half done", "OPEN"), { ...make(7, "Alone, unread", "OPEN"), snapshot: null }];
  const name = (r: viewRows.StackRow) => r.kind === "stack" ? r.stack : r.pr.stack;
  const { rows, folded, words } = loneFold(stackRows(prs));
  assert.deepEqual(rows.map(name).sort(), ["Alone, open", "Alone, unread", "Half done", "Shipped"], "open and unread PRs and every stack stay");
  assert.deepEqual(folded.map(p => p.number), [1]);
  assert.equal(words, "1 merged outside a stack · 1 not deployed yet");
  assert.equal(loneFold(stackRows([...prs, make(8, "Alone, dropped", "CLOSED")])).words, "2 merged or closed outside a stack · 1 not deployed yet");
  assert.equal(loneFold(stackRows([make(9, "Alone, dropped", "CLOSED")])).words, "1 closed outside a stack");
  assert.deepEqual(loneFold(stackRows([make(4, "Alone, open", "OPEN")])).folded, [], "nothing finished: no toggle");
});

test("every Pull requests surface folds by the one rule", async () => {
  const stacks = await readFile(new URL("../client/stacks.tsx", import.meta.url), "utf8");
  const viewR = await readFile(new URL("../client/view-r.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(stacks, /settledForDisplay/, "the card never waits for a deploy to fold");
  for (const src of [stacks, viewR]) { assert.match(src, /\.filter\(foldedPr\)/); assert.match(src, /notDeployedWords\(/); }
  assert.match(viewR, /loneFold\(groups\)/, "All pull requests folds its lone PRs");
});
