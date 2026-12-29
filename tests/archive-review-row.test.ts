// The weekly archive review's row (docs/needs-you.md#the-weekly-archive-review), drawn: closed until it is pressed
// (nothing-opens-itself-in-needs-you), Archive and Keep on every workspace, and a loose end asked about once more
// (review-archives-only-picks). 2026-12-28, the developer: "make it be a regular one row notification that I can expand or
// dismiss", and "why don't I have an archive button, only keep". Every string is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import type { ReviewRow, ReviewView } from "../shared/archive-review";

const { ArchiveReviewCard } = await import("../client/archive-review");
const { ToastHost } = await import("../client/toasts");
const { publishDisplay, displayValues } = await import("../client/display-store");
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: any }[] };

const row = (id: string, verdict: ReviewRow["verdict"], over: Partial<ReviewRow> = {}): ReviewRow => ({ workspaceId: id, title: `Title ${id}`, verdict, line: `Line ${id}.`, state: "open", note: null, agentId: `agent-${id}`, ...over });
const ROWS = [row("a", "proven"), row("b", "proven"), row("loose", "loose_ends"), row("dark", "cant_prove")];
const view = (over: Partial<ReviewView> = {}): ReviewView => ({ id: "r1", state: "done", when: "Mon 09:00", at: "2026-01-05T09:00:00.000Z", count: 4, read: 4, later: 0, reason: null, rows: ROWS, ...over });
const ALL = "2 can be archived, 1 has loose ends, 1 unclear";

const said = (r: Rendered) => JSON.stringify(r.toJSON());
const labels = (r: Rendered) => r.root.findAll((n: TestNode) => typeof n.type === "string" && n.props.accessibilityRole === "button" && typeof n.props.accessibilityLabel === "string").map((n: TestNode) => n.props.accessibilityLabel as string);
const press = async (r: Rendered, label: string, at = 0) => { const n = r.root.findAll((x: TestNode) => typeof x.type === "string" && typeof x.props.onPress === "function" && x.props.accessibilityLabel === label)[at]; assert.ok(n, `${label} in ${labels(r).join(" | ")}`); await act(async () => { n.props.onPress(); }); };
const picks = () => rpcCalls.filter(c => c.name === "follow.archive-review-pick").map(c => c.input);
const acts = () => rpcCalls.filter(c => c.name === "follow.archive-review-act").map(c => c.input);
const opened: string[] = [];
async function page(t: { after(f: () => unknown): void }, v: ReviewView, o: { compact?: boolean; stacked?: boolean; keep?: boolean } = {}) {
  rpcCalls.length = 0; opened.length = 0; rpc.reply = () => ({ text: "", ok: true });
  if (!o.keep) publishDisplay({ view_choices: {} } as never);
  let r!: Rendered;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(ArchiveReviewCard, { theme, compact: !!o.compact, stacked: o.stacked ?? !!o.compact, view: v, reply: null, onChanged: () => {}, openAgent: (id: string) => { opened.push(id); } }), createElement(ToastHost, { theme }))); });
  t.after(() => act(async () => { r.unmount(); }));
  return r;
}
const X = "Remove the archive review: it no longer needs you, and the agent isn't messaged";
const CLOSED = `Archive review · ${ALL}`;

for (const o of [{}, { stacked: true }, { compact: true }]) test(`nothing-opens-itself-in-needs-you: one row until it is pressed, and a press closes it again (${JSON.stringify(o)})`, async t => {
  const r = await page(t, view(), o);
  assert.deepEqual(labels(r), [CLOSED, X], "the row and its x, nothing else");
  assert.ok(!said(r).includes("Title a"));
  await press(r, CLOSED);
  for (const w of ROWS) assert.ok(said(r).includes(w.title), w.title);
  await press(r, CLOSED);
  assert.ok(!said(r).includes("Title a"));
  assert.deepEqual([picks(), acts()], [[], []], "looking archives nothing");
});

test("left open it is open after a reload, and next week's review starts closed", async t => {
  const r = await page(t, view());
  await press(r, CLOSED);
  assert.equal((displayValues() as { view_choices: Record<string, unknown> }).view_choices.archive_review_open, "r1", "kept for that review");
  assert.ok(said(await page(t, view(), { keep: true })).includes("Title a"), "open again");
  assert.ok(!said(await page(t, view({ id: "r2" }), { keep: true })).includes("Title a"), "another week");
});

test("review-archives-only-picks: Archive and Keep on every workspace; a press sends that one alone", async t => {
  const r = await page(t, view(), { stacked: true });
  await press(r, CLOSED);
  assert.equal(labels(r).filter(l => l === "Archive").length, ROWS.length); assert.equal(labels(r).filter(l => l === "Keep").length, ROWS.length);
  await press(r, "Archive", 1);
  assert.deepEqual(picks(), [{ review: "r1", workspaceIds: ["b"] }], "the second Proven one, without a question");
  assert.ok(said(r).includes("Archive review") && said(r).includes("1 can be archived"), "the row counts what is left");
  await press(r, "Open: Title dark");
  assert.deepEqual(opened, ["agent-dark"], "its title opens its chat");
});

const asked = async (t: { after(f: () => unknown): void }, over: Partial<ReviewRow> = {}) => {
  const r = await page(t, view({ rows: [row("loose", "loose_ends", over)] }));
  await press(r, "Archive review · 1 has loose ends"); await press(r, "Archive");
  const box = r.root.findAll((n: TestNode) => typeof n.type === "string" && n.props.testID === "archive-review-loose-confirm")[0]!;
  return box.findAll((n: TestNode) => typeof n.type === "string" && n.children.length > 0 && n.children.every((x: unknown) => typeof x === "string")).map((n: TestNode) => n.children.join(""));
};
test("a-loose-end-says-what-is-lost: the question for one workspace names the files that go, and never promises them back", async t => {
  const words = await asked(t);
  assert.deepEqual(words.slice(0, 4), ["Line loose. Archive anyway?",
    "Its agents stop, its terminals close and it leaves your workspace list.",
    "Paseo deletes its worktree folder. The branch and its commits stay, but files that are only in that folder are gone for good.",
    "Paseo can restore it later, without those files."]);
  assert.doesNotMatch(words.join("\n"), /\b(their|them|they)\b/i, "one workspace");
  for (const line of words) if (/restore/.test(line)) assert.match(line, /without those files/, "never a promise to restore everything");
});
test("a-loose-end-says-what-is-lost: a workspace whose folder stays says so, and names no loss", async t => {
  assert.deepEqual((await asked(t, { folderStays: true })).slice(0, 3), ["Line loose. Archive anyway?",
    "Its agents stop, its terminals close and it leaves your workspace list.", "Its folder stays, and Paseo can restore it later."]);
});

test("a-loose-end-says-what-is-lost: after Paseo refused, the row says why and the question still says what is open", async t => {
  const r = await page(t, view({ rows: [row("loose", "loose_ends", { state: "stayed", note: "Paseo refused: the folder is busy" })] }));
  await press(r, "Archive review · 1 has loose ends"); await press(r, "Archive");
  assert.ok(said(r).includes("Paseo refused: the folder is busy")); assert.ok(said(r).includes("Line loose. Archive anyway?")); assert.ok(!said(r).includes("busy. Archive anyway?"));
});

test("review-archives-only-picks: a loose end says what is open and asks before it goes", async t => {
  const r = await page(t, view(), { stacked: true });
  await press(r, CLOSED);
  await press(r, "Archive", 2);
  assert.deepEqual(picks(), [], "the first press only asks");
  assert.ok(said(r).includes("Line loose. Archive anyway?"));
  await press(r, "Cancel");
  assert.ok(!said(r).includes("Archive anyway?")); assert.deepEqual(picks(), []);
  await press(r, "Archive", 2);
  const go = r.root.findAll((n: TestNode) => typeof n.props.onPress === "function" && n.props.testID === "archive-review-loose-go")[0];
  assert.ok(go, "the confirm's own button");
  await act(async () => { go.props.onPress(); });
  assert.deepEqual(picks(), [{ review: "r1", workspaceIds: ["loose"], anyway: true }]);
});

test("the x takes the review away, says when the next one comes, and Undo brings it back", async t => {
  const r = await page(t, view());
  await press(r, X);
  if (!acts().length) await press(r, labels(r).find(l => /^Remove/.test(l))!);
  assert.deepEqual(acts(), [{ action: "close" }]);
  assert.ok(!labels(r).includes(CLOSED), "gone on the click");
  const words = "Dismissed. The next review comes Mon 09:00.";
  assert.ok(said(r).includes(words));
  await press(r, `Undo: ${words}`);
  assert.deepEqual(acts().at(-1), { action: "open" });
  assert.ok(labels(r).includes(CLOSED), "back");
  assert.deepEqual(picks(), []);
});

test("a failed review is one row with Try again; why is inside", async t => {
  const r = await page(t, view({ state: "failed", reason: "Every job failed", rows: [] }));
  const name = "Archive review · Didn't finish";
  assert.deepEqual(labels(r), [name, "Try again", X]);
  assert.ok(!said(r).includes("Every job failed"));
  await press(r, name);
  assert.ok(said(r).includes("Every job failed. Nothing was archived."));
  await press(r, "Try again");
  assert.deepEqual(acts(), [{ action: "start" }]);
  assert.ok(said(r).includes("Reading again. The row comes back when it's done."));
});
