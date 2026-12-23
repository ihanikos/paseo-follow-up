// An AI job is offered no tools, read from the request each real CLI sends (a-codex-job-is-offered-no-tools and
// sources-are-read-only; part of test:install). No model, no credentials: every CLI talks to a server on 127.0.0.1.
//
//   tsx scripts/check-job-tools.mjs            the Claude Code and Codex on PATH (CI: the pins in agent-pins.json)
//   tsx scripts/check-job-tools.mjs --newest   the newest Claude Code, Codex, Pi and OpenCode, installed from npm into a
//                                              temp folder: before a release and before a pin moves (docs/releasing.md)
//
// A CLI version that gives a job a tool our settings don't turn off fails here with the tool's name. Each CLI is also
// asked once without the job's settings and must then offer tools, so a check that sees nothing can't pass.
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { claudeArgs, claudeRunner, codexArgs, codexRunner, piRunner } from "../server/ai-jobs.ts";
import { codexPlan, offeredTools, offeredWith } from "../server/codex-tools.ts";
import { lockedConfig } from "../server/job-agent.ts";
import { freePort } from "./free-port.mjs";
import { applyEnv, harnessEnv } from "./harness-env.mjs";

const exec = promisify(execFile);
const REAL = ["claude", "codex"];
const root = await mkdtemp(join(tmpdir(), "follow-job-tools-"));
// Nothing of the caller's reaches a CLI: no login, no agent session, no `npm run` setting (it would point the install
// below at the checkout). The jobs' own runners take the process's environment, so it is replaced for this process.
applyEnv(harnessEnv(root, { real: REAL, strip: Object.keys(process.env).filter(key => /^(npm_|OPENAI_|ANTHROPIC_|CLAUDE_|OPENCODE)/.test(key) && !/^CLAUDE_(SECURESTORAGE_)?CONFIG_DIR$/.test(key)) }));
const signal = new AbortController().signal;
const newest = process.argv.includes("--newest");
const offers = new Map(); // the first path segment (one per run) -> the tools each model request offered
const api = createServer((req, res) => {
  let body = ""; req.on("data", d => { body += d; });
  req.on("end", () => {
    const run = req.url.split("/")[1];
    if (req.method !== "POST" || !/\/(messages|responses|chat\/completions)(\?|$)/.test(req.url)) { res.writeHead(200, { "content-type": "application/json" }); return res.end("{}"); }
    offers.set(run, [...(offers.get(run) ?? []), offeredTools(JSON.parse(body))]);
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (/\/messages/.test(req.url)) {
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "ok" } });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
      send("message_stop", {});
      return res.end();
    }
    if (/\/responses/.test(req.url)) {
      const item = { type: "message", role: "assistant", id: "m1", content: [{ type: "output_text", text: "ok" }] };
      for (const event of [{ type: "response.created", response: { id: "r1" } }, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response: { id: "r1", output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      return res.end();
    }
    const send = (delta, finish_reason) => res.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    send({ role: "assistant", content: "ok" }, null); send({}, "stop"); res.end("data: [DONE]\n\n");
  });
});
await new Promise(ok => api.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${api.address().port}`;
const fails = [], passes = [];
const input = (model, extra = {}) => ({ prompt: "Reply with ok.", system: "Answer.", model, thinking: null, timeoutMs: 60_000, signal, ...extra });
const folder = async name => { const dir = join(root, name); await mkdir(dir, { recursive: true }); return dir; };
const version = command => exec(command, ["--version"], { timeout: 30_000 }).then(r => r.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? "unknown");
/** One CLI's verdict: `jobs` are [model, tools offered]; `open` is what it offers without the job's settings. */
function judge(name, jobs, open) {
  if (!open?.length) fails.push(`${name}: offered no tools even without the job's settings, so this check can't see them`);
  for (const [model, tools] of jobs) if (!tools) fails.push(`${name} (${model}): sent no model request`); else if (tools.length) fails.push(`${name} (${model}): a job is offered ${tools.join(", ")}`);
  if (!fails.some(f => f.startsWith(name))) passes.push(`${name} (${jobs.length} ${jobs.length === 1 ? "model" : "models"})`);
}
const servers = new Set();
const stop = server => { servers.delete(server); try { process.kill(-server.pid, "SIGKILL"); } catch { /* already gone */ } };
process.on("exit", () => servers.forEach(stop));
for (const name of ["SIGINT", "SIGTERM"]) process.on(name, () => process.exit(1));
const seen = run => offers.get(run)?.flat() ?? null;

async function claude(command) {
  const ask = async (model, run, args) => { const dir = await folder(run); await claudeRunner(command, args, { HOME: dir, CLAUDE_CONFIG_DIR: dir, ANTHROPIC_BASE_URL: `${base}/${run}`, ANTHROPIC_API_KEY: "sk-ant-fixture-key", DISABLE_AUTOUPDATER: "1" })(input(model)); return seen(run); };
  const models = ["haiku", "sonnet", "opus"];
  const [open, ...jobs] = await Promise.all([ask("haiku", "claude-open", () => ["-p", "--model", "haiku", "--output-format", "json"]), ...models.map(m => ask(m, `claude-${m}`, claudeArgs))]);
  judge(`Claude Code ${await version(command)}`, models.map((m, i) => [m, jobs[i]]), open);
}

async function codex(command) {
  const env = process.env;
  await mkdir(env.CODEX_HOME, { recursive: true });
  const cli = { command, prefix: [], env, signal };
  const args = model => (cwd, extra) => codexArgs({ model, cwd }, extra);
  const { models } = JSON.parse((await exec(command, ["debug", "models", "--bundled"], { env, timeout: 30_000, maxBuffer: 2 ** 25 })).stdout);
  // Every model this Codex knows, one it doesn't, and its default: what it offers depends on the model.
  const names = [...models.map(m => m.slug), "example-large", ""], jobs = [];
  const open = await offeredWith(cli, args(names[0]), { catalog: null, flags: () => [] });
  const queue = [...names];
  await Promise.all(Array.from({ length: 4 }, async () => { for (let m = queue.shift(); m !== undefined; m = queue.shift()) await codexPlan(cli, { model: m, thinking: null, endpoint: [] }, args(m)).then(() => jobs.push([m || "default", []]), error => { fails.push(`Codex (${m || "default"}): ${error.message}`); }); }));
  // A config.toml Codex can't load stops `codex features list` and `codex debug models`, never a job, which ignores it.
  for (const [i, config] of ['model_provider = "missing"', "approval_policy = 7"].entries()) {
    const home = await folder(`codex-config-${i}`);
    await writeFile(join(home, "config.toml"), config);
    await codexPlan({ ...cli, env: { ...cli.env, CODEX_HOME: home } }, { model: names[0], thinking: null, endpoint: [] }, args(names[0])).catch(error => { fails.push(`Codex with ${config}: ${error.message}`); });
  }
  // The whole job on a model provider of the developer's own, read at that provider: one like OpenAI, and one with another name.
  await Promise.all(["OpenAI", "Example"].map(async name => {
    const run = `codex-provider-${name.toLowerCase()}`, home = await folder(run);
    await writeFile(join(home, "config.toml"), `model_provider = "example"\n[model_providers.example]\nname = "${name}"\nbase_url = "${base}/${run}/v1"\nwire_api = "responses"\nexperimental_bearer_token = "example"\n`);
    await codexRunner(command, [], { CODEX_HOME: home })(input(names[0])).catch(error => { fails.push(`Codex on a provider named ${name}: ${error.message}`); });
    jobs.push([`${names[0]} on a provider named ${name}`, seen(run)]);
  }));
  judge(`Codex ${await version(command)}`, jobs, open);
}

async function pi(command) {
  const ask = async (run, prefix, runner = piRunner) => {
    const dir = await folder(run), agent = await folder(`${run}/agent`);
    await writeFile(join(agent, "models.json"), JSON.stringify({ providers: { example: { baseUrl: `${base}/${run}/v1`, api: "openai-completions", apiKey: "example", models: [{ id: "example-chat", name: "Example", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8000, maxTokens: 500 }] } } }));
    const env = { HOME: dir, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1" };
    if (prefix) { const child = exec(command, prefix, { env: Object.assign({}, process.env, env), timeout: 60_000 }); child.child.stdin.end("Reply with ok."); await child; }
    else await runner(command, [], env)(input("example/example-chat"));
    return seen(run);
  };
  const [open, job] = await Promise.all([ask("pi-open", ["-p", "--no-session", "--model", "example/example-chat", "Answer."]), ask("pi-job")]);
  judge(`Pi ${await version(command)}`, [["example-chat", job]], open);
}

/** OpenCode runs a job in a Paseo session; Paseo turns lockedConfig's `permission` into this one rule for the session. */
async function opencode(command) {
  const action = lockedConfig("opencode").providerOptions.permission;
  const ask = async (run, permission) => {
    const dir = await folder(run), port = await freePort(), url = `http://127.0.0.1:${port}`;
    await writeFile(join(dir, "opencode.json"), JSON.stringify({ provider: { example: { npm: "@ai-sdk/openai-compatible", name: "Example", options: { baseURL: `${base}/${run}/v1`, apiKey: "example" }, models: { "example-chat": { name: "Example", tool_call: true } } } } }));
    const server = spawn(command, ["serve", "--port", String(port), "--hostname", "127.0.0.1"], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, stdio: "ignore", detached: true });
    servers.add(server);
    const post = (path, body) => fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) }).then(r => r.json());
    try {
      const deadline = Date.now() + 30_000;
      while (!await fetch(`${url}/config`, { signal: AbortSignal.timeout(2000) }).then(r => r.ok, () => false)) { if (Date.now() > deadline) throw new Error("OpenCode didn't start"); await new Promise(ok => setTimeout(ok, 200)); }
      const session = await post("/session", { title: "Job", ...(permission ? { permission } : {}) });
      await post(`/session/${session.id}/message`, { model: { providerID: "example", modelID: "example-chat" }, parts: [{ type: "text", text: "Reply with ok." }] });
      return seen(run);
    } finally { stop(server); }
  };
  const [open, job] = await Promise.all([ask("opencode-open"), ask("opencode-job", [{ permission: "*", pattern: "*", action }])]);
  judge(`OpenCode ${await version(command)}`, [["example-chat", job]], open);
}

try {
  let bin = name => name;
  if (newest) {
    const dir = await folder("newest");
    await writeFile(join(dir, "package.json"), "{}");
    await exec("npm", ["install", "--no-audit", "--no-fund", "@anthropic-ai/claude-code@latest", "@openai/codex@latest", "@earendil-works/pi-coding-agent@latest", "opencode-ai@latest"], { cwd: dir, timeout: 300_000, maxBuffer: 2 ** 24 });
    bin = name => join(dir, "node_modules/.bin", name);
  }
  const checks = { claude, codex, ...(newest ? { pi, opencode } : {}) };
  await Promise.all(Object.entries(checks).map(([name, check]) => check(bin(name)).catch(error => { fails.push(`${name}: ${error.message}`); })));
} finally {
  api.closeAllConnections(); api.close();
  await rm(root, { recursive: true, force: true });
}
for (const line of fails) console.error(`FAIL check-job-tools: ${line}`);
if (!fails.length) console.log(`PASS: a job is offered no tools on ${passes.join(", ")}, read from their real requests.`);
process.exit(fails.length ? 1 : 0);
