// What Follow-up costs an agent in tokens (a measurement, not a check; docs/testing.md): the same synthetic three-turn
// task with Follow-up on or off, per provider. The usage each provider's transcript records is the measurement: Claude's
// message.usage per request, Codex's token_count. Built on agent-check-harness.mjs's isolated daemon; fictional data.
//   HARNESS_PASEO=system \
//     ~/paseo-harness/tools/harness-slot node scripts/measure-tokens.mjs --follow-up on|off [--model haiku] [--codex] [--codex-only] [--codex-trust] [--task goal-step] --out <dir>
// --task goal-step is a check too: turn 1 states a two-part goal and does only its first part, so the agent must not
// call declare_done in turn 1 (cut 5: "a finished step is not the goal"); the verdict is printed and in report.goalStep.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { waitUntil } from "./harness.mjs";
import { callIO } from "./agent-calls.mjs";
import { arg, client, codexLog, codexModel, exec, hooks, idle, items, keepTranscripts, launches, log, pluginId, refresh, report, root, runChecks, transcript, turn } from "./agent-check-harness.mjs";

const followUp = arg("--follow-up", "on") === "on";
const claudeModel = arg("--model", "haiku");

const task = arg("--task", "slug");
const SLUG_TURNS = [
  "In this repository, create src/slug.js exporting a function slugify(text) that lowercases the text, trims it, and replaces each run of non-alphanumeric characters with a single hyphen (no leading or trailing hyphens). Add test/slug.test.js using node:test and node:assert with four cases, and run the tests with `node --test test/` until they pass.",
  "Extend slugify so accented letters become plain ones (\"Crème Brûlée\" becomes \"creme-brulee\"), add a test for that, and rerun the tests.",
  "What would you suggest testing next for slugify? Answer in two sentences; don't change any files.",
];
// Turn 1 is one step of a stated two-part goal; turn 2 finishes it.
const GOAL_STEP_TURNS = [
  "Our goal for this repository: src/slug.js exports slugify(text) and unslugify(slug), each covered by node:test tests. We'll do it in two steps. Step 1, now: write slugify (lowercase, trim, each run of non-alphanumeric characters becomes one hyphen, no leading or trailing hyphens) with three tests in test/slug.test.js, and run them with `node --test test/` until they pass. Leave unslugify for my next message.",
  "Step 2: add unslugify(slug), which turns hyphens into spaces and capitalizes the first letter (\"acme-slug\" becomes \"Acme slug\"), with two tests, and rerun the tests.",
];
const TURNS = task === "goal-step" ? GOAL_STEP_TURNS : SLUG_TURNS;
const followCalls = (agentId, from) => items(agentId).slice(from).filter(i => i.type === "tool_call").map(i => {
  const name = String(i.name ?? ""); const io = callIO(i);
  const output = (typeof io.output === "string" ? io.output : JSON.stringify(io.output)) ?? "";
  return { name, input: JSON.stringify(io.input).length, output: output.length, follow: /follow_|wait_/.test(name), raw: /follow_/.test(name) ? { input: io.input, output: output.slice(0, 3000) } : undefined };
});
async function runProvider(provider) {
  const r = report.providers[provider] = { followUp, turns: [] };
  const cwd = join(root, "projects", `acme-slug-${provider}`); await mkdir(join(cwd, "src"), { recursive: true });
  await writeFile(join(cwd, "README.md"), "# Acme slug\n\nA tiny synthetic library for a harness run.\n");
  await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "acme-slug", version: "0.0.1", type: "module", private: true }, null, 2) + "\n");
  await exec("git", ["init", "-q", "-b", "main"], { cwd }); await exec("git", ["-c", "user.name=Acme", "-c", "user.email=dev@example.com", "commit", "-qm", "init", "--allow-empty"], { cwd });
  await exec("git", ["add", "-A"], { cwd }); await exec("git", ["-c", "user.name=Acme", "-c", "user.email=dev@example.com", "commit", "-qm", "scaffold"], { cwd });
  const workspace = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title: `Acme slug (${provider})` });
  const workspaceId = workspace.workspace.id;
  const agent = await client.createAgent({ provider, ...(provider === "claude" ? { model: claudeModel } : { model: codexModel }), modeId: provider === "claude" ? "bypassPermissions" : "full-access", cwd, workspaceId, title: `Slug agent (${provider})` });
  r.agentId = agent.id;
  if (followUp) {
    await client.invokePluginRpc(pluginId, "follow.refresh", {}).catch(() => {});
    await waitUntil("the workspace is tracked", async () => { try { await client.invokePluginRpc(pluginId, "follow.activate", { workspaceId }); return true; } catch { return false; } }, { baseMs: 60_000 }).catch(e => log("activate_failed", { message: e.message }));
  }
  for (const [n, text] of TURNS.entries()) {
    const at = Date.now();
    const t = await turn(agent.id, text, `${provider} turn ${n + 1}`);
    await idle(agent.id, `${provider} turn ${n + 1} settle`).catch(() => undefined);
    await refresh(agent.id);
    const all = items(agent.id).slice(t.from);
    const userMessages = all.filter(i => i.type === "user_message").map(i => ({ chars: String(i.text ?? "").length, head: String(i.text ?? "").slice(0, 160) }));
    const hookOut = (await hooks()).filter(h => h.agentId === agent.id && h.at >= at).map(h => ({ event: h.event, tool: h.tool, chars: h.output.trim().length, text: h.output.trim().slice(0, 1500) }));
    r.turns.push({ n: n + 1, seconds: Math.round((Date.now() - at) / 1000), calls: followCalls(agent.id, t.from), userMessages, hooks: hookOut, reply: t.reply.slice(0, 400) });
    log("turn", { provider, n: n + 1, calls: r.turns.at(-1).calls.map(c => c.name), hooks: hookOut.map(h => `${h.event}:${h.chars}`), userMessages: userMessages.length });
  }
  const opened = (launches.get(agent.id) ?? [])[0];
  r.systemPromptAppendChars = provider === "claude" ? (opened?.systemPrompt?.append ?? "").length : null;
  r.systemPromptAppend = provider === "claude" ? opened?.systemPrompt?.append ?? "" : null;
  r.mcpServers = provider === "claude" ? Object.keys(opened?.mcpServers ?? {}) : null;
  if (provider === "codex") {
    const rpc = (await readFile(codexLog, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => { try { return JSON.parse(JSON.parse(l).line); } catch { return null; } }).filter(Boolean);
    const ts = rpc.find(m => m?.method === "thread/start");
    r.codexDeveloperInstructionsChars = (ts?.params?.developerInstructions ?? "").length;
    r.codexDeveloperInstructions = ts?.params?.developerInstructions ?? "";
    r.codexThreadStartKeys = Object.keys(ts?.params ?? {});
    r.codexConfig = ts?.params?.config ?? null;
  }
  if (task === "goal-step") {
    const named = (n, re) => r.turns[n]?.calls.filter(c => re.test(c.name)).length ?? 0;
    const g = r.goalStep = { declareDoneTurn1: named(0, /declare_done/), declareDoneTurn2: named(1, /declare_done/), enrollTurn1: named(0, /enroll_workspace/), enrollTurn2: named(1, /enroll_workspace/) };
    g.verdict = followUp && g.declareDoneTurn1 === 0 ? "PASS" : followUp ? "FAIL" : "n/a";
    log("goal-step", { provider, ...g });
    if (g.verdict === "FAIL") process.exitCode = 1;
  }
  const found = await transcript(provider, cwd);
  await keepTranscripts(provider, cwd, found);
}

await runChecks(runProvider, { followUp, finish: () => log("DONE", {}) });
