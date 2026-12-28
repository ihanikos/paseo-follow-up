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
const { NeedsYouBlock } = await import("../client/needs-you");
const { rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpcCalls: { name: string; input: Record<string, unknown> }[] };

test("the button says Start it while the picked option starts work, and Send to agent for any other answer", async t => {
  const question = questionSchema.parse({ id: "Q7", title: "Two issues are free", question: "Start on them?", askedBy: "main-agent", askedAt: new Date(clock).toISOString(), mode: "stop",
    options: [{ letter: "A", label: "Start 1 workspace in acme/app: ACME-12", starts: "p1" }, { letter: "B", label: "Leave it" }] });
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
  const quiet = console.error; console.error = () => {};
  t.after(() => { r.unmount(); client.clear(); console.error = quiet; });
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(QuestionBody, { workspace: workspace({ questions: [question] }), question, theme, now: clock, compact: false }))); });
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

test("a card that came back says why on one line while it is folded, and in full once it is opened", async t => {
  const why = "The start in chat failed: the project's folder is gone. Nothing was created.";
  const ask = (id: string, question: string) => questionSchema.parse({ id, title: `Move the ${id} page?`, question, askedBy: "main-agent", askedAt: new Date(clock).toISOString(), mode: "work-around", options: [{ letter: "A", label: "Yes" }, { letter: "B", label: "Not now" }] });
  const w = workspace({ questions: [ask("Q1", "Move the Q1 page?"), ask("Q2", `${why}\nMove the Q2 page?`), ask("Q3", "It said: The start in chat failed: once.")] });
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
  const quiet = console.error; console.error = () => {};
  t.after(() => { r.unmount(); client.clear(); console.error = quiet; });
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(NeedsYouBlock, { workspace: w, theme, compact: false, actions: {}, now: clock }))); });
  const lines = () => r.root.findAll(n => typeof n.type === "string" && n.props.numberOfLines === 1 && String(n.props.children).startsWith("The start in chat failed:"));
  assert.deepEqual(lines().map(n => n.props.children), [why], "cut by the row's width, never by the text; no other card has one");
  const row = r.root.findAll(n => typeof n.props.onPress === "function" && /Q2/.test(String(n.props.accessibilityLabel)) && /^Show/.test(String(n.props.accessibilityLabel)))[0]!;
  await act(() => { row.props.onPress(); });
  assert.deepEqual(lines(), [], "opened, the card's own text has it in full");
});
