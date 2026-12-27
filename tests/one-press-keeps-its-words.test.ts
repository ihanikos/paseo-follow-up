import test from "node:test";
import assert from "node:assert/strict";
import { ASSISTANT_KEY } from "../shared/model";
import { CHAT_FAILED, cameBack } from "../shared/questions";
import { ownWords, plansOf } from "../server/held-plans";
import { ChannelDecisions } from "../server/telegram-decisions";
import { slackText } from "../server/slack-text";
import { heldFixture } from "./support/held-plans";
import { fileTempDir } from "./support/store-temp-dir";

// a-press-runs-its-plan: what the Assistant wrote on a card stays on it when the card is asked again with another plan,
// and when it comes back with a reason. Invented data only.

type F = Awaited<ReturnType<typeof heldFixture>>;
const SKIP = { label: "Leave it" }, WORDS = "The old page is slow.\n\nNobody finds the button on it.", TITLE = "Export settings page";
const SHORT = "Move it in one go.", LONG = "Move the old settings page.\n" + Array.from({ length: 14 }, (_, i) => `- Step ${i}: keep the old totals of page ${i} and test them first.`).join("\n");
const plan = async (f: F, task: string) => { const d = await f.plan({ task, title: TITLE, project: "acme/app" }); return d.askPlanId ?? d.planId!; };
const ask = async (f: F, task: string, context?: string, question = "Move the settings page?") => f.card(question, [{ label: "Yes", approves: [await plan(f, task)] }, SKIP], context ? { context } : {});
async function fails(f: F, task: string, error = "no space left") {
  f.typed("yes, start a new workspace for it"); f.world.creating = () => { f.world.creating = null; throw new Error(error); };
  await f.confirm(await plan(f, task)); await f.settle();
}

test("asked again with another plan and no context: the Assistant's own words stay, and only the new plan's stand under them", async t => {
  for (const [one, two] of [[LONG, SHORT], [SHORT, LONG], [LONG, `${LONG}\n- And the footer.`], [SHORT, `${SHORT} Test it.`]] as const) for (const back of [false, true]) {
    const f = await heldFixture(t), first = await ask(f, one, WORDS);
    if (back) await fails(f, one);
    const id = await ask(f, two), q = await f.question(id);
    assert.notEqual(id, first); assert.ok((await f.question(first)).closed, "one card about it");
    assert.equal(ownWords(q), WORDS); assert.ok(q.background!.startsWith(WORDS));
    const brief = plansOf(q)[0]!.view.brief, all = `${q.options[0]!.consequence ?? ""}\n${q.background}`;
    assert.equal(all.split(brief).length, 2, "what the new agent is told, once"); assert.equal(/Step 3:/.test(all), /Step 3:/.test(two));
    assert.equal(cameBack(q), null, "the reason was about the old one");
    // And again, and after a failure of its own.
    await fails(f, two); assert.equal((await f.question(id)).background, q.background);
  }
});

test("asked again with words of its own: only those", async t => {
  const f = await heldFixture(t); await ask(f, LONG, WORDS);
  const q = await f.question(await ask(f, SHORT, "It is quick now."));
  assert.equal(q.background, "It is quick now.");
});

test("a long question stays whole when its card comes back: the reason gives way, however often", async t => {
  for (const length of [60, 1500, 1880, 1920, 1960, 2000]) {
    const f = await heldFixture(t), end = " LASTWORD?", question = `Move it? ${"The export has many pages. ".repeat(80)}`.slice(0, length - end.length).trimEnd().padEnd(length - end.length, ".") + end;
    const id = await ask(f, LONG, WORDS, question), before = await f.question(id);
    assert.equal(before.question, question);
    for (const error of ["no space left on the disk of this machine, ".repeat(6), "git failed\nfatal: no space\nhint: free some"]) {
      await fails(f, LONG, error);
      const q = await f.question(id);
      assert.equal(q.closed, null); assert.ok(q.question.length <= 2000 && (q.background ?? "").length <= 4000);
      assert.ok(q.question.endsWith(question), `${length}: whole`);
      assert.match(cameBack(q)!, error.startsWith("git") ? /^The start in chat failed: git failed/ : /^The start in chat failed: no space left/);
      assert.equal(`${q.question}\n${q.background}`.split(CHAT_FAILED).length, 2, "one reason, the last one");
      assert.equal(ownWords(q), WORDS); assert.ok(q.background!.endsWith(before.background!), "the text above the options is the same");
      const sent: string[] = [], line = new ChannelDecisions<string>({ directory: fileTempDir("keeps-words-"), channel: "slack", text: slackText, bot: async () => "bot", cards: async () => [], name: async () => "Assistant", edit: async () => undefined, answer: async () => undefined, send: async (_r, words) => { sent.push(words); return "m1"; } });
      await line.forward({ chatId: "c1", bot: "bot" }, "a1", ASSISTANT_KEY, q, true);
      assert.equal(sent[0]!.split(CHAT_FAILED).length, 2, "a chat message says it once too"); assert.match(sent[0]!, /LASTWORD\?/);
    }
    await f.press(id); await f.settle(); assert.equal(f.made.length, 1);
  }
});
