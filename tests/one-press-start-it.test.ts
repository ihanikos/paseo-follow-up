// a-press-runs-its-plan on the card's own button (client/questions.tsx): when the picked option starts work the button says
// so. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { questionSchema } from "../shared/questions";
import { clock, workspace } from "./fixtures";
import { act, create, createElement, theme } from "./support/render";

type Node = { type: unknown; props: Record<string, any> };
const { QuestionBody } = await import("../client/questions");
const { rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpcCalls: { name: string; input: Record<string, unknown> }[] };

test("the button says Start it while the picked option starts work, and Send to agent for any other answer", async t => {
  const question = questionSchema.parse({ id: "Q7", title: "Two issues are free", question: "Start on them?", askedBy: "main-agent", askedAt: new Date(clock).toISOString(), mode: "stop",
    options: [{ letter: "A", label: "Start 1 workspace in acme/app: ACME-12", starts: true }, { letter: "B", label: "Leave it" }] });
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
  const quiet = console.error; console.error = () => {};
  t.after(() => { r.unmount(); client.clear(); console.error = quiet; });
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(QuestionBody, { workspace: workspace({ questions: [question] }), question, theme, now: clock, compact: false }))); await new Promise(done => setTimeout(done, 20)); });
  const find = (f: (n: Node) => boolean) => r.root.findAll(f)[0];
  const press = async (label: RegExp) => { const n = find(x => typeof x.props.onPress === "function" && label.test(String(x.props.accessibilityLabel ?? ""))); assert.ok(n, `a control labelled ${label}`); await act(() => { n.props.onPress(); }); };
  const button = () => find(x => /^(Send to agent|Start it)$/.test(String(x.props.title ?? "")))!.props.title;
  assert.equal(button(), "Send to agent", "nothing picked yet");
  await press(/^A\. Start 1 workspace/);
  assert.equal(button(), "Start it");
  await act(() => { find(x => typeof x.props.onChangeText === "function")!.props.onChangeText("use the small fixture"); });
  assert.equal(button(), "Send to agent", "with a note nothing starts by itself: the Assistant reads it first");
  await act(() => { find(x => typeof x.props.onChangeText === "function")!.props.onChangeText(""); });
  await press(/^B\. Leave it/);
  assert.equal(button(), "Send to agent");
  await press(/^A\. Start 1 workspace/);
  await press(/^Start it/);
  assert.deepEqual(rpcCalls.filter(x => x.name === "follow.answer-question").map(x => [x.input.choice, x.input.words ?? null, x.input.action]), [["A", null, "send"]], "the same press as Send");
});
