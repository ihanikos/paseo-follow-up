import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentActor } from "../shared/actor";
import { ASSISTANT_KEY } from "../shared/model";
import type { Question } from "../shared/questions";
import { afterRefusal } from "../shared/row-chips";
import { plansOf, withoutPlans } from "../server/held-plans";
import { ChannelDecisions, type DecisionText } from "../server/telegram-decisions";
import { botText } from "../server/telegram-text";
import { slackText } from "../server/slack-text";
import { heldFixture } from "./support/held-plans";
import { fileTempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

// a-press-runs-its-plan: a press starts at most what the message or the card it was made on showed. Stand-ins for both
// lines; invented data only.

type F = Awaited<ReturnType<typeof heldFixture>>;
const SKIP = { label: "Leave it" }, GO = "yes, start a new workspace for it";
const LINES: [string, DecisionText][] = [["telegram", botText], ["slack", slackText as DecisionText]];

function lineOf(f: F, channel: string, text: DecisionText) {
  const sent: { words: string; key: string; to: unknown; buttons: { text: string; data: string }[] }[] = [], edits: { id: string; words: string }[] = [], directory = fileTempDir("only-shown-"), state = { down: false };
  const open = () => new ChannelDecisions<string>({ shown: async (words: string) => words, directory, channel, text, bot: async () => "bot", cards: async () => [], name: async () => "Assistant", edit: async (_chat, id, words) => { edits.push({ id, words }); },
    ...(channel === "slack" ? { threadOf: (route, id) => route.replyTo ?? id } : {}),
    send: async (route, words, key, _by, buttons) => { if (state.down) throw new Error("the line is down"); const at = sent.findIndex(s => s.key === key); return `m${at >= 0 ? at + 1 : sent.push({ words, key, to: route.replyTo ?? null, buttons: buttons.flat() })}`; },
    answer: async (_w, id, choice, words, shown) => { await f.press(id, choice, words, undefined, [], shown); } });
  const l = { line: open(), sent, edits, state, file: join(directory, "decisions.json"), reopen: () => { l.line = open(); },
    route: { chatId: "c1", bot: "bot", replyTo: channel === "slack" ? "root" : null },
    seen: async () => l.line.questionsChanged([{ id: ASSISTANT_KEY, questions: await f.questions() }]),
    forward: (q: Question, again?: boolean) => l.line.forward(l.route, "a1", ASSISTANT_KEY, q, again),
    press: (n: number, b = 0) => l.line.press("c1", sent[n]!.buttons[b]!.data) };
  return l;
}
/** Starts in chat that hang until told to fail. */
function gates(f: F) {
  const no: ((e: Error) => void)[] = [];
  f.world.creating = () => new Promise((_done, fail) => { no.push(fail); });
  return { no, begun: (n: number) => until(() => no.length >= n), fail: (n: number) => no[n]!(new Error("no space left")) };
}
/** A card that offers two starts, one of them begun in chat, and what the line shows by then. */
async function halfStarted(f: F) {
  const [a, b] = [await f.plan({ linear_keys: ["ACME-12"], project: "acme/app" }), await f.plan({ linear_keys: ["ACME-14"], project: "acme/app" })];
  const id = await f.card("Start both?", [{ label: "Yes", approves: [a.askPlanId!, b.askPlanId!] }, SKIP]), g = gates(f);
  f.asks("start ACME-12 in a new workspace"); await f.confirm(a.askPlanId!); await g.begun(1);
  return { id, back: async () => { g.fail(0); await until(async () => (await f.states(id)).every(s => s === "held")); f.world.creating = null; } };
}
const STALE = /has changed since, so nothing was done\. It was sent again as it is now\./;

for (const [channel, text] of LINES) {
  test(`${channel}: under the Assistant's words, a start that came back since isn't started by the old message`, async t => {
    const f = await heldFixture(t), l = lineOf(f, channel, text), { id, back } = await halfStarted(f);
    await l.line.put(l.route, "a1", "ACME-14 is left. Start it?", "k1", [{ workspaceId: ASSISTANT_KEY, questionId: id, question: await f.question(id) }]);
    assert.equal(l.sent[0]!.buttons[0]!.text, "A. Start 1 workspace");
    await back(); await l.seen();
    assert.match(await l.press(0) ?? "", STALE); await f.settle();
    assert.deepEqual([f.made.length, (await f.question(id)).answer], [0, null], "nothing started, and the card is still open");
    assert.equal(l.sent.length, 2, "sent again");
    assert.match(l.sent[1]!.words, /Start 2 workspaces in acme\/app: ACME-12, ACME-14/);
    assert.match(l.edits.at(-1)!.words, /ACME-14 is left[\s\S]*This card has changed since, so nothing is done from here\. It was sent again as it is now\.$/);
    assert.match(await l.press(0) ?? "", STALE, "the old one again: the same words");
    assert.equal(l.sent.length, 2, "and once is enough");
    await l.press(1); await f.settle();
    assert.equal(f.made.length, 2);
  });

  test(`${channel}: two starts in chat fail one after the other: the message of the first starts nothing after the second`, async t => {
    const f = await heldFixture(t), l = lineOf(f, channel, text);
    const [a, b] = [await f.plan({ linear_keys: ["ACME-12"], project: "acme/app" }), await f.plan({ linear_keys: ["ACME-14"], project: "acme/app" })];
    const id = await f.card("Start both?", [{ label: "Yes", approves: [a.askPlanId!, b.askPlanId!] }, SKIP]); await l.forward(await f.question(id));
    const g = gates(f); f.asks("start ACME-12 and ACME-14 in new workspaces");
    await f.confirm(a.askPlanId!); await g.begun(1); await f.confirm(b.askPlanId!); await g.begun(2); await l.seen();
    g.fail(0); await until(() => f.reopened.length === 1); await l.forward(await f.question(id), true);
    assert.match(l.sent[1]!.words, /Start 1 workspace in acme\/app: ACME-12\b/);
    g.fail(1); await until(async () => (await f.states(id)).every(s => s === "held")); await l.seen(); f.world.creating = null;
    assert.match(await l.press(1) ?? "", STALE); await f.settle();
    assert.equal(f.made.length, 0);
    assert.match(l.sent[2]!.words, /Start 2 workspaces in acme\/app: ACME-12, ACME-14/);
    await l.press(2); await f.settle();
    assert.equal(f.made.length, 2);
  });

  test(`${channel}: fewer starts than the message showed is fine`, async t => {
    const f = await heldFixture(t), l = lineOf(f, channel, text);
    const [a, b] = [await f.plan({ linear_keys: ["ACME-12"], project: "acme/app" }), await f.plan({ linear_keys: ["ACME-14"], project: "acme/app" })];
    const id = await f.card("Start both?", [{ label: "Yes", approves: [a.askPlanId!, b.askPlanId!] }, SKIP]); await l.forward(await f.question(id));
    f.asks("start ACME-12 in a new workspace"); await f.confirm(a.askPlanId!); await f.settle();
    await l.press(0); await f.settle();
    assert.equal(f.made.length, 2, "each once"); assert.equal(l.sent.length, 1);
  });

  test(`${channel}: a letter typed under it starts no more than the message showed either`, async t => {
    const f = await heldFixture(t), l = lineOf(f, channel, text), { id, back } = await halfStarted(f), reply = channel === "slack" ? "root" : "m1";
    await l.forward(await f.question(id)); await back();
    assert.equal(await l.line.claims("c1", reply, "a"), true);
    assert.match(await l.line.typed("c1", reply, "a") ?? "", STALE); await f.settle();
    assert.equal(l.sent.length, 2);
    // Typed twice, or before the new one was read: still nothing.
    assert.equal(await l.line.claims("c1", reply, "a"), true);
    assert.match(await l.line.typed("c1", reply, "a") ?? "", /changed since/); await f.settle();
    if (channel === "telegram") assert.match(await l.line.typed("c1", null, "a") ?? "", /changed since/);
    await f.settle();
    assert.equal(f.made.length, 0);
    if (channel === "telegram") assert.equal(await l.line.typed("c1", "m2", "a"), null); else await l.press(1);
    await f.settle();
    assert.equal(f.made.length, 2, "on the new one it counts");
  });

  test(`${channel}: when the card can't go out again, the old message stays and says so; the next press tries again`, async t => {
    const f = await heldFixture(t), l = lineOf(f, channel, text), { id, back } = await halfStarted(f);
    await l.forward(await f.question(id)); await back();
    l.state.down = true;
    assert.match(await l.press(0) ?? "", /nothing was done\. It couldn't be sent again: open it in Paseo\./);
    assert.deepEqual([l.edits.length, l.sent.length], [0, 1]);
    l.state.down = false;
    assert.match(await l.press(0) ?? "", STALE);
    assert.equal(l.sent.length, 2); await f.settle();
    assert.equal(f.made.length, 0);
  });

  test(`${channel}: a message from before it kept what it showed starts only what it says`, async t => {
    for (const changes of [false, true]) {
      const f = await heldFixture(t), l = lineOf(f, channel, text), { id, back } = await halfStarted(f);
      await l.forward(await f.question(id));
      const old = JSON.parse(await readFile(l.file, "utf8")) as { open: { options: { starts?: string }[] }[] };
      for (const x of old.open) for (const o of x.options) delete o.starts;
      await writeFile(l.file, JSON.stringify(old)); l.reopen();
      if (changes) await back(); else f.world.creating = null;
      const told = await l.press(0);
      if (changes) { assert.match(told ?? "", STALE); assert.equal(l.sent.length, 2); await f.settle(); assert.equal(f.made.length, 0); }
      else { await until(() => f.made.length === 1); assert.match(f.made[0]!.prompt, /ACME-14/); assert.equal(l.sent.length, 1); }
    }
  });

  test(`${channel}: a start refused after its claim: the card goes out again, and its old message starts nothing`, async t => {
    for (const saw of [true, false]) {
      const f = await heldFixture(t), l = lineOf(f, channel, text), work = { task: "Give the export a refunds column.", title: "Refunds column", project: "acme/app" };
      const id = await f.card("Start on the refunds column?", [{ label: "Yes", approves: [(await f.plan(work)).askPlanId!] }, SKIP]);
      await l.forward(await f.question(id)); f.asks(GO);
      const dry = await f.plan({ ...work, task: `${work.task} Test it.` });
      const store = (f.parts.dispatch as unknown as { d: { store: { mutate: unknown } } }).d.store, was = store.mutate;
      store.mutate = async () => { store.mutate = was; if (saw) await l.seen(); throw new Error("disk full"); };
      await assert.rejects(f.confirm(dry.planId!), /disk full/); await f.settle();
      assert.equal(f.reopened.length, 1, "the card that came back is handed on"); assert.equal((await f.question(id)).closed, null);
      assert.equal(f.noticed.length, 0, "the tool's own reply said it");
      const last = await l.line.lastOf(ASSISTANT_KEY, id);
      assert.deepEqual(last!.route, { ...l.route, asks: [{ workspaceId: ASSISTANT_KEY, questionId: id }] }, "where its message is, in its thread, and which card it is");
      assert.equal(await l.line.forward(last!.route, "a1", ASSISTANT_KEY, await f.question(id), true), true);
      assert.equal(l.sent[1]!.to, l.route.replyTo);
      await l.seen();
      assert.equal(l.edits.length, saw ? 2 : 1, "one end for the old message, and a line that saw the card close corrects it");
      assert.match(l.edits.at(-1)!.words, /sent again as it is now\.$/); if (saw) assert.match(l.edits[0]!.words, /Closed in Paseo\.$/);
      await l.press(0); await f.settle();
      assert.equal(f.made.length, 0);
      await Promise.all([l.press(1), l.press(1)]); await f.settle();
      assert.equal(f.made.length, 1);
    }
  });
}

for (const [channel, text] of LINES) test(`${channel}: the card in two places: one gets it as it is now, the other says it is in Paseo`, async t => {
  const f = await heldFixture(t), l = lineOf(f, channel, text), { id, back } = await halfStarted(f);
  const places = channel === "slack" ? [{ chatId: "c1", bot: "bot", replyTo: "r1" }, { chatId: "c1", bot: "bot", replyTo: "r2" }] : [{ chatId: "c1", bot: "bot" }, { chatId: "c2", bot: "bot" }];
  for (const [i, to] of places.entries()) await l.line.put(to, "a1", `Place ${i}?`, `k${i}`, [{ workspaceId: ASSISTANT_KEY, questionId: id, question: await f.question(id) }]);
  await back();
  assert.match(await l.press(0) ?? "", STALE);
  const other = () => l.line.press(places[1]!.chatId, l.sent[1]!.buttons[0]!.data);
  for (let n = 0; n < 2; n++) assert.equal(await other(), "That card has changed since, so nothing was done. Open it in Paseo.");
  await f.settle();
  assert.deepEqual([l.sent.length, f.made.length], [3, 0]); if (channel === "slack") assert.equal(l.sent[2]!.to, "r1");
  const ends = (id: string) => l.edits.findLast(e => e.id === id)!.words.split("\n").at(-1);
  assert.equal(ends("m1"), "This card has changed since, so nothing is done from here. It was sent again as it is now.");
  assert.equal(ends("m2"), "This card has changed since, so nothing is done from here. It is in Paseo as it is now.");
});

test("the app: a press refused because the card changed offers Open, never the same press again", async t => {
  const f = await heldFixture(t), { id, back } = await halfStarted(f), drawn = withoutPlans(await f.question(id)).options[0]!.starts; await back();
  const refused = await f.press(id, "A", undefined, undefined, [], { starts: drawn }).then(() => null, (e: Error) => e), lost = new Error("Timed out");
  assert.ok(refused);
  const toasts = await import("../client/toast-store"); toasts.hosts.push(99);
  try {
    for (const [error, offers] of [[refused, ["Open"]], [lost, ["Retry", "Open"]]] as const) {
      await toasts.runAction({ label: "Answer to Q1", run: () => Promise.reject(error), success: null, failure: "Q1 not sent", open: () => undefined });
      assert.deepEqual(toasts.toastsNow().at(-1)!.actions!.map(a => a.label), offers);
    }
  } finally { toasts.hosts.splice(toasts.hosts.indexOf(99), 1); for (const x of toasts.toastsNow()) toasts.dismissToast(x.id); }
  assert.deepEqual([afterRefusal(refused, { retry: 1, open: 2 }), afterRefusal(lost, { retry: 1, open: 2 })], [{ open: 2 }, { retry: 1 }], "a row's chips too");
});

test("nothing goes back to a line it never went to", async t => {
  const f = await heldFixture(t), l = lineOf(f, "slack", slackText as DecisionText);
  const { id } = await halfStarted(f);
  assert.equal(await l.line.lastOf(ASSISTANT_KEY, id), null);
});

test("the app: a press sends what the card showed, and starts nothing when the card starts more by then, or when it doesn't say", async t => {
  const f = await heldFixture(t), { id, back } = await halfStarted(f), shows = async () => withoutPlans(await f.question(id)).options[0]!.starts;
  const drawn = await shows(); assert.ok(drawn); await back();
  const now = await shows(); assert.equal(now!.split(",").length, 2);
  for (const shown of [{ starts: drawn }, {}]) {
    await assert.rejects(f.press(id, "A", undefined, undefined, [], shown), /changed since you saw it, so nothing was done\. Look at what it does now/);
    await assert.rejects(f.press(id, "A", "use the small fixture", undefined, [], shown), /nothing was done/, "with a note it would approve them");
  }
  assert.equal((await f.question(id)).answer, null); await f.settle(); assert.equal(f.made.length, 0);
  assert.equal((await f.press(id, "A", undefined, undefined, [], { starts: now })).question.answer?.choice, "A"); await f.settle();
  assert.equal(f.made.length, 2);
});

test("the app: an option that starts nothing needs no word of it, and neither does another agent's answer, which starts nothing", async t => {
  const f = await heldFixture(t);
  for (const [choice, actor] of [["B", undefined], ["A", agentActor("a9", "Helper")]] as const) {
    const id = await f.card(`Start ACME-12 (${choice})?`, [{ label: "Yes", approves: [(await f.plan({ linear_keys: ["ACME-12"], project: "acme/app", task: `For ${choice}.` })).askPlanId!] }, SKIP]);
    assert.equal((await f.press(id, choice, undefined, actor, [], {})).question.answer?.choice, choice);
  }
  await f.settle(); assert.equal(f.made.length, 0);
});

test("twelve on one option, eleven of them started: what the last agent is told is whole", async t => {
  const f = await heldFixture(t), ids: string[] = [];
  for (let i = 0; i < 12; i++) ids.push((await f.plan({ linear_keys: [`ACME-${10 + i}`], project: "acme/app", task: `Page ${i}. ${"Keep the old totals there. ".repeat(8)}Never delete page ${i}.` })).askPlanId!);
  const id = await f.card("Start them all?", [{ label: "Yes", approves: ids }, SKIP]);
  for (let i = 0; i < 11; i++) { f.asks(`start ACME-${10 + i} in a new workspace`); await f.confirm(ids[i]!); await f.settle(); }
  const q = await f.question(id), last = plansOf(q).find(p => p.state === "held")!;
  assert.ok(q.options[0]!.consequence!.endsWith(last.view.brief), q.options[0]!.consequence);
  assert.ok(q.options[0]!.consequence!.length <= 600);
  assert.match(q.options[0]!.consequence!, /^ACME-10 was started in chat\./);
});

test("a failed press whose text no card can hold offers to plan it again, never a start it can't say", async t => {
  const f = await heldFixture(t), task = `Move the page.\n${"Keep the old totals. ".repeat(180)}`.slice(0, 3_880);
  const id = await f.card("Move the settings page?", [{ label: "Yes", approves: [(await f.plan({ task, title: "Export settings page", project: "acme/app" })).askPlanId!] }, SKIP]);
  await f.press(id, "A", "Mind the footer. ".repeat(20)); await f.settle();
  f.world.creating = () => { f.world.creating = null; throw new Error("no space left"); };
  await f.confirm(plansOf(await f.question(id))[0]!.id).catch(() => undefined); await f.settle();
  const next = (await f.questions()).at(-1)!;
  assert.notEqual(next.id, id);
  assert.equal(next.options[0]!.label, "Plan it again"); assert.equal(next.plans, undefined);
});
