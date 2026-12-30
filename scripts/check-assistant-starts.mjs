// The Assistant starts what the developer asked for (a-true-quote-starts-it, docs/ai-roles.md), against a real Paseo: asked
// on Slack, buried under later turns, started after a restart, said in that thread with Undo. Words nobody of theirs wrote
// (invented, a program's message) give a card. Two starts at the same moment on one quote make one workspace. A new Assistant
// still knows what they asked the one before (Paseo 0.22+). Undo with a clean workspace, changed files, a commit that isn't
// pushed, and an agent opened seconds before. Then how long the check reads a chat of --rows entries (default 3600: deep, and still inside
// the QUOTE_ROWS it reads back).
// The Assistant is the fake ACP agent (no model, no login), Slack the tests' local fake. Every name and word is invented.
//   HARNESS_PASEO=0.23.0 ~/paseo-harness/tools/harness-slot node scripts/check-assistant-starts.mjs [--pack <tgz>] [--rows <n>] --out <dir>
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

await harness();
const exec = promisify(execFile), argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const root = await fs.mkdtemp(join(tmpdir(), "follow-assistant-starts-")), out = resolve(arg("--out", join(root, "evidence"))), ROWS = Number(arg("--rows", 3600));
const home = join(root, "home"), bin = join(root, "bin"), app = join(root, "menu"), control = join(root, "control.json"), logFile = join(out, "daemon.log");
for (const dir of [home, bin, out, app]) await fs.mkdir(dir, { recursive: true });
// An --out used before still holds the last run's record, and its words would answer this run's waits.
for (const name of ["agent.jsonl", "daemon.log", "report.json"]) await fs.rm(join(out, name), { force: true });
const report = { version: null, cases: {} }, note = (name, data) => { report.cases[name] = data; console.log(JSON.stringify({ case: name, ...data })); };
const slack = await fakeSlack();
let daemon, client;
const stop = async () => { await client?.close().catch(() => {}); if (daemon && daemon.exitCode === null) { daemon.kill("SIGTERM"); await waitUntil("the daemon ends", () => daemon.exitCode !== null || daemon.signalCode !== null, { baseMs: 30_000 }).catch(() => {}); } };
onShutdown(stop);
const call = (method, input = {}) => client.invokePluginRpc("follow-up", method, input);
const until = (what, fn, baseMs = 90_000) => waitUntil(what, fn, { baseMs });
const agentIs = state => fs.writeFile(control, JSON.stringify(state));
const git = (cwd, ...args) => exec("git", ["-c", "user.name=Acme", "-c", "user.email=dev@example.com", ...args], { cwd });
const me = async () => (await call("follow.overseer-status")).agentId;
const rests = () => until("the Assistant rests", async () => { const a = (await client.fetchAgent(await me()))?.agent; return a && !["running", "initializing"].includes(a.status); }, 180_000);
/** As Paseo's app sends it (scripts/check-who-sent.mjs reads that this is still how its ids look). */
const types = async text => { await client.sendMessage(await me(), text, { messageId: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 11)}` }); await rests(); };
const act = async args => call("follow.overseer-act", { agentId: await me(), tool: "start_workspace", args });
const plan = (asked, task) => act({ project: "menu", task, pr: false, ...(asked ? { asked } : {}) });
const go = async (asked, task) => { const dry = await plan(asked, task); assert.deepEqual(dry.blockers, [], JSON.stringify(dry)); return act({ confirm: true, planId: dry.planId, ...(asked ? { asked } : {}) }); };
const refused = async (asked, task) => { const dry = await plan(asked, task); assert.equal(dry.planId, null, `not started: ${JSON.stringify(dry)}`); assert.ok(dry.askPlanId, "it can go on a card"); return dry.blockers.join(" "); };
const record = async id => (await call("follow.dispatch-records")).records.find(r => r.id === id);
const made = async id => { const r = await until(`${id} is made`, async () => { const r = await record(id); assert.notEqual(r?.state, "failed", r?.error); return r?.state === "created" && r.workspaceId && r.agentId ? r : null; }, 180_000); return r; };
const said = () => slack.posts().map(p => ({ method: p.method, thread: p.body.thread_ts ?? null, ts: p.body.ts ?? null, text: String(p.body.text ?? ""), buttons: (p.body.blocks ?? []).filter(b => b.type === "actions").flatMap(b => b.elements.map(e => ({ text: e.text.text, value: e.value }))) }));
const workspace = async id => (await client.fetchWorkspaces({})).entries.find(w => w.id === id) ?? null;
const folder = async r => { const w = await workspace(r.workspaceId); return w.workspaceDirectory ?? w.cwd ?? w.path; };

try {
  const pack = arg("--pack") ? resolve(arg("--pack")) : join(root, JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { timeout: 180_000 })).stdout)[0].filename);
  const plugin = join(root, "follow-up"); await fs.mkdir(plugin);
  await exec("tar", ["-xzf", pack, "--strip-components=1", "-C", plugin]); await linkRuntimeDeps(plugin);
  await fs.copyFile("scripts/fake-acp-agent.mjs", join(bin, "fake-acp-agent.mjs")); await agentIs({});
  await fs.writeFile(join(app, "menu.txt"), "soup\n");
  // The project's setup copies a file git ignores into each new worktree, beside its agent.
  await fs.writeFile(join(app, ".gitignore"), ".env*\n"); await fs.writeFile(join(app, ".env"), "TABLE=1\n");
  await fs.writeFile(join(app, "paseo.json"), JSON.stringify({ worktree: { setup: ['cp "$PASEO_SOURCE_CHECKOUT_PATH/.env" .env'] } }));
  await git(app, "init", "-q", "-b", "main"); await git(app, "add", "-A"); await git(app, "commit", "-qm", "menu");
  await exec("git", ["init", "-q", "--bare", join(root, "origin.git")]); await git(app, "remote", "add", "origin", join(root, "origin.git")); await git(app, "push", "-q", "-u", "origin", "main");
  const port = await freePort(), url = `ws://127.0.0.1:${port}/ws`;
  const acme = { extends: "acp", label: "Acme ACP", description: "A fictional ACP agent (harness only)", command: [process.execPath, join(bin, "fake-acp-agent.mjs")], env: { FAKE_ACP_RECORD: join(out, "agent.jsonl"), FAKE_ACP_CONTROL: control } };
  await fs.writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, mcp: true, providers: { "acme-acp": acme } })));
  const env = harnessEnv(root, { home, set: { PASEO_DAEMON_URL: url, PASEO_RELAY_ENABLED: "false", FOLLOW_UP_OVERSEER_PROVIDER: "acme-acp/acme-1", FOLLOW_UP_QUEUE_TIME_SCALE: "0.1", FOLLOW_UP_SLACK_API: slack.base } });
  const cli = async (...args) => (await exec("paseo", ["--home", home, ...args], { env, timeout: 600_000, maxBuffer: 8 << 20 })).stdout;
  report.version = (await cli("--version")).trim(); console.log(`Paseo ${report.version}`);
  const start = async () => {
    daemon = spawnDaemon(["daemon", "run", "--home", home], { env, stdio: ["ignore", openSync(logFile, "a"), openSync(logFile, "a")] });
    await waitUntil("the daemon", async () => { assert.equal(daemon.exitCode, null, "the daemon exited"); return cli("--json", "workspace", "ls").then(() => true, () => false); }, { baseMs: 240_000 });
    client = new DaemonClient({ url, clientId: "follow-assistant-starts", clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true });
    await client.connect();
  };
  const restart = async () => { await stop(); await start(); await until("Follow-up answers", () => call("follow.overseer-start").then(() => true, () => false)); await rests(); };
  await start(); await cli("--json", "plugin", "install", plugin);
  await until("Follow-up answers", () => call("follow.overseer-start").then(() => true, () => false));
  const { workspace: first } = await client.createWorkspace({ source: { kind: "directory", path: app }, title: "Menu" });
  await client.createAgent({ provider: "acme-acp", model: "acme-1", cwd: app, workspaceId: first.id, title: "Menu agent" });
  await call("follow.set-feature", { id: "slack", on: true });
  for (const [box, text] of [["app", slack.appToken], ["bot", slack.botToken]]) { const { paste } = await call("follow.slack-token", { box, text }); assert.ok(paste.ok, `${box} token: ${paste.problem}`); }
  slack.push("events_api", dmEvent(await until("a pairing code", async () => (await call("follow.slack-status")).code?.code)));
  await until("Slack is paired", async () => (await call("follow.slack-status")).user);
  await rests();

  // Asked on Slack, buried, a restart, then started: said in that thread, undone from there.
  // Written now: who sent a message is kept for 30 days from when it was written (server/inbox.ts, THEIRS_MS).
  const ts = (Date.now() / 1e3).toFixed(6), QUOTE = "sort the winter soups by season";
  slack.push("events_api", dmEvent(`Could you ${QUOTE}? In its own place please`, { ts })); await until("the Assistant has it", async () => (await fs.readFile(join(out, "agent.jsonl"), "utf8")).includes(QUOTE)); await rests();
  await agentIs({ rows: 20 }); for (const text of ["what needs me?", "is the glossary done?", "ok thanks", "and tomorrow?"]) await types(text);
  await agentIs({}); await restart();
  note("invented", { why: await refused("please open a workspace for the desserts today", "Do the desserts") });
  const a = await go(QUOTE, "Sort the winter soups by season"), ra = await made(a.dispatchId);
  const at = await folder(ra), copy = join(at, ".env"); await until("the setup copied .env", () => fs.stat(copy).catch(() => null));
  const line = await until("the line says it", () => said().find(m => m.buttons.some(b => b.text === "Undo")));
  note("asked on Slack, restarted, started", { note: a.note, undoMinutes: Math.round((Date.parse(ra.undoUntil) - Date.now()) / 60_000), line });
  assert.equal(line.thread, ts); assert.ok(report.cases["asked on Slack, restarted, started"].undoMinutes >= 55);
  const again = await refused(QUOTE, "Sort the winter soups by season"); assert.match(again, /was started already/);
  slack.push("interactive", pressPayload(line.buttons[0].value));
  const after = await until("the line says what Undo did", () => said().find(m => /^Undone: /.test(m.text)));
  const ua = await record(a.dispatchId); note("undone on Slack: clean", { line: after.text, state: ua.state, left: ua.leftBehind ?? null, workspace: !!await workspace(ra.workspaceId) });
  assert.equal(ua.state, "undone"); assert.ok(!ua.leftBehind); assert.equal(await workspace(ra.workspaceId), null);

  // A program's message without a mark: the Assistant's own continue note.
  await client.sendMessage(await me(), "Go on with the list: write the dessert card in French, then rest."); await rests();
  const own = await refused("write the dessert card in French", "Write the dessert card in French"); note("its own continue note", { why: own }); assert.match(own, /can't tell who wrote all of that message/);

  // Two starts at the same moment on one quote.
  await types("Please check every price on the drinks list");
  const dry = await Promise.all([1, 2].map(() => plan("check every price on the drinks list", "Check the drinks prices")));
  const both = await Promise.allSettled(dry.map(d => act({ confirm: true, planId: d.planId, asked: "check every price on the drinks list" })));
  const ids = [...new Set(both.flatMap(r => r.status === "fulfilled" && r.value.dispatchId ? [r.value.dispatchId] : []))]; for (const id of ids) await made(id);
  note("two at once", { results: both.map(r => r.status === "fulfilled" ? { started: r.value.started, dispatchId: r.value.dispatchId } : r.reason.message), workspaces: ids.length }); assert.equal(ids.length, 1);

  // Undo never loses anything.
  const undoCase = async (name, n, before, says) => {
    const words = `write card number ${n} for the ${name} table`; await types(`Please ${words}`);
    const r = await made((await go(words, `Write card ${n}`)).dispatchId), at = await folder(r); await before(r, at);
    const from = Date.now(); await call("follow.dispatch-undo", { dispatchId: r.id }); const ms = Date.now() - from, u = await until(`${name}: undone`, async () => { const u = await record(r.id); return u.state === "undone" && u; });
    note(`undo: ${name}`, { left: u.leftBehind ?? null, stays: !!await workspace(r.workspaceId), ms }); assert.match(u.leftBehind ?? "", says); assert.ok(await workspace(r.workspaceId), `${name}: the workspace stays`);
  };
  await undoCase("changed", 11, (_r, at) => fs.writeFile(join(at, "menu.txt"), "soup\nstew\n"), /menu\.txt|1 (?:changed )?file/);
  await undoCase("unpushed", 12, async (_r, at) => { await fs.writeFile(join(at, "bread.txt"), "rye\n"); await git(at, "add", "-A"); await git(at, "commit", "-qm", "bread"); }, /commit/);
  await undoCase("ignored", 14, (_r, at) => fs.writeFile(join(at, ".env.local"), "TABLE=2\n"), /1 file git ignores/);
  await undoCase("shared", 13, async (r, at) => { await client.createAgent({ provider: "acme-acp", model: "acme-1", cwd: at, workspaceId: r.workspaceId, title: "Baker" }); await new Promise(done => setTimeout(done, 2_000)); }, /1 other agent/);

  // Another Assistant: what they asked the one before.
  await types("Could you compare our three bread suppliers this week"); const old = await me();
  await call("follow.overseer-restart"); await until("a new Assistant", async () => { const id = await me(); return id && id !== old; }); await rests();
  const rows = (await client.fetchAgentTimeline(old, { direction: "tail", limit: 40 }).catch(e => ({ error: e.message }))), users = rows.entries?.map(e => e.item).filter(i => i.type === "user_message") ?? [];
  const p = await plan("compare our three bread suppliers", "Compare the bread suppliers");
  note("a new Assistant", { blockers: p.blockers, before: users.length, withIds: users.filter(i => i.messageId || i.clientMessageId).length, error: rows.error });
  const [major, minor] = report.version.match(/\d+/g).map(Number); if (major || minor >= 22) assert.deepEqual(p.blockers, []);

  // The longest read.
  if (ROWS) {
    await types("Please translate the lunch menu into Dutch");
    const turns = 20; await agentIs({ rows: Math.ceil(ROWS / turns) }); for (let i = 0; i < turns; i++) await types(`noted ${i}`); await agentIs({});
    const timed = async asked => { const from = performance.now(), r = await plan(asked, "Translate the lunch menu"); return { ms: Math.round(performance.now() - from), blockers: r.blockers }; };
    const none = await timed("nobody ever wrote these words here"), deep = await timed("translate the lunch menu into Dutch"), again = await timed("translate the lunch menu into Dutch");
    note("the longest read", { rows: ROWS, none, deep, again });
    assert.equal(none.blockers.length, 1); assert.deepEqual(deep.blockers, [], "words that deep are still theirs");
  }
  report.ok = true;
} catch (error) { report.error = String(error?.stack ?? error); process.exitCode = 1; console.error(report.error.slice(0, 3000)); }
finally { await fs.writeFile(join(out, "report.json"), JSON.stringify(report, null, 2)); await stop(); await slack.close(); }
console.log(report.ok ? "OK" : "FAILED"); process.exit();
