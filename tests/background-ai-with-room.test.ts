import { tempDir } from "./support/store-temp-dir";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { accountHold, jobAccount, type JobAccount } from "../server/account-room";
import { heldLine } from "../shared/held";
import { AiJobs, USAGE_AGAIN_MS } from "../server/ai-jobs";
import { UsageReader } from "../server/usage";
import { providerKinds, setProviderKinds } from "../shared/provider-support";

// a-job-waits-only-for-its-own-account. 2026-12-24: every background job waited while any Claude account was over 85%,
// so with several accounts one full week held all of them for days, though they never run on that account.

const NOW = Date.parse("2026-03-04T10:00:00Z"), HOUR = 3_600_000;
const iso = (hours: number) => new Date(NOW + hours * HOUR).toISOString();
type Limit = [id: string, pct: number, resetsAt?: string | null];
const account = (id: string, limits: Limit[], o: object = {}) => ({ id, family: id.split("-")[0], kind: id.endsWith("-main") ? "main" : "managed", name: `${id}@example.com`, signedIn: true, disabled: false, readAt: iso(0),
  windows: limits.map(([wid, pct, resetsAt = iso(90)]) => ({ id: wid, pct, resetsAt })), ...o });
const FULL: Limit[] = [["five_hour", 12, iso(3)], ["seven_day", 91, iso(90)]], FREE: Limit[] = [["five_hour", 12, iso(3)], ["seven_day", 33, iso(90)]];

/** The worker's own wiring (index.server.ts) over a Smart Session that answers with these accounts; `null`: it isn't installed. */
async function jobs(t: TestContext, answer: { subscriptions?: unknown; budget?: unknown } | null) {
  const home = await tempDir(t, "ai-room-");
  if (answer) await mkdir(join(home, "plugin-data", "smart-session"), { recursive: true });
  const usage = new UsageReader(home, async (_, method) => method === "smart-session.subscriptions" ? answer?.subscriptions ?? { zerosub: false, accounts: [] } : answer?.budget ?? {}, () => NOW);
  const ran: string[] = [];
  const ai = new AiJobs({ now: () => NOW, runner: async i => { ran.push(i.provider); return { text: "{}", costUsd: null, inputTokens: 1, outputTokens: 1 }; },
    accountHold: async job => accountHold(await usage.withLogins(), await jobAccount(job.provider, job.model), NOW) });
  const run = async (o: { provider?: string; model?: string; trigger?: "schedule" | "developer" } = {}) => {
    const r = await ai.run({ name: "compass-read", trigger: "schedule", prompt: "p", schema: z.object({}), ...o });
    return r.ok ? "ran" : { reason: r.reason, error: r.error, heldUntil: r.heldUntil };
  };
  return { run, ran, ai };
}
const zerosub = (...accounts: object[]) => ({ subscriptions: { zerosub: true, accounts } });
const LOGIN = "Waiting: the Claude account background work uses is at 91% of its weekly limit.";

test("the login has room and another Claude account is full: the job runs", async t => {
  const w = await jobs(t, zerosub(account("claude-main", FREE), account("claude-a", FULL), account("claude-b", [["seven_day", 100]])));
  assert.equal(await w.run(), "ran"); assert.equal(await w.ai.room(), "ok");
});

test("the login is full and another account is free: held, with why and when; a click runs", async t => {
  const w = await jobs(t, zerosub(account("claude-main", FULL), account("claude-a", FREE)));
  assert.deepEqual(await w.run(), { reason: "usage", error: LOGIN, heldUntil: iso(90) });
  assert.doesNotMatch(LOGIN, /@/);
  assert.equal(await w.ai.room(), "usage"); assert.deepEqual(w.ran, []);
  assert.equal(await w.run({ trigger: "developer" }), "ran");
  // Set aside in ZeroSub keeps agents off the login, not the CLI a job runs through.
  const aside = await jobs(t, zerosub(account("claude-main", FULL, { disabled: true }), account("claude-a", FREE)));
  assert.deepEqual(await aside.run(), { reason: "usage", error: LOGIN, heldUntil: iso(90) });
});

test("the provider the job runs on decides: Codex by its own login, and a provider with no meter is never held", async t => {
  const claudeFull = await jobs(t, zerosub(account("claude-main", FULL), account("codex-main", FREE)));
  assert.equal(await claudeFull.run({ provider: "codex" }), "ran"); assert.equal(await claudeFull.run({ provider: "pi" }), "ran");
  const codexFull = await jobs(t, zerosub(account("claude-main", FREE), account("codex-main", [["seven_day", 100, iso(50)]])));
  assert.equal(await codexFull.run(), "ran");
  assert.deepEqual(await codexFull.run({ provider: "codex" }), { reason: "usage", error: "Waiting: the Codex account background work uses is at 100% of its weekly limit.", heldUntil: iso(50) });
});

test("85% is still room; the limit that resets last says when; one past its reset doesn't count; with no reset known it asks again", async t => {
  const one = async (...limits: Limit[]) => { const r = await (await jobs(t, zerosub(account("claude-main", limits)))).run(); return r === "ran" ? r : [/at (.*) limit\./.exec(r.error)?.[1], r.heldUntil]; };
  assert.equal(await one(["five_hour", 85], ["seven_day", 85]), "ran");
  assert.deepEqual(await one(["five_hour", 97, iso(2)]), ["97% of its 5-hour", iso(2)]);
  assert.deepEqual(await one(["five_hour", 97, iso(2)], ["seven_day", 88, iso(70)]), ["88% of its weekly", iso(70)]);
  assert.equal(await one(["five_hour", 97, iso(-1)], ["seven_day", 40]), "ran");
  assert.deepEqual(await one(["seven_day", 90, null]), ["90% of its weekly", new Date(NOW + USAGE_AGAIN_MS).toISOString()]);
});

test("a per-model limit counts only for a job that surely runs that model", async t => {
  const w = await jobs(t, zerosub(account("claude-main", [["seven_day", 40], ["weekly_model:opus", 95, iso(60)], ["weekly_surface:cowork", 99]])));
  assert.equal(await w.run(), "ran", "the default model is another one"); assert.equal(await w.run({ model: "opusplan" }), "ran"); assert.equal(await w.run({ model: "" }), "ran", "the CLI's own default: not known");
  for (const model of ["opus", "claude-opus-9-1", "opus[1m]"]) assert.deepEqual(await w.run({ model }), { reason: "usage", error: "Waiting: the Claude account background work uses is at 95% of its weekly model limit.", heldUntil: iso(60) });
  const other = await jobs(t, zerosub(account("claude-main", [["seven_day_opus", 95], ["weekly_model:opus 9", 95]])));
  assert.equal(await other.run({ model: "sonnet" }), "ran");
});

test("an account that can't be known: held only when every one is full, until the first has room", async t => {
  // No reading for the login, while others have one.
  const some = await jobs(t, zerosub(account("claude-main", []), account("claude-a", FULL), account("claude-b", FREE)));
  assert.equal(await some.run(), "ran");
  const every = zerosub(account("claude-main", FREE), account("claude-a", FULL), account("claude-b", [["five_hour", 99, iso(4)], ["seven_day", 90, iso(20)]]));
  const accounts = every.subscriptions.accounts as ReturnType<typeof account>[]; accounts[0]!.windows = [];
  assert.deepEqual(await (await jobs(t, every)).run(), { reason: "usage", error: "Waiting: every Claude account is above 85% of a usage limit.", heldUntil: iso(20) });
});

test("no reading at all runs; without ZeroSub the one account is the login; without Smart Session nothing is held", async t => {
  assert.equal(await (await jobs(t, null)).run(), "ran"); assert.equal(await (await jobs(t, {})).run(), "ran");
  const budget = (limits: Limit[]) => ({ budget: { windows: limits.map(([id, pct, resetsAt = iso(90)]) => ({ id, pct, resetsAt })) } });
  assert.equal(await (await jobs(t, budget(FREE))).run(), "ran");
  const w = await jobs(t, budget(FULL));
  assert.deepEqual(await w.run(), { reason: "usage", error: LOGIN, heldUntil: iso(90) });
  assert.equal(await w.run({ provider: "codex" }), "ran");
});

test("which account a provider's jobs run on: the CLI's login, unless it brings its own home, key, endpoint or command", async t => {
  const dir = await tempDir(t, "ai-room-"), login = (family: "claude" | "codex", model: string): JobAccount => ({ family, model, login: true });
  // This file can run directly, without the suite's temporary home. Point both readers at the fixtures too.
  const claude = join(dir, ".claude"), codex = join(dir, ".codex");
  for (const [key, path] of Object.entries({ CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex })) {
    const saved = process.env[key];
    t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
    process.env[key] = path;
  }
  const custom = (id: string, base: string, more: object = {}) => ({ [id]: { extends: base, label: id, ...more } });
  setProviderKinds(providerKinds({ agents: { providers: { ...custom("label", "claude"), ...custom("wrapped", "claude", { command: ["/opt/acme/claude", "--verbose"] }), ...custom("proxy", "claude", { env: { HTTPS_PROXY: "http://proxy.example.com" } }),
    ...custom("home", "claude", { env: { CLAUDE_CONFIG_DIR: dir } }), ...custom("key", "claude", { env: { ANTHROPIC_API_KEY: "invented" } }), ...custom("router", "claude", { command: ["acme-router", "claude"] }),
    ...custom("endpoint", "codex", { env: { OPENAI_BASE_URL: "http://models.example.com" } }), ...custom("mapped", "claude", { env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: "acme-1" } }) } } }));
  try {
    for (const p of ["claude", "label", "wrapped", "proxy"]) assert.deepEqual(await jobAccount(p, "haiku"), login("claude", "haiku"), p);
    for (const p of ["home", "key", "router", "endpoint"]) assert.equal((await jobAccount(p, "m"))!.login, false, p);
    assert.deepEqual(await jobAccount("mapped", "haiku"), login("claude", ""), "the login's account, but not surely that model");
    assert.deepEqual(await jobAccount("codex", "m"), login("codex", "m")); assert.equal(await jobAccount("opencode", "m"), null);
    // The developer's own settings can send the built-in ones elsewhere too.
    await mkdir(claude); await mkdir(codex);
    await writeFile(join(claude, "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://models.example.com" } }), { flag: "wx" });
    await writeFile(join(codex, "config.toml"), 'model_provider = "acme"\n', { flag: "wx" });
    assert.equal((await jobAccount("claude", "haiku"))!.login, false); assert.equal((await jobAccount("codex", "m"))!.login, false);
  } finally { setProviderKinds({}); }
});

test("the whole line is in the developer's zone, with the weekday when it isn't today", () => {
  const why = "Waiting: x.", at = "2026-03-08T04:00:00Z";
  assert.equal(heldLine({ why, until: at }, NOW, "Asia/Jerusalem"), "Waiting: x. It continues at about Sun 06:00.");
  assert.equal(heldLine({ why, until: iso(2) }, NOW, "Asia/Jerusalem"), "Waiting: x. It continues at about 14:00.");
  assert.equal(heldLine({ why, until: iso(2), retry: true }, NOW, "Asia/Jerusalem"), "Waiting: x. No reset time is known; Follow-up checks again at about 14:00.");
});

test("a read of Smart Session that answers after its time is up changes nothing, the login's limits included", async t => {
  const home = await tempDir(t, "ai-room-late-"); await mkdir(join(home, "plugin-data", "smart-session"), { recursive: true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const waiting: ((answer: unknown) => void)[] = [];
  const usage = new UsageReader(home, () => new Promise(resolve => { waiting.push(resolve); }), () => NOW);
  const asked = async (n: number) => { while (waiting.length < n) await new Promise(r => setImmediate(r)); };
  const late = usage.refresh(); await asked(1); t.mock.timers.tick(21_000); await late;
  const next = usage.refresh(); await asked(2); waiting[1]!(zerosub(account("claude-main", FREE)).subscriptions); await next;
  waiting[0]!(zerosub(account("claude-main", FULL)).subscriptions); for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
  assert.deepEqual((await usage.withLogins()).logins.map(a => a.windows.map(w => w.pct)), [[12, 33]]);
});
