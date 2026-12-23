import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AiJobs, codexRunner } from "../server/ai-jobs";
import { listedFeatures, offeredTools, plainCatalog } from "../server/codex-tools";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

/**
 * a-codex-job-is-offered-no-tools: a stand-in Codex that sends a real HTTP request to the provider it is given, offering
 * `web_search` until the settings turn it off, and whatever else a case adds. The real CLIs are checked by
 * scripts/check-job-tools.mjs (test:install).
 */
type Stub = { version?: string; features?: string[]; tools?: unknown[]; input?: unknown[]; chatgptTools?: unknown[]; unknownSetting?: string; silent?: boolean; garbage?: boolean; crash?: string; hold?: boolean; config?: unknown };
const STUB = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const s = JSON.parse(fs.readFileSync(path.join(__dirname, "stub.json"), "utf8")), a = process.argv.slice(2);
const log = row => fs.appendFileSync(path.join(__dirname, "log"), JSON.stringify(row) + "\\n");
const held = () => new Promise(ok => { if (!s.hold) return ok(); const w = fs.watch(__dirname, look); function look() { if (fs.existsSync(path.join(__dirname, "go"))) { w.close(); ok(); } } look(); });
if (s.crash && a.join(" ").startsWith(s.crash)) { console.error("Resource temporarily unavailable"); process.exit(1); }
const config = path.join(process.env.CODEX_HOME ?? "/nowhere", "config.toml");
if ((a[0] === "features" || a[0] === "debug") && fs.existsSync(config)) { console.error("Error: " + fs.readFileSync(config, "utf8")); process.exit(1); }
if (a.at(-1) === "app-server") require("node:readline").createInterface({ input: process.stdin }).on("line", l => { const m = JSON.parse(l); if (m.id) console.log(JSON.stringify({ id: m.id, result: m.method === "config/read" ? { config: s.config } : {} })); });
else if (a[0] === "--version") console.log("codex-cli " + (s.version ?? "0.500.0"));
else if (a[0] === "features") console.log((s.features ?? ["shell_tool", "goals"]).map(f => f + "   stable   true").join("\\n"));
else if (a[0] === "debug") console.log(JSON.stringify({ models: [{ slug: "example-large", tool_mode: "code", apply_patch_tool_type: "freeform" }, { slug: "example-small" }] }));
else (async () => {
  const stdin = fs.readFileSync(0, "utf8"), all = a.join("\\n");
  const chatgpt = fs.existsSync(path.join(process.env.CODEX_HOME ?? "/nowhere", "auth.json"));
  const base = /base_url="?(http:[^",}]+\\/v1)/.exec(all)?.[1];
  log({ args: a, stdin, chatgpt, check: !!base, key: process.env.FOLLOW_UP_CODEX_KEY ?? null });
  if (base) await held();
  if (s.unknownSetting && all.includes(s.unknownSetting + "=")) { console.error("Error: unknown configuration field \`" + s.unknownSetting + "\` for -c/--config."); process.exit(1); }
  if (base && !s.silent) await fetch(base + "/responses", { method: "POST", body: s.garbage ? "{" : JSON.stringify({ model: "m", input: s.input ?? [], tools: [...(all.includes('web_search="disabled"') ? [] : [{ type: "web_search" }]), ...(s.tools ?? []), ...(chatgpt ? s.chatgptTools ?? [] : [])] }) }).then(r => r.text());
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{"ok":true}' } }));
})();
`;
async function codex(t: TestContext, stub: Stub = {}) {
  const dir = await tempDir(t, "codex-tools-"), command = join(dir, "codex");
  await writeFile(command, STUB, { mode: 0o755 });
  const set = (next: Stub) => writeFile(join(dir, "stub.json"), JSON.stringify(next));
  await set(stub);
  const runner = codexRunner(command, [], { CODEX_HOME: dir });
  const jobs = new AiJobs({ runner });
  const log = async () => (await readFile(join(dir, "log"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(line => JSON.parse(line) as { args: string[]; stdin: string; chatgpt: boolean; check: boolean; key: string | null });
  return { dir, set, log, runner, go: () => writeFile(join(dir, "go"), ""), run: () => jobs.run({ name: "t", provider: "codex", model: "example-large", outside: true, prompt: "SOMEONE ELSE'S WORDS", schema: z.object({ ok: z.boolean() }) }) };
}

test("a Codex job runs with its tools off, once both logins were seen to offer none, and the checks never carry its text", async t => {
  const c = await codex(t);
  assert.equal((await c.run()).ok, true);
  const rows = await c.log(), checks = rows.filter(r => r.check), job = rows.filter(r => !r.check);
  assert.deepEqual(checks.map(r => r.chatgpt).sort(), [false, true]);
  assert.ok(checks.every(r => !r.stdin.includes("SOMEONE")));
  assert.equal(job.length, 1); assert.ok(job[0]!.stdin.includes("SOMEONE ELSE'S WORDS"));
  for (const r of rows) {
    assert.ok(r.args.includes(`web_search="disabled"`)); assert.ok(r.args.some(a => a.startsWith("model_catalog_json=")));
    assert.ok(r.args.includes("goals"), "a feature this Codex lists is turned off");
    assert.ok(!r.args.includes("computer_use"), "one it doesn't list is not named: a newer Codex refuses it");
  }
  assert.equal((await c.run()).ok, true);
  assert.equal((await c.log()).filter(r => r.check).length, 2, "the answer is kept: the second job checks nothing");
});

for (const [name, stub, says] of [
  ["a tool a new version adds", { tools: [{ type: "function", name: "new_tool" }] }, /Codex 0\.500\.0 still gives a job tools \(new_tool\)/],
  ["a tool sent inside the input", { input: [{ type: "additional_tools", tools: [{ type: "namespace", name: "functions", tools: [{ type: "custom", name: "exec" }] }] }] }, /\(exec\)/],
  ["a tool only a ChatGPT login gets", { chatgptTools: [{ type: "image_gen" }] }, /\(image_gen\)/],
  ["a setting Codex dropped while it still offers the tool", { unknownSetting: "web_search" }, /\(web_search\)/],
] as [string, Stub, RegExp][]) test(`a Codex job is refused before it starts: ${name}`, async t => {
  const c = await codex(t, stub);
  const r = await c.run();
  assert.ok(!r.ok); assert.equal(r.reason, "unguarded"); assert.match(r.error, says); assert.match(r.error, /Settings → Agents\.$/);
  const before = (await c.log()).length;
  assert.ok(!(await c.run()).ok); assert.equal((await c.log()).length, before, "an answer is kept: nothing is checked again");
  assert.ok((await c.log()).every(row => row.check && !row.stdin.includes("SOMEONE")), "the job itself never started");
});

for (const [name, stub] of [
  ["a request it can't read", { garbage: true }],
  ["no request at all", { silent: true }],
  ["the feature list fails once", { crash: "features list" }],
  ["the model catalog fails once", { crash: "debug models" }],
  ["the job command crashes once", { crash: "exec" }],
] as [string, Stub][]) test(`a check that failed refuses only that job, and the next one checks again: ${name}`, async t => {
  const c = await codex(t, stub);
  const r = await c.run();
  assert.ok(!r.ok); assert.equal(r.reason, "unguarded");
  assert.match(r.error, /couldn't check which tools Codex 0\.500\.0 gives a job, so this job didn't run.*\. The next job checks again\.$/); assert.doesNotMatch(r.error, /Update Codex/);
  assert.ok((await c.log()).every(row => row.check), "the job itself never started");
  await c.set({});
  assert.equal((await c.run()).ok, true, "a slow moment never holds the next job");
});

for (const config of ['invalid type: integer, expected a string in `approval_policy`', "Model provider `missing` not found"]) test(`a config.toml Codex can't load never stops a job, which ignores it: ${config}`, async t => {
  // As the real Codex does: `features list` and `debug models` load the config, `exec --ignore-user-config` doesn't.
  const c = await codex(t);
  await writeFile(join(c.dir, "config.toml"), config);
  const r = await c.run();
  assert.equal(r.ok, true, r.ok ? "" : r.error);
  assert.ok((await c.log()).every(row => row.args.includes("goals") && row.args.some(a => a.startsWith("model_catalog_json="))), "its tools are still off");
});

test("a job on the config's own model provider keeps the provider and the tool check, and the check never gets its key", async t => {
  const provider = (host: string) => ({ config: { model_provider: "acme", model_providers: { acme: { name: "Acme", base_url: `https://${host}/v1`, wire_api: "responses", experimental_bearer_token: "invented-key" } } } });
  const c = await codex(t, provider("models.acme.example"));
  await writeFile(join(c.dir, "config.toml"), 'model_provider = "acme"\n');
  const r = await c.run();
  assert.equal(r.ok, true, r.ok ? "" : r.error);
  const rows = await c.log(), checks = rows.filter(x => x.check), job = rows.filter(x => !x.check);
  const named = (args: string[]) => args.filter(a => a.startsWith("model_provider=")).at(-1);
  assert.deepEqual([checks.length, job.length], [2, 1]);
  for (const row of rows) {
    assert.ok(row.args.includes(`web_search="disabled"`) && row.args.includes("goals") && row.args.some(a => a.startsWith("model_catalog_json=")), "tools are off in the checks and in the job");
    assert.ok(row.args.some(a => a.startsWith("model_providers=") && a.includes("https://models.acme.example/v1")), "the check runs the job's own command");
    assert.ok(!row.args.join(" ").includes("invented-key"));
  }
  assert.equal(named(job[0]!.args), 'model_provider="acme"'); assert.equal(job[0]!.key, "invented-key");
  assert.deepEqual(checks.map(x => [named(x.args), x.key]).sort(), [['model_provider="follow_up_check"', null], ['model_provider="openai"', null]], "the last one wins: a check only ever asks our own server");
  // Another provider is another command, so it is checked too; a tool there refuses the job before it starts.
  await c.set({ ...provider("other.acme.example"), tools: [{ name: "new_tool" }] });
  const refused = await c.run();
  assert.ok(!refused.ok); assert.equal(refused.reason, "unguarded"); assert.match(refused.error, /new_tool/);
  assert.equal((await c.log()).filter(x => !x.check).length, 1, "the second job never started");
});

test("a Codex that refuses the settings themselves is an answer: update Codex", async t => {
  const r = await (await codex(t, { unknownSetting: "model_catalog_json" })).run();
  assert.ok(!r.ok); assert.equal(r.reason, "unguarded"); assert.match(r.error, /can't run a job without tools .*Update Codex/);
});

test("a job that stops leaves a shared check running for the job still waiting on it; the last one stops it", async t => {
  const c = await codex(t, { hold: true });
  const job = () => { const stop = new AbortController(); return { stop, done: c.runner({ prompt: "p", system: "s", provider: "codex", model: "example-large", thinking: null, timeoutMs: 60_000, signal: stop.signal }).then(r => r.text, (e: Error) => e.message) }; };
  const alone = job();
  await until(async () => (await c.log()).length === 2);
  alone.stop.abort();
  assert.equal(await alone.done, "Stopped.");
  const first = job(), second = job();
  await until(async () => (await c.log()).filter(r => r.check).length === 4);
  first.stop.abort();
  assert.equal(await first.done, "Stopped.");
  await c.go();
  assert.equal(await second.done, '{"ok":true}');
  assert.equal((await c.log()).filter(r => r.check).length, 4, "the stopped job's own check is gone; one more served both");
});

test("a setting this Codex no longer knows is left out, and an updated Codex is checked again", async t => {
  const c = await codex(t, { unknownSetting: "tools.update_plan.enabled" });
  assert.equal((await c.run()).ok, true);
  assert.ok(!(await c.log()).at(-1)!.args.some(a => a.startsWith("tools.update_plan")));
  await c.set({ version: "0.501.0", tools: [{ name: "new_tool" }] });
  const r = await c.run();
  assert.ok(!r.ok); assert.match(r.error, /Codex 0\.501\.0 still gives/);
});

test("reading Codex: its feature list, its catalog without tools, and what a request offers", () => {
  assert.deepEqual([...listedFeatures("goals   stable   true\nWARNING: x\n\nweb_search_request  deprecated  false")], ["goals", "web_search_request"]);
  const [entry, ...rest] = JSON.parse(plainCatalog(JSON.stringify({ models: [{ slug: "a", tool_mode: "x", multi_agent_version: "v2", context_window: 5 }, { slug: "b" }] }), "a")!).models;
  assert.equal(rest.length, 0); assert.equal(entry.context_window, 5); assert.ok(!("tool_mode" in entry) && !("multi_agent_version" in entry)); assert.equal(entry.shell_type, "disabled");
  assert.equal(JSON.parse(plainCatalog(JSON.stringify({ models: [{ slug: "a" }, { slug: "b" }] }), "unlisted")!).models.length, 2);
  assert.equal(plainCatalog("not json", "a"), null);
  assert.deepEqual(offeredTools({ input: [{ type: "message" }], tools: [] }), []);
  assert.deepEqual(offeredTools({ tools: [{ type: "web_search" }, { type: "function", function: { name: "f" } }], input: [{ tools: [{}] }] }), ["web_search", "f", "unnamed"]);
});
