import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { named, needsYouInstruction, nudgeReason } from "../shared/agent-text.mjs";
import { turnEndDecision, type TurnEndFacts } from "../shared/turn-checks.mjs";
import { turnEndCheck, type TurnEndInput } from "../server/turn-end";
import { fixture } from "./support/outside-hook";

// needs-you-only-after-a-changing-turn (invariant 147, docs/hooks.md): the end-of-turn report (the needs_you nudge)
// follows the same rule as sync_workspace. Only a turn that changed something gets it: an edit or tool write, an
// ask_question, a recorded answer, a task or batch update, or a Needs-you item the turn made stale (the developer
// replied to the card). Q235, 2026-12-16: "keep the end-of-turn report after every turn that changed something"; each
// nudge after a words-only turn cost one extra model request (~5.7k weighted at a 40k context). Fictional data only.

const said = (out: string) => out.includes(named(nudgeReason, true));

test("a question-only turn (nothing changed) gets no needs_you nudge", async t => {
  const f = await fixture(t);
  await f.scopes(null, null);
  await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "why does the parser skip blank lines?" });
  await f.fire({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "app.txt" } });
  assert.ok(!said(await f.fire({ hook_event_name: "Stop", stop_hook_active: false })));
});

test("a no-change turn whose old Needs-you item is still true gets no nudge", async t => {
  const f = await fixture(t);
  await f.scopes(null, null);
  // The last turn's needs_you call stands: nothing this turn made it stale.
  await writeFile(join(f.directory, "hook-state", "needs-you-a1.json"), JSON.stringify({ at: Date.now() - 60_000 }));
  await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "is the coupon work still waiting on me?" });
  assert.ok(!said(await f.fire({ hook_event_name: "Stop", stop_hook_active: false })));
});

test("a changed turn is still nudged: an edit, an ask_question, a recorded answer, a task or batch update", async t => {
  const calls: [string, object][] = [
    ["Edit", { file_path: "app.txt" }],
    ["mcp__paseo__follow_ask_question", { title: "Coupons", question: "Stack coupons?", options: [] }],
    ["mcp__paseo__follow_record_answer", { id: "Q4", choice: "A" }],
    ["mcp__paseo__follow_update_obligation", { id: "t1", status: "done" }],
    ["mcp__paseo__follow_acknowledge_batch", { batchId: "b1", status: "accepted" }],
    ["mcp__paseo__follow_run_action", { action: "update_obligation", args: { id: "t1", status: "blocked" } }],
  ];
  for (const [tool_name, tool_input] of calls) {
    const f = await fixture(t);
    await f.scopes(null, null);
    await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "carry on with the coupons" });
    await f.fire({ hook_event_name: "PostToolUse", tool_name, tool_input });
    assert.ok(said(await f.fire({ hook_event_name: "Stop", stop_hook_active: false })), tool_name);
  }
});

test("a card's answer arriving is a recorded answer: that turn is nudged", async t => {
  const f = await fixture(t);
  await f.scopes(null, null);
  await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "Follow-up answer Q4 (Which cache?): B — In memory" });
  assert.ok(said(await f.fire({ hook_event_name: "Stop", stop_hook_active: false })));
});

test("a Needs-you item the turn made stale is a change: the developer replied to the card", async t => {
  const f = await fixture(t);
  await f.scopes(null, null);
  await f.fire({ hook_event_name: "UserPromptSubmit", prompt: "go with the in-memory cache" });
  await writeFile(join(f.directory, "hook-state", "replied-a1.json"), JSON.stringify({ at: Date.now(), ids: ["card"] }));
  assert.ok(said(await f.fire({ hook_event_name: "Stop", stop_hook_active: false })));
});

test("the one decision: the nudge needs a changing turn, for both triggers", () => {
  const facts: TurnEndFacts = { trigger: "hook", role: "main", root: true, nudgeOn: true, changed: false, synced: false, needsYouCalled: false, askedElsewhere: false, now: 10_000 };
  const d = (over: Partial<TurnEndFacts>) => turnEndDecision({ ...facts, ...over });
  assert.equal(d({}).nudge, false, "words only");
  assert.equal(d({ changed: true }).nudge, true, "an edit");
  assert.equal(d({ reportChanged: true }).nudge, true, "a question, an answer, a task or batch update");
  assert.equal(d({ reportChanged: true }).sync, false, "which alone needs no sync");
  assert.equal(d({ stillOpen: ["card"] }).nudge, true, "a stale card");
  assert.equal(d({ stillOpen: ["Q4"] }).nudge, false, "a still-open question isn't a stale card");
  assert.equal(d({ role: null }).nudge, false, "a root agent outside a workspace: the same rule");
  assert.equal(d({ role: null, changed: true }).nudge, true);
});

test("the session text skips only the done report after a words-only turn, never a real decision or action", () => {
  assert.match(needsYouInstruction, /turn that changed something/);
  assert.match(needsYouInstruction, /After a words-only turn, call it only when the developer has something to decide or do\./);
  assert.doesNotMatch(needsYouInstruction, /Not after a words-only turn/, "that forbade raising a decision after a talk-only turn");
});

test("the turn-end event agrees: no nudge after a words-only turn, one after a Follow-up change", () => {
  const prompt = { type: "user_message", text: "Why do coupons skip sale items?" };
  const base = (items: unknown[]): TurnEndInput => ({ provider: "pi", entry: { role: "main", workspaceId: "w1" }, items, startedAt: 1000, syncedAt: null, needsYouAt: null, nudge: true, receipt: {}, now: 5000 });
  assert.equal(turnEndCheck(base([prompt])).text, null, "words only: nothing sent");
  const asked = { type: "tool_call", callId: "c1", name: "mcp__paseo__follow_ask_question", status: "completed", detail: { input: { question: "Stack coupons?" } } };
  const text = turnEndCheck(base([prompt, asked])).text ?? "";
  assert.match(text, /follow_needs_you/); assert.doesNotMatch(text, /sync_workspace/);
  const failed = { ...asked, status: "failed" };
  assert.equal(turnEndCheck(base([prompt, failed])).text, null, "a failed call changed nothing");
  assert.match(turnEndCheck(base([prompt, { type: "tool_call", callId: "e1", name: "edit" }])).text ?? "", /follow_needs_you/, "an edit");
  assert.match(turnEndCheck(base([{ type: "user_message", text: "Follow-up answer Q4 (Which cache?): B — In memory" }])).text ?? "", /follow_needs_you/, "a card's answer arrived");
});

test("what Paseo itself writes in a turn is no change: no turn-end message, as the Stop hook sees no tool", () => {
  const prompt = { type: "user_message", text: "is the build done?" };
  const base = (items: unknown[]): TurnEndInput => ({ provider: "pi", entry: { role: "main", workspaceId: "w1" }, items, startedAt: 1000, syncedAt: null, needsYouAt: null, nudge: true, receipt: {}, now: 5000 });
  // As Paseo 0.22.4 writes them (server/agent/agent-messages/envelope.js, claude/task-notification-tool-call.js): only a
  // provider's own note carries `synthetic`, so what Paseo delivered is told by its call id.
  const delivered = { type: "tool_call", status: "completed", error: null };
  const written = [
    { ...delivered, callId: "task_notification_1", name: "task_notification", metadata: { synthetic: true, source: "claude_task_notification" } },
    { ...delivered, callId: "paseo-agent-message:m1", name: "agent_message", agentMessage: { event: "message", sender: { id: "helper" }, text: "Done" }, detail: { type: "plain_text", text: "Done", icon: "bot" } },
    { ...delivered, callId: "paseo-agent-message:m4", name: "agent_finished", detail: { type: "plain_text", label: "Helper", text: "Done", icon: "bot" } },
    { ...delivered, callId: "paseo-change-request:m2", name: "change_request_update", detail: { type: "plain_text", label: "https://github.com/acme/app/pull/1", text: "Checks passed" } },
    { ...delivered, callId: "paseo-system:m3", name: "heartbeat", detail: { type: "plain_text", text: "Look at the build", icon: "sparkles" } },
  ];
  for (const item of written) assert.equal(turnEndCheck(base([prompt, item])).text, null, item.name);
  assert.match(turnEndCheck(base([prompt, ...written, { type: "tool_call", callId: "e1", name: "edit" }])).text ?? "", /sync_workspace/, "an edit beside them");
});
