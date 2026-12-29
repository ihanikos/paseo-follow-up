import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { PrWorkflowStore } from "../server/pr-workflow";
import { saveWorkflow } from "../server/workflow-words";
import { replyChoice, stepAllowed, STEP_SWITCHES } from "../shared/pr-steps";
import { applyChange, emptyPrWorkflowConfig, setPrWorkflowInputSchema, workflowSummary, type PrWorkflowConfig, type PrWorkflowView } from "../shared/workflows";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme } from "./support/render";
import { tempDir, testStore } from "./support/store-temp-dir";
import { until } from "./support/until";

const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };
const { ShippingSettings } = await import("../client/shipping");

// a-pr-step-needs-permission, where the developer sets it: Settings → Pull requests → one workflow. Invented data only.

type Node = { props: Record<string, any>; findAll(f: (n: Node) => boolean): Node[] };
async function page(t: TestContext, config: PrWorkflowConfig = emptyPrWorkflowConfig(), change: (v: PrWorkflowView) => PrWorkflowView = v => v) {
  const store = testStore(PrWorkflowStore, await tempDir(t, "step-switches-")), sent: Record<string, any>[] = [], prior = rpc.reply;
  await store.mutate(c => { Object.assign(c, structuredClone(config)); });
  const view = async () => change(await store.view(["example/app"]));
  rpc.reply = async (name: string, input: unknown) => {
    if (name === "follow.set-pr-workflow") { const i = setPrWorkflowInputSchema.parse(input); sent.push(i); await store.mutate(c => saveWorkflow(c, i, [])); }
    return name === "follow.pr-workflow" || name === "follow.set-pr-workflow" ? view() : null;
  };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(ShippingSettings, { theme, compact: false }))); });
  t.after(async () => { await act(async () => { r.unmount(); }); client.clear(); rpc.reply = prior; });
  const root = r.root as unknown as Node, soon = (check: () => boolean, what: string) => until(async () => { await act(async () => { await new Promise(res => setImmediate(res)); }); return check(); }, what);
  const words = () => JSON.stringify(r.toJSON());
  const label = (is: (l: string) => boolean) => root.findAll(n => typeof n.props.onPress === "function" && typeof n.props.accessibilityLabel === "string" && is(n.props.accessibilityLabel));
  const press = async (is: (l: string) => boolean, what: string) => { await soon(() => label(is).length > 0, what); await act(async () => { label(is)[0]!.props.onPress(); }); };
  // A fold stays as it was left, also for the next test, so each is only opened when it is closed.
  const unfold = async (is: (l: string) => boolean, inside: () => boolean, what: string) => { await soon(() => label(is).length > 0, what); if (!inside()) await press(is, what); await soon(inside, `${what}, open`); };
  const chevron = (name: string) => (l: string) => l === `Show ${name}'s settings` || l === `Hide ${name}'s settings`;
  const ways = () => unfold(l => l.startsWith("Ways to ship"), () => label(chevron("Team review")).length > 0, "the workflows");
  // Only this workflow is open, so its rows are the only ones there.
  const open = async (name: string) => { await ways(); const others = (l: string) => /^Hide .*'s settings$/.test(l) && !chevron(name)(l); while (label(others).length) await press(others, "another workflow"); await unfold(chevron(name), () => label(l => l === `Hide ${name}'s settings`).length > 0, name); };
  const steps = () => unfold(l => l.startsWith("Agents on their own"), () => !!toggle("Comment on it"), "the row");
  const row = () => label(l => l.startsWith("Agents on their own"))[0]?.props.accessibilityLabel as string | undefined;
  const toggle = (name: string) => root.findAll(n => n.props.accessibilityRole === "switch" && n.props.accessibilityLabel === name)[0]?.props;
  const comments = () => root.findAll(n => n.props.label === "Review comments" && typeof n.props.onValueChange === "function")[0]!.props;
  const selects = () => [...new Set(root.findAll(n => typeof n.props.label === "string").map(n => n.props.label as string))];
  return { store, sent, words, press, open, ways, steps, row, toggle, comments, selects, soon };
}
const NAMES = { ready: "Mark it ready for review", reviewers: "Ask for reviews", comment: "Comment on it", labels: "Change labels and assignees", retarget: "Change its base branch", close: "Close or reopen it" };

test("each switch writes its own step, the closed row says which are on, and off asks again", async t => {
  const f = await page(t);
  await f.open("Team review"); await f.soon(() => !!f.row(), "the row");
  assert.equal(f.row(), "Agents on their own: nothing");
  assert.equal(f.toggle(NAMES.ready), undefined, "closed");
  await f.steps();
  for (const step of STEP_SWITCHES) {
    assert.equal(f.toggle(NAMES[step])!["aria-checked"], false, step);
    await f.press(l => l === NAMES[step], step);
    await f.soon(() => f.sent.at(-1)?.edit?.steps?.[step] === "agent" && f.toggle(NAMES[step])!["aria-checked"] === true, `${step} is on`);
    assert.deepEqual(f.sent.at(-1), { edit: { workflow: "team-review", steps: { [step]: "agent" } } });
  }
  assert.equal(f.row(), "Agents on their own: ready for review, reviewers, comments, labels and assignees, base branch, close and reopen");
  await f.press(l => l === NAMES.ready, "off");
  await f.soon(() => f.sent.at(-1)?.edit?.steps?.ready === "ask", "asked again");
  const saved = (await f.store.read()).workflows.find(w => w.id === "team-review")!;
  assert.deepEqual([stepAllowed(saved, "ready"), stepAllowed(saved, "close"), replyChoice(saved)], [false, true, "open"], "and the replies' choice stays open");
  assert.match(f.words(), /Off: agents open pull requests as drafts and leave them that way\./); assert.match(f.words(), /Never a label that merges it\./);
});

test("No review: what it brings is on and can't be turned off here, the rest is the developer's", async t => {
  const f = await page(t);
  await f.open("Agent merges"); await f.steps();
  assert.equal(f.row(), "Agents on their own: ready for review, labels, base branch");
  for (const step of STEP_SWITCHES) { const s = f.toggle(NAMES[step])!, came = ["ready", "retarget"].includes(step); assert.deepEqual([s["aria-checked"], !!s.disabled], [came, came], step); }
  assert.match(f.words(), /Comes with No review/); assert.match(f.words(), /Labels come with No review\. On: assignees too\./);
  await f.press(l => l === NAMES.labels, "assignees too"); await f.soon(() => f.toggle(NAMES.labels)!["aria-checked"] === true, "on");
  assert.equal(f.row(), "Agents on their own: ready for review, labels and assignees, base branch");
  await f.press(l => l === NAMES.labels, "assignees off"); await f.soon(() => f.toggle(NAMES.labels)!["aria-checked"] === false, "off");
  assert.deepEqual(f.sent.map(s => s.edit.steps), [{ labels: "agent" }, { labels: null }]);
  assert.equal(f.row(), "Agents on their own: ready for review, labels, base branch", "the labels stay");
});

test("Review comments is not chosen until somebody picks, names the saved command, and every answer closes it", async t => {
  const config = emptyPrWorkflowConfig(); applyChange(config, { edit: { workflow: "team-review", reviewFix: { kind: "command", command: "/tidy" } } });
  for (const [pick, writes, then] of [["reply", { reviewComments: "reply", steps: { reply: "agent" } }, "agent"], ["ask", { reviewComments: "reply", steps: { reply: "ask" } }, "ask"], ["fix", { reviewComments: "fix" }, "off"]] as const) {
    const f = await page(t, config);
    await f.open("Team review"); await f.soon(() => /Not chosen yet/.test(f.words()) || !!f.comments(), "the row");
    assert.deepEqual([f.comments().value, f.comments().options[0].label], ["open", "Not chosen yet"]);
    assert.match(String(f.comments().hint), /^Agents ask before they reply, also when they run \/tidy\./);
    await act(async () => { f.comments().onValueChange(pick); });
    await f.soon(() => f.comments().value === pick && f.sent.length === 1, pick);
    assert.deepEqual(f.sent, [{ edit: { workflow: "team-review", ...writes } }]);
    assert.equal(f.comments().options.some((o: { value: string }) => o.value === "open"), false);
    assert.equal(replyChoice((await f.store.read()).workflows.find(w => w.id === "team-review")!), then);
  }
});

test("Fix with follows Review comments, and Off hides it", async t => {
  const f = await page(t);
  await f.open("Team review"); await f.soon(() => !!f.comments(), "the row");
  const rows = () => f.selects().filter(l => l === "Review comments" || l === "Fix with");
  assert.deepEqual(rows(), ["Review comments", "Fix with"]);
  await act(async () => { f.comments().onValueChange("off"); });
  await f.soon(() => f.comments().value === "off", "Off"); assert.deepEqual(rows(), ["Review comments"]);
});

test("an older host sends no steps: nothing of this is shown, and a pick writes what that host knows", async t => {
  const f = await page(t, undefined, v => ({ ...v, workflows: v.workflows.map(({ steps: _s, ...w }) => w) }));
  await f.open("Team review"); await f.soon(() => !!f.comments(), "the row");
  assert.equal(f.row(), undefined); assert.doesNotMatch(f.words(), /script|Codex/);
  assert.deepEqual([f.comments().value, f.comments().options.map((o: { value: string }) => o.value)], ["reply", ["reply", "fix", "off"]]);
  await act(async () => { f.comments().onValueChange("reply"); });
  await f.soon(() => f.sent.length === 1, "sent"); assert.deepEqual(f.sent[0], { edit: { workflow: "team-review", reviewComments: "reply" } });
});

test("beside the row: what a script hides, and Codex only while its hook waits for a review", async t => {
  for (const codex of [true, false]) {
    const f = await page(t, undefined, v => codex ? { ...v, codexUnguarded: true } : v);
    await f.open("Team review"); await f.soon(() => !!f.row(), "the row");
    assert.match(f.words(), /Follow-up can't see a step inside a script that an agent runs\./);
    assert.equal(/Codex agents aren't held to this yet\. In Codex, type \/hooks and approve Follow-up's hook\./.test(f.words()), codex);
  }
});

test("a workflow an Always made names the repositories it was said in", async t => {
  const config = emptyPrWorkflowConfig(), always = (repo: string) => applyChange(config, { repo, steps: { reviewers: "agent" } }, [], true), line = async () => (await f.store.view([])).workflows.map(workflowSummary).find(l => /answer/.test(l)) ?? "";
  always("example/app");
  const f = await page(t, config);
  await f.ways();
  await f.soon(() => /From your answer for example\/app · /.test(f.words()), "its line");
  for (const [repo, says] of [["example/web", /for example\/app and example\/web · /], ["example/docs", /for example\/app and 2 more · /]] as const) { always(repo); await f.store.mutate(c => { Object.assign(c, structuredClone(config)); }); assert.match(await line(), says); }
  await f.store.mutate(c => applyChange(c, { repo: "example/app", workflow: null }, [])); assert.match(await line(), /for example\/web and example\/docs · /, "one that left isn't named");
});
