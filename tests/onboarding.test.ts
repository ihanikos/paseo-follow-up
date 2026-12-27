import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { OnboardingStore, ReadinessChecks, ghLogin, nativeAgentCount, type CheckDeps } from "../server/onboarding";
import { GithubAuthError } from "../server/github-api";
import { CHOICE_WRITES, GLAB_CLI_URL, GLAB_LOGIN_COMMAND, finishSavesUpdates, autoSendWrites, checksSummary, classifyInstall, offerVisible, providerChecks, initialOnboarding, LEGACY_STEPS, onboardingFileSchema, stepSchema, OFFER_MS, sentenceStart, type Check, type GhResult } from "../shared/onboarding";
import { setFollowSettingsRpc, followSettingsRpc, setUpdatesRpc } from "../shared/contracts";
import { displayPreferences } from "../shared/display";
import { questionPreferences } from "../shared/questions";
import { updatesViewSchema } from "../shared/updates";
import { tempDir } from "./support/store-temp-dir";
import { english } from "../shared/i18n";

const tmp = async (t: TestContext) => { const d = await tempDir(t, "follow-onboarding-"); return d; };
const at = (iso: string) => () => new Date(iso);

// ---------- first-run detection ----------

test("first run: callers that ask at once share one decision (one-init-for-concurrent-callers)", async t => {
  // 2026-12-09 (the overseer-panel render): the worker's start asks for the install kind from several places at once
  // (ready, the Sources default, updates, the ranker). Each init wrote the same temp file and renamed it, so all but
  // one rejected, and a fresh install's Sources default read the kind as unknown and never ran.
  const dir = await tmp(t);
  const store = new OnboardingStore(dir, at("2026-11-09T10:00:00Z"));
  const all = await Promise.all(Array.from({ length: 6 }, () => store.init()));
  assert.deepEqual(all.map(f => f.install), Array(6).fill("fresh"));
  assert.equal(onboardingFileSchema.parse(JSON.parse(await readFile(join(dir, "onboarding.json"), "utf8"))).install, "fresh");
});

test("first run: an empty data folder is a fresh install and Home shows the flow", async t => {
  const dir = await tmp(t);
  // What the worker has written before ready runs: the tools instance and hook-state. Neither means "used before".
  await mkdir(join(dir, "hook-state")); await writeFile(join(dir, "tools-instance.json"), "{}");
  const store = new OnboardingStore(dir, at("2026-11-09T10:00:00Z"));
  assert.equal((await store.init()).install, "fresh");
  const view = await store.view();
  assert.deepEqual(view, { install: "fresh", status: "new", step: "intro", show: true, offer: false, holdsAutoSends: true, closed: false, reopened: false });
});

test("first run: any Follow-up data on disk is an existing install, never shown the flow", async t => {
  for (const file of ["state.json", "inbox.json", "reviewers.json", "agents.json", "brief.json"]) {
    const dir = await tmp(t);
    await writeFile(join(dir, file), "{}");
    const store = new OnboardingStore(dir, at("2026-11-09T10:00:00Z"));
    await store.init();
    const view = await store.view();
    assert.equal(view.install, "existing", file);
    assert.equal(view.show, false, `${file}: never forced on an existing install`);
    assert.equal(view.offer, true, `${file}: offered quietly instead`);
  }
});

test("first run: decided once; state.json written later doesn't turn a fresh install into an existing one", async t => {
  const dir = await tmp(t);
  await new OnboardingStore(dir, at("2026-11-09T10:00:00Z")).init();
  await writeFile(join(dir, "state.json"), "{}");
  const again = new OnboardingStore(dir, at("2026-11-09T10:05:00Z"));
  assert.equal((await again.init()).install, "fresh");
  assert.equal((await again.view()).show, true);
});

test("first run: an unreadable onboarding.json never forces the flow", async t => {
  const dir = await tmp(t);
  await writeFile(join(dir, "onboarding.json"), "{not json");
  const view = await new OnboardingStore(dir).view();
  assert.equal(view.show, false); assert.equal(view.offer, false);
});

test("classifyInstall only counts Follow-up's own data files", () => {
  assert.equal(classifyInstall([]), "fresh");
  assert.equal(classifyInstall(["hook-state", "tools-instance.json", "mcp.mjs", "worker.lock"]), "fresh");
  assert.equal(classifyInstall(["mcp.mjs", "state.json"]), "existing");
});

test("existing-install offer: shown for a day from first showing, gone once dismissed, taken or skipped", async t => {
  const dir = await tmp(t);
  await writeFile(join(dir, "state.json"), "{}");
  let now = new Date("2026-11-09T10:00:00Z");
  const store = new OnboardingStore(dir, () => now);
  await store.init();
  assert.equal((await store.view()).offer, true);
  now = new Date(now.getTime() + OFFER_MS - 60_000);
  assert.equal((await store.view()).offer, true, "still within the day");
  now = new Date(now.getTime() + 120_000);
  assert.equal((await store.view()).offer, false, "a day after it first showed, it's gone for good");

  const file = { ...initialOnboarding("existing", new Date(0)) };
  assert.equal(offerVisible({ ...file, offerDismissed: true }, 0), false);
  assert.equal(offerVisible({ ...file, status: "active" }, 0), false);
  assert.equal(offerVisible({ ...file, status: "done" }, 0), false);
  assert.equal(offerVisible(initialOnboarding("fresh", new Date(0)), 0), false, "a fresh install gets the flow, not the offer");
});

test("existing install: dismissing the offer never brings it or the flow back", async t => {
  const dir = await tmp(t);
  await writeFile(join(dir, "state.json"), "{}");
  const store = new OnboardingStore(dir);
  await store.init();
  const view = await store.act("dismiss-offer");
  assert.deepEqual([view.show, view.offer], [false, false]);
  const reloaded = await new OnboardingStore(dir).view();
  assert.deepEqual([reloaded.show, reloaded.offer], [false, false]);
});

test("Set up Follow-up again starts from the beginning on any install, and finish or skip ends it", async t => {
  const dir = await tmp(t);
  await writeFile(join(dir, "state.json"), "{}");
  const store = new OnboardingStore(dir);
  await store.init();
  let view = await store.act("restart");
  assert.deepEqual([view.show, view.step, view.offer], [true, "intro", false]);
  view = await store.act("step", "connect");
  view = await store.act("finish");
  assert.deepEqual([view.show, view.status], [false, "done"]);
  view = await store.act("restart");
  assert.equal(view.step, "intro");
  view = await store.act("skip");
  assert.deepEqual([view.show, view.status], [false, "skipped"]);
});

// ---------- resume ----------

test("resume: the step survives a reload (a new store over the same folder) and a fresh install stays in the flow", async t => {
  const dir = await tmp(t);
  const first = new OnboardingStore(dir);
  await first.init();
  await first.act("start");
  await first.act("step", "choose");
  const saved = JSON.parse(await readFile(join(dir, "onboarding.json"), "utf8"));
  assert.equal(saved.step, "choose");
  const reloaded = new OnboardingStore(dir);
  const view = await reloaded.view();
  assert.deepEqual([view.show, view.status, view.step], [true, "active", "choose"]);
  // Start again on an active flow keeps the place (e.g. Home and the setup screen both open it).
  assert.equal((await reloaded.act("start")).step, "choose");
});

test("resume: going to a step on a fresh install marks it in progress", async t => {
  const dir = await tmp(t);
  const store = new OnboardingStore(dir);
  await store.init();
  const view = await store.act("step", "connect");
  assert.deepEqual([view.status, view.step, view.show], ["active", "connect", true]);
});

// ---------- readiness checks ----------

const catalog = (claude: boolean | string, codex: boolean | string) => ({ error: null, providers: [
  { id: "claude", label: "Claude", available: claude === true, reason: claude === true ? null : typeof claude === "string" ? claude : "Not installed" },
  { id: "codex", label: "Codex", available: codex === true, reason: codex === true ? null : typeof codex === "string" ? codex : "Not installed" },
] });
const deps = (patch: Partial<CheckDeps> = {}): CheckDeps => ({
  gh: async () => ({ login: "demo-dev" }),
  catalog: async () => catalog(true, true),
  use: async () => ({ claude: ["the Assistant", "Summaries", "AI priority"] }),
  tools: async () => ({ config: { daemon: { mcp: { enabled: true } } }, nativeAgents: 3, hookError: null }),
  ...patch,
});
const byId = (checks: Check[], id: string) => { const c = checks.find(x => x.id === id); assert.ok(c, `no ${id} check`); return c; };

test("checks: everything ready", async () => {
  const { checks } = await new ReadinessChecks(deps()).run();
  assert.equal(byId(checks, "gh").state, "ok"); assert.match(byId(checks, "gh").detail, /Signed in as demo-dev/);
  assert.equal(byId(checks, "provider-claude").state, "ok"); assert.match(byId(checks, "provider-claude").detail, /Assistant/);
  assert.equal(byId(checks, "provider-codex").state, "ok"); assert.match(byId(checks, "provider-codex").detail, /Follow-up's own jobs don't use it right now/);
  assert.equal(byId(checks, "tools").state, "ok"); assert.match(byId(checks, "tools").detail, /3 agents/);
  assert.equal(checksSummary(checks).line, "All set");
});

test("checks: GitHub is optional (works-without-github): missing or signed out is off, never a failure, and says how to turn it on", async () => {
  let gh = byId((await new ReadinessChecks(deps({ gh: async () => ({ error: "missing", message: "" }) })).run()).checks, "gh");
  assert.equal(gh.state, "off"); assert.match(gh.detail, /isn't installed/); assert.match(gh.detail, /Needed for pull requests on GitHub/); assert.match(gh.detail, /Everything else works without it/); assert.match(gh.detail, /PR status/);
  assert.equal(gh.fix?.command, "gh auth login"); assert.equal(gh.fix?.url, "https://cli.github.com"); assert.match(gh.fix!.text, /picks it up on its own/);

  gh = byId((await new ReadinessChecks(deps({ gh: async () => ({ error: "signed-out", message: "" }) })).run()).checks, "gh");
  assert.equal(gh.state, "off"); assert.match(gh.detail, /isn't signed in/); assert.equal(gh.fix?.command, "gh auth login"); assert.equal(gh.fix?.url, undefined);

  const bad = Object.assign(new Error("GitHub refused the token (HTTP 401)"), { status: 401 });
  gh = byId((await new ReadinessChecks(deps({ gh: async () => { throw bad; } })).run()).checks, "gh");
  assert.equal(gh.state, "off", "an expired token is signed out");

  // 2026-12-26: gh's login was there, but gh didn't hand it over; the row said nobody is signed in and offered to sign in.
  const kept = new GithubAuthError("No GitHub token for this repository's owner; sign in with gh auth login", true);
  for (const [keyring, says, command] of [[true, /Unlock the keyring/, "gh auth login"], [false, /without access to.*keyring.*DBUS_SESSION_BUS_ADDRESS.*plain file/, "gh auth login --insecure-storage"]] as const) {
    const { checks } = await new ReadinessChecks(deps({ gh: async () => { throw kept; }, keyring: () => keyring })).run();
    gh = byId(checks, "gh");
    assert.deepEqual([gh.state, gh.fix?.command, gh.fix?.settings], ["warn", command, null]);
    assert.match(gh.detail, /didn't hand over its login/); assert.match(gh.fix!.text, says);
    assert.doesNotMatch(checksSummary(checks).line, /isn't signed in/);
  }

  // One account's login not handed over says nothing about the others: any that works reads pull requests.
  const asks = (works: Record<string, Error | true>) => { const asked: (string | null)[] = []; return { asked, run: () => ghLogin(Object.keys(works), async a => { asked.push(a); const w = works[a ?? ""] ?? true; if (w !== true) throw w; return { login: "demo-dev" }; }) }; };
  assert.deepEqual(await asks({ alice: kept, bob: true, carol: true }).run(), { login: "bob, carol" });
  assert.deepEqual(await asks({ alice: true, bob: kept }).run(), { login: "alice, bob" });
  assert.deepEqual(await asks({}).run(), { login: "demo-dev" }, "a token set for Paseo names no accounts");
  const refused = new GithubAuthError("GitHub refused the token (HTTP 401)"); await assert.rejects(asks({ alice: kept, bob: refused }).run(), kept); await assert.rejects(asks({ alice: refused, bob: refused }).run(), refused);
  const none = new Error("fetch failed"), offline = asks({ alice: none, bob: true }); await assert.rejects(offline.run(), none); assert.deepEqual(offline.asked, ["alice"], "no connection: the others aren't asked");

  const net = Object.assign(new Error("fetch failed"), { stderr: "dial tcp: lookup api.github.com: no such host" });
  gh = byId((await new ReadinessChecks(deps({ gh: async () => { throw net; } })).run()).checks, "gh");
  assert.equal(gh.state, "warn"); assert.match(gh.detail, /Couldn't reach GitHub/); assert.match(gh.fix!.text, /network/);

  const off = (await new ReadinessChecks(deps({ gh: async () => ({ error: "missing", message: "" }) })).run()).checks;
  assert.equal(checksSummary(off).state, "ok", "no GitHub alone leaves setup all set");
});

test("checks: GitLab only says what glab adds; missing or signed out is a quiet off row, never a failure (invariant 435)", async () => {
  const run = async (glab?: CheckDeps["glab"]) => (await new ReadinessChecks(deps(glab ? { glab } : {})).run()).checks;
  assert.equal((await run()).find(c => c.id === "glab"), undefined, "no glab probe, no row");
  const ok = byId(await run(async () => ({ signedIn: true })), "glab");
  assert.equal(ok.state, "ok"); assert.match(ok.detail, /merge requests on GitLab/);
  const missing = byId(await run(async () => ({ error: "missing" })), "glab");
  assert.equal(missing.state, "off"); assert.match(missing.detail, /isn't installed\. Only for merge requests on GitLab/); assert.equal(missing.fix?.url, GLAB_CLI_URL);
  const out = byId(await run(async () => ({ error: "signed-out" })), "glab");
  assert.equal(out.state, "off"); assert.equal(out.fix?.command, GLAB_LOGIN_COMMAND);
  const broken = byId(await run(async () => { throw new Error("spawn failed"); }), "glab");
  assert.equal(broken.state, "off", "a probe that throws reads as not installed");
  const checks = await run(async () => ({ error: "missing" }));
  assert.deepEqual(checks.slice(0, 2).map(c => c.id), ["gh", "glab"], "GitHub, then GitLab, then the providers");
  assert.equal(checksSummary(checks).state, "ok", "no GitLab leaves setup all set");
});

test("checks: a provider a helper uses is a failure; an unused one is optional; none at all says what to set up", async () => {
  let checks = (await new ReadinessChecks(deps({ catalog: async () => catalog(false, true) })).run()).checks;
  const claude = byId(checks, "provider-claude");
  assert.equal(claude.state, "fail"); assert.match(claude.detail, /\. The Assistant, Summaries and AI priority won't run/);
  assert.equal(claude.fix?.settings, "agents", "Codex works, so offer to switch the helpers"); assert.equal(claude.fix?.command, "claude");

  checks = (await new ReadinessChecks(deps({ catalog: async () => catalog(true, false) })).run()).checks;
  // A provider no helper uses and that isn't there gets no row (an-agent-on-any-provider-gets-follow-up).
  assert.equal(checks.find(c => c.id === "provider-codex"), undefined, "an unused missing provider is not listed");

  checks = (await new ReadinessChecks(deps({ catalog: async () => catalog(false, false), use: async () => ({ claude: ["the Assistant"], codex: ["AI priority"] }) })).run()).checks;
  // No provider at all is Paseo's next step, not Follow-up failing: a note that says what to set up.
  assert.equal(byId(checks, "providers").state, "warn"); assert.match(byId(checks, "providers").fix?.text ?? "", /Set one up in Paseo's settings/);
  // The one Agents row says what to set up; each provider row only says what it is, never a second alarm.
  assert.equal(checks.find(c => c.id === "provider-codex"), undefined, "the Agents row stands alone");
  assert.equal(checksSummary(checks).line, "Set up an agent provider in Paseo to start");
  assert.equal(checks.filter(c => c.state === "fail").length, 0);

  checks = (await new ReadinessChecks(deps({ catalog: async () => catalog("Still loading", true) })).run()).checks;
  assert.equal(byId(checks, "provider-claude").state, "pending");

  checks = (await new ReadinessChecks(deps({ catalog: async () => { throw new Error("Paseo isn't connected yet"); } })).run()).checks;
  assert.equal(byId(checks, "providers").state, "warn"); assert.match(byId(checks, "providers").detail, /isn't connected/);
});

test("checks: every sentence a check writes starts capitalised, a joined list of helpers included", async () => {
  // 2026-11-25 (the gh-optional renders): "Not available (Turned off in Paseo). the Overseer, Summaries and AI priority
  // won't run until it is." A list that starts a sentence goes through sentenceStart.
  assert.equal(sentenceStart("the Assistant and Summaries"), "The Assistant and Summaries");
  const ghs: Array<() => Promise<GhResult>> = [async () => ({ login: "demo-dev" }), async () => ({ error: "missing", message: "" }), async () => ({ error: "signed-out", message: "" }), async () => ({ error: "network", message: "" }), async () => ({ error: "no-token", message: "" })];
  const catalogs = [catalog(true, true), catalog(false, true), catalog("Turned off in Paseo", true), catalog(false, false), catalog("Still loading", "Turned off in Paseo")];
  const uses: Array<Record<string, string[]>> = [{ claude: ["the Assistant", "Summaries", "AI priority"] }, { claude: ["the Assistant"], codex: ["AI priority"] }, { codex: ["the Assistant", "Summaries"] }, {}];
  const tools = [{ config: { daemon: { mcp: { enabled: true } } }, nativeAgents: 3, hookError: null }, { config: { daemon: { mcp: { enabled: false } } }, nativeAgents: 0, hookError: "x" }];
  let seen = 0;
  for (const gh of ghs) for (const c of catalogs) for (const use of uses) for (const t of tools) {
    const { checks } = await new ReadinessChecks(deps({ gh, catalog: async () => c, use: async () => use, tools: async () => t as never })).run();
    for (const row of checks) for (const text of [row.detail, row.fix?.text ?? ""]) {
      seen++;
      assert.doesNotMatch(text, /^[a-z]|[.!?] [a-z]/, `${row.id}: ${text}`);
    }
  }
  assert.ok(seen > 100);
});

test("checks: tools through the bridge, blocked by config, not seen yet, and hooks that failed", async () => {
  let tools = byId((await new ReadinessChecks(deps({ tools: async () => ({ config: { daemon: { mcp: { enabled: false } } }, nativeAgents: 0, hookError: null }) })).run()).checks, "tools");
  assert.equal(tools.state, "warn"); assert.match(tools.detail, /Paseo's MCP is off/); assert.match(tools.fix!.command!, /"mcp": \{ "enabled": true \}/);

  tools = byId((await new ReadinessChecks(deps({ tools: async () => ({ config: { agents: { providers: { claude: { paseoTools: { disabledTools: ["follow_merge"] } } } } }, nativeAgents: 2, hookError: null }) })).run()).checks, "tools");
  assert.equal(tools.state, "warn"); assert.match(tools.detail, /off for Claude/);

  // Before the first agent there's nothing to check or do: no row at all (the normal fresh state).
  assert.equal((await new ReadinessChecks(deps({ tools: async () => ({ config: null, nativeAgents: 0, hookError: null }) })).run()).checks.find(c => c.id === "tools"), undefined);

  const checks = (await new ReadinessChecks(deps({ tools: async () => ({ config: null, nativeAgents: 1, hookError: "x" }) })).run()).checks;
  assert.equal(byId(checks, "hooks").state, "warn");
  assert.equal(checksSummary(checks).line, "Ready, with 1 note");
});

test("checks: cached for a minute and run on demand only; Check again skips the cache", async () => {
  let calls = 0; let now = 1_000_000;
  const checks = new ReadinessChecks(deps({ gh: async () => { calls++; return { login: "demo-dev" }; }, now: () => now }));
  await checks.run(); await checks.run();
  assert.equal(calls, 1);
  await checks.run(true);
  assert.equal(calls, 2, "Check again");
  now += 61_000; await checks.run();
  assert.equal(calls, 3, "stale after a minute");
});

test("nativeAgentCount counts native-<agent>.json only", async t => {
  const dir = await tmp(t);
  assert.equal(await nativeAgentCount(dir), 0);
  await mkdir(join(dir, "hook-state"));
  for (const n of ["native-a1.json", "native-b2.json", "overseer-seen-a1.json", "native-x.json.tmp"]) await writeFile(join(dir, "hook-state", n), "{}");
  assert.equal(await nativeAgentCount(dir), 2);
});

// ---------- choices write what Settings writes ----------

test("choices: every write is a Settings RPC or display-settings field, never a parallel config", () => {
  const settingsRpcs = new Set([setFollowSettingsRpc.name, setUpdatesRpc.name]);
  const docs = new Map([[displayPreferences.id, new Set(Object.keys(displayPreferences.schema.shape))], [questionPreferences.id, new Set(Object.keys(questionPreferences.schema.shape))]]);
  for (const [choice, target] of Object.entries(CHOICE_WRITES)) {
    if ("rpc" in target) assert.ok(settingsRpcs.has(target.rpc), `${choice} → ${target.rpc}`);
    else assert.ok(docs.get(target.settings)?.has(target.field), `${choice} → ${target.settings}.${target.field}`);
  }
  // The RPC inputs accept exactly what the flow sends.
  assert.ok(setFollowSettingsRpc.input.safeParse({ enable_follow_every: true }).success);
  assert.ok(setFollowSettingsRpc.input.safeParse({ enable_auto_sends_default: false }).success);
  assert.ok(setFollowSettingsRpc.input.safeParse({ workspace: { workspaceId: "w1", follow: false } }).success);
  assert.ok(setFollowSettingsRpc.input.safeParse({ workspace: { workspaceId: "w1", enable_auto_sends: false } }).success);
  assert.ok(followSettingsRpc);
  // What changes chats or spends model usage is asked; nothing else is (setup-asks-only-what-must-be-chosen).
  assert.deepEqual(Object.keys(CHOICE_WRITES).sort(), ["autoSendDefault", "autoSendWorkspace", "briefNudge", "followEvery", "questionMode", "summaries", "trustBypass", "updates"]);
});

test("setup is the welcome page, Connect, Choose, In your sidebar and Send to Paseo; a step saved by an older version resumes on Connect (invariants 435, 451)", async t => {
  const { ONBOARDING_STEPS } = await import("../shared/onboarding");
  assert.deepEqual([...ONBOARDING_STEPS], ["intro", "connect", "choose", "sidebar", "send", "works"]);
  assert.ok(LEGACY_STEPS.includes("setup"), "2.7-2.8's one step");
  for (const old of LEGACY_STEPS) assert.equal(stepSchema.parse(old), "connect", old);
  for (const now of ONBOARDING_STEPS) assert.equal(stepSchema.parse(now), now);
  assert.equal(stepSchema.safeParse("nowhere").success, false);
  // An agent's set_onboarding with an old step name, and a file 2.6 saved mid-way, both land on the one step.
  const { setOnboardingRpc } = await import("../shared/contracts");
  assert.equal(setOnboardingRpc.input.parse({ action: "step", step: "reviewers" }).step, "connect");
  assert.equal(setOnboardingRpc.input.parse({ action: "step", step: "setup" }).step, "connect");
  const dir = await tmp(t);
  await writeFile(join(dir, "onboarding.json"), JSON.stringify({ ...initialOnboarding("fresh", new Date("2026-11-09T10:00:00Z")), status: "active", step: "helpers" }));
  const view = await new OnboardingStore(dir).view();
  assert.deepEqual([view.show, view.step], [true, "connect"]);
  assert.equal(onboardingFileSchema.parse({ ...initialOnboarding("fresh", new Date()), step: "tour" }).step, "connect");
  assert.equal(onboardingFileSchema.parse({ ...initialOnboarding("fresh", new Date()), step: "setup" }).step, "connect");
});

test("the Updates choice is explicit (invariant 436): Finish saves the mode shown only when none is saved; Skip, Close and moving pages save nothing", async () => {
  assert.ok(setUpdatesRpc.input.safeParse({ mode: "auto" }).success);
  assert.equal(finishSavesUpdates({ modeChosen: false }), true, "nothing saved yet: Finish puts the shown choice on record");
  assert.equal(finishSavesUpdates({ modeChosen: true }), false, "a saved choice is never rewritten");
  assert.equal(finishSavesUpdates(null), false, "unknown: write nothing");
  assert.equal(updatesViewSchema.shape.modeChosen.parse(undefined), false, "an older host reads as not chosen");
  const flow = await readFile(new URL("../client/onboarding.tsx", import.meta.url), "utf8");
  assert.match(flow, /updates\.data\?\.catalog \? tr\("settings\.pluginList\.hint"\)/, "a plugin-list copy reads that it gets reviewed versions where it turns automatic on");
  // Only Finish writes the mode, through set-updates' RPC; the host's onboarding action writes no other setting.
  assert.match(flow, /finishSavesUpdates\(/);
  assert.match(flow, /label: "Install automatically"[\s\S]{0,200}label: "Tell me first"/);
  const server = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.doesNotMatch(server, /updatesConsent/, "skip and finish no longer write the update mode");
});

test("choices: the setup client calls the same contracts and settings document as the Settings screen", async () => {
  const flow = await readFile(new URL("../client/onboarding.tsx", import.meta.url), "utf8");
  const settings = await readFile(new URL("../client/agents-page.tsx", import.meta.url), "utf8");
  const display = await readFile(new URL("../client/display.tsx", import.meta.url), "utf8");
  for (const name of ["followSettingsRpc", "setFollowSettingsRpc"]) { assert.match(settings, new RegExp(`\\b${name}\\b`)); assert.match(flow, new RegExp(`\\b${name}\\b`), name); }
  assert.match(flow, /useFeature\("summaries"\)/, "Summaries writes through the feature switch Settings uses");
  assert.match(flow, /useSettings\(questionPreferences\)/, "the question mode is the questions document Settings writes");
  assert.match(flow, /useRpc\(setUpdatesRpc\)/, "updates through set-updates, as Settings → General");
  assert.match(display, /useSettings\(displayPreferences\)/); assert.match(flow, /useSettings\(displayPreferences\)/);
  assert.doesNotMatch(flow, /writeFile|localStorage\.setItem\(["'`]follow-up\.onboarding/, "no parallel config");
});

const rows = [
  { id: "a", enable_tracking: true, enable_auto_sends: true, optedOut: false },
  { id: "b", enable_tracking: true, enable_auto_sends: false, optedOut: false },
  { id: "c", enable_tracking: false, enable_auto_sends: true, optedOut: true },
];
test("choices: auto-send sets the default and each followed workspace that differs", () => {
  assert.deepEqual(autoSendWrites(false, rows), [{ enable_auto_sends_default: false }, { workspace: { workspaceId: "a", enable_auto_sends: false } }]);
  assert.deepEqual(autoSendWrites(true, rows), [{ enable_auto_sends_default: true }, { workspace: { workspaceId: "b", enable_auto_sends: true } }]);
});

// ---------- auto-send hold ----------

test("auto-send hold: a fresh install holds until setup is finished or skipped; existing installs never hold", async t => {
  const fresh = new OnboardingStore(await tmp(t), at("2026-11-09T10:00:00Z"));
  await fresh.init(); assert.equal(fresh.holdsAutoSends(), true);
  await fresh.act("step", "connect"); assert.equal(fresh.holdsAutoSends(), true, "still mid-setup");
  await fresh.act("finish"); assert.equal(fresh.holdsAutoSends(), false);
  await fresh.act("restart"); assert.equal(fresh.holdsAutoSends(), false, "setting up again later doesn't hold");

  const skipped = new OnboardingStore(await tmp(t), at("2026-11-09T10:00:00Z"));
  await skipped.init(); await skipped.act("skip"); assert.equal(skipped.holdsAutoSends(), false);

  const existing = new OnboardingStore(await tmp(t), at("2026-11-09T10:00:00Z"));
  await existing.init(["state.json"]); assert.equal(existing.holdsAutoSends(), false);
  await existing.act("restart"); assert.equal(existing.holdsAutoSends(), false);
});

test("auto-send hold: survives a reload mid-setup and lifts after it", async t => {
  const dir = await tmp(t);
  const first = new OnboardingStore(dir, at("2026-11-09T10:00:00Z"));
  await first.init(); await first.act("step", "connect");
  const reloaded = new OnboardingStore(dir, at("2026-11-09T10:05:00Z"));
  await reloaded.init(); assert.equal(reloaded.holdsAutoSends(), true);
  await reloaded.act("finish");
  const again = new OnboardingStore(dir, at("2026-11-09T10:06:00Z"));
  await again.init(); assert.equal(again.holdsAutoSends(), false);
});

test("auto-send hold: unknown or unreadable onboarding state never holds", async t => {
  assert.equal(new OnboardingStore(await tmp(t)).holdsAutoSends(), false, "before init");
  const dir = await tmp(t); await writeFile(join(dir, "onboarding.json"), "not json");
  const store = new OnboardingStore(dir); await store.init(); assert.equal(store.holdsAutoSends(), false);
});

test("auto-send hold: the worker wires the engine to the onboarding store", async () => {
  const source = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.match(source, /engine\.autoSendsHeld = \(\) => onboarding\.holdsAutoSends\(\)/);
});

test("checks: a provider Paseo is still loading, or lists but can't reach yet, is never \"no provider\"", () => {
  const slow = providerChecks({ providers: [{ id: "codex", label: "Codex", available: false, reason: "Timed out initializing Codex app-server" }, { id: "claude", label: "Claude", available: false, reason: "Not installed" }], error: null }, { claude: ["the Assistant"] });
  assert.equal(slow.find(r => r.id === "providers"), undefined);
  assert.equal(slow.find(r => r.id === "provider-codex")?.state, "pending");
  const rows = providerChecks({ providers: [{ id: "claude", label: "Claude", available: false, reason: "Still loading" }, { id: "codex", label: "Codex", available: false, reason: "Not installed" }], error: null }, { claude: ["the Assistant"] });
  assert.equal(rows.find(r => r.id === "providers"), undefined);
  assert.equal(rows.find(r => r.id === "provider-claude")?.state, "pending");
  assert.notEqual(checksSummary(rows).state, "fail");
});

test("checks: with no provider at all, the Agents row stands alone, even for providers no helper uses", () => {
  const rows = providerChecks({ providers: [{ id: "claude", label: "Claude", available: false, reason: "Not installed" }, { id: "codex", label: "Codex", available: false, reason: "Not installed" }], error: null }, { claude: ["the Assistant"] });
  assert.deepEqual(rows.map(r => r.id), ["providers"]);
});

test("checks: another provider runs the helpers, so a missing Claude only costs AI priority and never reads as broken", () => {
  const catalog = { providers: [{ id: "claude", label: "Claude", available: false, reason: "Not installed" }, { id: "codex", label: "Codex", available: false, reason: "Not installed" }, { id: "acme", label: "Acme agent", available: true, reason: null }], error: null };
  const rows = providerChecks(catalog, { claude: ["AI priority"], acme: ["the Assistant", "Summaries"] });
  // Only AI priority is left on Claude and it can't run on Acme: the helpers step says so, so setup lists no Claude
  // row (an-agent-on-any-provider-gets-follow-up: never a provider the developer lacks named as missing).
  assert.equal(rows.find(r => r.id === "provider-claude"), undefined);
  assert.equal(checksSummary(rows).state, "ok");
  // A helper that can move still makes it a thing to fix, and only that helper is offered the switch.
  const mixed = providerChecks(catalog, { claude: ["the Assistant", "AI priority"], acme: ["Summaries"] }).find(r => r.id === "provider-claude")!;
  assert.equal(mixed.state, "fail");
  assert.match(mixed.fix?.text ?? "", /Or switch the Assistant to Acme agent in Settings → Agents\./);
});

test("Connect shows the agent tools row only when the tools fail; the working fallback is no note there (invariant 435)", async () => {
  const { setupChecks, toolsCheck } = await import("../shared/onboarding");
  const fallback = toolsCheck({ config: { daemon: { mcp: { enabled: false } } }, nativeAgents: 2, hookError: null });
  assert.equal(fallback[0]!.state, "warn", "Settings and agents still read the note");
  const gh: Check = { id: "gh", label: "GitHub", state: "ok", detail: "Signed in as demo-dev.", fix: null };
  const shown = setupChecks([gh, ...fallback]);
  assert.deepEqual(shown.map(c => c.id), ["gh"]);
  assert.equal(checksSummary(shown).line, "All set", "no 'with 1 note' for something that works");
  const failed: Check = { id: "tools", label: "Agent tools", state: "fail", detail: "Agents can't reach Follow-up's tools.", fix: null };
  assert.deepEqual(setupChecks([gh, failed]).map(c => c.id), ["gh", "tools"], "a real failure still shows");
  const flow = await readFile(new URL("../client/onboarding.tsx", import.meta.url), "utf8");
  assert.match(flow, /const rows = checks\.data \? setupChecks\(checks\.data\.checks\) : null;/);
  // Done says the same as Connect: without GitHub, pull requests aren't followed.
  assert.match(flow, /"GitHub not signed in: pull requests aren't followed until you sign in"/);
  assert.doesNotMatch(flow, /Follow-up works without it/);
});

test("Choose's nudge hint is one sentence with its cost, as Settings' own", async () => {
  const { BRIEF_NUDGE_SETUP_HINT } = await import("../shared/display");
  assert.equal(english("settings.hints.briefNudge").split(". ").length, 1);
  assert.equal(BRIEF_NUDGE_SETUP_HINT.split(". ").length, 1);
  assert.match(BRIEF_NUDGE_SETUP_HINT, /one extra short turn/);
  assert.doesNotMatch(BRIEF_NUDGE_SETUP_HINT, /Claude Code|Codex/);
});

test("Connect's summary never says All set while GitHub isn't signed in; it says what that means, and stays no failure", () => {
  const off: Check = { id: "gh", label: "GitHub", state: "off", detail: "The GitHub CLI isn't signed in.", fix: null };
  const agent: Check = { id: "provider-claude", label: "Claude", state: "ok", detail: "Ready.", fix: null };
  const s = checksSummary([off, agent]);
  assert.equal(s.state, "ok", "Continue stays plain");
  assert.equal(s.line, "GitHub isn't signed in: pull requests won't be followed");
  const note: Check = { id: "hooks", label: "Agent instructions", state: "warn", detail: "x", fix: null };
  assert.equal(checksSummary([off, agent, note]).line, "Ready, with 1 note. GitHub isn't signed in: pull requests won't be followed");
  assert.equal(checksSummary([{ ...off, state: "ok" }, agent]).line, "All set");
});
