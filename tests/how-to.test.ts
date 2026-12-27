import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { howToText, loadLine } from "../shared/agent-text.mjs";
import { NOT_A_STOP } from "../shared/landed-closes";
import type { AgentRow } from "../shared/quiet-agents";
import { featureById } from "../shared/features.mjs";
import { AgentHooks } from "../server/agent-hooks";
import { HowTo } from "../server/how-to";
import { scopeWriter } from "../server/scopes";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { hookEnv } from "./support/hook-env";
import { pr, workspace } from "./fixtures";

/**
 * the-how-to-comes-once: an agent that runs a second agent hears how to run agents, once per context, and only what is
 * true of its setup. It replaces the two size tips, which counted tasks. Every name is invented.
 */
const row = (id: string, parentAgentId: string | null, live = true, patch: Partial<AgentRow> = {}): AgentRow => ({ id, title: id, parentAgentId, workspaceId: "kiln", archived: false, live, waits: false, jobs: 0, held: false, failed: false, ...patch });
const kiln = () => workspace({ id: "kiln", mainAgentId: "lead", prs: [], obligations: [] });

async function rig(t: import("node:test").TestContext) {
  const dir = await tempDir(t, "how-to-");
  await mkdir(join(dir, "hook-state"), { recursive: true });
  const s = { rows: [row("lead", null)] as AgentRow[] | null, on: true, w: kiln(), updates: false, links: true };
  let writes: Promise<unknown> = Promise.resolve();
  trackPersistence(dir, { flush: async () => { await writes; } }); // the last one lands before the folder goes
  const snapshot = async () => ({ version: 1, workspaces: [s.w] }) as never;
  const make = () => new HowTo(dir, { snapshot, rows: async () => s.rows, on: async () => s.on, facts: () => ({ updates: s.updates, links: s.links }), changed: () => { writes = writes.then(async () => write(await snapshot())); } });
  let howTo = make();
  const write = scopeWriter(dir, { agent: () => undefined as never, summary: () => null, howTo: w => howTo.text(w), howToLeads: () => howTo.leads() });
  await write(await snapshot());
  const entry = async () => { await writes; return JSON.parse(await readFile(join(dir, "scopes.json"), "utf8")).agents.lead.howTo as string | undefined; };
  const leads = async () => { await writes; return JSON.parse(await readFile(join(dir, "scopes.json"), "utf8")).howTo as Record<string, string> | undefined; };
  return { dir, s, entry, leads, get howTo() { return howTo; }, restart: () => { howTo = make(); } };
}

test("the-how-to-comes-once: due when a second agent it started is at work, not before, and never for anyone else", async t => {
  const r = await rig(t);
  r.s.rows = [row("lead", null), row("fen", "lead"), row("ash", "lead", false), row("elm", "fen"), row("oak", "lead", true, { archived: true })];
  await r.howTo.turnStarted("fen"); await r.howTo.turnStarted("lead"); await r.howTo.turnStarted("elm");
  assert.equal(await r.entry(), undefined, "one at work: an idle, an archived and an agent's own helper don't count");
  // Paseo's list can still have the agent that just started as idle.
  await r.howTo.turnStarted("ash");
  assert.match((await r.entry())!, /^You now run more than one agent\./);
  r.s.w.mainAgentId = "other"; const other = await rig(t);
  other.s.rows = r.s.rows; other.s.w.mainAgentId = "someone"; await other.howTo.turnStarted("ash");
  assert.equal(await other.howTo.forReply("lead"), null, "an agent that isn't a workspace's main agent");
  const off = await rig(t); off.s.rows = r.s.rows; off.s.on = false; await off.howTo.turnStarted("ash");
  assert.equal(await off.entry(), undefined, "Coordination tips off");
  const unread = await rig(t); unread.s.rows = null; await unread.howTo.turnStarted("ash"); assert.equal(await unread.entry(), undefined);
});

test("the-how-to-comes-once: agents that are gone leave its lists, and one that comes back isn't told again", async t => {
  const r = await rig(t); const two = [row("lead", null), row("fen", "lead"), row("ash", "lead")];
  const held = () => { const h = r.howTo as unknown as { due: Map<string, unknown>; said: Set<string> }; return [[...h.due.keys()], [...h.said]]; };
  r.s.rows = two; await r.howTo.turnStarted("ash");
  assert.deepEqual(held(), [["lead"], []]);
  assert.ok(await r.howTo.forReply("lead")); await r.howTo.turnStarted("ash");
  assert.deepEqual(held(), [[], ["lead"]], "it stays while the agent is here");
  r.s.rows = [row("lead", null, false, { archived: true }), row("new", null), row("elm", "new")]; await r.howTo.turnStarted("elm");
  assert.deepEqual(held(), [[], []]);
  r.s.rows = two; await r.howTo.turnStarted("ash");
  assert.equal(await r.howTo.forReply("lead"), null, "the receipt on disk still says it got it");
});

async function runHook(dir: string, agentId: string, event: string, source?: string): Promise<string> {
  const child = spawn(process.execPath, [join(dir, "agent-hook.mjs")], { env: hookEnv({ PASEO_AGENT_ID: agentId, FOLLOW_UP_RECOVERY: "", FOLLOW_UP_HOOK_IMPORT: "" }), stdio: ["pipe", "pipe", "pipe"] });
  let out = ""; child.stdout.on("data", c => { out += c; });
  await new Promise<void>((resolve, reject) => { child.once("error", reject); child.once("exit", () => resolve()); child.stdin.end(JSON.stringify({ session_id: "s", hook_event_name: event, source, prompt: "hi", tool_name: "Read", tool_input: {} })); });
  return out;
}

test("the-how-to-comes-once: after a compaction the next agent it starts brings it back, once; a resume doesn't", async t => {
  const r = await rig(t);
  const hooks = new AgentHooks(r.dir, "/fixture/client.js", [join(r.dir, "claude/settings.json"), join(r.dir, "codex/hooks.json")]);
  await mkdir(join(r.dir, "claude")); await hooks.start(); t.after(() => hooks.stop());
  // `lead` runs fen and ash; fen, below it, runs elm and oak.
  r.s.rows = [row("lead", null), row("fen", "lead"), row("ash", "lead"), row("elm", "fen"), row("oak", "fen")];
  for (const [agent, starts] of [["lead", "ash"], ["fen", "oak"]] as const) {
    const says = async () => /You now run more than one agent/.test(await runHook(r.dir, agent, "PostToolUse"));
    const starting = async () => { await r.howTo.turnStarted(starts); await r.entry(); };
    await starting(); assert.ok(await says(), agent); assert.ok(!await says(), "once"); await r.howTo.turnEnded(agent);
    for (const source of ["resume", "startup"]) { await runHook(r.dir, agent, "SessionStart", source); await starting(); assert.ok(!await says(), source); }
    for (const source of ["compact", "clear"]) {
      assert.doesNotMatch(await runHook(r.dir, agent, "SessionStart", source), /more than one agent/);
      assert.ok(!await says(), "not by itself: only when it starts an agent again");
      await starting(); assert.ok(await says(), source); assert.ok(!await says(), "once again"); await r.howTo.turnEnded(agent);
    }
  }
});

test("the-how-to-comes-once: an agent below a followed main agent gets its own text; one below none gets nothing", async t => {
  const r = await rig(t);
  r.s.rows = [row("lead", null), row("fen", "lead"), row("elm", "fen"), row("oak", "fen"), row("stray", null), row("ivy", "stray"), row("yew", "stray")];
  await r.howTo.turnStarted("oak"); await r.howTo.turnStarted("yew");
  assert.deepEqual(Object.keys((await r.leads())!), ["fen"]);
  assert.equal(await r.entry(), undefined, "its main agent runs one agent");
  assert.equal(await r.howTo.forReply("stray"), null);
  const text = await r.howTo.forReply("fen"); assert.match(text!, /^You now run more than one agent\./);
  assert.equal(await r.howTo.forReply("fen"), null); assert.equal(await r.leads(), undefined);
  // Rows that name each other as parent end the walk.
  r.s.rows = [row("a", "b"), row("b", "a"), row("c", "a"), row("d", "a")]; await r.howTo.turnStarted("d"); assert.equal(await r.leads(), undefined);
  r.s.w.enable_tracking = false; r.restart(); r.s.rows = [row("lead", null), row("ash", "lead"), row("elm", "ash"), row("oak", "ash")]; await r.howTo.turnStarted("oak");
  assert.equal(await r.howTo.forReply("ash"), null, "its workspace isn't followed");
});

test("the-how-to-comes-once: through the real hook, after the next tool call or with the next prompt, once, across a restart", async t => {
  for (const name of ["PostToolUse", "UserPromptSubmit"]) {
    const r = await rig(t);
    const hooks = new AgentHooks(r.dir, "/fixture/client.js", [join(r.dir, "claude/settings.json"), join(r.dir, "codex/hooks.json")]);
    await mkdir(join(r.dir, "claude")); await hooks.start(); t.after(() => hooks.stop());
    const hook = (event: string) => runHook(r.dir, "lead", event);
    assert.doesNotMatch(await hook(name), /more than one agent/);
    r.s.rows = [row("lead", null), row("fen", "lead"), row("ash", "lead")];
    await r.howTo.turnStarted("ash"); await r.entry();
    // Two tool calls that end together.
    const both = name === "PostToolUse" ? await Promise.all([hook(name), hook(name)]) : [await hook(name)];
    assert.equal(both.filter(o => /You now run more than one agent/.test(o)).length, 1);
    assert.doesNotMatch(await hook(name), /more than one agent/, "once");
    await r.howTo.turnEnded("lead"); assert.equal(await r.entry(), undefined, "said: it leaves scopes.json");
    r.restart(); await r.howTo.turnStarted("fen"); assert.equal(await r.entry(), undefined, "a new worker reads the receipt");
    assert.equal(await r.howTo.forReply("lead"), null);
  }
});

test("the-how-to-comes-once: where no hook runs, the next Follow-up tool result carries it once", async t => {
  const r = await rig(t);
  r.s.rows = [row("lead", null), row("fen", "lead"), row("ash", "lead")];
  await r.howTo.turnStarted("ash");
  assert.equal(await r.howTo.forReply("fen"), null);
  const both = await Promise.all([r.howTo.forReply("lead"), r.howTo.forReply("lead")]);
  assert.equal(both.filter(Boolean).length, 1);
  assert.equal(await r.entry(), undefined);
  r.restart(); await r.howTo.turnStarted("fen"); assert.equal(await r.howTo.forReply("lead"), null);
});

test("the-how-to-comes-once: it says only what is true: silence is asked for only while task updates are heard", async t => {
  const live = howToText({ updates: true, links: true }), dry = howToText({ updates: false, links: true }), unlinked = howToText({ updates: true, links: false });
  assert.match(live, /messages you only when it needs an answer/);
  for (const text of [dry, unlinked]) { assert.doesNotMatch(text, /only when it needs an answer/); assert.match(text, /Ask for one message when it is done or needs an answer/); }
  assert.match(dry, /registers its own PRs/); assert.doesNotMatch(unlinked, /registers its own PRs/);
  const lead = howToText({ updates: true, links: true, lead: true });
  assert.doesNotMatch(lead, /Record a task|only when it needs an answer|give it one lead/, "it can't record tasks and hears no task updates");
  assert.match(lead, /put its id in each brief/); assert.match(lead, /Ask for one message when it is done/);
  assert.doesNotMatch(howToText({ updates: true, links: false, lead: true }), /Follow-up task/);
  for (const text of [live, dry, unlinked, lead]) {
    assert.ok(text.split(/\s+/).length < 150, `short: ${text.split(/\s+/).length} words`);
    assert.match(text, /The developer's own instructions win\.$/); assert.doesNotMatch(text, NOT_A_STOP);
  }
  // A file several open PRs change is named, from the PRs themselves.
  const r = await rig(t);
  r.s.w.prs = [1, 2, 3].map(n => { const p = pr({ key: `example/app#${n}`, number: n }); p.snapshot!.files = ["docs/nav.json"]; return p; });
  r.s.rows = [row("lead", null), row("fen", "lead"), row("ash", "lead")]; await r.howTo.turnStarted("ash");
  assert.match((await r.entry())!, /\n- docs\/nav\.json is in 3 open PRs: give its edits to one owner/);
});

test("the-how-to-comes-once: Coordination tips covers it and the load line; the size tips are gone", async () => {
  const gates = featureById("coordination")!.gates.map((g: { id: string }) => g.id);
  assert.deepEqual(gates, ["coordination:note", "coordination:how-to", "coordination:load"]);
  assert.doesNotMatch(await readFile(new URL("../shared/agent-text.mjs", import.meta.url), "utf8"), /BAND_NOTES|split into (several|many) groups/);
  for (const updates of [true, false]) assert.doesNotMatch(loadLine(14, 20, null, updates), NOT_A_STOP);
});
