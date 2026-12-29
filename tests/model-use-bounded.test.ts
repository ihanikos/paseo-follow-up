import { tempDir, testStore } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AiJobs, type Runner } from "../server/ai-jobs";
import { readUsage, USAGE_FILE } from "../server/usage-record";
import { turnCause, turnRow } from "../server/turn-usage";
import { ceilingVerdict, MODEL_CEILING, rowTokens, SUMMARIES_PER_HOUR, usageRowSchema, type UsageRow } from "../shared/usage-record";
import { AboutService, AboutStore } from "../server/about";
import { clock, workspace } from "./fixtures";

// Invariant 203 (follow-up-model-use-is-bounded). 2026-12-02: a user installed Follow-up on a Claude subscription and saw
// about 40% of a 5-hour window gone within minutes, with no idea why. Follow-up's own model use is bounded and
// proportional (background work stops at an hourly ceiling, a backlog is paced, idle workspaces are skipped) and every
// model call Follow-up causes, jobs and the turns it starts in agents, is one row of the usage record.

const schema = z.object({ ok: z.boolean() });
/** A model that answers every job and reports a big prompt, like a ranking over 40 workspaces. */
const model = (tokens: number) => { let calls = 0; const runner: Runner = async () => { calls++; return { text: "{\"ok\":true}", costUsd: 0.01, inputTokens: tokens, outputTokens: 100 }; }; return { runner, calls: () => calls }; };

test("background jobs stop at the hourly ceiling; a click still runs and counts (invariant 203)", async t => {
  const dir = await tempDir(t, "model-use-");
  let now = clock;
  const m = model(20_000);
  const jobs = new AiJobs({ runner: m.runner, logPath: join(dir, USAGE_FILE), now: () => now });
  const results = [];
  for (let i = 0; i < 40; i++) results.push(await jobs.run({ name: "rank", prompt: "x", schema }));
  const ran = results.filter(r => r.ok).length;
  assert.ok(ran * 20_100 <= MODEL_CEILING.tokensPerHour + 20_100, `at most one job past the ceiling (${ran} ran)`);
  assert.ok(results.slice(ran).every(r => !r.ok && r.reason === "ceiling"), "the rest are held, not failed");
  assert.equal(m.calls(), ran, "a held job never reaches the model");
  const click = await jobs.run({ name: "about", trigger: "open", prompt: "x", schema });
  assert.ok(click.ok, "the developer's open is never held");
  // A restart (a reload, an update) reads the hour back: no fresh burst.
  const again = new AiJobs({ runner: m.runner, logPath: join(dir, USAGE_FILE), now: () => now });
  assert.equal((await again.run({ name: "rank", prompt: "x", schema })).ok, false, "a new worker keeps the hour");
  now += 3_600_001;
  assert.equal((await again.run({ name: "rank", prompt: "x", schema })).ok, true, "the next hour runs again");
  const rows = await readUsage(dir, 0);
  assert.ok(rows.every(r => usageRowSchema.safeParse(r).success));
  assert.ok(rows.some(r => r.reason === "ceiling" && r.inputTokens === null), "a held call is a row with no tokens");
  assert.ok(rows.some(r => r.trigger === "open" && r.ok));
});

test("the job's own account near its limit holds background jobs, never a click", async t => {
  const dir = await tempDir(t, "model-use-");
  const m = model(1000);
  const jobs = new AiJobs({ runner: m.runner, logPath: join(dir, USAGE_FILE), accountHold: async () => ({ why: "Waiting.", until: null }) });
  assert.equal((await jobs.run({ name: "about", prompt: "x", schema })).ok, false);
  assert.equal((await jobs.run({ name: "about", trigger: "developer", prompt: "x", schema })).ok, true);
  assert.equal(m.calls(), 1);
});

test("Summaries ahead of time are paced per hour on a fresh install with many workspaces in Needs you", async t => {
  const dir = await tempDir(t, "model-use-");
  const many = Array.from({ length: 40 }, (_, i) => workspace({ id: `w${i}`, title: `acme ${i}`, goal: `Goal ${i}`, mainAgentId: `a${i}` }));
  let calls = 0;
  const runner: Runner = async () => { calls++; return { text: JSON.stringify({ sentence: "Speed up the parcel page so it loads fast." }), costUsd: 0.001, inputTokens: 1500, outputTokens: 40 }; };
  const s = new AboutService({
    store: testStore(AboutStore, dir), jobs: new AiJobs({ runner, logPath: join(dir, USAGE_FILE), now: () => clock }), sources: { linear: async () => null, slack: async () => null, pr: async () => null } as never,
    workspace: async id => many.find(w => w.id === id) ?? null, context: () => ({ async history() { return { first: [], items: [], source: "live" as const }; }, async subagents() { return []; } }),
    roomForBackground: async () => true, now: () => clock,
  });
  const r = await s.background(many.map(w => w.id));
  assert.equal(r.started, SUMMARIES_PER_HOUR); assert.equal(r.skipped, "paced"); assert.equal(calls, SUMMARIES_PER_HOUR);
});

test("a turn Follow-up started is one usage row; the developer's own turn is none", () => {
  const now = clock;
  const sent = new Date(now - 5 * 60_000).toISOString();
  const auto = workspace({ id: "w1", mainAgentId: "a1", batches: [{ id: "b1", tasks: [], state: "sent", createdAt: sent, sentAt: sent, settledAt: null, messageId: "m1", attempts: 1, result: "", recipientAgentId: "a1", contextPath: null, activityAt: null, acknowledgmentError: null, recoveryHandoffs: [], automatic: true }] });
  const state = { workspaces: [auto, workspace({ id: "w2", mainAgentId: "a2" })] };
  const cause = turnCause(state, "a1", { overseerAgentId: "ov", startedAt: now - 4 * 60_000, now });
  assert.deepEqual(cause && { name: cause.name, trigger: cause.trigger, workspaceId: cause.workspaceId }, { name: "auto-send", trigger: "background", workspaceId: "w1" });
  assert.equal(turnCause(state, "a2", { overseerAgentId: "ov", startedAt: now - 60_000, now }), null, "the developer's own turn");
  assert.equal(turnCause(state, "a1", { overseerAgentId: "ov", startedAt: now - 60_000 + 3 * 60_000, now: now + 3 * 60_000 }), null, "a later turn isn't the send's");
  assert.equal(turnCause(state, "ov", { overseerAgentId: "ov", startedAt: now, now })?.name, "overseer");
  const row = turnRow(cause!, { provider: "claude", model: "opus", lastUsage: { inputTokens: 180_000, cachedInputTokens: 170_000, outputTokens: 2_000, totalCostUsd: 0.4 } }, { kind: "completed" }, now);
  assert.ok(usageRowSchema.safeParse(row).success);
  assert.equal(rowTokens(row), 182_000);
});

test("the ceiling counts only jobs that spent something", () => {
  const at = new Date(clock - 60_000).toISOString();
  const row = (p: Partial<UsageRow>): UsageRow => ({ v: 1, at, kind: "job", name: "rank", trigger: "schedule", provider: "claude", model: "sonnet", workspaceId: null, ok: true, reason: null, inputTokens: 1000, cachedInputTokens: 0, outputTokens: 0, costUsd: null, durationMs: 1, ...p });
  const v = ceilingVerdict([row({}), row({ reason: "ceiling", inputTokens: null, outputTokens: null }), row({ kind: "agent-turn", inputTokens: 900_000 }), row({ inputTokens: null, outputTokens: null, promptChars: 4000 })], clock);
  assert.equal(v.calls, 2); assert.equal(v.tokens, 2000); assert.ok(v.allowed);
});

test("every place that starts a model call is recorded or names why it isn't", async () => {
  // A new call site (a `claude` spawn, a Paseo agent created) must go through AiJobs or the turn record, or say here why
  // it is the developer's own work and not Follow-up's spend.
  const ALLOWED: Record<string, string> = {
    "server/ai-jobs.ts": "the job runner itself: every job's row",
    "server/rename.ts": "its runner is claudeRunner, run through AiJobs",
    "server/ranker.ts": "the plan reader's runner is claudeRunner, run through AiJobs",
    "server/job-agent.ts": "AiJobs' generic runner: the job's row (tokens unknown, estimated from the prompt)",
    "server/overseer.ts": "the Assistant's turns are agent-turn rows (turnCause)",
    "server/daemon.ts": "the recovery agent's turns are agent-turn rows (turnCause)",
    "server/dispatch.ts": "Dispatch starts the developer's own work agent, on their click: their work, not Follow-up's",
    "server/lasting-api.ts": "Paseo's API over the worker's own connection: it passes on what server/dispatch.ts and server/overseer.ts start, listed here",
    "server/whole-paseo.ts": "Dispatch's agent in a workspace without a project, on the worker's connection: the developer's work, not Follow-up's",
    "server/report-send.ts": "a report handed to a new agent on the developer's click: their work, not Follow-up's",
  };
  const files = (await readdir("server")).filter(f => f.endsWith(".ts") && !f.endsWith("-source.ts")).map(f => `server/${f}`);
  const found: string[] = [];
  for (const f of files) {
    const text = await readFile(f, "utf8");
    if (/agents\.create\(|createAgent\(|claudeRunner\(|codexRunner\(|piRunner\(|spawn\(\s*["'](claude|codex|pi)["']/.test(text)) found.push(f);
  }
  for (const f of found) assert.ok(ALLOWED[f], `${f} starts a model call: record it (AiJobs or turnCause) or add why here`);
});
