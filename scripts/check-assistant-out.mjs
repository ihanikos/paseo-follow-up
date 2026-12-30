// The chat lines while the Assistant can't answer (a-line-message-is-kept-until-answered, docs/testing.md): an isolated
// Paseo whose Assistant is the fake ACP agent (no model) and whose Slack and Telegram are the tests' local fakes. On each
// line the developer writes while the Assistant is out of usage, stopped mid-turn, and off. Each time: one plain line in
// the conversation saying why, and once it can work again, exactly one answer to that same message. Out of usage after it
// had written: the line says it stopped before it finished, and the message goes again without a second answer. Stopped
// twice: it isn't sent a third time, one line says so, and the next message is answered. Written during a
// turn on something else, which Paseo stops for it here (this provider can't take a message mid-turn): only the answer.
// First, with the Assistant fine (decisions-go-through-the-assistant): two agents it asked, each for a question of its own
// (on Slack in its own thread), open a decision each. Neither is posted on the line; the Assistant gets one notice with both.
// It puts them in its words (buttons-under-the-assistants-message): one is pressed, one answered with its letter, neither
// wakes it, and each message says what was chosen. On Telegram both go in one send, each still a message of its own with its
// buttons (decisions-a-person-can-read). The first has a text to paste: "Show the text to copy" posts it, once.
// Still out ten minutes later, an agent's answer and a decision go to the line themselves, marked, once; on Telegram a
// second person is paired by then and wrote last, and all of it goes to the one who asked.
// Waiting behind a turn is check-lines.mjs's, with a provider that takes one. Waits run at a tenth of their length (FOLLOW_UP_QUEUE_TIME_SCALE). Every name, id and token is invented.
//   HARNESS_PASEO=system ~/paseo-harness/tools/harness-slot node scripts/check-assistant-out.mjs [--pack <tgz>]
//     [--only slack|telegram] [--just decisions|straight] --out <dir>
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { openSync, promises as fs } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { harness, onShutdown, spawnDaemon, waitUntil } from "./harness.mjs";
import { harnessEnv, harnessConfig } from "./harness-env.mjs";
import { freePort } from "./free-port.mjs";
import { linkRuntimeDeps } from "./plugin-deps.mjs";
import { dmEvent, fakeSlack, pressPayload } from "../tests/support/fake-slack.ts";
import { fakeTelegram } from "../tests/support/fake-telegram.ts";

await harness();
const exec = promisify(execFile), argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const root = await fs.mkdtemp(join(tmpdir(), "follow-assistant-out-")), out = resolve(arg("--out", join(root, "evidence"))), only = arg("--only", null), just = arg("--just", null);
const home = join(root, "home"), bin = join(root, "bin"), control = join(root, "control.json"), record = join(out, "assistant.jsonl"), logFile = join(out, "daemon.log");
for (const dir of [home, bin, out]) await fs.mkdir(dir, { recursive: true });
const log = (event, data = {}) => console.log(JSON.stringify({ event, ...data }));
const slack = await fakeSlack(), telegram = await fakeTelegram(), report = { cases: [] };
let daemon, client;
onShutdown(async () => { await client?.close().catch(() => {}); daemon?.kill("SIGTERM"); });
const call = (method, input) => client.invokePluginRpc("follow-up", method, input);
const assistantIs = state => fs.writeFile(control, JSON.stringify(state));
const records = async () => (await fs.readFile(record, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l));
const prompts = async () => (await records()).filter(r => r.kind === "prompt").map(r => r.text);
const DANA = { id: 7001, is_bot: false, first_name: "Dana" }, SAM = { id: 7002, is_bot: false, first_name: "Sam" };

let messageId = 100;
const LINES = {
  slack: {
    async connect() {
      await call("follow.set-feature", { id: "slack", on: true });
      for (const [box, text] of [["app", slack.appToken], ["bot", slack.botToken]]) { const { paste } = await call("follow.slack-token", { box, text }); assert.ok(paste.ok, `${box} token: ${paste.problem}`); }
      slack.push("events_api", dmEvent(await waitUntil("slack: a code", async () => (await call("follow.slack-status", {})).code?.code, { baseMs: 60_000 })));
      await waitUntil("slack: paired", async () => (await call("follow.slack-status", {})).user, { baseMs: 60_000 });
    },
    write(text, thread_ts) { const ts = `${1_700_000_500 + messageId++}.000100`; slack.push("events_api", dmEvent(text, { ts, ...(thread_ts ? { thread_ts } : {}) })); return ts; },
    /** The message that starts with `text`, as it stands. */
    shown(text) {
      const body = slack.posts().findLast(p => String(p.body.text ?? "").includes(text))?.body;
      return body && { ts: body.ts ?? null, text: body.text, thread: body.thread_ts ?? null, buttons: body.blocks.filter(b => b.type === "actions").flatMap(b => b.elements.map(e => ({ text: e.text.text, data: e.value }))) };
    },
    press: (m, value) => slack.push("interactive", pressPayload(value)),
    said: () => slack.posts().map(p => ({ thread: p.body.thread_ts ?? null, text: String(p.body.text ?? "") })),
    answer: (n, text) => `follow_run_action ${JSON.stringify({ action: "slack_send", args: { key: `answer-${n}`, text } })}`,
  },
  telegram: {
    async connect() {
      const dir = join(home, "secrets", "s"), file = join(dir, "TELEGRAM_BOT_TOKEN");
      await fs.mkdir(dir, { recursive: true, mode: 0o700 }); await fs.writeFile(file, telegram.token, { mode: 0o600 });
      await call("follow.telegram-act", { action: "connect", secret_file: file });
      this.write((await call("follow.telegram-act", { action: "pair" })).pairing.code);
      await waitUntil("telegram: paired", async () => (await call("follow.telegram-status", {})).paired.length === 1, { baseMs: 60_000 });
    },
    write(text, _thread, from = DANA) { telegram.push({ message: { message_id: messageId++, date: 1_700_000_000, chat: { id: from.id, type: "private" }, from, text } }); return null; },
    async pairAnother() {
      this.write((await call("follow.telegram-act", { action: "pair" })).pairing.code, null, SAM);
      await waitUntil("telegram: a second person", async () => (await call("follow.telegram-status", {})).paired.length === 2, { baseMs: 60_000 });
      await waitUntil("telegram: they hear so", () => this.elsewhere().length === 1, { baseMs: 60_000 });
    },
    /** The other one writes last. */
    async someoneElse() {
      const text = "Morning from Sam."; this.write(text, null, SAM);
      await until("telegram: the Assistant has Sam's message", async () => (await prompts()).some(t => t.includes(text)));
    },
    /** Everyone's chats but Dana's. */
    elsewhere: () => telegram.sent.filter(m => m.chat.id !== DANA.id).map(m => m.text),
    shown(text) { const m = telegram.sent.find(m => m.text.includes(text)); return m && { id: m.message_id, text: m.text, buttons: (m.options.reply_markup?.inline_keyboard ?? []).flat().map(b => ({ text: b.text, data: b.callback_data })) }; },
    press: (m, data) => telegram.push({ callback_query: { id: `press-${messageId++}`, from: DANA, data, message: { message_id: m.id, date: 1_700_000_000, chat: { id: DANA.id, type: "private" }, text: m.text } } }),
    said: () => telegram.sent.map(m => ({ thread: null, text: m.text })),
    answer: (n, text) => `follow_telegram_send ${JSON.stringify({ key: `answer-${n}`, text, to: "Dana" })}`,
  },
};

const assistant = async () => { const id = (await call("follow.overseer-status", {})).agentId; return id ? { id, status: (await client.fetchAgent(id))?.agent?.status } : null; };
const until = (what, fn, baseMs = 90_000) => waitUntil(what, fn, { baseMs });
let n = 0;
const agents = [{ name: "Acme export", what: "export" }, { name: "Acme billing", what: "invoice" }];
/** One outage: `before` breaks the Assistant, the developer writes, the line must say `why`, `after` mends it. */
async function outage(name, what, why, { before, during, after }) {
  const line = LINES[name], from = line.said().length, words = `Done with ${what} on ${name}.`;
  await before();
  const asked = line.write(`Please call ${line.answer(++n, words)}`), wrote = Date.now();
  if (during) await during();
  const said = why && await until(`${name}, ${what}: the line says why`, () => line.said().slice(from).find(m => why.test(m.text)));
  const saidAfterMs = Date.now() - wrote;
  assert.ok(!line.said().slice(from).some(m => m.text === words), `${name}, ${what}: answered while it couldn't`);
  await after();
  await until(`${name}, ${what}: the same message is answered`, () => line.said().slice(from).some(m => m.text === words), 180_000);
  await until(`${name}, ${what}: the Assistant rests`, async () => (await assistant())?.status !== "running");
  await new Promise(r => setTimeout(r, 4_000));
  const all = line.said().slice(from), tries = (await prompts()).filter(t => t.includes(`answer-${n}"`) || t.includes(`answer-${n}\\"`)).length;
  const r = { line: name, what, asked, said, saidAfterMs, tries, all };
  report.cases.push(r); log("outage", r);
  assert.equal(all.length, why ? 2 : 1, `${name}, ${what}: one line and one answer`);
  if (!why) assert.equal(tries, 1, `${name}, ${what}: sent once`);
  if (asked && said) assert.equal(said.thread, asked, `${name}, ${what}: in the message's thread`);
}

/** The first decision's text to paste. */
const PASTE = "acme export --format csv\nacme export --check";
/** Two agents, each asked something from this line, open a decision: one notice to the Assistant, nothing on the line. */
async function decisions(name) {
  const line = LINES[name], from = line.said().length, asked = [], titles = agents.map(a => `Which ${a.what} on ${name}?`);
  await assistantIs({ holdIf: "context_reply {requestId" }); // the agents, not the Assistant: both asked before either decides
  for (const [i, a] of agents.entries()) {
    const ask = `follow_ask_question ${JSON.stringify({ title: titles[i], question: `The ${a.what} can go two ways.`, options: [{ letter: "A", label: "Keep it" }, { letter: "B", label: "Change it" }], recommend: "B", ...(i ? {} : { text: PASTE }) })}`;
    asked.push(line.write(`Please call follow_send_to_agent ${JSON.stringify({ agentId: a.id, question: true, text: `Please call ${ask}` })}`));
    await until(`${name}: ${a.name} has the question`, async () => (await prompts()).some(t => t.includes("context_reply {requestId") && t.includes(titles[i])));
  }
  await assistantIs({});
  const about = async () => (await prompts()).filter(t => t.startsWith("Follow-up notice: open decisions for the developer") && titles.some(x => t.includes(x)));
  await until(`${name}: the Assistant hears of them`, async () => (await about()).length, 120_000);
  await new Promise(r => setTimeout(r, 15_000)); // past another bundle's wait
  const notices = await about(), r = { line: name, what: "two decisions", asked, notices, all: line.said().slice(from) };
  report.cases.push(r); log("decisions", r);
  assert.equal(notices.length, 1, `${name}: one notice`);
  for (const [i, a] of agents.entries()) { assert.ok(notices[0].includes(`${a.name} (workspace ${a.workspaceId}, agent ${a.id}): ${titles[i]}`)); if (asked[i]) assert.match(notices[0], new RegExp(`\\nQ\\d+, asked in thread ${asked[i]}:\\n`)); }
  assert.deepEqual(r.all, [], `${name}: no agent posts there itself`);
  await buttons(name, asked);
}

/** The Assistant puts both to the developer: a press and a letter (Telegram: two presses) each record an answer, and neither starts a turn of its. */
async function buttons(name, asked) {
  const line = LINES[name], theirs = async a => (await call("follow.get", { workspaceId: a.workspaceId })).workspace.questions.find(q => q.title === `Which ${a.what} on ${name}?`);
  const ids = await Promise.all(agents.map(async a => ({ workspaceId: a.workspaceId, questionId: (await theirs(a)).id })));
  const words = agents.map(a => `The ${a.what} on ${name}: keep it (A) or change it (B)?`);
  const puts = asked[0] ? ids.map((d, i) => ({ text: words[i], decisions: [d], thread: asked[i] })) : [{ decisions: ids.map((d, i) => ({ ...d, text: words[i] })) }];
  for (const [i, p] of puts.entries()) {
    const args = { key: `decide-${name}-${i}`, ...p };
    await client.sendMessage((await assistant()).id, `Please call ${name === "slack" ? `follow_run_action ${JSON.stringify({ action: "slack_send", args })}` : `follow_telegram_send ${JSON.stringify(args)}`}`);
    await until(`${name}: message ${i + 1} is there`, () => (p.text ? [p.text] : words).every(w => line.shown(w)));
    await until(`${name}: the Assistant rests`, async () => (await assistant())?.status !== "running");
  }
  const heard = async () => (await records()).filter(r => r.kind === "prompt" && r.sessionId === own).map(r => r.text);
  const own = (await records()).findLast(r => r.kind === "prompt" && r.text.includes(`decide-${name}-0`)).sessionId, before = (await heard()).length;
  const press = (text, label) => { const m = line.shown(text), b = m.buttons.find(b => b.text.startsWith(label)); assert.ok(b, `${name}: a button ${label} in ${JSON.stringify(m)}`); line.press(m, b.data); };
  const sent = words.map(w => line.shown(w)), from = line.said().length;
  for (const _ of [1, 2]) { press(words[0], "Show the text to copy"); await until(`${name}: the text is there`, () => line.said().slice(from).some(m => m.text.includes("acme export --check"))); await new Promise(r => setTimeout(r, 3_000)); }
  const shown = line.said().slice(from);
  press(words[0], "B.");
  const one = (await until(`${name}: the first is answered`, async () => (await theirs(agents[0]))?.answer && theirs(agents[0]))).answer;
  const kept = (await until(`${name}: its message says so`, () => { const m = line.shown(words[0]); return /You chose .*B\. Change it/.test(m.text) && m; })).buttons.map(b => b.text);
  const other = line.shown(words[1]).buttons.map(b => b.text);
  if (asked[0]) line.write("a", asked[1]); else press(words[1], "A.");
  const two = (await until(`${name}: the second is answered`, async () => (await theirs(agents[1]))?.answer && theirs(agents[1]))).answer;
  await until(`${name}: its message says so`, () => /You chose .*A\. Keep it/.test(line.shown(words[1]).text));
  await new Promise(r => setTimeout(r, 8_000)); // longer than a message to the Assistant is collected
  const r = { line: name, what: "buttons", sent, shown, kept, other, answers: [one, two].map(a => [a.choice, a.by]), last: words.map(w => line.shown(w)), woke: (await heard()).slice(before) };
  report.cases.push(r); log("buttons", r);
  assert.deepEqual(r.answers, [["B", "developer"], ["A", "developer"]]);
  assert.deepEqual([kept, other], [[], sent[1].buttons.map(b => b.text)], `${name}: a press takes only its own message's buttons`);
  for (const [i, a] of agents.entries()) assert.match(sent[i].text, new RegExp(`^(?:\\*|<b>)Which ${a.what} on ${name}\\?(?:\\*|</b>)\\n\\n[^]*B\\. Change it \\(Recommended\\)$`), `${name}: what it asks on top, the pick in words`);
  assert.deepEqual(sent.map(m => m.buttons.length), [3, 2], `${name}: each its own buttons, and one that shows the text`);
  // Slack has no note that goes away by itself, so there the second press is answered in the thread.
  assert.match(shown[0].text, new RegExp(`^The text to copy, for "Which ${agents[0].what} on ${name}\\?":$`), `${name}: what it is, alone`);
  assert.equal(shown[1].text, PASTE, `${name}: the text whole, alone in its message`);
  assert.deepEqual(shown.slice(2).map(m => m.text), name === "slack" ? ["That is here already, further up."] : [], `${name}: one line above the text, and the second press is told`);
  assert.ok(r.last.every(m => !m.buttons.length), `${name}: no buttons left`);
  assert.deepEqual(r.woke, [], `${name}: neither wakes the Assistant`);
}

/**
 * Still out ten minutes after agents answered and asked (still-out-after-ten-minutes-it-goes-straight; a minute at this
 * check's pace): one agent's answer and the other's decision go to the line themselves, each where it was asked, and say so. The decision's
 * button works meanwhile. Back again, the Assistant is told once what went, and the line gets nothing twice.
 */
async function straight(name) {
  const line = LINES[name];
  if (line.pairAnother) await line.pairAnother();
  const from = line.said().length, title = `Which backup on ${name}?`, how = `How is the export on ${name}?`, asked = [], said = () => line.said().slice(from);
  const ask = `follow_ask_question ${JSON.stringify({ title, question: "The backup can go two ways.", options: [{ letter: "A", label: "Keep it" }, { letter: "B", label: "Change it" }], recommend: "B" })}`;
  await assistantIs({ holdIf: "context_reply {requestId" });
  for (const [i, a] of agents.entries()) {
    asked.push(line.write(`Please call follow_send_to_agent ${JSON.stringify({ agentId: a.id, question: true, text: i ? `Please call ${ask}` : how })}`));
    await until(`${name}, straight: ${a.name} has the question`, async () => (await prompts()).some(t => t.includes("context_reply {requestId") && t.includes(i ? title : how)));
  }
  if (line.someoneElse) await line.someoneElse();
  const others = line.elsewhere?.().length;
  await until(`${name}, straight: the Assistant rests`, async () => (await assistant())?.status !== "running");
  // The agents go on (each one's last words are its answer, the second opens its decision too); every notice fails the Assistant's turn.
  await assistantIs({ errorIf: "Follow-up notice: ", error: "Claude AI usage limit reached|1800000000" });
  const find = (...texts) => said().find(m => texts.every(x => m.text.includes(x)));
  await until(`${name}, straight: the line says it's out`, () => find("The Assistant is out of Claude usage", "in about ten minutes at the latest"));
  const answer = await until(`${name}, straight: the answer is there`, () => find("Straight from", how), 240_000);
  const decision = await until(`${name}, straight: the decision is there`, () => find("Straight from", "needs a decision", title), 240_000);
  const m = line.shown(decision.text), b = m.buttons.find(b => b.text.startsWith("B.")); line.press(m, b.data);
  const chosen = (await until(`${name}, straight: the press is recorded`, async () => (await call("follow.get", { workspaceId: agents[1].workspaceId })).workspace.questions.find(q => q.title === title)?.answer)).choice;
  await assistantIs({});
  const told = async (...texts) => (await prompts()).filter(t => ["already went to the developer", ...texts].every(x => t.includes(x))).length;
  await until(`${name}, straight: the Assistant hears what went`, async () => await told("They asked", how) && await told("open decisions for the developer", title), 300_000);
  await until(`${name}, straight: the Assistant rests`, async () => (await assistant())?.status !== "running");
  await new Promise(r => setTimeout(r, 15_000));
  const r = { line: name, what: "still out: straight", asked, answer, decision, buttons: m.buttons.map(b => b.text), chosen, told: [await told("They asked", how), await told("open decisions for the developer", title)], all: said() };
  report.cases.push(r); log("straight", r);
  for (const [i, x] of [answer, decision].entries()) { assert.match(x.text, new RegExp(`^Straight from (?:\\*|<b>)?${agents[i].name}(?:\\*|</b>)?, because the Assistant can't answer now\\.\\n`)); if (asked[i]) assert.equal(x.thread, asked[i], `${name}: where it was asked`); }
  assert.deepEqual([r.chosen, r.told], ["B", [1, 1]], `${name}: told once each`);
  // a-line-answers-the-person-who-asked: Sam wrote last, and all of it was Dana's.
  if (line.elsewhere) {
    assert.deepEqual(line.elsewhere().slice(others), [], `${name}: nothing of Dana's in another person's chat`);
    for (const text of [how, title]) assert.ok((await prompts()).some(t => t.startsWith("Follow-up notice: ") && t.includes(text) && t.includes('pass to: "Dana"')), `${name}: the notice names who asked`);
  }
  // One line that it's out, both agents' answers, the decision: nothing else, before or after it was back. (The fake Slack lists the pressed one's rewrite too.)
  const sent = r.all.filter(x => !(asked[0] && x.thread === null && /You chose /.test(x.text)));
  assert.deepEqual([sent.length, sent.filter(x => x.text.startsWith("Straight from")).length], [4, 3], `${name}: once each`);
}

/** What was sent to it for the message `answer-<k>`. */
const tried = async k => (await prompts()).filter(t => t.includes(`answer-${k}"`)).length;
/** It writes, and then its turn fails: what it still had to do isn't lost. */
async function halfDone(name) {
  const line = LINES[name], from = line.said().length, words = `On it, on ${name}.`, said = () => line.said().slice(from);
  await assistantIs({ errorAfter: "Claude AI usage limit reached|1800000000" });
  const asked = line.write(`Please call ${line.answer(++n, words)}`), k = n;
  const why = await until(`${name}, half done: the line says it stopped`, () => said().find(m => /^The Assistant is out of Claude usage and stopped before it finished\. Your message is kept, and it gets finished/.test(m.text)));
  await assistantIs({});
  await until(`${name}, half done: the message goes again`, async () => await tried(k) === 2, 180_000);
  await until(`${name}, half done: the Assistant rests`, async () => (await assistant())?.status !== "running");
  await new Promise(r => setTimeout(r, 4_000));
  const r = { line: name, what: "failed after it wrote", asked, tries: await tried(k), all: said() };
  report.cases.push(r); log("half-done", r);
  assert.deepEqual([r.tries, r.all.length, r.all.filter(m => m.text === words).length], [2, 2, 1]);
  if (asked) assert.equal(why.thread, asked);
}
/** Someone stops it twice on the same message: not a third time. */
async function stoppedTwice(name) {
  const line = LINES[name], from = line.said().length, words = `Never said on ${name}.`, said = () => line.said().slice(from);
  await assistantIs({ hold: true });
  const asked = line.write(`Please call ${line.answer(++n, words)}`), k = n;
  for (const i of [1, 2]) {
    await until(`${name}, stopped twice: turn ${i} runs`, async () => await tried(k) === i && (await assistant())?.status === "running", 180_000);
    await client.cancelAgent((await assistant()).id);
    await until(`${name}, stopped twice: line ${i}`, () => said().find(m => (i === 1 ? /^The Assistant was stopped before it answered\. Your message is kept/ : /^The Assistant was stopped again before it answered, so your message isn't sent to it again\. Write again/).test(m.text)));
  }
  await assistantIs({});
  const next = `Done with the next one on ${name}.`; line.write(`Please call ${line.answer(++n, next)}`);
  await until(`${name}, stopped twice: the next message is answered`, () => said().some(m => m.text === next));
  await new Promise(r => setTimeout(r, 10_000));
  const owed = JSON.parse(await fs.readFile(join(home, "plugin-data", "follow-up", "owed.json"), "utf8")).owed;
  const r = { line: name, what: "stopped twice", asked, tries: await tried(k), owed: owed.length, all: said() };
  report.cases.push(r); log("stopped-twice", r);
  assert.deepEqual([r.tries, r.owed, r.all.length], [2, 0, 3]);
  if (asked) for (const m of r.all.slice(0, 2)) assert.equal(m.thread, asked);
}

try {
  const pack = arg("--pack") ? resolve(arg("--pack")) : join(root, JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { timeout: 180_000 })).stdout)[0].filename);
  const plugin = join(root, "follow-up"); await fs.mkdir(plugin);
  await exec("tar", ["-xzf", pack, "--strip-components=1", "-C", plugin]);
  await linkRuntimeDeps(plugin);
  await fs.copyFile("scripts/fake-acp-agent.mjs", join(bin, "fake-acp-agent.mjs"));
  await assistantIs({});
  const port = await freePort(), url = `ws://127.0.0.1:${port}/ws`;
  const acme = { extends: "acp", label: "Acme ACP", description: "A fictional ACP agent (harness only)", command: [process.execPath, join(bin, "fake-acp-agent.mjs")], env: { FAKE_ACP_RECORD: record, FAKE_ACP_CONTROL: control } };
  await fs.writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, mcp: true, providers: { "acme-acp": acme } })));
  const env = harnessEnv(root, { home, set: { PASEO_DAEMON_URL: url, PASEO_RELAY_ENABLED: "false", FOLLOW_UP_OVERSEER_PROVIDER: "acme-acp/acme-1", FOLLOW_UP_QUEUE_TIME_SCALE: "0.1", FOLLOW_UP_SLACK_API: slack.base, FOLLOW_UP_TELEGRAM_API: telegram.base } });
  const cli = async (...args) => JSON.parse((await exec("paseo", ["--home", home, "--json", ...args], { env, timeout: 600_000, maxBuffer: 8 << 20 })).stdout);
  daemon = spawnDaemon(["daemon", "run", "--home", home], { env, stdio: ["ignore", openSync(logFile, "a"), openSync(logFile, "a")] });
  await waitUntil("the daemon", async () => { assert.equal(daemon.exitCode, null, "the daemon exited"); return cli("workspace", "ls").then(() => true, () => false); }, { baseMs: 240_000 });
  await cli("plugin", "install", plugin);
  client = new DaemonClient({ url, clientId: "follow-assistant-out", clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true });
  await client.connect();
  await until("Follow-up answers", () => call("follow.overseer-start", {}).then(() => true, () => false));
  for (const a of agents) {
    const cwd = join(root, a.what); await fs.mkdir(cwd);
    const { workspace } = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title: a.name });
    a.workspaceId = workspace.id; a.id = (await client.createAgent({ provider: "acme-acp", model: "acme-1", cwd, workspaceId: workspace.id, title: `${a.name} agent` })).id;
    await call("follow.refresh", {}).catch(() => {});
    await until(`${a.name} is followed`, () => call("follow.activate", { workspaceId: workspace.id }).then(() => true, () => false));
  }
  for (const name of Object.keys(LINES)) if (!only || only === name) {
    await LINES[name].connect();
    await until(`${name}: the Assistant is idle`, async () => { const a = await assistant(); return a && a.status !== "running"; });
    await decisions(name);
    if (just === "decisions") continue;
    await straight(name);
    if (just === "straight") continue;
    await outage(name, "out of usage", /^The Assistant is out of Claude usage\. Your message is kept/, { before: () => assistantIs({ error: "Claude AI usage limit reached|1800000000" }), after: () => assistantIs({}) });
    await outage(name, "stopped", /^The Assistant was stopped before it answered\. Your message is kept/, {
      before: () => assistantIs({ hold: true }),
      during: async () => { await until(`${name}: its turn runs`, async () => (await assistant())?.status === "running"); await client.cancelAgent((await assistant()).id); },
      after: () => assistantIs({}),
    });
    await halfDone(name);
    await stoppedTwice(name);
    await outage(name, "a turn on something else", null, {
      before: async () => { await assistantIs({ hold: true }); const { id } = await assistant(); await client.sendMessage(id, "Sort the acme notes."); await until(`${name}: it works on something else`, async () => (await assistant())?.status === "running"); },
      during: () => until(`${name}: its own turn runs`, async () => (await prompts()).at(-1)?.includes(`answer-${n}`)),
      after: () => assistantIs({}),
    });
    await outage(name, "off", /^The Assistant is off\. Turn it on in Follow-up settings\. Your message is kept/, { before: () => call("follow.set-feature", { id: "overseer", on: false }), after: () => call("follow.set-feature", { id: "overseer", on: true }) });
  }
  log("DONE", { cases: report.cases.length });
} catch (error) {
  report.error = error.stack; log("FAIL", { message: error.message, root }); process.exitCode = 1;
  report.said = Object.fromEntries(Object.entries(LINES).map(([k, l]) => [k, l.said()])); report.prompts = await prompts();
  report.owed = await fs.readFile(join(home, "plugin-data", "follow-up", "owed.json"), "utf8").then(JSON.parse, () => null);
} finally {
  await client?.close().catch(() => {});
  if (daemon && daemon.exitCode === null) { daemon.kill("SIGTERM"); for (let i = 0; i < 40 && daemon.exitCode === null; i++) await new Promise(r => setTimeout(r, 250)); if (daemon.exitCode === null) daemon.kill("SIGKILL"); }
  await slack.close?.(); await telegram.close?.();
  await fs.writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
  if (!process.exitCode) await fs.rm(root, { recursive: true, force: true });
  process.exit(process.exitCode ?? 0);
}
