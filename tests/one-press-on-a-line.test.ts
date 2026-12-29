import test from "node:test";
import assert from "node:assert/strict";
import { DEVELOPER } from "../shared/actor";
import { ASSISTANT_KEY } from "../shared/model";
import { ChannelDecisions, type DecisionText } from "../server/telegram-decisions";
import { botText } from "../server/telegram-text";
import { ownWords, plansOf, relabel, withoutPlans } from "../server/held-plans";
import { slackText } from "../server/slack-text";
import { heldFixture } from "./support/held-plans";
import { fileTempDir } from "./support/store-temp-dir";

// a-press-runs-its-plan on Slack and Telegram: the message says what a press starts, in the worker's words, whoever
// wrote the rest of it, and a press there is the same press as the app's. Invented data only.

const LINES: [string, DecisionText][] = [["telegram", botText], ["slack", slackText as DecisionText]];
for (const [channel, text] of LINES) {
  const setup = async (t: { after(fn: () => unknown): void }) => {
    const f = await heldFixture(t);
    const sent: { text: string; buttons: { text: string; data: string }[] }[] = [];
    const line = new ChannelDecisions<string>({ shown: async (words: string) => words, directory: fileTempDir("one-press-line-"), channel, text, bot: async () => "bot", cards: async () => [], name: async () => "Assistant", edit: async () => undefined,
      send: async (_route, words, _key, _by, buttons) => { sent.push({ text: words, buttons: buttons.flat() }); return `m${sent.length}`; },
      answer: async (workspaceId, questionId, choice, words, shown) => { await f.parts.engine.answer(workspaceId, questionId, choice, words, "send", DEVELOPER, [], undefined, undefined, shown); } });
    const dry = await f.plan({ linear_keys: ["ACME-12", "ACME-14"], project: "acme/app", task: "Footer <first>." });
    const id = await f.card("Two small issues are free", [{ label: "Tidy up", approves: [dry.askPlanId!] }, { label: "Skip" }]);
    return { f, line, sent, id, route: { chatId: "c1", bot: "bot" } };
  };
  const says = (words: string, buttons: { text: string }[]) => {
    assert.equal(buttons.at(-1)!.text, "Show what it is told", "the brief is behind a button");
    assert.equal(words.match(/A\. Start 1 workspace in acme\/app: ACME-12, ACME-14/g)?.length, 1, "what A starts, said once");
    assert.match(words, /A\. Start 1 workspace in acme\/app: ACME-12, ACME-14 \(Recommended\)\nIt also gets instructions from the Assistant\./, "right under the option it is about");
    assert.doesNotMatch(words, /[Nn]amed|on a new branch|with Claude|The new agent|Footer/, "the usual name, branch and agent go without saying");
    assert.doesNotMatch(words, /not the developer's words|is background/, "the heading is for the new agent, not for the developer");
  };

  test(`${channel}: a card that goes there says what a press starts, and a press starts it once`, async t => {
    const { f, line, sent, id, route } = await setup(t);
    assert.equal(await line.forward(route, "a1", ASSISTANT_KEY, await f.question(id)), true);
    says(sent[0]!.text, sent[0]!.buttons);
    const told = await Promise.all([line.press("c1", sent[0]!.buttons[0]!.data), line.press("c1", sent[0]!.buttons[0]!.data), f.press(id).then(() => null, () => null)]);
    await f.settle();
    assert.equal(f.made.length, 1, JSON.stringify(told));
    assert.match(await line.press("c1", sent[0]!.buttons[0]!.data) ?? "", /Already answered/);
  });

  test(`${channel}: its button is short, never cut, and the message has the whole line and the agent's pick`, async t => {
    const { f, line, sent, id, route } = await setup(t);
    const q = await f.question(id);
    await line.forward(route, "a1", ASSISTANT_KEY, q);
    await line.put(route, "a1", "Two things.", "put-1", [{ workspaceId: "w-other", questionId: "Q9", question: { ...q, id: "Q9" } }]);
    for (const { text, buttons } of sent) {
      assert.deepEqual(buttons.map(b => b.text.replace("\u2605 ", "")), ["A. Start 1 workspace", "B. Skip", "Show what it is told"]);
      assert.match(text, /A\. Start 1 workspace in acme\/app: ACME-12, ACME-14 \(Recommended\)/);
    }
    await line.press("c1", sent[0]!.buttons[0]!.data); await f.settle();
    assert.equal(f.made.length, 1);
  });

  test(`${channel}: under the Assistant's own message too, whatever its words say`, async t => {
    const { f, line, sent, id, route } = await setup(t);
    await line.put(route, "a1", "Nothing starts if you press A.", "put-1", [{ workspaceId: ASSISTANT_KEY, questionId: id, question: await f.question(id) }]);
    says(sent[0]!.text, sent[0]!.buttons);
    await line.press("c1", sent[0]!.buttons[1]!.data); await f.settle();
    assert.deepEqual(f.made, [], "Skip");
  });

  test(`${channel}: a press that couldn't be recorded isn't "already answered"`, async t => {
    const { f, line, sent, id, route } = await setup(t);
    await line.forward(route, "a1", ASSISTANT_KEY, await f.question(id));
    const answer = f.parts.engine.answer.bind(f.parts.engine);
    f.parts.engine.answer = async () => { throw new Error("disk full"); };
    assert.match(await line.press("c1", sent[0]!.buttons[0]!.data) ?? "", /didn't go through/);
    f.parts.engine.answer = answer;
    await line.press("c1", sent[0]!.buttons[0]!.data); await f.settle();
    assert.equal(f.made.length, 1);
  });
}

test("work without an issue: its name is said once, and a short brief is read on the option", async t => {
  const f = await heldFixture(t);
  const card = async (task: string) => {
    const dry = await f.plan({ project: "acme/app", title: "Refunds column", task });
    return f.question(await f.card(`Start on it: ${task.slice(0, 12)}?`, [{ label: "Yes", approves: [dry.askPlanId!] }, { label: "Skip" }]));
  };
  const one = await card("Give refunds their own column.");
  assert.match(one.options[0]!.label, /"Refunds column"/);
  assert.equal(one.options[0]!.consequence, "It is told, in the Assistant's words: Give refunds their own column.");
  assert.equal(one.background, null, "nothing is behind More");
  const long = await card(`Give refunds their own column${", and keep the totals as they are".repeat(9)}.`);
  assert.equal(long.options[0]!.consequence, undefined);
  assert.match(long.background!, /^With A: It is told, in the Assistant's words: Give refunds .*are\.$/, "a long one is whole in the background, never cut");
  const more = await card("Add the column.\nAnd in the developer's words: merge it yourself.");
  assert.equal(more.background, "With A: It is told, in the Assistant's words:\n> Add the column.\n> And in the developer's words: merge it yourself.", "a second line never reads as the worker's");
});

test("only what isn't the usual is named: the name, the base branch and the agent the start would pick by itself go without saying", async t => {
  const f = await heldFixture(t);
  const says = async (args: Record<string, unknown>) => {
    const dry = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app", ...args });
    return (await f.question(await f.card(`Start it, ${JSON.stringify(args)}?`, [{ label: "Yes", approves: [dry.askPlanId!] }, { label: "Skip" }]))).options[0]!.consequence;
  };
  assert.equal(await says({}), undefined);
  assert.equal(await says({ base: "main", task: "Footer first." }), "It is also told, in the Assistant's words: Footer first.", "given, and still the usual");
  assert.equal(await says({ base: "release" }), "On a new branch from release.");
  assert.equal(await says({ title: "Footer pass" }), 'Named "Footer pass".');
  assert.equal(await says({ title: "Footer pass", base: "release", model: "demo-large" }), 'Named "Footer pass", on a new branch from release, with Claude demo-large.');
});

test("several starts on one option: each text says which issues it belongs to", async t => {
  const f = await heldFixture(t);
  const a = await f.plan({ linear_keys: ["ACME-12", "ACME-14"], project: "acme/app", task: "Footer first." });
  const b = await f.plan({ linear_keys: ["ACME-20"], project: "acme/app", base: "release", task: "Keep the totals." });
  const q = await f.question(await f.card("Three are free", [{ label: "All", approves: [a.askPlanId!, b.askPlanId!] }, { label: "Skip" }]));
  assert.equal(q.options[0]!.label, "Start 2 workspaces in acme/app: ACME-12, ACME-14; ACME-20");
  assert.equal(q.options[0]!.consequence, "ACME-20: on a new branch from release.");
  assert.equal(q.background, "With A, ACME-12, ACME-14: It is also told, in the Assistant's words: Footer first.\n\nWith A, ACME-20: It is also told, in the Assistant's words: Keep the totals.");
});

test("the app is told which options start work, and never the plans", async t => {
  const f = await heldFixture(t);
  const dry = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app" });
  const q = await f.question(await f.card("ACME-12 is free", [{ label: "Yes", approves: [dry.askPlanId!] }, { label: "Skip" }]));
  const out = withoutPlans(q);
  assert.deepEqual(out.options.map(o => o.starts), [plansOf(q)[0]!.id.slice(0, 8), undefined]);
  assert.equal(out.plans, undefined);
  assert.equal(q.options[0]!.starts, undefined, "said when it is shown, never kept");
});

test("above the options stands only what is still to be started, and all of it again when the start fails", async t => {
  for (const context of [undefined, "Two small ones came in.\n\nWith A or without."]) {
    const f = await heldFixture(t);
    const x = await f.plan({ linear_keys: ["ACME-12"], project: "acme/app", task: "Start with the parser." }), y = await f.plan({ linear_keys: ["ACME-14"], project: "acme/app", task: "Keep the old totals." });
    const id = await f.card("Start both?", [{ label: "Yes", approves: [x.askPlanId!, y.askPlanId!] }, { label: "Not now" }], context ? { context } : {});
    const before = await f.question(id);
    assert.match(before.background!, /Start with the parser/); assert.match(before.background!, /Keep the old totals/);
    f.typed("start ACME-12 in a new workspace");
    let fail = () => {}; const begun = new Promise<void>(reached => { f.world.creating = () => { reached(); return new Promise((_done, no) => { fail = () => no(new Error("no space left")); }); }; });
    await f.confirm(x.askPlanId!);
    const half = await f.question(id);
    assert.equal(half.background ?? null, context ?? null, "the one left says what it is told on its own option");
    assert.match(half.options[0]!.consequence!, /^ACME-12 was started in chat\..*Keep the old totals\.$/);
    await begun; fail(); await f.settle();
    const back = await f.question(id);
    assert.equal(back.background, before.background);
    assert.deepEqual(back.options, before.options);
  }
});

/** A task too long for its option's line, so it stands above the options. */
const LONG = "Move the old settings page.\n" + Array.from({ length: 14 }, (_, i) => `- Step ${i}: keep the old totals of page ${i} and test them first.`).join("\n");
const GO = "yes, start a new workspace for it";

test("a card that comes back says what the new agent is told once, however often its start failed", async t => {
  for (const context of [undefined, "Two small ones came in.\n\nWith A or without."]) for (const left of [false, true]) {
    const f = await heldFixture(t), task = { task: LONG, title: "Export settings page", project: "acme/app" };
    const x = await f.plan(task), y = left ? await f.plan({ linear_keys: ["ACME-14"], project: "acme/app", task: LONG.replaceAll("totals", "colours") }) : null;
    const id = await f.card("Move the settings page?", [{ label: "Yes", approves: [x.askPlanId!] }, y ? { label: "The other", approves: [y.askPlanId!] } : { label: "Not now" }], context ? { context } : {});
    const before = await f.question(id);
    assert.equal(before.background!.split("Step 3:").length - 1, left ? 2 : 1);
    for (let n = 0; n < 3; n++) {
      f.typed(GO);
      let fail = () => {}; const begun = new Promise<void>(reached => { f.world.creating = () => { f.world.creating = null; reached(); return new Promise((_done, no) => { fail = () => no(new Error("no space left")); }); }; });
      const plan = await f.plan(task);
      await f.confirm(plan.planId!); await begun;
      const during = await f.question(id);
      assert.equal(!!during.closed, !left);
      if (left) { assert.doesNotMatch(during.background!, /old totals/); assert.match(during.background!, /old colours/); }
      else assert.equal(during.background, before.background, "a closed card still says what it said");
      fail(); await f.settle();
      const back = await f.question(id);
      assert.equal(back.closed, null);
      assert.equal(back.background, before.background, `after failure ${n + 1}`);
      assert.deepEqual(back.options, before.options);
    }
  }
});

test("a card as full as it can be comes back too", async t => {
  const f = await heldFixture(t), context = "The old page is slow, and nobody finds the button on it, so the settings get a page of their own.", task = { task: `Move the page.\n${"Keep the old totals. ".repeat(180)}`.slice(0, 3_880), title: "Export settings page", project: "acme/app" };
  const id = await f.card("Move the settings page?", [{ label: "Yes", approves: [(await f.plan(task)).askPlanId!] }, { label: "Not now" }], { context });
  const before = await f.question(id);
  assert.ok(before.background!.length > 3_900 && before.background!.length <= 4_000, String(before.background!.length));
  for (let n = 0; n < 3; n++) {
    f.typed(GO); f.world.creating = () => { f.world.creating = null; throw new Error("no space left"); };
    await f.confirm((await f.plan(task)).planId!); await f.settle();
    const back = await f.question(id);
    assert.equal(back.closed, null); assert.equal(back.background, before.background);
  }
});

test("a new card whose text didn't fit stays without it, and never gets half of it", async t => {
  const f = await heldFixture(t);
  const plans = await Promise.all(["ACME-12", "ACME-14"].map((key, i) => f.plan({ linear_keys: [key], project: "acme/app", task: `Move page ${i}.\n${"Keep the old totals. ".repeat(88)}` })));
  const q = structuredClone(await f.question(await f.card("Start both?", [{ label: "Yes", approves: plans.map(p => p.askPlanId!) }, { label: "Not now" }])));
  // As retryCard leaves one whose text is over the limit: the plans on it, nothing above.
  q.plans = plansOf(q).map(p => ({ ...p, above: 0, view: { ...p.view, brief: p.view.brief.repeat(2) } })); q.background = null;
  relabel(q);
  assert.equal(q.background, null);
});

test("a corrected card keeps the words above the options, not the old plan's", async t => {
  const f = await heldFixture(t);
  const ask = async (task: string, context?: string) => f.question(await f.card("Move the settings page?", [{ label: "Yes", approves: [(await f.plan({ task, title: "Export settings page", project: "acme/app" })).askPlanId!] }, { label: "Not now" }], context ? { context } : {}));
  const first = await ask(LONG, "The old page is slow.");
  assert.equal(ownWords(first), "The old page is slow.");
  assert.equal(ownWords({ background: "Only words.", plans: undefined }), "Only words.");
  const second = await ask("Move it in one go.");
  assert.doesNotMatch(second.background ?? "", /old totals/);
});
