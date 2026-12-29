import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { rm, fileTempDir, tempDir } from "./support/store-temp-dir";
import type { Agent } from "../server/daemon";

/**
 * recovery-says-what-it-left-out. Before Paseo 0.23 the recovery agent copies the main agent's saved record, as it
 * always did. From 0.23 there is no such file: it gets what Paseo gives, and the context file names the rest.
 */
const home = fileTempDir("follow-recovery-config-");
process.env.PASEO_HOME = home; // prepareRecovery reads and writes under PASEO_HOME: never ~/.paseo.
const { PaseoGateway } = await import("../server/daemon");
const { givenRecoveryConfig, keepsAgentFiles, savedRecoveryConfig } = await import("../server/recovery-config");
const { SessionGuard } = await import("../server/session-guard");
const { HistoryCache } = await import("../server/history-cache");
const { clock, workspace } = await import("./fixtures");
test.after(() => rm(home, { recursive: true, force: true }));

const SECRET = "invented-secret-value";
const main = { id: "main-agent", provider: "fixture", workspaceId: "w1", cwd: "/workspace/app", model: "current-model", currentModeId: "current-mode", thinkingOptionId: "high", features: [{ id: "enable_search", value: false }],
  createdAt: "2026-01-01T00:00:00Z", status: "closed", labels: {}, lastUserMessageAt: null, pendingPermissions: [], options: { context: "large" },
  persistence: { sessionId: "sess-1", nativeHandle: "native-1", metadata: { systemPrompt: "Existing workspace instructions", token: SECRET, toolPolicy: { preapproved: [{ kind: "tool", name: "Read" }, { kind: "mcp", server: "example", tool: "read" }], unmatched: "deny", denyMessage: "no" } } } } as unknown as Agent;
const saved = { model: "old-model", modeId: "old-mode", thinkingOptionId: "medium", providerOptions: { account: "fixture", context: "large" }, featureValues: { enable_search: true, extra: "keep" }, systemPrompt: "Existing workspace instructions",
  mcpServers: { example: { type: "stdio", command: "example", env: { TOKEN: SECRET } } }, toolPolicy: { preapproved: [{ kind: "mcp", server: "example", tool: "read" }] } };
const FOLLOW_TOOLS = ["workspace_status", "enroll_workspace", "register_pr", "exclude_stack", "update_obligation", "acknowledge_batch"].map(tool => ({ kind: "mcp", server: "follow-up", tool }));

async function record(root: string, patch: Record<string, unknown> = {}, folder = "agents") {
  const directory = join(root, folder, "workspace-app"); await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "main-agent.json"), JSON.stringify({ ...main, config: saved, ...patch }));
}
function launch(version: unknown, answers: (Agent | null)[] = [main]) {
  const created: Record<string, any>[] = [];
  let n = 0;
  const client = {
    getLastServerInfoMessage: () => version === undefined ? null : { version },
    fetchAgent: async () => { const agent = answers[Math.min(n++, answers.length - 1)]; return agent ? { agent } : null; },
    fetchAgentTimeline: async () => { throw new Error("an unloaded main agent's timeline is never read"); },
    createAgent: async (options: Record<string, any>) => { created.push(options); return { id: "recovery-1" }; },
  };
  const gateway = new PaseoGateway((async (work: (c: unknown) => unknown) => work(client)) as never, new SessionGuard(join(home, "guard")), async () => false, new HistoryCache(null), () => clock);
  gateway.backgroundAgents = async () => false;
  const batch = { id: "batch-1", state: "pending", tasks: [{ kind: "inventory", target: "workspace", key: "inventory:w1" }] } as never;
  return { created, prepare: () => gateway.prepareRecovery(workspace({ id: "w1", mainAgentId: "main-agent" }), batch) };
}
const wipe = () => Promise.all(["agents", "agents.migrated", "plugin-data"].map(d => rm(join(home, d), { recursive: true, force: true })));

test("recovery-says-what-it-left-out: on Paseo 0.22.4 the recovery agent starts exactly as before, MCP servers included", async t => {
  await wipe(); await record(home);
  const warned = t.mock.method(console, "warn", () => {});
  const f = launch("0.22.4"); const { contextPath } = await f.prepare();
  const { systemPrompt, env, mcpServers, ...rest } = f.created[0]!;
  assert.deepEqual(rest, {
    model: "current-model", modeId: "current-mode", thinkingOptionId: "high", featureValues: { enable_search: false, extra: "keep" }, providerOptions: { ...saved.providerOptions, auto_accept: false },
    workspaceId: "w1", cwd: main.cwd, provider: "fixture", title: rest.title, idempotencyKey: "follow-up-recovery:batch-1", labels: rest.labels,
    toolPolicy: { preapproved: [...saved.toolPolicy.preapproved, ...FOLLOW_TOOLS] },
  });
  assert.match(systemPrompt, /^Existing workspace instructions\n\nYou recover workspace tracking records/);
  assert.deepEqual(Object.keys(mcpServers), ["example", "follow-up"]);
  assert.deepEqual(mcpServers.example, saved.mcpServers.example);
  assert.equal(env.FOLLOW_UP_RECOVERY, "1");
  const context = await readFile(contextPath, "utf8");
  assert.ok(!("notCopied" in JSON.parse(context).mainAgent), "nothing was left out");
  assert.ok(!context.includes(SECRET), "the context file holds no launch settings");
  assert.equal(warned.mock.callCount(), 0);
});
test("recovery-says-what-it-left-out: on Paseo 0.22.4 a missing or mismatching record is an error, never a launch", async () => {
  await wipe();
  const missing = launch("0.22.4"); await assert.rejects(missing.prepare(), /not launched with defaults/); assert.equal(missing.created.length, 0);
  await record(home, { workspaceId: "another" });
  const other = launch("0.22.4"); await assert.rejects(other.prepare(), /no longer matches/); assert.equal(other.created.length, 0);
});
test("recovery-says-what-it-left-out: on Paseo 0.23.0 recovery gets what Paseo gives, and names what it doesn't", async t => {
  // Old files still lying around are never read, whatever they say.
  await wipe(); await record(home); await record(home, {}, "agents.migrated");
  const warned = t.mock.method(console, "warn", () => {});
  const f = launch("0.23.0"); const { contextPath } = await f.prepare();
  const { systemPrompt, env, mcpServers, ...rest } = f.created[0]!;
  assert.deepEqual(rest, {
    model: "current-model", modeId: "current-mode", thinkingOptionId: "high", featureValues: { enable_search: false }, providerOptions: { context: "large", auto_accept: false },
    workspaceId: "w1", cwd: main.cwd, provider: "fixture", title: rest.title, idempotencyKey: "follow-up-recovery:batch-1", labels: rest.labels,
    // No deny rule, and no grant for a server recovery doesn't have (Paseo refuses the whole launch for one).
    toolPolicy: { preapproved: [{ kind: "tool", name: "Read" }, ...FOLLOW_TOOLS] },
  });
  assert.match(systemPrompt, /^Existing workspace instructions\n\nYou recover/);
  assert.deepEqual(Object.keys(mcpServers), ["follow-up"]);
  assert.equal(env.FOLLOW_UP_RECOVERY, "1");
  const context = await readFile(contextPath, "utf8");
  assert.deepEqual(JSON.parse(context).mainAgent, { id: "main-agent", provider: "fixture", cwd: main.cwd, persistence: { sessionId: "sess-1", nativeHandle: "native-1" }, notCopied: { why: "not given by Paseo", what: ["MCP servers"] } });
  assert.deepEqual(warned.mock.calls.map(c => c.arguments), [["[follow-up] recovery for w1: Not copied from the main agent (not given by Paseo): MCP servers"]]);
  assert.ok(!(context + JSON.stringify(warned.mock.calls.map(c => c.arguments))).includes(SECRET), "never a value");
});
test("recovery-says-what-it-left-out: a provider that gives no prompt, policy or options goes without, and says so", async t => {
  await wipe(); t.mock.method(console, "warn", () => {});
  const f = launch("0.23.0", [{ ...main, options: undefined, persistence: { sessionId: "sess-1" } } as Agent]); const { contextPath } = await f.prepare();
  assert.match(f.created[0]!.systemPrompt, /^You recover/, "the recovery role always goes");
  assert.deepEqual(f.created[0]!.toolPolicy, { preapproved: FOLLOW_TOOLS });
  assert.deepEqual(JSON.parse(await readFile(contextPath, "utf8")).mainAgent.notCopied.what, ["MCP servers", "provider options", "system prompt", "tool policy"]);
});
test("recovery-says-what-it-left-out: on Paseo 0.23.0 an agent gone or changed right before the launch starts nothing", async () => {
  await wipe(); await record(home);
  for (const [now, why] of [[null, /couldn't return/], [{ ...main, archivedAt: "2026-01-02T00:00:00Z" }, /couldn't return/], [{ ...main, cwd: "/workspace/other" }, /no longer matches/], [{ ...main, provider: "other" }, /no longer matches/], [{ ...main, workspaceId: "w2" }, /no longer matches/]] as [Agent | null, RegExp][]) {
    const f = launch("0.23.0", [main, now]);
    await assert.rejects(f.prepare(), why); assert.equal(f.created.length, 0);
  }
});
test("recovery-says-what-it-left-out: the daemon's version decides, and an unknown one starts nothing", async () => {
  await wipe(); await record(home);
  for (const version of [undefined, null, "", "dev"]) { const f = launch(version); await assert.rejects(f.prepare(), /didn't say its version/); assert.equal(f.created.length, 0); }
  assert.deepEqual(["0.15.0", "0.22.4", "0.23.0-beta.1", "0.23.0", "0.24.1", "1.0.0"].map(keepsAgentFiles), [true, true, false, false, false, false]);
});
test("recovery inherits complete saved config and current live model/mode/thinking/features", async t => {
  const root = await tempDir(t, "follow-config-"); await record(root);
  const config = await savedRecoveryConfig(root, main);
  assert.deepEqual(config, { ...saved, model: "current-model", modeId: "current-mode", thinkingOptionId: "high", featureValues: { enable_search: false, extra: "keep" } });
  assert.deepEqual(givenRecoveryConfig(main, { ...main, thinkingOptionId: null, features: undefined, model: null, currentModeId: null } as Agent).config, { providerOptions: { context: "large" }, systemPrompt: "Existing workspace instructions", toolPolicy: { preapproved: [{ kind: "tool", name: "Read" }] } });
});
