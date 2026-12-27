import test from "node:test";
import assert from "node:assert/strict";
import { DEVELOPER } from "../shared/actor";
import { ASSISTANT_KEY } from "../shared/model";
import { ChannelDecisions, type DecisionText } from "../server/telegram-decisions";
import { botText } from "../server/telegram-text";
import { withoutPlans } from "../server/held-plans";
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
    const line = new ChannelDecisions<string>({ directory: fileTempDir("one-press-line-"), channel, text, bot: async () => "bot", cards: async () => [], name: async () => "Assistant", edit: async () => undefined,
      send: async (_route, words, _key, _by, buttons) => { sent.push({ text: words, buttons: buttons.flat() }); return `m${sent.length}`; },
      answer: async (workspaceId, questionId, choice, words) => { await f.parts.engine.answer(workspaceId, questionId, choice, words, "send", DEVELOPER); } });
    const dry = await f.plan({ linear_keys: ["ACME-12", "ACME-14"], project: "acme/app", task: "Footer <first>." });
    const id = await f.card("Two small issues are free", [{ label: "Tidy up", approves: [dry.askPlanId!] }, { label: "Skip" }]);
    return { f, line, sent, id, route: { chatId: "c1", bot: "bot" } };
  };
  const says = (words: string) => {
    assert.equal(words.match(/A\. Start 1 workspace in acme\/app: ACME-12, ACME-14/g)?.length, 1, "what A starts, said once");
    assert.match(words, /A\. Start 1 workspace in acme\/app: ACME-12, ACME-14 \(Recommended\)\nIt is also told, in the Assistant's words: Footer/, "right under the option it is about");
    assert.doesNotMatch(words, /[Nn]amed|on a new branch|with Claude|The new agent/, "the usual name, branch and agent go without saying");
    assert.doesNotMatch(words, /not the developer's words|is background/, "the heading is for the new agent, not for the developer");
    assert.match(words, /Footer &lt;first&gt;\./, "the brief too, as text");
  };

  test(`${channel}: a card that goes there says what a press starts, and a press starts it once`, async t => {
    const { f, line, sent, id, route } = await setup(t);
    assert.equal(await line.forward(route, "a1", ASSISTANT_KEY, await f.question(id)), true);
    says(sent[0]!.text);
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
      assert.deepEqual(buttons.map(b => b.text), ["A. Start 1 workspace", "B. Skip"]);
      assert.match(text, /A\. Start 1 workspace in acme\/app: ACME-12, ACME-14 \(Recommended\)/);
    }
    await line.press("c1", sent[0]!.buttons[0]!.data); await f.settle();
    assert.equal(f.made.length, 1);
  });

  test(`${channel}: under the Assistant's own message too, whatever its words say`, async t => {
    const { f, line, sent, id, route } = await setup(t);
    await line.put(route, "a1", "Nothing starts if you press A.", "put-1", [{ workspaceId: ASSISTANT_KEY, questionId: id, question: await f.question(id) }]);
    says(sent[0]!.text);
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
  assert.deepEqual(out.options.map(o => o.starts), [true, undefined]);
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
