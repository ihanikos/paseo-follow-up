// the-still-needed-row-can-be-hidden (invariant 1165.3): the row's x hides it for two weeks or for good, never a task.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { clock, workspace } from "./fixtures";
import { DEFAULT_STILL_NEEDED, hideStillNeeded, stillNeededRow, stillNeededValues } from "../shared/still-needed";
import { questionPreferences } from "../shared/questions";
import { ALERTS, withPendingAlerts } from "../shared/optimistic-removals";
import type { Alert } from "../shared/alerts";

const { AlertRows } = await import("../client/alert-rows");
const { dropRemoval, pendingRemovals } = await import("../client/pending-removals");
const { ToastHost } = await import("../client/toasts");
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: any }[] };

const DAY = 86_400_000;
const FRESH = { still_needed_after: "14d" as const, still_needed_hidden_until: null };
const quiet = (id: string, days: number) => ({ id, title: `Tell the team ${id}`, status: "waiting", evidence: "", revision: 1, updatedAt: new Date(clock - days * DAY).toISOString(), audit: [], linked: [], afterPrs: [] }) as never;

test("hidden for two weeks: no row, no task read or changed, and a task that goes quiet meanwhile doesn't bring it back", async () => {
  const w = workspace({ prs: [], obligations: [quiet("a", 20), quiet("b", 5)] });
  const before = JSON.stringify(w); let reads = 0;
  const load = async () => { reads++; return { workspaces: [w], landedLive: false }; };
  assert.equal((await stillNeededRow(FRESH, clock, load))?.tasks?.length, 1);
  const saved = hideStillNeeded(FRESH, "2w", clock);
  assert.equal(saved.still_needed_after, "14d", "the setting stays");
  reads = 0;
  for (const days of [0, 10, 13.9]) assert.equal(await stillNeededRow(stillNeededValues(saved, clock + days * DAY), clock + days * DAY, load), null, `day ${days}`);
  assert.equal(reads, 0, "hidden reads no task");
  assert.equal((await stillNeededRow(stillNeededValues(saved, clock + 14 * DAY), clock + 14 * DAY, load))?.tasks?.length, 2, "back after two weeks, with both");
  assert.equal(JSON.stringify(w), before, "no task changed");
});

test("Don't ask again is the setting's Never; show brings back what it was", () => {
  const never = hideStillNeeded({ ...FRESH, still_needed_after: "30d" }, "never", clock);
  assert.deepEqual(never, { still_needed_after: "never", still_needed_hidden_until: null });
  assert.equal(hideStillNeeded(never, "show", clock, "30d").still_needed_after, "30d");
  assert.equal(hideStillNeeded(never, "show", clock).still_needed_after, DEFAULT_STILL_NEEDED);
  assert.deepEqual(hideStillNeeded(hideStillNeeded(FRESH, "2w", clock), "show", clock), FRESH);
});

test("the hide is saved in the questions document; one saved before it, or a bad time, reads as shown", () => {
  assert.equal(questionPreferences.schema.parse({ still_needed_after: "7d" }).still_needed_hidden_until, null);
  const saved = questionPreferences.schema.parse({ ...hideStillNeeded(FRESH, "2w", clock) });
  assert.equal(stillNeededValues(saved, clock).still_needed_hidden_until, new Date(clock + 14 * DAY).toISOString());
  assert.equal(stillNeededValues({ still_needed_hidden_until: "soon" }, clock).still_needed_hidden_until, null);
});

const ID = "follow-up/still-needed";
const alert = { source: "follow-up", key: "still-needed", title: "2 tasks: still needed?", detail: "No change for 14+ days.", severity: "warning", since: "2026-12-01T00:00:00.000Z", action: null, workspaceId: null, agentId: null,
  tasks: ["a", "b"].map(id => ({ workspaceId: "w1", workspaceTitle: "Example", obligationId: id, title: `Task ${id}`, quietDays: 20, revision: 1 })) } as unknown as Alert;
const shown = () => withPendingAlerts([alert], pendingRemovals()).length === 1;
const names = (r: Rendered) => [...new Set(r.root.findAll(n => typeof n.type === "string" && typeof n.props.accessibilityLabel === "string" && n.props.accessibilityRole === "button").map(n => n.props.accessibilityLabel as string))];
const button = (r: Rendered, name: string) => { const b = r.root.findAll(n => typeof n.props.onPress === "function" && n.props.accessibilityLabel === name)[0]; assert.ok(b, `${name} in ${names(r).join(", ")}`); return b; };
const click = (r: Rendered, name: string) => act(async () => { button(r, name).props.onPress(); });
const HIDE = "Hide: 2 tasks: still needed?";
/** The row itself: a press opens it and closes it again. */
const ROW = "2 tasks: still needed? · No change for 14+ days.";
async function page(t: { after(f: () => unknown): void }, o: { compact?: boolean; stacked?: boolean } = {}) {
  dropRemoval(ALERTS, ID); rpcCalls.length = 0;
  let r!: Rendered; let read = 0;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(AlertRows, { theme, compact: !!o.compact, stacked: o.stacked ?? !!o.compact, alerts: [alert], onDismissed: () => { read++; } }), createElement(ToastHost, { theme }))); });
  t.after(() => act(async () => { r.unmount(); dropRemoval(ALERTS, ID); }));
  return { r, reads: () => read };
}

for (const o of [{}, { stacked: true }, { compact: true }]) test(`the x opens the two choices under the row, and closes them again (${JSON.stringify(o)})`, async t => {
  const { r } = await page(t, o);
  assert.deepEqual(names(r), [ROW, HIDE]);
  await click(r, HIDE);
  assert.deepEqual(names(r), [ROW, HIDE, "Hide for 2 weeks", "Don't ask again"]);
  assert.equal(button(r, HIDE).props.accessibilityState.expanded, true);
  await click(r, HIDE);
  assert.deepEqual(names(r), [ROW, HIDE]);
  assert.deepEqual(rpcCalls, [], "nothing is saved by looking");
});

test("the whole row opens and closes the tasks, so Hide means one thing", async t => {
  const { r } = await page(t);
  assert.equal(button(r, ROW).props["aria-expanded"], false); assert.ok(!names(r).includes("Keep: Task a"));
  await click(r, ROW);
  assert.equal(button(r, ROW).props["aria-expanded"], true); assert.ok(JSON.stringify(r.toJSON()).includes("Task a")); assert.deepEqual(names(r).filter(n => /hide/i.test(n)), [HIDE]);
  await click(r, ROW);
  assert.equal(button(r, ROW).props["aria-expanded"], false); assert.ok(!JSON.stringify(r.toJSON()).includes("Task a"));
});

for (const [name, hide, says] of [["Hide for 2 weeks", "2w", "Hidden for 2 weeks. The tasks stay open."], ["Don't ask again", "never", "Won't ask again. Turn it back on in Settings → Agents."]] as const) {
  test(`${name}: gone on the click, and Undo brings it back on the click`, async t => {
    const { r, reads } = await page(t);
    const replies: ((v: unknown) => void)[] = [];
    rpc.reply = () => new Promise(res => { replies.push(res); });
    await click(r, HIDE); await click(r, name);
    assert.equal(shown(), false, "gone before the server answers");
    assert.deepEqual(rpcCalls.map(c => [c.name, c.input]), [["follow.hide-still-needed", { hide }]], "one request, about no task");
    await act(async () => { replies[0]!({ after: hide === "never" ? "never" : "30d", hiddenUntil: null, was: "30d" }); });
    assert.equal(shown(), false); assert.equal(reads(), 1);
    assert.ok(JSON.stringify(r.toJSON()).includes(says));
    await click(r, `Undo: ${says}`);
    assert.equal(shown(), true, "back before the server answers");
    assert.deepEqual(rpcCalls[1]!.input, { hide: "show", after: "30d" });
    await act(async () => { replies[1]!({ after: "30d", hiddenUntil: null, was: "never" }); });
    assert.equal(shown(), true);
  });
}

test("a refused hide puts the row back", async t => {
  const { r } = await page(t);
  let refuse!: (e: Error) => void; rpc.reply = () => new Promise((_, rej) => { refuse = rej; });
  await click(r, HIDE); await click(r, "Hide for 2 weeks");
  assert.equal(shown(), false);
  await act(async () => { refuse(new Error("The setting changed")); });
  assert.equal(shown(), true);
  assert.match(JSON.stringify(r.toJSON()), /Couldn't hide it/);
});
