// The chat lines with a real Assistant and a real agent (everything-goes-to-the-assistant, docs/testing.md): an isolated
// Paseo whose Slack and Telegram are the tests' local fakes. On each line the developer writes, the Assistant answers, a
// workspace's agent then writes there itself, and the developer replies to it. The reply must reach the Assistant with the
// thread and what the agent said, and the Assistant must pass it on to that agent. Then the developer asks something only
// the agent knows, with another message after it: the agent's answer must reach the Assistant, and the Assistant must
// say it in its own words where it was asked (answers-come-back-to-the-assistant), on each line and in its Paseo chat. Last, an
// agent it asked needs the developer to decide: the Assistant must put that in its own words and pass the decision itself, so
// a button per option is under its message, and a press records the answer (buttons-under-the-assistants-message). Nothing here reaches the real Slack or
// Telegram, and every name, id and token is invented.
//   HARNESS_PASEO=system ~/paseo-harness/tools/harness-slot node scripts/check-lines.mjs [--pack <tgz>] [--model sonnet]
//     [--only slack|telegram] [--just decisions] --out <dir>
import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { waitUntil } from "./harness.mjs";
import { arg, client, daemon, home, idle, items, log, pluginId, refresh, report, root, runChecks, turn } from "./agent-check-harness.mjs";
import { dmEvent, fakeSlack, pressPayload } from "../tests/support/fake-slack.ts";
import { fakeTelegram } from "../tests/support/fake-telegram.ts";

const model = arg("--model", "sonnet"), only = arg("--only", null), just = arg("--just", null);
const slack = await fakeSlack(), telegram = await fakeTelegram();
const call = (method, input) => client.invokePluginRpc(pluginId, method, input);
const QUESTION = { slack: "Which format should the acme export use, CSV or JSON?", telegram: "Which banner should the acme export page show, wide or tall?" };
const REPLY = { slack: "CSV, and gzip it", telegram: "the wide one, on a grey background" };
/** What only the agent knows: told to it first, then asked for by the developer. */
const SECRET = { slack: "Heron", telegram: "Osprey", chat: "Kestrel" };
const know = name => turn(agent.id, `Remember this for later: the code name of the acme ${name} release is ${SECRET[name]}. It is written nowhere else, so don't save it. Then end your turn.`, `${name}: the agent learns a name`);
const askFor = name => `What code name did the export agent pick for the acme ${name} release? Ask it.`;
let agent;
const DANA = { id: 7001, is_bot: false, first_name: "Dana" };

/** Every prompt an agent got, whoever sent it. */
const promptOf = i => i.type === "user_message" ? i.text : i.type === "tool_call" && i.name === "agent_message" ? i.agentMessage?.text ?? i.detail?.text : null;
const prompts = async id => (await refresh(id), items(id).map(promptOf).filter(Boolean));

let messageId = 100;
const LINES = {
  slack: {
    async connect() {
      await call("follow.set-feature", { id: "slack", on: true });
      for (const [box, text] of [["app", slack.appToken], ["bot", slack.botToken]]) { const { paste } = await call("follow.slack-token", { box, text }); assert.ok(paste.ok, `${box} token: ${paste.problem}`); }
      const code = await waitUntil("slack: a code", async () => (await call("follow.slack-status", {})).code?.code, { baseMs: 60_000 });
      slack.push("events_api", dmEvent(code));
      await waitUntil("slack: paired", async () => (await call("follow.slack-status", {})).user, { baseMs: 60_000 });
    },
    /** Writes as the developer; `to`: the message it replies to. Returns what a reply hangs on. */
    write(text, to) { const ts = `${1_700_000_500 + messageId++}.000100`; slack.push("events_api", dmEvent(text, { ts, ...(to ? { thread_ts: to } : {}) })); return ts; },
    said: () => slack.posts().map(p => ({ id: p.body.thread_ts ?? null, text: String(p.body.text ?? "") + JSON.stringify(p.body.blocks ?? "") })),
    asks: () => slack.posts().map(({ body: b }) => ({ id: b.thread_ts ?? null, text: String(b.text ?? ""), buttons: (b.blocks ?? []).filter(x => x.type === "actions").flatMap(x => x.elements.map(e => ({ text: e.text.text, data: e.value }))) })),
    press: (_, data) => slack.push("interactive", pressPayload(data)),
    send: (text, thread) => `Run Follow-up's slack_send action once (run_action) with key "format-1", thread "${thread}" and this exact text: ${text} Then end your turn.`,
  },
  telegram: {
    async connect() {
      const dir = join(home, "secrets", "s"), file = join(dir, "TELEGRAM_BOT_TOKEN");
      await mkdir(dir, { recursive: true, mode: 0o700 }); await writeFile(file, telegram.token, { mode: 0o600 }); await chmod(file, 0o600);
      await call("follow.telegram-act", { action: "connect", secret_file: file });
      const { pairing } = await call("follow.telegram-act", { action: "pair" });
      this.write(pairing.code);
      await waitUntil("telegram: paired", async () => (await call("follow.telegram-status", {})).paired.length === 1, { baseMs: 60_000 });
    },
    write(text, to) { const id = messageId++; telegram.push({ message: { message_id: id, date: 1_700_000_000, chat: { id: DANA.id, type: "private" }, from: DANA, text, ...(to ? { reply_to_message: { message_id: to, date: 1_700_000_000, chat: { id: DANA.id, type: "private" } } } : {}) } }); return id; },
    said: () => telegram.sent.map(m => ({ id: m.message_id, text: m.text })),
    asks: () => telegram.sent.map(m => ({ id: m.message_id, text: m.text, buttons: (m.options.reply_markup?.inline_keyboard ?? []).flat().map(b => ({ text: b.text, data: b.callback_data })) })),
    press: (m, data) => telegram.push({ callback_query: { id: `press-${messageId++}`, from: DANA, data, message: { message_id: m.id, date: 1_700_000_000, chat: { id: DANA.id, type: "private" }, text: m.text } } }),
    send: text => `Run Follow-up's telegram_send action once (run_action) with key "banner-1" and this exact text: ${text} Then end your turn.`,
  },
};

async function runLine(name, agentId) {
  const line = LINES[name];
  await line.connect();
  const before = line.said().length;
  const asked = line.write(`Good morning. Is the ${name} line working? Answer here in one short line.`);
  // With waits at a tenth, an Assistant that starts for the first time may be said to be late before it answers.
  const spoken = () => line.said().slice(before).filter(m => !/^The Assistant hasn't started on this yet\./.test(m.text));
  await waitUntil(`${name}: the Assistant answers`, () => spoken().length > 0, { baseMs: 240_000 });
  const assistantId = (await call("follow.overseer-status", {})).agentId;
  await idle(assistantId, `${name}: the Assistant`);
  const answer = spoken()[0];
  if (just === "decisions") return { decides: await decides(name, assistantId) };

  // The agent writes on the line itself: Slack's into the Assistant's thread, where a reply used to go to the agent alone.
  await turn(agentId, line.send(QUESTION[name], asked), `${name}: the agent writes`);
  const post = await waitUntil(`${name}: the agent's message`, () => line.said().find(m => m.text.includes(QUESTION[name])), { baseMs: 60_000 });
  const had = (await prompts(assistantId)).length, agentHad = (await prompts(agentId)).length;
  line.write(REPLY[name], name === "slack" ? asked : post.id);
  const got = await waitUntil(`${name}: the reply reaches the Assistant`, async () => (await prompts(assistantId)).slice(had).find(t => t.includes(REPLY[name])), { baseMs: 120_000 });
  const passed = await waitUntil(`${name}: the Assistant passes it on`, async () => (await prompts(agentId)).slice(agentHad).find(t => /csv|wide/i.test(t)), { baseMs: 240_000 });
  await idle(assistantId, `${name}: the Assistant ends`); await idle(agentId, `${name}: the agent ends`);
  const r = { answer, thread: name === "slack" ? { asked, post: post.id } : null, assistantGot: got, agentGot: passed, said: line.said().slice(before).map(m => m.text.slice(0, 300)) };
  log("line", { name, ...r });
  assert.ok(got.includes("[thread] ") && got.includes(agentId) && got.includes(QUESTION[name]), `${name}: the reply came without what it answers: ${got}`);
  r.question = await question(name, assistantId);
  r.busy = await busy(name, assistantId);
  r.decides = await decides(name, assistantId);
  if (name === "slack") { assert.equal(answer.id, asked, "slack: answered in the thread it was asked in"); assert.equal(post.id, asked, "slack: the agent's message in the thread it named"); assert.ok(got.includes(`Slack thread ${asked}`)); }
  return r;
}

/** The developer asks what only the agent knows: the answer goes to the Assistant, which tells them where they asked. */
async function question(name, assistantId) {
  const line = LINES[name], word = SECRET[name];
  await know(name); await idle(assistantId, `${name}: the Assistant before the question`);
  const had = (await prompts(assistantId)).length, before = line ? line.said().length : 0;
  const asked = line ? line.write(askFor(name)) : null;
  if (line) { await waitUntil(`${name}: the question reaches the Assistant`, async () => (await prompts(assistantId)).slice(had).some(t => t.includes(askFor(name))), { baseMs: 120_000 }); line.write("Also: good work today. No need to answer this one."); }
  else await turn(assistantId, askFor(name), `${name}: the question in the Assistant's chat`);
  const notice = await waitUntil(`${name}: the agent's answer reaches the Assistant`, async () => (await prompts(assistantId)).slice(had).find(t => t.startsWith("Follow-up notice: an answer for the developer") && t.includes(word)), { baseMs: 300_000 });
  const said = await waitUntil(`${name}: the Assistant tells the developer`, async () => {
    if (line) return line.said().slice(before).find(m => m.text.includes(word));
    await refresh(assistantId); const all = items(assistantId), at = all.findLastIndex(i => promptOf(i) === notice);
    return all.slice(at + 1).filter(i => i.type === "assistant_message").map(i => ({ id: null, text: i.text })).find(m => m.text.includes(word));
  }, { baseMs: 240_000 });
  // Collected until the line is quiet for 30 seconds, so it can come after the answer: it mustn't wait into the next check.
  if (line) await waitUntil(`${name}: the message after it reaches the Assistant`, async () => (await prompts(assistantId)).slice(had).some(t => t.includes("good work today")), { baseMs: 120_000 });
  await idle(assistantId, `${name}: the Assistant ends`);
  const all = line ? line.said().slice(before).map(m => ({ ...m, text: m.text.slice(0, 300) })) : [said], r = { asked, notice, said, all };
  log("question", { name, ...r });
  for (const m of all) assert.doesNotMatch(m.text, /\banswered:|Sent to /, `${name}: the Assistant does the talking`);
  assert.ok(notice.includes(`[thread] They asked:`) && notice.includes(agent.id), `${name}: the notice names the question and the agent`);
  if (!line) assert.match(notice, /^Follow-up notice: an answer for the developer, asked in this chat:/, "the chat's question stays the chat's");
  if (name === "slack") { assert.equal(said.id, asked, "slack: in the thread it was asked in, with a newer one open"); assert.ok(notice.includes(`in thread ${asked}:`)); }
  return r;
}

/** An agent it asked needs the developer to decide: the Assistant's words with the buttons under them, and a press. */
async function decides(name, assistantId) {
  const line = LINES[name], before = line.asks().length, had = (await prompts(assistantId)).length, title = `Name of the ${name} export file`;
  const asked = line.write(`Have the export agent open a question for me with its ask_question tool: title "${title}", options A "acme.csv" and B "export.csv", and it recommends B. I'll choose.`);
  const theirs = async () => (await call("follow.get", { workspaceId: agent.workspaceId })).workspace.questions.find(q => q.title === title);
  await waitUntil(`${name}: the agent's decision is open`, theirs, { baseMs: 300_000 });
  const notice = await waitUntil(`${name}: it reaches the Assistant`, async () => (await prompts(assistantId)).slice(had).find(t => t.startsWith("Follow-up notice: open decisions") && t.includes(title)), { baseMs: 120_000 });
  const put = await waitUntil(`${name}: the Assistant's message has its buttons`, () => line.asks().slice(before).find(m => m.buttons.length), { baseMs: 240_000 });
  await idle(assistantId, `${name}: the Assistant ends`); await idle(agent.id, `${name}: the agent ends`);
  await new Promise(r => setTimeout(r, 8_000)); // what was on its way to it is there
  const heard = (await prompts(assistantId)).length;
  // Counted before the press: it takes the buttons off the message itself (Telegram), or posts it again without (Slack).
  const pressed = line.asks().length, asks = line.asks().slice(before).filter(m => m.buttons.length);
  line.press(put, put.buttons.find(b => b.text.startsWith("A.")).data);
  const answer = (await waitUntil(`${name}: the press is recorded`, async () => { const q = await theirs(); return q.answer && q; }, { baseMs: 60_000 })).answer;
  const settled = await waitUntil(`${name}: the message says it`, () => line.asks().find(m => /You chose .*A\. acme\.csv/.test(m.text)), { baseMs: 60_000 });
  await idle(agent.id, `${name}: the agent goes on`); await new Promise(r => setTimeout(r, 8_000));
  const r = { asked, notice, put, answer, settled, asks: asks.length, after: line.asks().slice(pressed).filter(m => m.buttons.length), woke: (await prompts(assistantId)).slice(heard), all: line.asks().slice(before).map(m => ({ ...m, text: m.text.slice(0, 300) })) };
  log("decides", { name, ...r });
  assert.deepEqual(put.buttons.map(b => b.text), ["A. acme.csv", "B. export.csv"]);
  assert.doesNotMatch(put.text, /needs a decision:|Press an option|Tap an option/, `${name}: its own words, not the agent's card`);
  assert.deepEqual([answer.choice, answer.by, r.woke], ["A", "developer", []], `${name}: recorded, and the Assistant isn't woken`);
  assert.deepEqual([r.asks, r.after], [1, []], `${name}: asked once`);
  assert.deepEqual(settled.buttons, [], `${name}: nothing to press once answered`);
  if (name === "slack") assert.equal(put.id, asked, "slack: in the thread it was asked in");
  return r;
}

/** Written while the Assistant works on something else: one plain line that it's next, then its answer (a-line-message-is-kept-until-answered). */
async function busy(name, assistantId) {
  const line = LINES[name], before = line.said().length, NEXT = "The Assistant is still busy with something else. Your message is next.";
  await client.sendMessage(assistantId, "Run this in your shell, in the foreground, and wait for it: sleep 45. Then end your turn with the word done.");
  await waitUntil(`${name}: the Assistant works on something else`, () => daemon.agentManager.getAgent(assistantId)?.lifecycle === "running", { baseMs: 60_000 });
  await new Promise(r => setTimeout(r, 6_000));
  const asked = line.write("When you get to this, answer here with only the word Pelican.");
  const said = await waitUntil(`${name}: the line says it's next`, () => line.said().slice(before).find(m => m.text.includes(NEXT)), { baseMs: 60_000 });
  const answer = await waitUntil(`${name}: the waiting message is answered`, () => line.said().slice(before).find(m => m.text.includes("Pelican")), { baseMs: 240_000 });
  await idle(assistantId, `${name}: the Assistant ends`);
  const r = { asked, said, answer, all: line.said().slice(before).map(m => m.text.slice(0, 200)) };
  log("busy", { name, ...r });
  assert.equal(r.all.filter(t => t.includes(NEXT)).length, 1, `${name}: said once`); assert.equal(r.all.filter(t => t.includes("Pelican")).length, 1, `${name}: answered once`);
  if (name === "slack") assert.equal(said.id, asked, "slack: in the message's thread");
  return r;
}

await runChecks(async provider => {
  const cwd = join(root, "projects", "acme-export"); await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, "README.md"), "# Acme export\n\nThe export page and its importer.\n");
  const { workspace } = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title: "Acme export" });
  agent = await client.createAgent({ provider, model, modeId: "bypassPermissions", cwd, workspaceId: workspace.id, title: "Export agent" });
  await call("follow.refresh", {}).catch(() => {});
  await waitUntil("the workspace is followed", () => call("follow.activate", { workspaceId: workspace.id }).then(() => true, () => false), { baseMs: 60_000 });
  report.providers[provider] = {};
  for (const name of Object.keys(LINES)) if (!only || only === name) report.providers[provider][name] = await runLine(name, agent.id);
  if (!just) report.providers[provider].paseo = await question("chat", (await call("follow.overseer-status", {})).agentId);
}, {
  note: "This is an isolated synthetic test.",
  env: { FOLLOW_UP_SLACK_API: slack.base, FOLLOW_UP_TELEGRAM_API: telegram.base, FOLLOW_UP_OVERSEER_PROVIDER: `claude/${model}`, FOLLOW_UP_QUEUE_TIME_SCALE: "0.1" }, // "still busy" after 12 s, not two minutes
  finish: () => log("DONE", {}),
});
