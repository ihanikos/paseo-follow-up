// a-click-draws-in-its-frame (invariant 1143): Keep and Drop on the Still needed? row take the task off on the click.
import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";

const { QueryClientProvider } = await import("@tanstack/react-query");
const { StillNeededRow } = await import("../client/still-needed");
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: any }[] };

const task = (id: string) => ({ workspaceId: "w1", workspaceTitle: "Example", obligationId: id, title: `Task ${id}`, quietDays: 20, revision: 1 });
const alert = (ids: string[]) => ({ source: "follow-up", key: "still-needed", title: "Still needed?", severity: "warning", since: "2026-12-01T00:00:00.000Z", tasks: ids.map(task) });
const shown = (r: Rendered) => [...new Set(r.root.findAll(n => typeof n.type === "string" && /^Task \w+$/.test(String(n.props.children))).map(n => n.props.children))];
const button = (r: Rendered, label: string, nth: number) => r.root.findAll(n => typeof n.props.onPress === "function" && n.type?.name === "BarBtn" && n.props.b?.name === label)[nth]!;
const row = async (ids: string[], onAnswered = () => {}) => {
  let r!: Rendered;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(StillNeededRow, { theme, compact: false, stacked: false, alert: alert(ids), onAnswered }))); });
  const toggle = r.root.findAll(n => typeof n.props.onPress === "function" && n.props.accessibilityState?.expanded === false)[0]!;
  await act(async () => { toggle.props.onPress(); });
  return r;
};

for (const [label, answer] of [["Keep", "keep"], ["Drop", "drop"]] as const) {
  test(`${label} takes the task off before the server answers, and it stays off after`, async () => {
    let reply!: (v: unknown) => void; let answered = 0;
    rpc.reply = name => name === "follow.still-needed" ? { days: 14, hiddenUntil: null, tasks: [] } : new Promise(res => { reply = res; }); rpcCalls.length = 0;
    const r = await row(["a", "b"], () => { answered++; });
    assert.deepEqual(shown(r), ["Task a", "Task b"]);
    await act(async () => { button(r, label, 0).props.onPress(); });
    assert.deepEqual(rpcCalls.filter(c => c.name === "follow.answer-still-needed").map(c => [c.input.obligationId, c.input.answer]), [["a", answer]]);
    assert.deepEqual(shown(r), ["Task b"], "gone on the click");
    assert.equal(answered, 0, "the reply is still out");
    await act(async () => { reply({ ok: true, answer, title: "Task a", text: "Done", left: 1 }); });
    assert.deepEqual(shown(r), ["Task b"]); assert.equal(answered, 1);
    await act(async () => { r.unmount(); });
  });
}

test("one answer at a time per task: Keep from an old Retry never runs beside a Drop that is out", async () => {
  let reply!: (v: unknown) => void;
  rpc.reply = name => name === "follow.still-needed" ? { days: 14, hiddenUntil: null, tasks: [] } : new Promise(res => { reply = res; }); rpcCalls.length = 0;
  const r = await row(["a", "b"]);
  const keep = button(r, "Keep", 0).props.onPress, drop = button(r, "Drop", 0).props.onPress;
  await act(async () => { drop(); keep(); });
  assert.deepEqual(rpcCalls.filter(c => c.name === "follow.answer-still-needed").map(c => c.input.answer), ["drop"]);
  await act(async () => { reply({ ok: true, answer: "drop", title: "Task a", text: "Done", left: 1 }); });
  assert.deepEqual(shown(r), ["Task b"]);
  await act(async () => { r.unmount(); });
});

test("a refused answer puts the task back, the last one too", async () => {
  let refuse!: (e: Error) => void;
  rpc.reply = name => name === "follow.still-needed" ? { days: 14, hiddenUntil: null, tasks: [] } : new Promise((_, rej) => { refuse = rej; });
  const r = await row(["a"]);
  await act(async () => { button(r, "Drop", 0).props.onPress(); });
  assert.deepEqual(shown(r), []);
  await act(async () => { refuse(new Error("The task changed")); });
  assert.deepEqual(shown(r), ["Task a"], "back in the open row");
  await act(async () => { r.unmount(); });
});
