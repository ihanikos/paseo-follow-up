import { rm, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { Overseer } from "../server/overseer";
import { assistantAsks, type State } from "../shared/model";
import { assistantAlerts } from "../shared/attention";
import { assistantAsksText } from "../shared/agent-text.mjs";
import { questionSchema } from "../shared/questions";
import { alertSchema } from "../shared/alerts";
import { shipped } from "./support/shipped";
import { hookEnv } from "./support/hook-env";
import { workspace } from "./fixtures";

// Invariant the-assistant-sees-its-open-asks: the Assistant's turn opens with what "Asks you" shows, from one source.
const NOW = Date.now(), HOUR = 3_600_000;
const iso = (ms: number) => new Date(NOW + ms).toISOString();
const ask = (n: number, patch: object = {}) => questionSchema.parse({ id: `Q${n}`, title: `Pick the moss for pot ${n}`, question: "Which moss?", askedBy: "ov", mode: "stop", askedAt: iso(-3 * HOUR), ...patch });
const secret = (key: string, ends: number) => alertSchema.parse({ source: "follow-up", key, workspaceId: null, agentId: "ov", title: `Token for ${key}`, detail: null, severity: "warning", action: null, since: iso(-2 * HOUR), expiresAt: iso(ends) });

async function fixture(t: any, agentId: string | null = "ov") {
  const dir = await tempDir(t, "assistant-asks-");
  const state: State = { version: 1, workspaces: [], assistant: workspace({ id: "assistant", title: "Assistant" }) };
  let now = NOW, tight = false, reads = 0;
  if (agentId) await writeFile(join(dir, "overseer.json"), JSON.stringify({ version: 1, agentId, workspaceId: "w-ov", startedAt: iso(-HOUR), generation: 1, error: null }));
  const overseer = new Overseer({ directory: dir, store: { snapshot: async () => { reads++; return state; } }, inbox: { list: async () => ({ rows: [] }), brief: async () => null, noteDelivery: async () => undefined },
    sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, priorities: { read: async () => [] }, enabled: async () => true, provider: "demo/claude-opus-5-5", now: () => now, tight: async () => tight, workspaces: async () => [] } as never);
  const file = () => readFile(join(dir, "assistant-asks.json"), "utf8").then(JSON.parse).catch(() => null);
  const shown = (at = now) => [...assistantAsks(state, at).map(q => q.title), ...assistantAlerts(state, at).map(a => a.title)];
  const said = async (at = now) => { const f = await file(); return (assistantAsksText(f?.asks ?? [], at) ?? "").split("\n").filter(l => l.startsWith("- ")).map(l => l.replace(/^- (?:Q\d+ )?/, "").replace(/ \([^()]*\)$/, "")); };
  return { dir, state, overseer, file, shown, said, reads: () => reads, at: (ms: number) => { now = NOW + ms; }, tight: (v: boolean) => { tight = v; } };
}

test("the turn's list is what \"Asks you\" shows: open ones only, a put-off one again once it is due", async t => {
  const f = await fixture(t);
  f.state.assistant!.questions = [ask(1), ask(2, { answer: { choice: "the green one", by: "developer", at: iso(-HOUR), delivery: { state: "recorded", to: null, messageId: null, at: iso(-HOUR), reason: null } } }), ask(3, { later: { until: iso(2 * HOUR), at: iso(-HOUR), by: null } }), ask(4)];
  f.state.assistant!.alerts = [secret("fern", HOUR)];
  await f.overseer.writeAsks();
  assert.deepEqual(await f.said(), f.shown());
  assert.deepEqual(await f.said(), ["Pick the moss for pot 1", "Pick the moss for pot 4", "Token for fern"]);
  // Nothing is written in between: the reader judges the time itself, as the card does.
  const later = NOW + 3 * HOUR;
  assert.deepEqual(await f.said(later), f.shown(later));
  assert.deepEqual(await f.said(later), ["Pick the moss for pot 1", "Pick the moss for pot 3", "Pick the moss for pot 4"]);
  f.state.assistant!.questions = f.state.assistant!.questions.filter(q => q.id === "Q4"); f.state.assistant!.alerts = [];
  await f.overseer.writeAsks();
  assert.deepEqual(await f.said(), ["Pick the moss for pot 4"], "a gone ask leaves the list");
  f.state.assistant!.questions = [];
  await f.overseer.writeAsks();
  assert.deepEqual((await f.file()).asks, [], "none open leaves an empty list, not the old one");
});

test("writes that overlap end on the newest state, and a failed write is tried again", async t => {
  const f = await fixture(t);
  f.state.assistant!.questions = [ask(1), ask(2)];
  const first = f.overseer.writeAsks();
  f.state.assistant!.questions = [ask(2)];
  await Promise.all([first, f.overseer.writeAsks()]);
  assert.deepEqual(await f.said(), ["Pick the moss for pot 2"]);
  const path = join(f.dir, "assistant-asks.json");
  await rm(path); await mkdir(join(path, "in-the-way"), { recursive: true });
  f.state.assistant!.questions = [ask(1)];
  await assert.rejects(f.overseer.writeAsks());
  await rm(path, { recursive: true });
  await f.overseer.writeAsks();
  assert.deepEqual(await f.said(), ["Pick the moss for pot 1"]);
});

test("a turn's start writes the list also when the digest is skipped under memory pressure", async t => {
  const f = await fixture(t);
  f.tight(true);
  f.state.assistant!.questions = [ask(7)];
  assert.equal(await f.overseer.turnStarted("ov"), "skipped");
  assert.deepEqual(await f.said(), ["Pick the moss for pot 7"]);
});

test("the first check after a start writes the list; without an Assistant there is none", async t => {
  const f = await fixture(t);
  f.state.assistant!.questions = [ask(5)];
  await f.overseer.ensure({ agents: { ref: () => ({ refresh: async () => ({ agent: { id: "ov", status: "idle", archivedAt: null, title: "Assistant" } }) }) }, workspaces: { ref: () => ({ refresh: async () => null }) } } as never).catch(() => undefined);
  assert.deepEqual(await f.said(), ["Pick the moss for pot 5"]);
  const none = await fixture(t, null);
  await none.overseer.writeAsks();
  assert.equal(await none.file(), null);
});

test("the words name every ask with its number and age", () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ id: `Q${i + 1}`, title: `Pot ${i + 1}`, at: iso(-HOUR * (i + 1)) }));
  const text = assistantAsksText(many, NOW)!;
  assert.match(text, /^Your open asks, as the developer sees them now \(40\):\n- Q1 Pot 1 \(1h\)\n/);
  assert.equal(text.split("\n").filter(l => l.startsWith("- Q")).length, 40);
  assert.match(text, /- Q30 Pot 30 \(1d\)/);
  assert.equal(assistantAsksText([{ id: "Q1", title: "Pot", at: "no date" }], NOW)!.split("\n")[1], "- Q1 Pot");
  assert.equal(assistantAsksText([{ id: null, title: "Token", at: iso(-20_000) }], NOW)!.split("\n")[1], "- Token (now)");
  assert.equal(assistantAsksText([], NOW), null);
  // Only tools that take the Assistant's own asks (tests/asks-say-what-they-replace-worker.test.ts): dismissing refuses it.
  assert.match(text, /record_answer.*withdraw_question.*replaces/); assert.doesNotMatch(text, /dismiss_question/);
});

test("the hook says the asks first, with or without a digest, and only to the Assistant they belong to", async t => {
  const dir = await tempDir(t, "assistant-asks-hook-");
  await writeFile(join(dir, "agent-hook.mjs"), shipped("agent-hook.mjs"));
  await writeFile(join(dir, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 10 * 60_000, clientEntry: "/x" }));
  await writeFile(join(dir, "brief.json"), JSON.stringify({ enable_inbox: true, enable_brief_nudge: true, pending: [] }));
  await mkdir(join(dir, "hook-state"), { recursive: true });
  const submit = () => new Promise<string>(resolve => {
    const p = spawn(process.execPath, [join(dir, "agent-hook.mjs")], { env: hookEnv({ FOLLOW_UP_HOOK_IMPORT: "", PASEO_AGENT_ID: "ov", FOLLOW_UP_OVERSEER: "1", FOLLOW_UP_BRIEF: "claude" }) });
    let out = ""; p.stdout.on("data", d => { out += d; }); p.on("close", () => resolve(out ? JSON.parse(out).hookSpecificOutput.additionalContext : "")); p.stdin.end(JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s", prompt: "hello" }));
  });
  const asks = (agentId: string, list: object[]) => writeFile(join(dir, "assistant-asks.json"), JSON.stringify({ version: 1, agentId, asks: list }));
  const digest = () => writeFile(join(dir, "overseer-digest.json"), JSON.stringify({ agentId: "ov", hash: "h", at: iso(0), total: 0, needs: 0, rows: [] }));
  const open = { id: "Q3", title: "Pick the moss", at: iso(-HOUR) };
  assert.equal(await submit(), "", "neither file: nothing said");
  await asks("ov", [open, { id: "Q4", title: "Put off", at: iso(-HOUR), from: iso(HOUR) }]);
  const alone = await submit();
  assert.match(alone, /^Your open asks, as the developer sees them now \(1\):\n- Q3 Pick the moss \(1h\)/); assert.doesNotMatch(alone, /Put off/);
  await digest();
  assert.match(await submit(), /^Your open asks[\s\S]*\n\nFollow-up digest/);
  await asks("someone-else", [open]);
  assert.match(await submit(), /^Follow-up digest/, "a list kept for another agent isn't said");
  await asks("ov", []);
  assert.match(await submit(), /^Follow-up digest/, "none open says nothing");
});
