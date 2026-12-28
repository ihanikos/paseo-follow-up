import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { configuredAutoAccept, defaultModeShown, launchConfig, modeRank, modeSavedOnPick, safeMode, unpickedMode, withoutFacts, type HelperLaunch, type LaunchMode } from "../shared/launch-mode";
import { providerKinds, setProviderKinds, guardedProvider } from "../shared/provider-support";
import { catalogFrom } from "../server/agent-settings";
import { jobAgentRunner } from "../server/job-agent";
import { applyRecoveryRole, withLaunch } from "../server/recovery-config";
import { fileTempDir } from "./support/store-temp-dir";

const CONFIG = { agents: { providers: {
  "acme-agent": { extends: "acp", command: ["acme", "acp"] },
  "acme-claude": { extends: "claude" },
  "acme-yes": { extends: "acp", command: ["acme", "acp"], options: { auto_accept: true } },
} } };
/** What each provider's catalog lists, as Paseo's snapshot does: tiers for its built-in ones, bare names for an ACP agent's own. */
const MODES: Record<string, { modes: LaunchMode[]; defaultMode: string | null }> = {
  claude: { modes: [{ id: "auto", tier: "moderate" }, { id: "bypassPermissions", tier: "dangerous", unattended: true }], defaultMode: "auto" },
  codex: { modes: [{ id: "auto-review", tier: "moderate" }, { id: "full-access", tier: "dangerous", unattended: true }], defaultMode: "auto-review" },
  copilot: { modes: [{ id: "https://agentclientprotocol.com/protocol/session-modes#agent", label: "Agent", tier: "moderate" }, { id: "https://agentclientprotocol.com/protocol/session-modes#plan", label: "Plan", tier: "planning" }, { id: "allow-all", label: "Allow All", tier: "dangerous", unattended: true }], defaultMode: "https://agentclientprotocol.com/protocol/session-modes#agent" },
  opencode: { modes: [{ id: "build", tier: "moderate" }, { id: "plan", tier: "planning" }], defaultMode: null },
  pi: { modes: [], defaultMode: null },
  omp: { modes: [{ id: "full", label: "Full Access", tier: "dangerous", unattended: true }, { id: "write", label: "Write Approval", tier: "moderate" }, { id: "ask", label: "Always Ask", tier: "safe" }], defaultMode: "full" },
  "acme-agent": { modes: [{ id: "accept-edits", label: "Accept Edits" }, { id: "smart", label: "Smart" }, { id: "bypass", label: "Bypass" }], defaultMode: null },
  "plugin-agent": { modes: [{ id: "turbo", label: "Turbo" }], defaultMode: null },
};
const launch: HelperLaunch = async (provider, mode, kind) => launchConfig(provider, mode, { ...(MODES[provider.split("/")[0]!] ?? { modes: null }), autoAccept: configuredAutoAccept(CONFIG, provider) }, kind);
const withKinds = async (run: () => Promise<void> | void) => { setProviderKinds(providerKinds(CONFIG)); try { await run(); } finally { setProviderKinds({}); } };

test("Claude Code and Codex ask for exactly what their path chose, and nothing when it chose nothing", () => withKinds(async () => {
  for (const p of ["claude", "codex", "acme-claude", "claude/opus"]) for (const kind of ["work", "job"] as const) {
    assert.deepEqual(await launch(p, null, kind), {});
    assert.deepEqual(await launch(p, "bypassPermissions", kind), { modeId: "bypassPermissions" });
    assert.deepEqual(await withoutFacts(p, null, kind), {}, "an unread catalog changes nothing for them");
  }
}));

test("any other provider never starts with its prompts skipped, whatever its default", () => withKinds(async () => {
  const off = { providerOptions: { auto_accept: false } };
  assert.deepEqual(await launch("acme-agent", null), { modeId: "smart", ...off }, "a mode whose reviewer still asks");
  assert.deepEqual(await launch("omp", null), { modeId: "write" }, "its default is full access; it takes no auto_accept");
  assert.deepEqual(await launch("copilot", null), { modeId: MODES.copilot!.defaultMode, ...off });
  assert.deepEqual(await launch("opencode", null), off, "its modes are agents, not permissions");
  assert.deepEqual(await launch("pi", null), {}, "no modes, and Paseo refuses an auto_accept there");
  assert.deepEqual(await launch("plugin-agent", null), {}, "no invented id: Paseo refuses one the provider doesn't list");
  assert.deepEqual(await launch("omp", null, "job"), { modeId: "ask" }, "a job needs no tool");
  for (const [p, { modes, defaultMode }] of Object.entries(MODES)) for (const kind of ["work", "job"] as const) {
    const picked = unpickedMode(p, { modes, defaultMode }, kind);
    if (picked) assert.notEqual(modeRank(modes.find(m => m.id === picked)!), "open", `${p} ${kind}`);
  }
}));

test("the developer's own choice wins: a picked mode, and Auto Accept in Paseo's config", () => withKinds(async () => {
  assert.deepEqual(await launch("omp", "full"), { modeId: "full" });
  assert.deepEqual(await launch("acme-agent", "accept-edits"), { modeId: "accept-edits", providerOptions: { auto_accept: false } });
  assert.deepEqual(await launch("acme-yes", null), { providerOptions: { auto_accept: true } });
  assert.deepEqual(await launch("acme-yes", null, "job"), { providerOptions: { auto_accept: false } }, "never for a one-shot job");
  assert.equal(configuredAutoAccept({ agents: { providers: { a: { extends: "b" }, b: { extends: "a", params: { auto_accept: true } } } } }, "a"), true, "inherited, and a loop ends");
}));

test("with nothing read, the launch is still the safe one", async () => {
  assert.deepEqual(await withoutFacts("never-heard-of-it", null), { providerOptions: { auto_accept: false } });
  assert.deepEqual(await withoutFacts("omp", null), { modeId: "write" });
  assert.deepEqual(await withoutFacts("pi", null), {});
});

test("a mode reads by Paseo's tier first, then its words", () => {
  const rank = (id: string, label?: string, tier?: string) => modeRank({ id, ...(label ? { label } : {}), ...(tier ? { tier } : {}) });
  for (const id of ["yolo", "bypassPermissions", "dontAsk", "auto-approve", "allow-all", "full-access"]) assert.equal(rank(id), "open", id);
  assert.equal(rank("x", "Don't ask"), "open");
  assert.equal(rank("write", "Write", "dangerous"), "open");
  for (const id of ["autoEdit", "accept-edits", "acceptEdits"]) assert.equal(rank(id), "edits", id);
  assert.equal(rank("turbo", undefined, "safe"), "ask");
  assert.equal(rank("turbo"), "unknown");
  assert.equal(safeMode({ modes: [{ id: "agent" }, { id: "ask" }, { id: "plan" }] }), "agent");
  assert.equal(safeMode({ modes: [{ id: "yolo" }, { id: "autoEdit" }, { id: "default" }] }), "default");
  assert.equal(safeMode({ modes: [{ id: "yolo" }] }), null);
  assert.equal(safeMode({ modes: [{ id: "turbo" }], defaultMode: "turbo" }), "turbo", "its own default, asked for by name");
});

test("the catalog keeps what Paseo says of a mode", () => {
  const [p] = catalogFrom([{ provider: "omp", status: "ready", modes: [{ id: "full", permissionTier: "dangerous", isUnattended: true }, { id: "ask", colorTier: "safe" }], defaultModeId: "full" }]);
  assert.deepEqual(p!.modes, [{ id: "full", label: "full", tier: "dangerous", unattended: true }, { id: "ask", label: "ask", tier: "safe" }]);
});

test("Settings names and saves what a launch asks for on a custom provider, from the worker's catalog row alone", async () => {
  // Claude Code's and Codex's own lists: ranked as an unknown provider's, each would name a mode no launch asks for.
  const lists = {
    claude: { defaultModeId: "default", modes: [{ id: "plan", label: "Plan Mode", permissionTier: "planning" }, { id: "default", label: "Always Ask", permissionTier: "safe" }, { id: "auto", label: "Auto mode", permissionTier: "moderate" }, { id: "bypassPermissions", label: "Bypass", permissionTier: "dangerous", isUnattended: true }] },
    codex: { defaultModeId: "auto", modes: [{ id: "auto", label: "Default Permissions", permissionTier: "moderate" }, { id: "auto-review", label: "Auto-review", permissionTier: "moderate" }, { id: "full-access", label: "Full Access", permissionTier: "dangerous", isUnattended: true }] },
    opencode: { defaultModeId: "plan", modes: [{ id: "build", label: "Build", permissionTier: "moderate" }, { id: "plan", label: "Plan", permissionTier: "planning" }] },
    acp: { defaultModeId: null, modes: [{ id: "accept-edits", label: "Accept Edits" }, { id: "smart", label: "Smart" }] },
  };
  const config = { agents: { providers: Object.fromEntries(Object.keys(lists).map(base => [`acme-${base}`, { extends: base }])) } };
  for (const [base, list] of Object.entries(lists)) for (const id of base === "acp" ? ["acme-acp"] : [base, `acme-${base}`]) {
    const row = { ...catalogFrom([{ provider: id, status: "ready", ...list }])[0]!, base };
    // The app never sets the provider kinds: only the row says what a custom provider is.
    const shown = defaultModeShown(row), saved = modeSavedOnPick(row);
    setProviderKinds(providerKinds(config));
    let asked: string | undefined;
    try { asked = launchConfig(id, null, row).modeId; } finally { setProviderKinds({}); }
    assert.equal(shown, asked ?? list.defaultModeId, `${id}: the label is what the launch gets`);
    assert.equal(shown, base === "acp" ? "smart" : list.defaultModeId, id);
    assert.equal(saved, base === "claude" || base === "codex" ? list.defaultModeId : null, `${id}: saved on pick`);
  }
  assert.equal(modeSavedOnPick(undefined), null);
  // The screens ask through these two, and never judge a provider by its id.
  const screens = (await Promise.all(["client/agents.tsx", "client/job-rows.tsx"].map(f => readFile(f, "utf8")))).join("\n");
  assert.match(screens, /defaultModeShown\(current\)/); assert.match(screens, /modeSavedOnPick\(p\)/);
  assert.doesNotMatch(screens, /unpickedMode|picksOwnMode/);
});

test("a one-shot job asks for its mode, and that never makes its provider a guarded one", () => withKinds(async () => {
  const created: { config: Record<string, unknown> }[] = [];
  const agents = { create: async (o: Record<string, unknown>) => { created.push(o as never); return { id: "j", waitForFinish: async () => ({ status: "idle" as const, lastMessage: "ok", error: null }), archive: async () => undefined }; } };
  const run = jobAgentRunner({ directory: fileTempDir("launch-mode-"), launch, paseo: () => ({ workspaces: { create: async () => ({ id: "w", agents }), ref: () => ({ refresh: async () => ({}), agents }) } }) });
  for (const provider of ["acme-agent", "omp", "opencode"]) await run({ prompt: "x", system: "s", provider, model: "", thinking: null, timeoutMs: 1_000, signal: new AbortController().signal });
  const perms = created.map(c => [c.config.modeId, c.config.providerOptions]);
  assert.deepEqual(perms, [["smart", { auto_accept: false }], ["ask", undefined], [undefined, { permission: "deny", auto_accept: false }]]);
  assert.equal(guardedProvider("acme-agent"), false); assert.equal(guardedProvider("omp"), false);
}));

test("recovery: the main agent's own settings stay, and only what nothing says is filled in", () => withKinds(async () => {
  const go = async (provider: string, config: object, role: Parameters<typeof applyRecoveryRole>[2]) => { const c = applyRecoveryRole({ provider, model: null } as never, config, role); return withLaunch(c.config, await launch(c.provider, c.config.modeId)); };
  const to = (provider: string, mode: string | null = null) => ({ same: false, provider, model: null, thinking: null, mode });
  const claude = { modeId: "bypassPermissions", providerOptions: { fast_mode: true } };
  assert.deepEqual(await go("claude", claude, null), claude);
  assert.deepEqual(await go("acme-agent", { modeId: "bypass", providerOptions: { auto_accept: true } }, null), { modeId: "bypass", providerOptions: { auto_accept: true } });
  assert.deepEqual(await go("acme-agent", { featureValues: { auto_accept: true } }, null), { modeId: "smart", featureValues: { auto_accept: true } });
  assert.deepEqual(await go("claude", claude, to("acme-agent")), { modeId: "smart", providerOptions: { auto_accept: false } });
  assert.deepEqual(await go("claude", claude, to("omp")), { modeId: "write" });
  assert.deepEqual(await go("claude", claude, to("codex")), {}, "as before");
}));

test("every place Follow-up starts an agent asks through the one rule", async () => {
  const files = ["index.server.ts", ...(await readdir("server", { recursive: true })).filter(f => f.endsWith(".ts")).map(f => join("server", f))];
  const starts: string[] = [];
  for (const f of files) {
    const text = await readFile(f, "utf8");
    const n = text.match(/\bagents\.create\(|\bcreateAgent\((?!options:)/g)?.length ?? 0;
    if (n) starts.push(`${f} ${n}`);
  }
  // server/lasting-api.ts only passes on the options its caller built, over the worker's own connection.
  // server/whole-paseo.ts only passes on the config its caller built (a workspace without a project, on the worker's client).
  // A new entry here must build its config with the worker's helperLaunch (shared/launch-mode.ts).
  assert.deepEqual(starts.sort(), ["server/daemon.ts 1", "server/dispatch.ts 1", "server/job-agent.ts 2", "server/lasting-api.ts 1", "server/overseer.ts 2", "server/report-issue/session.ts 1", "server/whole-paseo.ts 1"]);
  const uses = async (f: string, re: RegExp) => (await readFile(f, "utf8")).match(re)?.length ?? 0;
  assert.equal(await uses("server/overseer.ts", /\.\.\.await this\.launch\(/g), 2);
  assert.equal(await uses("server/daemon.ts", /withLaunch\(chosen\.config, await this\.launch\(/g), 1);
  assert.equal(await uses("server/job-agent.ts", /opts\.launch \?\? withoutFacts/g), 1);
  // Dispatch and a report take their config from the worker.
  assert.equal(await uses("index.server.ts", /\.\.\.await helperLaunch\(/g), 2);
  assert.equal(await uses("index.server.ts", /launch: helperLaunch|gateway\.launch = helperLaunch/g), 3);
});
