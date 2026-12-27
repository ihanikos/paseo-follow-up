// Settings → Agents → Keep tasks moving as it is drawn (docs/settings.md#agents), with the worker's answers held back.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { FEATURES } from "../shared/features.mjs";

const { TasksRow } = await import("../client/agents-page");
const { FeatureSwitch } = await import("../client/features");
const { openFold } = await import("../client/fold");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const PARTS = (FEATURES as { id: string; part?: string }[]).filter(f => f.part === "tasks").map(f => f.id);

test("keep tasks moving: turned back on, it says nothing about its parts until the worker has answered", async () => {
  // Off holds every part off; on, one part is off by the developer's own choice.
  const answer = (on: boolean) => ({ features: [{ id: "tasks", label: "tasks", on }, ...PARTS.map(id => ({ id, label: id, on: on && id !== "task-nudges" }))] });
  let saved = false, release!: () => void; const held = new Promise<void>(res => { release = res; });
  rpc.reply = async (name, input) => {
    if (name === "follow.set-feature") { await held; saved = input.on; }
    return answer(saved);
  };
  let r!: Rendered;
  openFold("agents.tasks"); // it was open when it was turned off
  await act(() => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(TasksRow, { theme, compact: false }))); });
  const settle = () => act(async () => { await new Promise(res => setImmediate(res)); });
  const seen = (what: string, check: () => boolean) => until(async () => { await settle(); return check(); }, what);
  const shows = (words: RegExp) => r.root.findAll(n => typeof n.type === "string" && [n.props.children].flat().some(x => typeof x === "string" && words.test(x))).length > 0;
  const main = () => r.root.findAll(n => typeof n.type !== "string" && typeof n.props.onChange === "function" && n.props.accessibilityLabel === "Keep tasks moving")[0]!;
  const parts = () => r.root.findAll(n => n.type === FeatureSwitch as never).length;
  try {
    await seen("the switch off", () => main().props.value === false);
    await act(async () => { main().props.onChange(true); });
    await seen("the switch on at once", () => main().props.value === true);
    assert.ok(!shows(/parts? off/), "the old answer isn't counted");
    assert.equal(parts(), 0, "and no part is drawn from it");
    release();
    await seen("the new answer", () => shows(/^1 part off$/));
    assert.equal(parts(), PARTS.length);
  } finally { await act(() => r.unmount()); }
});
