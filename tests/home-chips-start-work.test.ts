import test from "node:test";
import { clearDraft, getDraft, setDraft } from "../client/question-draft";
import { clearPendingAnswer, draftUnsent, failPendingAnswer, setPendingAnswer } from "../client/pending-answers";
import { questionDraftKey } from "../shared/question-draft";
import assert from "node:assert/strict";
import { withoutPlans } from "../server/held-plans";
import { ASSISTANT_KEY, assistantAsks } from "../shared/model";
import { listOverseerRow, overseerRowState } from "../shared/overseer";
import { chipActs, fitChips, rowChips, type FitOpts, type RowChip } from "../shared/row-chips";
import { questionSchema, underTitle } from "../shared/questions";
import { heldFixture, NOW } from "./support/held-plans";

// a-chip-starts-what-it-says: a chip that starts work shows all of its label or opens the card, and the Assistant's row
// has the same chips as a workspace's. Invented data only.

const LINE: FitOpts = { charPx: 7.7, chrome: 35, recChrome: 51, gap: 6, maxLabel: 220, floorChars: 24, readPx: 60, readMorePx: 27, lines: 2 };
const ask = (options: { label: string; consequence?: string; starts?: string }[], more: { question?: string; background?: string; text?: string } = {}) => ({ ...questionSchema.parse({ id: "Q1", title: "Two are free", question: "Two are free", ...more, recommend: "A", askedBy: "a1", askedAt: new Date(NOW).toISOString(), mode: "work-around",
  options: options.map((o, i) => ({ letter: "ABCDEF"[i], label: o.label })) }), options: options.map((o, i) => ({ letter: "ABCDEF"[i]!, ...o })) });
const START = { label: "Start 1 workspace in acme/app: ACME-12, ACME-14", starts: "1f2e3d4c" };
const chipsOf = (options: { label: string; starts?: string }[]) => rowChips({ key: "question", agentId: null, workspaceId: "w", questions: [ask(options)] })!.chips;

test("a chip that starts work acts only with its whole label on it; an ordinary one acts as before", () => {
  const at = (chips: readonly RowChip[], width: number) => fitChips(chips, width, LINE).find(f => f.chip.kind === "pick" && f.chip.letter === "A")!;
  const starts = chipsOf([START, { label: "Leave it" }]), plain = chipsOf([{ label: START.label }, { label: "Leave it" }]);
  assert.equal(at(starts, 640).whole, true); assert.equal(chipActs(at(starts, 640)), true);
  assert.notEqual(at(starts, 200).whole, true); assert.equal(chipActs(at(starts, 200)), false);
  assert.equal(chipActs(at(plain, 200)), true);
  // With more options than two lines hold, it still gets the room for all of its words.
  const many = [START, ...["the footer", "the header", "the menu", "the export", "the import"].map(x => ({ label: `First finish the work on ${x} and test it` }))];
  assert.equal(at(chipsOf(many), 620).whole, true, "it takes the room");
  assert.notEqual(at(chipsOf(many.map(o => ({ label: o.label }))), 620).whole, true, "an ordinary label is still cut");
});

test("on a phone the first chip that starts work has the row's width and two lines; one that needs more opens the card", () => {
  const phone: FitOpts = { ...LINE, charPx: 8.3, chrome: 41, recChrome: 58, gap: 10, readPx: 75, readMorePx: 29, tall: true };
  const at = (options: { label: string; starts?: string }[], width = 300) => fitChips(chipsOf(options), width, phone);
  const own = at([START, { label: "Leave it" }]);
  assert.deepEqual(own.map(f => [f.chip.kind, !!f.tall, !!f.brk]), [["pick", true, false], ["pick", false, true], ["read", false, false]]);
  assert.equal(own[0]!.whole, true); assert.equal(chipActs(own[0]!), true);
  const four = at([{ label: "Start 1 workspace in app: APP-171, APP-190, APP-203, APP-164", starts: "1f2e3d4c" }, { label: "Leave it" }], 332);
  assert.equal(chipActs(four[0]!), true, "drawn on two lines at a phone's width");
  const long = at([{ ...START, label: `${START.label}, ACME-15, ACME-16, ACME-17, ACME-18, ACME-19` }, { label: "Leave it" }]);
  assert.equal(long[0]!.tall, true); assert.equal(chipActs(long[0]!), false, "a third line: the card");
  assert.equal(chipActs(at([{ ...START, label: "Start ACME-12 in acme/a-name-with-no-place-to-break-it" }, { label: "Leave it" }], 220)[0]!), false, "a word wider than the line");
  assert.deepEqual(at([{ label: START.label }, { label: "Leave it" }]).map(f => !!f.tall), [false, false], "an ordinary answer is one line, as before");
  assert.equal(at([START, { label: "Leave it" }], 1200).some(f => f.tall), false, "whole on one line already");
  const two = at([START, { label: `${START.label}, ACME-15`, starts: "2f2e3d4c" }]);
  assert.equal(two.filter(f => f.tall).length, 1, "never two of them");
});

test("a chip whose card says more about the start opens the card, however wide the row is", () => {
  const first = (options: { label: string; consequence?: string; starts?: string }[], more?: { question?: string; background?: string; text?: string }) => fitChips(rowChips({ key: "question", agentId: null, workspaceId: "w", questions: [ask(options, more)] })!.chips, 1600, LINE)[0]!;
  const start = [START, { label: "Leave it" }], line = (consequence: string) => [{ ...START, consequence }, { label: "Leave it" }];
  assert.equal(chipActs(first(start)), true);
  assert.equal(chipActs(first(line('ACME-12 already has the workspace "Refunds".'))), false, "a line under its option");
  assert.equal(chipActs(first(start, { background: "With A: It is told, in the Assistant's words: keep the totals." })), false, "what the new agent is told");
  assert.equal(chipActs(first(start, { text: "Keep the totals as they are." })), false, "a text that would go along unseen");
  assert.equal(chipActs(first(start, { question: "The start in chat failed: no space left.\nTwo are free" })), false, "why the card came back");
  assert.equal(chipActs(first([{ label: "Friday", consequence: "After the release." }, { label: "Monday" }], { background: "Either works." })), true, "an ordinary answer is one press, as before");
});

test("a card that came back says its question once: the title, and why under it", async () => {
  const why = "The start in chat failed: no space left.";
  assert.equal(underTitle(`${why}\nTwo are free?`, "Two are free"), why);
  assert.equal(underTitle("Two are free", "Two are free"), "");
  assert.equal(underTitle(`${why}\nTwo are free, and the footer waits.`, "Two are free"), `${why}\nTwo are free, and the footer waits.`);
});

test("the Assistant's row offers its first open ask's chips, and a press there starts the plan once", async t => {
  const f = await heldFixture(t);
  const plan = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app" });
  const id = await f.card("One is free", [{ label: "Yes", approves: [plan.askPlanId!] }, { label: "Skip" }]);
  const status = async () => ({ enabled: true, agentId: f.parts.assistant, error: null, asks: assistantAsks(await f.parts.store.snapshot(), NOW).map(withoutPlans) });
  const row = overseerRowState(await status(), null)!;
  assert.deepEqual(listOverseerRow(await status(), null, "")?.chips, row.chips, "the sidebar's row has the same");
  assert.equal(row.chips?.target.kind === "question" && row.chips.target.workspaceId, ASSISTANT_KEY);
  assert.deepEqual(row.chips!.chips.map(c => c.kind), ["pick", "pick", "read"]);
  const chip = row.chips!.chips[0] as Extract<RowChip, { kind: "pick" }>;
  assert.match(chip.label, /ACME-12/, "the whole start, with its issue");
  assert.ok(chip.starts);
  await f.press(id, chip.letter, undefined, undefined, [], { starts: chip.starts }); await f.settle();
  assert.equal(f.made.length, 1);
  await assert.rejects(f.press(id, chip.letter, undefined, undefined, [], { starts: chip.starts }), /already answered/);
  assert.equal(overseerRowState(await status(), null)?.chips, undefined);
});

test("an ordinary ask and an action have chips there too; none while it works, waits or asks for a secret", () => {
  const asks = [ask([{ label: "Friday" }, { label: "Monday" }])], on = { enabled: true, agentId: "a1", error: null };
  assert.deepEqual(overseerRowState({ ...on, asks }, null)?.chips?.chips.map(c => c.kind), ["pick", "pick", "read"]);
  const done = questionSchema.parse({ ...asks[0], options: [{ letter: "A", label: "Done" }], recommend: null, need: "action" });
  assert.deepEqual(overseerRowState({ ...on, asks: [done] }, null)?.chips?.chips.map(c => c.kind), ["done", "read"]);
  assert.equal(overseerRowState({ ...on, asks }, { status: "running", needs: null, snooze: null, brief: null } as never)?.chips, undefined);
  assert.equal(overseerRowState({ ...on, alerts: [{ title: "DEMO_TOKEN" }] }, null)?.chips, undefined);
});

test("pressing a cut chip that starts work opens the card with that option picked, and never answers", { timeout: 120_000 }, async () => {
  const { createElement } = await import("react");
  type Node = { props: Record<string, unknown> };
  const { create, act } = await import("react-test-renderer" as string) as { create: (el: unknown) => { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void }; act: (f: () => Promise<void> | void) => Promise<void> };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { bundleClient, newProbe } = await import("./support/view-probe");
  (globalThis as { __viewProbe?: unknown }).__viewProbe = newProbe();
  const m = await bundleClient(process.cwd(), "home-chips-start", `export { ChipLine } from "./client/row-chips"; export { getDraft, setDraft } from "./client/question-draft"; export { questionDraftKey } from "./shared/question-draft"; export { who } from "./client/questions";`) as Record<string, never>;
  const colors = new Proxy({}, { get: () => "#444444" }), theme = new Proxy({ colors }, { get: (o, k) => k in o ? o[k as "colors"] : colors });
  const who = m.who as (w: { id: string; mainAgentId: string }, agent: string | null) => string;
  assert.deepEqual([who({ id: ASSISTANT_KEY, mainAgentId: "a1" }, "a1"), who({ id: "w", mainAgentId: "a1" }, "a1")], ["the Assistant", "the main agent"]);
  for (const [width, kind, layout] of [[640, "pick", "wide"], [165, "read", "wide"], [320, "pick", "touch"], [165, "read", "touch"]] as const) {
    const got: RowChip[] = [];
    const draft = () => (m.getDraft as (k: string) => { choice: string | null; words: string } | undefined)((m.questionDraftKey as (w: string, q: string) => string)("w", "Q1"));
    (m.setDraft as (k: string, d: object) => void)((m.questionDraftKey as (w: string, q: string) => string)("w", "Q1"), { choice: null, words: "after lunch" });
    const s = { key: "overseer", workspaceId: `w-${layout}-${width}`, chips: rowChips({ key: "question", agentId: null, workspaceId: "w", questions: [ask([START, { label: "Leave it" }])] }) };
    let r!: ReturnType<typeof create>;
    await act(() => { r = create(createElement(m.ChipLine, { s, theme, layout, above: 16, onChip: (_: unknown, c: RowChip) => got.push(c) } as never)); });
    await act(() => { (r.root.findAll(n => typeof n.props.onLayout === "function")[0]!.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { width, height: 24 } } }); });
    const first = r.root.findAll(n => typeof n.props.onPress === "function" && typeof n.props.accessibilityLabel === "string")[0]!;
    assert.equal(/Answer Q1 with A/.test(first.props.accessibilityLabel as string), kind === "pick", first.props.accessibilityLabel as string);
    if (layout === "touch") assert.equal(r.root.findAll(n => n.props.numberOfLines === 1 && n.props.children === START.label).length, 0, "never one cut line on a phone");
    await act(() => { (first.props.onPress as (e: unknown) => void)({ nativeEvent: { detail: 1 } }); });
    assert.deepEqual(got.map(c => c.kind), [kind], `${width} px`);
    assert.deepEqual([draft()?.choice ?? null, draft()?.words], [kind === "read" ? "A" : null, "after lunch"], "the option is picked there, and what was written stays");
    (m.setDraft as (k: string, d: object) => void)((m.questionDraftKey as (w: string, q: string) => string)("w", "Q1"), { choice: null });
    await act(() => r.unmount());
  }
});

test("a chip that opens its card keeps what an answer that wasn't sent said, and never writes over a draft", () => {
  const key = questionDraftKey("w", "Q1"), pick = (choice: string) => { draftUnsent("w", "Q1"); setDraft(key, { choice }); return [getDraft(key)?.choice, getDraft(key)?.words]; };
  setPendingAnswer("w", "Q1", { choice: "B", words: "after lunch" });
  assert.deepEqual(pick("A"), ["A", ""], "one still on its way isn't the card's");
  clearDraft(key);
  failPendingAnswer("w", "Q1", "No connection.");
  assert.deepEqual(pick("A"), ["A", "after lunch"]);
  setDraft(key, { words: "before lunch" });
  assert.deepEqual(pick("B"), ["B", "before lunch"]);
  clearDraft(key); clearPendingAnswer("w", "Q1");
});
