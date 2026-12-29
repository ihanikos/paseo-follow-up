import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { hookEnv } from "./support/hook-env";
import { resolve, join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { workspace } from "./fixtures";
import { communicationNote, fieldNotes } from "../shared/agent-text.mjs";
import { rm, fileTempDir } from "./support/store-temp-dir";

async function handshake(agent: boolean, recovery = false, contributor = false): Promise<any[]> {
  const env = hookEnv();
  if (agent) env.PASEO_AGENT_ID = "fixture-agent";
  if (recovery) env.FOLLOW_UP_RECOVERY = "1"; else delete env.FOLLOW_UP_RECOVERY;
  const root = fileTempDir("follow-mcp-"); env.PASEO_HOME = root;
  const directory = join(root, "plugin-data/follow-up"); await mkdir(directory, { recursive: true });
  const w = workspace({ mainAgentId: recovery || contributor ? "other-main" : "fixture-agent", contributorAgentIds: contributor ? ["fixture-agent"] : [], batches: recovery ? [{ id: "recovery", state: "sent", recipientAgentId: "fixture-agent", settledAt: null, tasks: [{kind: "inventory"}] }] as any : [] });
  await writeFile(join(directory, "state.json"), JSON.stringify({ workspaces: [w] }));
  await writeFile(join(directory, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 60_000 }));
  const child = spawn(process.execPath, [resolve("server/mcp.mjs")], { env, stdio: ["pipe", "pipe", "pipe"] });
  let output = ""; let error = "";
  child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { error += chunk; });
  const completed = new Promise<void>((ok, reject) => { child.once("error", reject); child.once("exit", code => code === 0 ? ok() : reject(new Error(error))); });
  child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n" + JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n" + JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
  await completed; await rm(root, { recursive: true, force: true });
  return output.trim().split("\n").map(line => JSON.parse(line));
}
test("MCP stdout contains only protocol and outside-Paseo sessions have no mutation tools", async () => {
  const result = await handshake(false); assert.equal(result.length, 2); assert.equal(result[0].result.serverInfo.name, "paseo-follow-up"); assert.deepEqual(result[1].result.tools, []);
});
test("Paseo MCP sessions expose scoped schemas without an agentId override", async () => {
  const instruction = (await handshake(true))[0].result.instructions; assert.match(instruction, /Perform bookkeeping silently/);
  for (const rule of ["header with the batchId", "acknowledge_batch", "before declare_done", "skip resolved tasks", "gt submit --draft for a new PR", "serving revisions", "Marking a PR ready, its reviewers, labels, assignees and base branch, closing, merging and archiving are the developer's"]) assert.ok(instruction.includes(rule), `MCP retains ${rule} when hooks are unavailable`);
  const result = await handshake(true); const tools = result[1].result.tools; assert.equal(tools.length, 18); assert.ok(["ask_question", "record_answer", "withdraw_question", "show_card"].every(name => tools.some((t: any) => t.name === name))); assert.ok(tools.some((t: any) => t.name === "declare_done")); assert.ok(tools.some((t: any) => t.name === "sync_workspace")); assert.equal(tools.find((t: any) => t.name === "acknowledge_batch").inputSchema.properties.result.maxLength, 2000); assert.ok(tools.every((t: any) => !("agentId" in t.inputSchema.properties) && t.inputSchema.additionalProperties === false));
  const task = tools.find((t: any) => t.name === "update_obligation"); assert.deepEqual(task.inputSchema.properties.communication.required, ["threadUrl", "recipient"]); assert.match(communicationNote, /Auto-send never authorizes a post/); assert.deepEqual(fieldNotes({ communication: {}, trigger: null }), [communicationNote], "said in the reply of a call that sets it"); assert.match(task.description, /A task comes due by itself when its afterPrs reach dependencyStage, or on recheck/); assert.deepEqual(task.inputSchema.properties.trigger.properties.event.enum, ["now", "merge", "deploy", "at"]); assert.equal(task.inputSchema.properties.trigger.properties.delayDays.maximum, 3650); assert.match(instruction, /draft or uncertain send stays blocked/);
});

test("recovery agents get metadata tools without completion authority", async () => {
  const result = await handshake(true, true);
  assert.equal(result[1].result.tools.length, 7);
  assert.ok(result[1].result.tools.every((t: any) => !["declare_done", "sync_workspace", "ask_question", "record_answer", "withdraw_question", "show_card"].includes(t.name)));
  assert.match(result[0].result.instructions, /leave completion to the main agent/);
  assert.match(result[0].result.instructions, /Perform bookkeeping silently/);
});


test("other root sessions get actual PR registration tools while completion authority stays with the owner", async () => {
  const result = await handshake(true, false, true);
  assert.deepEqual(result[1].result.tools.map((t: any) => t.name).sort(), ["context_reply", "link_item", "note_question", "register_pr", "show_card", "sync_workspace", "unlink_item", "wait_for_checks", "workspace_now", "workspace_status"]); // show_card: a contributor shows what it found too; context_reply: only for questions asked of it (/ask); note_question: the developer's chat question
  assert.match(result[0].result.instructions, /secondary git worktrees/);
  assert.match(result[0].result.instructions, /designated main agent/);
});
