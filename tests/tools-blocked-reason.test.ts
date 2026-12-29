import test from "node:test";
import assert from "node:assert/strict";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import * as bridge from "../shared/agent-text.mjs";
import { join } from "node:path";
import { withSystemPrompt, type PromptDeps } from "../server/session-prompt";
import { SessionCapabilities } from "../server/session-capabilities";
import { blockedToolsNote, hostToolsOff, providerNotes, providerToolsOff, toolsOffText, toolsOffWhy } from "../shared/provider-support";
import { english } from "../shared/i18n";
import { tempDir, trackPersistence } from "./support/store-temp-dir";

// tools-blocked-says-why: when Paseo gives a session none of Follow-up's tools, the agent and Settings name the reason
// Paseo's capabilities and config can tell apart, with its fix, instead of blaming the developer's tool settings.

const ROOT = { FOLLOW_UP_TOOLS: "native", FOLLOW_UP_ROOT: "1", FOLLOW_UP_WAIT: "1" };
const caps = (over: Partial<{ tools: boolean; disabledTools: string[]; appendSystemPrompt: boolean; mcpServers: boolean }> = {}) =>
  Object.freeze({ tools: true, disabledTools: Object.freeze([] as string[]), appendSystemPrompt: true, mcpServers: true, ...over });
const open = (provider: string, capabilities?: object) => ({ agentId: "a1", provider, purpose: "interactive", env: { ...ROOT }, tools: [] as AgentToolDefinition[], ...(capabilities ? { capabilities } : {}) });
const deps = (config: unknown = {}): PromptDeps => ({ hostSupports: async () => true, providerSupports: async () => true, bridge: async () => bridge, config: async () => config, label: (id: string) => id === "pi" ? "Pi" : id });
const prompt = (r: { appendSystemPrompt?: string[] }) => (r.appendSystemPrompt ?? []).join("\n\n");

test("a Pi without MCP whose Paseo settings are fine is never told its tool settings block Follow-up", async () => {
  const r = await withSystemPrompt(open("pi", caps({ tools: false, mcpServers: false })), deps({}), { ours: ["needs_you", "wait_start"] });
  assert.match(prompt(r), /none of Follow-up's tools/);
  assert.doesNotMatch(prompt(r), /tool settings/);
  assert.match(prompt(r), /Pi 0\.99/);
  assert.match(prompt(r), /pi-mcp-adapter/);
});

test("each reason Paseo's config or the session tells apart gets its own words and fix, ending in a new agent", () => {
  const pi = toolsOffWhy("pi", { mcpServers: false }, {});
  assert.deepEqual(pi, { reasons: ["no-mcp"], sure: true });
  assert.deepEqual(toolsOffWhy("codex", { mcpServers: true }, { daemon: { tools: { enabled: false } } }), { reasons: ["host"], sure: true });
  // Paseo's legacy keys, read the way Paseo reads them; an explicit daemon.tools.enabled wins over them.
  assert.deepEqual(toolsOffWhy("codex", { mcpServers: true }, { daemon: { mcp: { injectIntoAgents: false } } }).reasons, ["host"]);
  assert.equal(hostToolsOff({ daemon: { tools: { enabled: true }, mcp: { enabled: false } } }), false);
  // By exact id: a custom provider's own entry, never the one it extends.
  const custom = { agents: { providers: { "my-pi": { extends: "pi", paseoTools: { enabled: false } } } } };
  assert.deepEqual(toolsOffWhy("my-pi", { mcpServers: true }, custom).reasons, ["provider"]);
  assert.equal(providerToolsOff(custom, "pi"), false);
  // Several at once: all of them, in the order to fix them.
  assert.deepEqual(toolsOffWhy("pi", { mcpServers: false }, { daemon: { tools: { enabled: false } }, agents: { providers: { pi: { paseoTools: { enabled: false } } } } }).reasons, ["host", "provider", "no-mcp"]);
  const words = {
    host: toolsOffText({ reasons: ["host"], sure: true }, "codex", "Codex"),
    provider: toolsOffText({ reasons: ["provider"], sure: true }, "my-pi", "Team Pi"),
    pi: toolsOffText(pi, "pi", "Pi"),
    other: toolsOffText({ reasons: ["no-mcp"], sure: true }, "acme-agent", "Acme Agent"),
  };
  assert.match(words.host, /Settings → this host → Agent tools → Enable tools/);
  assert.match(words.provider, /agents\.providers\.my-pi\.paseoTools/);
  assert.match(words.pi, /Pi 0\.99.*pi-mcp-adapter/);
  assert.match(words.other, /^Acme Agent takes no MCP servers/);
  for (const w of [words.host, words.provider, words.pi]) assert.match(w, /start a new agent\.$/);
});

test("where nothing says which, the candidates are listed in the order to check them", () => {
  // Paseo's config couldn't be read, on a host that doesn't say whether the session takes MCP.
  const blind = toolsOffWhy("codex", null, null);
  assert.deepEqual(blind, { reasons: ["host", "provider", "no-mcp", "daemon"], sure: false });
  const text = toolsOffText(blind, "codex", "Codex");
  assert.match(text, /^Paseo doesn't say which of these it is; check them in this order: 1\. Paseo's Enable tools/);
  assert.match(text, / 4\. This agent opened before Paseo could serve it tools/);
  // Config read and fine, the session takes MCP: only the endpoint is left, said without a list, never a restart.
  const left = toolsOffWhy("codex", { mcpServers: true }, {});
  assert.deepEqual(left, { reasons: ["daemon"], sure: false });
  assert.doesNotMatch(toolsOffText(left, "codex", "Codex"), /check them in this order|[Rr]estart/);
});

test("real-cause-or-none: with every setting on, a native provider is never told a setting or the endpoint is why", async () => {
  // Claude Code gets Paseo's tools natively: Paseo's endpoint isn't how they reach it. Main said "isn't running".
  const on = { daemon: { tools: { enabled: true } }, agents: { providers: { claude: { paseoTools: { enabled: true } } } } };
  for (const provider of ["claude", "omp"]) {
    const why = toolsOffWhy(provider, { mcpServers: true }, on);
    assert.deepEqual(why, { reasons: ["unknown"], sure: false });
    const text = toolsOffText(why, provider, "Claude Code");
    assert.match(text, /^Paseo's tool settings are on for Claude Code/);
    assert.match(text, /Paseo version/);
    assert.doesNotMatch(text, /Enable tools is off|paseoTools|tools server|[Rr]estart/);
  }
  const r = await withSystemPrompt(open("claude", caps({ tools: false })), { ...deps(on), label: () => "Claude Code" }, { ours: ["needs_you"] });
  assert.match(prompt(r), /tool settings are on/);
  assert.doesNotMatch(prompt(r), /blocked by|Enable tools is off|isn't running/);
});

test("real-cause-or-none: over every config and session shape, a reason never names a setting that is on", () => {
  const hosts = [{}, { daemon: { tools: { enabled: true } } }, { daemon: { tools: { enabled: false } } }, { daemon: { mcp: { injectIntoAgents: false } } }, null];
  const providerOff = (id: string) => ({ agents: { providers: { [id]: { paseoTools: { enabled: false } } } } });
  for (const provider of ["claude", "codex", "pi", "omp", "opencode", "acme-acp"]) for (const host of hosts) for (const pOff of [false, true]) for (const mcp of [true, false, null]) {
    const config = host === null ? null : { ...host, ...(pOff ? providerOff(provider) : {}) };
    const why = toolsOffWhy(provider, mcp === null ? null : { mcpServers: mcp }, config);
    const label = `${provider} ${JSON.stringify(config)} mcp=${mcp}`;
    assert.ok(why.reasons.length > 0, label);
    if (config) {
      assert.equal(why.reasons.includes("host"), hostToolsOff(config), label);
      assert.equal(why.reasons.includes("provider"), providerToolsOff(config, provider), label);
    }
    if (mcp === true) assert.ok(!why.reasons.includes("no-mcp"), label);
    if (provider === "claude" || provider === "omp") assert.ok(!why.reasons.includes("daemon"), label);
    if (why.reasons.includes("unknown")) assert.deepEqual(why.reasons, ["unknown"], label);
    assert.ok(toolsOffText(why, provider, provider).length > 0, label);
  }
});

test("the agent's line and Settings say the same words", async () => {
  const config = { agents: { providers: { codex: { paseoTools: { enabled: false } } } } };
  const r = await withSystemPrompt(open("codex", caps({ tools: false })), { ...deps(config), label: () => "Codex" }, { ours: ["needs_you"] });
  const why = toolsOffText(toolsOffWhy("codex", { mcpServers: true }, config), "codex", "Codex");
  assert.ok(prompt(r).includes(why));
  assert.match(prompt(r), /tell the user it isn't available in this session and why/);
  const note = blockedToolsNote("Codex", "all", english, toolsOffWhy("codex", { mcpServers: true }, config), "codex")!;
  assert.ok(note.includes(why));
  assert.doesNotMatch(note, /tool settings/);
});

test("Settings keeps the reason the last session saw, across a worker restart", async t => {
  const dir = await tempDir(t, "tools-why-");
  const file = join(dir, "provider-capabilities.json");
  const seen = trackPersistence(dir, new SessionCapabilities(file, () => 1000));
  seen.record("pi", { capabilities: caps({ tools: false, mcpServers: false }) }, ["needs_you"], {});
  assert.deepEqual(seen.row("pi", null), { acp: false, blockedTools: "all", toolsWhy: { reasons: ["no-mcp"], sure: true } });
  // A session Follow-up gave no tools keeps the earlier reason; tools back drops it.
  seen.record("pi", { capabilities: caps({ tools: false }) }, [], null);
  assert.deepEqual(seen.row("pi", null).toolsWhy, { reasons: ["no-mcp"], sure: true });
  await seen.flush();
  const again = trackPersistence(dir, new SessionCapabilities(file, () => 2000));
  const providers = [{ id: "pi", label: "Pi", available: true, reason: null, ...again.row("pi", null) }];
  const notes = providerNotes(providers, "claude");
  assert.ok(notes.some(l => l.startsWith("Agents on Pi get none of Follow-up's tools") && /Pi 0\.99/.test(l)));
  again.record("pi", { capabilities: caps() }, ["needs_you"], {});
  assert.deepEqual(again.row("pi", null), { acp: false });
  await again.flush();
});
