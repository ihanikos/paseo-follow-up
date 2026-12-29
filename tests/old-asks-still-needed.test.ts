// old-asks-join-still-needed: old asks leave Needs you for the one Still needed? row, are shown once, whole and answerable, and come back on Keep.
import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { answerStillNeededRpc } from "../shared/contracts";
import { eligibleNeeds, workspaceNeeds } from "../shared/attention";
import { briefSchema, type Brief } from "../shared/brief";
import { flagFate, withoutQuietAsk } from "../shared/inbox";
import type { Workspace } from "../shared/model";
import { trackedGroup } from "../shared/home";
import { questionSchema } from "../shared/questions";
import { askSays, joinAsks, quietAsks, quietTasks, stillNeededAlert, stillNeededList, stillNeededTitle } from "../shared/still-needed";
import { clock, workspace } from "./fixtures";
import { until } from "./support/until";

const { QueryClientProvider } = await import("@tanstack/react-query");
const { StillNeededRow } = await import("../client/still-needed");
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: any }[] };

const DAY = 86_400_000, ago = (days: number) => new Date(clock - days * DAY).toISOString();
const quiet = { at: ago(1) };
const ask = (id: string, over: Record<string, unknown> = {}) => questionSchema.parse({ id, title: `Color ${id}`, question: "Which color?", options: [{ letter: "A", label: "Red", consequence: "In stock." }, { letter: "B", label: "Blue", consequence: "Needs a new print." }], askedBy: "main-agent", askedAt: ago(21), mode: "work-around", ...over });
const task = (id: string) => ({ id, title: `Task ${id}`, status: "waiting", kind: "agent", revision: 3, afterPrs: [], evidence: null, updatedAt: ago(30) });
const ws = (over: Record<string, unknown>) => workspace({ prs: [], batches: [], ...over } as unknown as Partial<Workspace>);
const card = (over: Partial<Brief> = {}) => ({ agentId: "helper", title: "Parcels", brief: briefSchema.parse({ id: "brief:t1", source: "agent", kind: "action", ask: "Send the label file", at: ago(16), workspaceId: null, sourceLine: null, quiet, ...over }) });

test("an old question leaves its workspace's Needs you, not into Later; a newer one stays", () => {
  const w = ws({ questions: [ask("Q1", { quiet }), ask("Q2")] });
  assert.deepEqual(eligibleNeeds(w, [], clock).map(i => i.key), ["question:Q2"]);
  const only = ws({ questions: [ask("Q1", { quiet })] }), needs = workspaceNeeds(only, [], clock);
  assert.deepEqual([needs.all, needs.items], [[], []]);
  assert.ok(!["needs", "later"].includes(trackedGroup(only, clock, needs.all)));
});

test("a closed agent's old card leaves Needs you; it is back the moment the agent runs, and another reason keeps the row", () => {
  const row = (over: object = {}, reason = "finished") => ({ status: "closed", workspaceId: null, workspaceTitle: null, needs: { since: ago(1), reasons: [{ reason, at: ago(1), detail: "" }] }, brief: { kind: "action", source: "agent", state: "open", ask: "Send the label file", quiet: true }, ...over }) as never;
  assert.equal(flagFate(row(), clock), "drop");
  assert.equal(flagFate(row({ status: "idle" }), clock), "show"); assert.equal(flagFate(row({ status: "running" }), clock), "show");
  assert.equal(flagFate(row({}, "permission"), clock), "show");
  type Row = Parameters<typeof withoutQuietAsk>[0];
  const seen = withoutQuietAsk(row({ needs: { since: ago(1), reasons: [{ reason: "finished", at: ago(1), detail: "Send the label file" }, { reason: "ci", at: ago(1), detail: "" }] } }) as Row);
  assert.equal(seen.brief, null); assert.deepEqual(seen.needs!.reasons.map(r => r.reason), ["ci"], "the other reason speaks for the row, never the moved ask or its finish");
  assert.equal(withoutQuietAsk(row() as Row).needs, null);
  assert.ok(withoutQuietAsk(row({ status: "running" }) as Row).brief);
});

test("the row counts asks and tasks apart; an ask about a listed task is shown once, with it", async () => {
  assert.equal(stillNeededTitle(3), "3 tasks: still needed?"); assert.equal(stillNeededTitle(0, 1), "1 ask: still needed?"); assert.equal(stillNeededTitle(1, 5), "5 asks and 1 task: still needed?");
  const w = ws({ obligations: [task("t1"), task("t2")], questions: [ask("Q1", { quiet, taskId: "t1", taskRevision: 3 }), ask("Q2", { quiet: { ...quiet, why: "#12 merged, but it may ask for more than that." } }), ask("Q3"), ask("Q4", { quiet, closed: { at: ago(0), reason: "x", by: null } })] });
  const cards = [card(), card({ id: "brief:q", questionIds: ["Q2"] })];
  const { tasks, asks } = await stillNeededList(14, clock, async () => ({ workspaces: [w], landedLive: false, cards, asksLive: true }));
  assert.deepEqual(tasks.map(t => [t.obligationId, t.ask?.id]), [["t1", "workspace/Q1"], ["t2", undefined]]);
  assert.deepEqual(asks.map(a => [a.id, a.quietDays, a.where]), [["workspace/Q2", 21, `${w.title} · asked 3 weeks ago\n#12 merged, but it may ask for more than that.`], ["card:helper/brief:t1", 16, "Parcels · asked 16 days ago"]]);
  const alert = stillNeededAlert(tasks, { days: 14, now: clock }, asks)!;
  assert.equal(alert.title, "2 asks and 2 tasks: still needed?"); assert.equal(alert.asks!.length, 2);
  assert.equal(stillNeededAlert([], { days: 14, now: clock }, asks)!.title, "2 asks: still needed?");
  assert.equal(stillNeededAlert([], { days: 14, now: clock }), null, "closes alone make no row");
  assert.equal(askSays(asks[0]!, [w], cards), "Which color?\nA. Red (In stock.)\nB. Blue (Needs a new print.)");
  assert.equal(askSays(asks[1]!, [w], cards), "Send the label file");
});

test("a task whose own question stays in Needs you isn't asked about a second time, once asks move", () => {
  const w = ws({ obligations: [task("t1")], questions: [ask("Q1", { taskId: "t1", taskRevision: 3 })] }), tasks = quietTasks([w], { days: 14, now: clock, landedLive: false });
  assert.equal(joinAsks(tasks, quietAsks([w], [], clock), [w], true).tasks.length, 0);
  assert.equal(joinAsks(tasks, quietAsks([w], [], clock), [w], false).tasks.length, 1, "as before while it is a dry run");
});

test("Keep and Drop take a task or an ask; Undo only an ask", () => {
  const ok = (i: object) => answerStillNeededRpc.input.safeParse(i).success;
  assert.ok(ok({ ask: "workspace/Q1", answer: "keep" }) && ok({ ask: "workspace/Q1", answer: "drop" }) && ok({ workspaceId: "w", obligationId: "t", answer: "keep" }));
  assert.ok(!ok({ workspaceId: "w", answer: "keep" }) && !ok({ workspaceId: "w", obligationId: "t", answer: "undo" }));
});

const oldAsk = (id: string, over: object = {}) => ({ id: `w1/${id}`, workspaceId: "w1", workspaceTitle: "Parcels", agentId: "a1", questionId: id, title: `Color ${id}`, where: "Parcels · asked 3 weeks ago", quietDays: 21, ...over });
async function row(t: { after(f: () => unknown): void }, open: string[], o: { closed?: object[]; draw?: boolean } = {}) {
  rpcCalls.length = 0; const listeners = new Set<() => void>(); const store = { open, version: 0 };
  rpc.reply = name => name === "follow.still-needed" ? { days: 14, hiddenUntil: null, tasks: [], asks: [], closed: o.closed ?? [] } : name === "follow.dismiss" ? { name: "Q1" } : { ok: true, answer: "keep", title: "x", text: "Kept", left: 1 };
  const askDeps = { workspace: () => ({ questions: store.open.map(id => ask(id)) }), live: { subscribe: (f: () => void) => { listeners.add(f); return () => listeners.delete(f); }, version: () => store.version }, ...(o.draw === false ? {} : { draw: (a: { questionId: string }) => createElement("whole", { id: a.questionId }) }) };
  const alert = { source: "follow-up", key: "still-needed", title: "2 asks and 1 task: still needed?", severity: "warning", since: ago(1), asks: [oldAsk("Q1"), oldAsk("Q2")], tasks: [{ workspaceId: "w1", workspaceTitle: "Parcels", obligationId: "t", title: "Task t", quietDays: 20, revision: 1, ask: oldAsk("Q3") }] };
  let r!: Rendered;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(StillNeededRow, { theme, compact: false, stacked: false, alert, askDeps, onAnswered() {} }))); });
  t.after(() => act(async () => { r.unmount(); }));
  const toggle = r.root.findAll(n => typeof n.props.onPress === "function" && n.props.accessibilityState?.expanded === false)[0]!;
  await act(async () => { toggle.props.onPress(); });
  return { r, set: async (ids: string[]) => act(async () => { store.open = ids; store.version++; listeners.forEach(f => f()); }) };
}
const whole = (r: Rendered) => r.root.findAll(n => (n.type as unknown) === "whole").map(n => n.props.id);
const button = (r: Rendered, label: string, nth = 0) => r.root.findAll(n => typeof n.props.onPress === "function" && n.type?.name === "BarBtn" && n.props.b?.name === label)[nth]!;

test("opened, the row draws each ask whole, a task's ask under its task, and one answered leaves at once", async t => {
  const { r, set } = await row(t, ["Q1", "Q2", "Q3"]);
  assert.deepEqual(whole(r), ["Q1", "Q2", "Q3"]);
  await set(["Q2", "Q3"]); assert.deepEqual(whole(r), ["Q2", "Q3"]);
  await set(["Q1", "Q2", "Q3"]); assert.deepEqual(whole(r), ["Q1", "Q2", "Q3"], "a refusal or Undo brings it back");
});

test("Keep goes by the ask's id; Drop is the ask's own Remove", async t => {
  const { r } = await row(t, ["Q1", "Q2", "Q3"]);
  await act(async () => { button(r, "Keep").props.onPress(); });
  assert.deepEqual(rpcCalls.filter(c => c.name === "follow.answer-still-needed").map(c => c.input), [{ ask: "w1/Q1", answer: "keep" }]);
  assert.deepEqual(whole(r), ["Q2", "Q3"], "gone on the click");
  await act(async () => { button(r, "Drop").props.onPress(); });
  assert.deepEqual(rpcCalls.filter(c => c.name === "follow.dismiss").map(c => c.input), [{ workspaceId: "w1", key: "question:Q2" }]);
});

test("the week's closes are listed with their reason and Undo", async t => {
  const { r } = await row(t, ["Q1"], { closed: [{ id: "w1/Q9", workspaceId: "w1", title: "Merge #12", reason: "#12 merged.", at: ago(1) }] });
  await until(async () => { await act(async () => { await new Promise(res => setImmediate(res)); }); return /Closed by Follow-up this week/.test(JSON.stringify(r.toJSON())); }, "the week's closes");
  const fold = r.root.findAll(n => typeof n.props.onPress === "function" && n.props.accessibilityState?.expanded === false).at(-1)!;
  await act(async () => { fold.props.onPress(); });
  assert.match(JSON.stringify(r.toJSON()), /#12 merged\./);
  await act(async () => { button(r, "Undo").props.onPress(); });
  assert.deepEqual(rpcCalls.at(-1)!.name === "follow.still-needed" ? rpcCalls.at(-2)!.input : rpcCalls.at(-1)!.input, { ask: "w1/Q9", answer: "undo" });
});
