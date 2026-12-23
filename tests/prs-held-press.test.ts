// a-click-draws-in-its-frame (invariant 1143): a press on the Pull requests list kept from the last visit is held, drawn
// as pending on the click, and runs once when the server's read lands, only if its PR is as it was pressed (same head,
// same offer). Otherwise nothing is done and the page says so. Invented data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { act, type Rendered } from "./support/render";
import { until } from "./support/until";
import { LAST_KNOWN_PREFIX } from "../shared/last-known";
import { buildInbox, offerOf, outcomeWord, type InboxPr, type PrInboxView } from "../shared/pr-inbox";
import { NOW, pr } from "./support/inbox-pr";

const { KEY, baseView, keptRecord, labelled, node, pageText, rpcCalls, slowPage, withReviewers, withStorage } = await import("./support/slow-prs-page");

const { errorToasts } = await import("./support/native/plugin-ui.mjs" as string) as { errorToasts: string[] };

type T = import("node:test").TestContext;
const ready = (v: PrInboxView): PrInboxView => ({ ...v, prs: v.prs.map(p => ({ ...p, decision: "approved", mergeable: "clean", canMerge: true, checks: { ...p.checks, state: "passed" } }) as InboxPr) });
const edit = (v: PrInboxView, patch: Partial<InboxPr>): PrInboxView => ({ ...v, prs: v.prs.map(p => ({ ...p, ...patch })) });
const batches = () => rpcCalls.filter(c => c.name === "follow.pr-batch").map(c => [c.input.action, c.input.keys]);
const press = async (r: Rendered, label: string) => { const [b] = labelled(r, label); assert.ok(b, `${label} is drawn: ${pageText(r).slice(0, 400)}`); await act(async () => { b!.props.onPress(); }); };

const spins = (r: Rendered, label: string) => labelled(r, label).some(n => n.props.accessibilityState?.busy);

/** The page on its kept list, its read out. `fresh` is what the read then answers. */
async function keptPage(t: T, fresh: (base: PrInboxView) => PrInboxView | Error, o: { merge?: boolean; phone?: boolean; numbers?: number[]; row?: Partial<InboxPr> } = {}) {
  await withReviewers(t);
  const store = withStorage(t);
  const base = edit(o.merge ? ready(await baseView(t)) : await baseView(t, o.numbers?.map(node)), o.row ?? {});
  store.setItem(LAST_KNOWN_PREFIX + "prs", keptRecord({ ...base, at: Date.now() - 60_000 }));
  const answer = fresh({ ...base, at: Date.now() });
  const page = await slowPage(t, answer, o.phone ? { compact: true, params: { item: KEY } } : {});
  const land = () => act(async () => { page.release(); await until(() => !page.client.isFetching({ queryKey: ["follow-up", "prs"] }), "the page's read"); });
  return { ...page, land };
}

for (const phone of [false, true]) test(`a press on the kept list shows as pending at once and runs once when the read lands (${phone ? "the phone's PR page" : "a row"})`, async t => {
  const { r, land } = await keptPage(t, v => v, { phone });
  const [add] = labelled(r, "Add reviewers");
  // Twice in one frame: the second press comes before the button is drawn as pending.
  await act(async () => { add!.props.onPress(); add!.props.onPress(); });
  assert.deepEqual(batches(), [], "nothing is sent from the kept list");
  assert.match(pageText(r), /Updating first…/, "the row's word, or the page's status line, says what it waits for");
  assert.ok(spins(r, "Add reviewers"), "the pressed button spins");
  await land();
  assert.deepEqual(batches(), [["add_reviewers", [KEY]]], "sent once");
  assert.doesNotMatch(pageText(r), /Updating first|Nothing was done/);
});

const CHANGES: [string, (v: PrInboxView) => PrInboxView][] = [
  ["a new head", v => edit(v, { headSha: "c0ffee1" })],
  ["another base", v => edit(v, { baseRef: "release" })],
  ["checks failed since", v => edit(v, { checks: { ...v.prs[0]!.checks, state: "failed", failed: 1 } })],
  ["gone from the list", v => ({ ...v, prs: [] })],
];
for (const [name, change] of CHANGES) test(`a held Merge does nothing and says so when the PR changed: ${name}`, async t => {
  const { r, land } = await keptPage(t, change, { merge: true });
  await press(r, "Merge");
  await land();
  assert.deepEqual(batches(), [], "not merged");
  assert.match(pageText(r), /#7312 changed while the list was updating, so nothing was done\. Check it and click again\./);
  assert.doesNotMatch(pageText(r), /Updating first|Merging…/, "no longer pending");
});

for (const [moved, says] of [
  [[7401], /1 PR changed while the list was updating and was skipped: #7401\. Check it and click again\./],
  [[7401, 7403], /2 PRs changed while the list was updating and were skipped: #7401, #7403\. Check them and click again\./],
] as const) test(`a held batch runs on the PRs that are unchanged and names the ${moved.length} it skipped`, async t => {
  const { r, land } = await keptPage(t, v => ({ ...v, prs: v.prs.map(p => (moved as readonly number[]).includes(p.number) ? { ...p, headSha: "c0ffee1" } : p) }), { numbers: [7401, 7402, 7403] });
  await press(r, "Add reviewers to all 3");
  await land();
  assert.deepEqual(batches().map(([a, keys]) => [a, [...keys].sort()]), [["add_reviewers", [7401, 7402, 7403].filter(n => !(moved as readonly number[]).includes(n)).map(n => `example/app#${n}`)]]);
  assert.match(pageText(r), says);
});

test("a held Merge runs when its PR is unchanged, whatever else the read brought", async t => {
  const { r, land } = await keptPage(t, v => edit(v, { title: "Trim the sync queue, retitled", updatedAt: v.prs[0]!.updatedAt + 1 }), { merge: true });
  await press(r, "Merge");
  await land();
  assert.deepEqual(batches(), [["merge", [KEY]]]);
});

const FAILS: [string, (v: PrInboxView) => PrInboxView | Error][] = [
  ["it never answered", () => new Error("the host is offline")],
  ["the worker's search failed", v => ({ ...v, error: "GitHub didn't answer" })],
  ["it waits on GitHub's limit", v => ({ ...v, waitUntil: Date.now() + 60_000 })],
];
for (const [name, fail] of FAILS) test(`a held press does nothing and says so when the fresh read fails: ${name}`, async t => {
  const { r, land } = await keptPage(t, fail, { merge: true });
  errorToasts.length = 0;
  await press(r, "Merge");
  await land();
  assert.deepEqual(batches(), []);
  assert.deepEqual(errorToasts, ["The list didn't update. Nothing was done: try again."]);
  assert.doesNotMatch(pageText(r), /Updating first|Merging…/);
});

test("leaving the page before the read lands drops the held press and says so", async t => {
  const { r, release } = await keptPage(t, v => v, { merge: true });
  errorToasts.length = 0;
  await press(r, "Merge");
  await act(async () => { r.update(null); });
  await act(async () => { release(); });
  assert.deepEqual(batches(), []);
  assert.deepEqual(errorToasts, ["The list didn't update. Nothing was done: try again."]);
});

test("a page left with nothing held says nothing", async t => {
  const { r } = await keptPage(t, v => v);
  errorToasts.length = 0;
  await act(async () => { r.update(null); });
  assert.deepEqual(errorToasts, []);
});

test("the pane's status line: a spinner while an unknown merge status is read, the held press's words without one, a dot once known", async t => {
  const unknown = { decision: "none", mergeable: "blocked", blockedBy: undefined } as const;
  const spinner = (r: Rendered) => r.root.findAll(n => ["Checking merge status", "Updating first…"].includes(n.props.label) && n.props.size === 10).length;
  const { r, land } = await keptPage(t, v => edit({ ...v, reading: false }, { mergeable: "behind" }), { phone: true, row: unknown });
  assert.match(pageText(r), /Checking merge status/); assert.equal(spinner(r), 1);
  const [auto] = r.root.findAll(n => n.props.label === "Merge when ready" && typeof n.props.onChange === "function");
  await act(async () => { auto!.props.onChange(true); });
  assert.match(pageText(r), /Updating first…/); assert.doesNotMatch(pageText(r), /Checking merge status/);
  assert.equal(spinner(r), 0, "the held press keeps its own line");
  await land();
  assert.match(pageText(r), /Behind main/); assert.equal(spinner(r), 0);
});

for (const phone of [false, true]) test(`an unknown merge status has an icon of its own (${phone ? "the pane's facts" : "a row"})`, async t => {
  // A failed check is the head's word, so the pane's facts say the merge status.
  const { r } = await keptPage(t, v => v, { phone, row: { decision: "none", mergeable: "blocked", blockedBy: undefined, checks: { state: "failed", passed: 0, failed: 1, running: 0, failedNames: ["unit"] } } });
  assert.ok(r.root.findAll(n => typeof n.type !== "string" && n.props.name === "CircleHelp").length > 0);
});

test("the pane says Checking merge status over the kept list while a worker just started is on its first read", async t => {
  const { r, land } = await keptPage(t, v => ({ ...v, at: null, reading: true, prs: [] }), { phone: true, row: { decision: "none", mergeable: "blocked", blockedBy: undefined } });
  await land();
  assert.match(pageText(r), /Trim the sync queue 7312/, "the kept list stays up");
  assert.match(pageText(r), /Checking merge status/);
});

for (const waiting of [false, true]) test(`while a read is out the pane ${waiting ? "never says Checking merge status for a GitHub PR its limit holds" : "says Checking merge status"}`, async t => {
  // GitHub's limit is low and a GitLab host still reads: the worker answers `reading` and keeps GitHub's rows as they were.
  const { r, land } = await keptPage(t, v => ({ ...v, reading: true, waitUntil: waiting ? Date.now() + 600_000 : null }), { phone: true, row: { decision: "none", mergeable: "blocked", blockedBy: undefined } });
  await land();
  assert.match(pageText(r), waiting ? /Merge status unknown/ : /Checking merge status/);
  assert.doesNotMatch(pageText(r), waiting ? /Checking merge status/ : /Merge status unknown/);
});

test("another action on a PR whose first press is still held is refused, never guessed", async t => {
  const { r, land } = await keptPage(t, v => v, { phone: true });
  await press(r, "Add reviewers");
  const [auto] = r.root.findAll(n => n.props.label === "Merge when ready" && typeof n.props.onChange === "function");
  assert.ok(auto, "the pane's switch");
  await act(async () => { auto!.props.onChange(true); });
  assert.match(pageText(r), /Still updating\. Nothing was done/);
  await land();
  assert.deepEqual(batches(), [["add_reviewers", [KEY]]], "only the first");
});

test("a section folded on the kept list folds at once and is saved once the read lands", async t => {
  const { r, land } = await keptPage(t, v => v);
  const saves = () => rpcCalls.filter(c => c.name === "follow.set-pr-sections");
  const [fold] = r.root.findAll(n => n.props.accessibilityRole === "button" && n.props["aria-expanded"] === true && /^No reviewers yet/.test(String(n.props.accessibilityLabel)) && typeof n.type !== "string");
  assert.ok(fold, "a section's fold");
  await act(async () => { fold!.props.onPress(); });
  assert.doesNotMatch(pageText(r), /Trim the sync queue 7312/, "folded on the click");
  assert.equal(saves().length, 0, "not saved over a list that may be old");
  await land();
  assert.equal(saves().length, 1);
  assert.doesNotMatch(pageText(r), /Trim the sync queue 7312/, "still folded");
});

test("offerOf: a merge that brings another PR along changes when that one does", () => {
  const at = (under: string) => offerOf("merge", "example/app#2", buildInbox({ prs: [pr({ number: 1, decision: "approved", headSha: under }), pr({ number: 2, decision: "approved", baseRef: "branch-1" })], logins: ["kai-dev"], now: NOW }));
  assert.match(at("a1"), /app#1.*app#2/, "it merges the one under it first");
  assert.equal(at("a1"), at("a1"));
  assert.notEqual(at("a1"), at("b1"));
});

test("a held press never reads as the action itself", () => {
  assert.equal(outcomeWord({ action: "merge", phase: "running", held: true }).text, "Updating first…");
  assert.equal(outcomeWord({ action: "merge", phase: "running" }).text, "Merging…");
});
