// send-to-paseo-setup-says-what-is-true (invariant 260): Send to Paseo's setup card and Settings section say exactly
// what is detected: not installed, installing, installed but off, installed and not paired, working, or unknown (never
// read as absent). The one-click Install goes through Paseo's own plugin install and answers at once; a hung daemon
// never holds the RPC past the reply deadline. Fixtures are fictional.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SEND_TO_PASEO_ID, SEND_TO_PASEO_SOURCE, sendToPaseoLine, sendToPaseoState, sendToPaseoSteps, type PluginRow } from "../shared/send-to-paseo";
import { REPLY_MS, SendToPaseoSetup, installSource, serverIdFrom, type SendToPaseoDeps } from "../server/send-to-paseo";

const NOW = Date.parse("2026-03-02T10:00:00Z");
const base = { summary: null, installing: false, installError: null, canInstall: true, now: NOW };
const row = (extra: Partial<PluginRow> = {}): PluginRow => ({ id: SEND_TO_PASEO_ID, enabled: true, status: "running", ...extra });

test("send-to-paseo state: each detected state and the words for it", () => {
  const absent = sendToPaseoState({ ...base, rows: [{ id: "follow-up" }] });
  assert.equal(absent.state, "absent");
  assert.deepEqual(sendToPaseoSteps(absent), { plugin: "now", extension: "later" });
  assert.equal(sendToPaseoLine(absent).text, "Not installed");

  const unpaired = sendToPaseoState({ ...base, rows: [row()], summary: { state: "running", paired: false } });
  assert.equal(unpaired.state, "unpaired");
  assert.deepEqual(sendToPaseoSteps(unpaired), { plugin: "done", extension: "now" });
  assert.equal(sendToPaseoLine(unpaired).text, "Installed. Not paired with Chrome yet");

  const working = sendToPaseoState({ ...base, rows: [row()], summary: { state: "running", paired: true } });
  assert.equal(working.state, "working");
  assert.deepEqual(sendToPaseoSteps(working), { plugin: "done", extension: "done" });
  assert.deepEqual(sendToPaseoLine(working), { tone: "success", text: "Working: paired with Chrome" });

  const disabled = sendToPaseoState({ ...base, rows: [row({ enabled: false })] });
  assert.equal(disabled.state, "off"); assert.equal(disabled.disabled, true);
  const failed = sendToPaseoState({ ...base, rows: [row({ status: "failed", error: "Build failed" })] });
  assert.equal(failed.state, "off"); assert.equal(failed.disabled, false); assert.match(failed.detail!, /Build failed/);
  const bridgeDown = sendToPaseoState({ ...base, rows: [row()], summary: { state: "failed", paired: true } });
  assert.equal(bridgeDown.state, "off");
  assert.equal(sendToPaseoLine(bridgeDown).tone, "warning");

  assert.equal(sendToPaseoState({ ...base, rows: [row()], installing: true }).state, "installing");
});

test("send-to-paseo state: what couldn't be read is unknown, never absent", () => {
  const noList = sendToPaseoState({ ...base, rows: null });
  assert.equal(noList.state, "unknown");
  assert.deepEqual(sendToPaseoSteps(noList), { plugin: "later", extension: "later" });
  // Installed, its own status unreadable (an older plugin, a busy daemon): the pairing steps stay in view.
  const noSummary = sendToPaseoState({ ...base, rows: [row()] });
  assert.equal(noSummary.state, "unknown");
  assert.deepEqual(sendToPaseoSteps(noSummary), { plugin: "done", extension: "now" });
});

function fakeDeps(over: Partial<SendToPaseoDeps> = {}) {
  const calls: string[] = [];
  let rows: PluginRow[] = [];
  let paired = false;
  const deps: SendToPaseoDeps = {
    async listPlugins() { calls.push("list"); return rows; },
    async invoke(id, method, input) { calls.push(`${id}:${method}:${JSON.stringify(input)}`); return { state: "running", paired, lastSendAt: null, lastSendFailed: false }; },
    install: async source => { calls.push(`install:${source}`); rows = [row()]; },
    enable: async id => { calls.push(`enable:${id}`); rows = rows.map(r => r.id === id ? { ...r, enabled: true } : r); },
    async serverId() { return "srv_example"; },
    ...over,
  };
  return { deps, calls, set: (next: PluginRow[], p = paired) => { rows = next; paired = p; } };
}

test("send-to-paseo setup: reads the plugin list and its summary, cached, fresh skips the cache", async () => {
  let now = NOW;
  const f = fakeDeps({ now: () => now });
  const s = new SendToPaseoSetup(f.deps);
  assert.equal((await s.view()).state, "absent");
  f.set([row()], true);
  assert.equal((await s.view()).state, "absent", "a read inside the cache window answers from it");
  assert.equal((await s.view(true)).state, "working");
  assert.ok(f.calls.includes(`${SEND_TO_PASEO_ID}:send-to-paseo.summary:{"serverId":"srv_example"}`), "the summary RPC gets this daemon's server id");
  now += 11_000; f.set([row()], false);
  assert.equal((await s.view()).state, "unpaired", "the cache expires");
  // Turned off in Paseo: no summary call (it would wake nothing, but there's nothing to ask).
  f.set([row({ enabled: false })]); f.calls.length = 0;
  assert.equal((await s.view(true)).state, "off");
  assert.ok(!f.calls.some(c => c.includes("summary")));
});

test("send-to-paseo setup: one-click Install goes through Paseo's plugin install, answers installing at once, reads back", async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const f = fakeDeps();
  const install = f.deps.install!;
  f.deps.install = async source => { await gate; await install(source); };
  const s = new SendToPaseoSetup(f.deps);
  const started = await s.install();
  assert.equal(started.state, "installing", "answers before Paseo finishes");
  assert.equal((await s.install()).state, "installing", "a second click joins the running install");
  assert.equal((await s.view(true)).state, "installing");
  release(); await s.settled();
  assert.deepEqual(f.calls.filter(c => c.startsWith("install:")), [`install:${SEND_TO_PASEO_SOURCE}`], "installed once, from npm");
  assert.equal((await s.view()).state, "unpaired");
  // Already installed: Install changes nothing.
  assert.equal((await s.install()).state, "unpaired");
  assert.equal(f.calls.filter(c => c.startsWith("install:")).length, 1);
});

test("send-to-paseo setup: a failed install says why and stays absent", async () => {
  const f = fakeDeps({ install: async () => { throw new Error("npm couldn't reach the registry"); } });
  const s = new SendToPaseoSetup(f.deps);
  await s.install(); await s.settled();
  const view = await s.view();
  assert.equal(view.state, "absent");
  assert.match(sendToPaseoLine(view).text, /didn't finish: npm couldn't reach the registry/);
});

test("send-to-paseo setup: Turn on only for a plugin turned off in Paseo", async () => {
  const f = fakeDeps();
  f.set([row({ enabled: false })]);
  const s = new SendToPaseoSetup(f.deps);
  assert.equal((await s.enable()).state, "checking");
  await s.settled();
  assert.ok(f.calls.includes(`enable:${SEND_TO_PASEO_ID}`));
  assert.equal((await s.view()).state, "unpaired");
  f.calls.length = 0;
  await s.enable();
  assert.ok(!f.calls.some(c => c.startsWith("enable:")), "a running plugin is left alone");
});

test("send-to-paseo setup: a hung daemon never holds the reply past REPLY_MS", async () => {
  const f = fakeDeps({ listPlugins: () => new Promise(() => {}) });
  const s = new SendToPaseoSetup(f.deps);
  const t0 = Date.now();
  const view = await s.view();
  assert.ok(Date.now() - t0 < REPLY_MS + 200);
  assert.equal(view.state, "checking");
});

test("send-to-paseo setup: server id and install source", async () => {
  assert.equal(await serverIdFrom("/nonexistent", { PASEO_SERVER_ID: "srv_example" })(), "srv_example");
  assert.equal(await serverIdFrom("/nonexistent", {})(), null);
  assert.equal(installSource(SEND_TO_PASEO_SOURCE, {}), "npm:send-to-paseo");
  assert.equal(installSource(SEND_TO_PASEO_SOURCE, { FOLLOW_UP_SEND_TO_PASEO_SOURCE: "/tmp/stub" }), "/tmp/stub");
});

test("send-to-paseo setup: its own setup page and Settings show the one card; never in Needs you or Home (invariant 451)", () => {
  const onboarding = readFileSync("client/onboarding.tsx", "utf8");
  const settings = readFileSync("client/send-to-paseo.tsx", "utf8");
  assert.match(onboarding, /<SendToPaseoCard theme=\{theme\} compact=\{compact\}/, "setup's Send to Paseo page sets it up in place");
  assert.doesNotMatch(onboarding, /title: "Send to Paseo"/, "Done no longer links out for it");
  assert.match(settings, /export function SendToPaseoRow[\s\S]*<SendToPaseoCard [^>]*quiet/);
  for (const file of ["client/home.tsx", "server/inbox.ts", "shared/inbox.ts"]) assert.doesNotMatch(readFileSync(file, "utf8"), /send-to-paseo"|SendToPaseo/, `${file} never shows it`);
});
