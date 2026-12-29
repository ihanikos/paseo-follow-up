import test from "node:test";
import assert from "node:assert/strict";
import { Handoffs, type HandoffsOptions } from "../server/handoffs";
import { slackText } from "../server/slack-text";
import { botText } from "../server/telegram-text";
import { tempDir } from "./support/store-temp-dir";

// the-start-is-said-where-they-asked: a start asked for on a line is said there by Follow-up, once, with its Undo. Invented data only.

const NOW = Date.parse("2026-11-23T09:00:00.000Z");
const SLACK = { channel: "slack" as const, thread: "1700000000.000100" };

async function fixture(t: { after(fn: () => unknown): void }, say: HandoffsOptions["say"] = async () => ({ chat: "D1", message: "1700000009.000100" })) {
  const directory = await tempDir(t as never, "said-"), told: string[] = [], said: unknown[] = [], resaid: unknown[] = [];
  const make = () => new Handoffs({ directory, now: () => NOW, tell: async text => { told.push(text); }, link: async id => `https://example.com/${id}`, /* Paseo's own name for new work, until its naming is done: the first message, cut at a length. */ name: async () => "Write the importer fixtures and che",
    say: async (...args) => { said.push(args); return say!(...args); }, resay: async (...args) => { resaid.push(args); } });
  return { make, told, said, resaid };
}
const start = { dispatchId: "d-1", title: "Importer", origin: SLACK, startOnly: true as const };
const made = { dispatchId: "d-1", workspaceId: "w-1", agentId: "a-1" };

test("said once, in the thread they asked in, also after a restart; the Assistant isn't told as well", async t => {
  const f = await fixture(t);
  await f.make().started(start);
  assert.deepEqual(f.said, [], "nothing runs yet");
  const h = f.make();
  assert.deepEqual(await h.saidOn("d-1"), SLACK);
  await h.created(made); await h.created(made); await f.make().created(made);
  assert.deepEqual(f.said, [[SLACK, { name: "Importer", link: "https://example.com/w-1", undo: "d-1" }, "handoff:d-1:started"]]);
  assert.deepEqual(f.told, []);
  // Work with a PR isn't handed over: its questions and Done go their usual way.
  await h.asked("w-1", [{ id: "Q1", title: "Which one?" }]); await h.done("w-1", "All of it.");
  assert.deepEqual([f.told, await h.originOf("w-1")], [[], null]);
});

test("undone from anywhere, its line says so; the button works only where the line stands", async t => {
  const f = await fixture(t), h = f.make();
  await h.started(start); await h.created(made);
  assert.deepEqual([await h.pressedIn("D1", "d-1"), await h.pressedIn("D2", "d-1"), await h.pressedIn("D1", "d-2")], [true, false, false]);
  await f.make().undone("d-1", "Its agent is stopped. The workspace stays: it has 1 changed file.");
  assert.deepEqual(f.resaid, [[SLACK, { chat: "D1", message: "1700000009.000100" }, { name: "Importer", kept: "Its agent is stopped. The workspace stays: it has 1 changed file." }]]);
  await h.undone("d-9", null);
  assert.equal(f.resaid.length, 1, "a start nobody asked for on a line has none");
});

for (const [what, say] of [["can't be said there", async () => null], ["fails", async () => { throw new Error("no answer"); }]] as const) test(`when it ${what}, the Assistant is told instead`, async t => {
  const f = await fixture(t, say), h = f.make();
  await h.started(start); await h.created(made);
  assert.equal(f.told.length, 1);
  assert.match(f.told[0]!, /on Slack with slack_send and thread "1700000000\.000100"/);
  assert.equal(await h.pressedIn("D1", "d-1"), false);
});

test("big work handed over keeps the place its claim knew, and is still followed", async t => {
  const f = await fixture(t), h = f.make();
  await h.started(start); await h.started({ dispatchId: "d-1", title: "Importer", origin: null }); await h.created(made);
  assert.equal(f.said.length, 1);
  assert.deepEqual(await h.originOf("w-1"), SLACK);
  await h.done("w-1", "All of it.");
  assert.equal(f.told.length, 1);
});

test("the words on both lines: a name is text, never markup", () => {
  assert.equal(slackText.started("Fix <a> | b", "https://example.com/w"), "Started <https://example.com/w|Fix &lt;a&gt; / b>. You can undo it for an hour.");
  assert.equal(botText.started("Fix <a>", null), "Started <b>Fix &lt;a&gt;</b>. You can undo it for an hour.");
  assert.equal(slackText.undone("Fix it", null), "Undone: *Fix it*. Its workspace is archived.");
  assert.equal(botText.undone("Fix it", "The workspace stays: it has 1 changed file."), "Undone: <b>Fix it</b>. The workspace stays: it has 1 changed file.");
});
