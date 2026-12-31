// one-question-block (AGENTS.md invariant 206). 2026-12-02, the developer: the panel's question looked different from
// the chat's ("I kinda prefer it in chat where it shows the option letter"), "Your answer" was a block of its own,
// "The agent holds …" said nothing, the task row and a full-width More context row took space, "Write your answer, then
// send it" was noise, and a link in the question showed again below it. These render the real QuestionBody and the
// chat's BriefCard under the native stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { questionSchema, questionText, type Question } from "../shared/questions";
import { briefSchema } from "../shared/brief";
import { obligationSchema } from "../shared/model";
import { clock, workspace } from "./fixtures";
import { act, colors, create, createElement, theme } from "./support/render";

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
type Rendered = { root: Node & { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void };
const { QuestionBody } = await import("../client/questions");
const { NeedsYouBlock } = await import("../client/needs-you");
const { BriefCard } = await import("../client/brief");
const { forgetDrafts } = await import("../client/question-draft");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };

const at = new Date(clock).toISOString();
const PAGE = { label: "Retry design", url: "https://example.com/acme/retry-design" };
const DOC = { label: "Network rules", url: "https://example.com/acme/network-rules" };
const ask = (over: Record<string, unknown> = {}): Question => questionSchema.parse({
  id: "Q3", title: "Which retry flow?", question: `Which retry flow first? The flows are on ${PAGE.url}.`, askedBy: "main-agent", askedAt: at, mode: "work-around",
  background: "Soft declines were 4.1% last month.", links: [PAGE, DOC], taskId: "t1",
  options: ["Once after a day", "Backoff, four times", "Ask for another card", "Returning customers only", "Message now, retries later"].map((label, i) => ({ letter: "ABCDE"[i], label, consequence: `What ${label} costs.` })),
  recommend: "A", ...over,
});
const textOf = (n: unknown): string => typeof n === "string" ? n : n && typeof n === "object" && "children" in n ? ((n as Node).children ?? []).map(textOf).join("") : "";
const clients: QueryClient[] = [];
test.after(() => { for (const c of clients) c.clear(); });

async function mount(el: unknown) {
  forgetDrafts();
  let r!: Rendered;
  const orig = console.error; console.error = () => {};
  try { await act(async () => { r = create(createElement(QueryClientProvider, { client: clients[clients.push(testQueryClient({ defaultOptions: { queries: { retry: false } } })) - 1] }, el)); await new Promise(res => setTimeout(res, 20)); }); }
  finally { console.error = orig; }
  const hosts = () => r.root.findAll(n => typeof n.type === "string");
  const all = (f: (n: Node) => boolean) => r.root.findAll(n => typeof n.type !== "string" && f(n)).concat(r.root.findAll(f));
  const press = async (label: RegExp) => { const n = all(x => typeof x.props.onPress === "function" && label.test(String(x.props.accessibilityLabel ?? "")))[0]; assert.ok(n, `a control labelled ${label}`); await act(() => { n.props.onPress(); }); };
  const fields = () => all(x => typeof x.props.onChangeText === "function").filter((x, i, a) => a.findIndex(y => y.props.accessibilityLabel === x.props.accessibilityLabel) === i);
  const labels = () => all(x => typeof x.props.onPress === "function").map(x => String(x.props.accessibilityLabel ?? ""));
  const text = () => hosts().map(textOf).join("\n");
  return { press, fields, labels, text, r, unmount: () => r.unmount() };
}
const w = workspace({ questions: [ask()], obligations: [obligationSchema.parse({ id: "t1", title: "Build the retry flow", status: "blocked", afterPrs: [], evidence: "", revision: 1, createdAt: at, updatedAt: at })] });
const body = (q = ask()) => mount(createElement(QuestionBody, { workspace: { ...w, questions: [q] }, question: q, theme, now: clock, compact: false }));

test("a link the question names shows its title in the text and isn't repeated below", () => {
  const { text, below } = questionText(`See ${PAGE.url} and [the rules](${DOC.url}).`, [PAGE, DOC, { label: "Elsewhere", url: "https://example.com/other" }]);
  assert.equal(text, `See [${PAGE.label}](${PAGE.url}) and [the rules](${DOC.url}).`, "a bare URL takes its link's title; a Markdown link keeps its words");
  assert.deepEqual(below.map(l => l.label), ["Elsewhere"], "only links the text doesn't carry stay below");
});

test("the block: lettered options, no hint lines, no task row, no 'holds what this affects' line, quiet actions as icons", async () => {
  const b = await body();
  const t = b.text();
  for (const gone of ["Write your answer, then send it", "Send delivers it now", "keeps working on the rest", "Task: Build the retry flow", "Your answer"]) assert.ok(!t.includes(gone), `no "${gone}"`);
  assert.ok(!t.includes(PAGE.url) || t.includes(PAGE.label), "the text's link reads as its title");
  assert.ok(t.includes(DOC.label), "a link the text doesn't name is still below it");
  const l = b.labels();
  for (const letter of "ABCDE") assert.ok(l.some(x => x.startsWith(`${letter}. `)), `option ${letter}`);
  assert.ok(l.includes("More ways to answer"), "Put in chat and Copy sit behind ⋯");
  assert.ok(!l.some(x => /^Copy your Q3 answer/.test(x)), "Copy isn't on the row until ⋯");
  assert.equal(b.fields().length, 0, "no field before a pick");
  b.unmount();
});

test("a pick opens its optional note inside the option; Something else opens its answer in its own card; one field at a time", async () => {
  const b = await body();
  await b.press(/^B\. /);
  assert.deepEqual(b.fields().map(f => f.props.accessibilityLabel), ["Note for the agent, sent with B on Q3, optional"], "the note, no Add note step");
  await b.press(/^Something else/);
  assert.deepEqual(b.fields().map(f => f.props.accessibilityLabel), ["Your answer to Q3, required"]);
  b.unmount();
});

test("a stopped agent says so; the usual mode says nothing", async () => {
  const stopped = await body(ask({ mode: "stop" }));
  assert.ok(stopped.text().includes("The agent stopped until you answer."));
  stopped.unmount();
  const usual = await body();
  assert.ok(!/stopped|holds what this affects/.test(usual.text()));
  usual.unmount();
});

test("the chat's card for one open question is the same block", async () => {
  const q = ask();
  const b = briefSchema.parse({ id: "brief:q3", source: "agent", kind: "decision", ask: q.title, at, workspaceId: w.id, questionIds: [q.id], decisions: [{ id: q.id, question: q.question, options: q.options }] });
  rpc.reply = name => name === "follow.inbox-brief" ? { brief: b } : null;
  const card = await mount(createElement(BriefCard, { item: { data: b }, theme: { colors }, layout: { compact: false }, agentId: "main-agent", deps: { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => ({ ...w, questions: [q] }) } }));
  assert.ok(card.r.root.findAll(n => n.type === QuestionBody).length === 1, "the card draws QuestionBody");
  assert.ok(!card.text().includes("Or type"), "no composer hint line");
  card.unmount();
});

// Decided on #480: a pick's optional note is one quiet line until it has words or the caret, so a pick adds no height;
// and the view's block doesn't repeat the header's "stopped until you answer".
const flat = (st: unknown): Record<string, unknown> => Array.isArray(st) ? Object.assign({}, ...st.map(flat)) : st && typeof st === "object" ? st as Record<string, unknown> : {};
test("a pick's empty note is one quiet line, boxed once it has the caret or words", async () => {
  const b = await body();
  await b.press(/^B\. /);
  const note = () => b.fields()[0];
  assert.equal(flat(note().props.style).borderWidth, 0, "no box for an empty note");
  assert.ok(!b.labels().some(l => /image/i.test(l)), "no Add image on the quiet line");
  await act(() => { note().props.onFocus?.({}); });
  assert.notEqual(flat(note().props.style).borderWidth, 0, "the caret brings the box");
  await act(() => { note().props.onChangeText("Cap it at three"); });
  await act(() => { note().props.onBlur?.({}); });
  assert.notEqual(flat(note().props.style).borderWidth, 0, "words keep it");
  b.unmount();
});

test("the view's Needs you doesn't repeat the header's stopped line; a big question's reason stays", async () => {
  const plain = ask({ mode: "stop" });
  const v = await mount(createElement(NeedsYouBlock, { workspace: { ...w, questions: [plain] }, theme, compact: false, now: clock, actions: {} }));
  assert.ok(!v.text().includes("stopped until you answer"), "the header says it");
  v.unmount();
  const big = ask({ mode: "stop", big: "it changes the billing schema" });
  const b = await mount(createElement(NeedsYouBlock, { workspace: { ...w, questions: [big] }, theme, compact: false, now: clock, actions: {} }));
  assert.ok(b.text().includes("Big question: it changes the billing schema."));
  assert.ok(!b.text().includes("stopped until you answer"));
  b.unmount();
});

test("a-running-command-needs-nobody: Run changes nothing about which chat card draws an ask", async () => {
  const q = (id: string, askedBy: string, runs: boolean) => ask({ id, askedBy, title: `Start ${id}`, need: "action", command: `npm run ${id.toLowerCase()}`, links: [], options: [{ letter: "A", label: "Done", consequence: "Tells the agent." }], recommend: undefined, ...(runs ? { running: { terminal: `t-${id}`, at } } : {}) });
  const brief = briefSchema.parse({ id: "brief:x", source: "agent", kind: "action", ask: "x", at, workspaceId: w.id, questionIds: [] });
  const drawn = async (runs: boolean, agentId: string | null, keys: string[] | null) => {
    const both = { ...w, questions: [q("Q3", "main-agent", runs), q("Q4", "helper-agent", runs)] };
    const v = await mount(createElement(NeedsYouBlock, { workspace: both, theme, compact: false, now: clock, actions: {}, agentId, ...(keys ? { card: { brief, keys, past: null, settling: false } } : {}) }));
    try { return ["Q3", "Q4"].filter(id => v.text().includes(`Start ${id}`)); } finally { v.unmount(); }
  };
  for (const [name, agentId, keys, want] of [["the panel", null, null, ["Q3", "Q4"]], ["the main agent's newest card", "main-agent", null, ["Q3", "Q4"]], ["its older card", "main-agent", ["question:Q3"], ["Q3"]],
    ["a card of another ask", "main-agent", ["question:Q9"], []], ["another agent's chat", "helper-agent", null, []]] as [string, string | null, string[] | null, string[]][])
    for (const runs of [false, true]) assert.deepEqual(await drawn(runs, agentId, keys), want, `${name}, ${runs ? "running" : "before Run"}`);
});
