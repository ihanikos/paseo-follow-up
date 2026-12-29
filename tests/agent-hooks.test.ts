import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir, symlink, lstat, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { AgentHooks, reconcileHooks } from "../server/agent-hooks";
import { tools } from "../server/mcp.mjs";
import * as agentText from "../shared/agent-text.mjs";
import { workspace } from "./fixtures";
import { usageRowSchema } from "../shared/usage-record";
import { rm, fileTempDir } from "./support/store-temp-dir";
import { stopSaid } from "./support/stop-said";
import { hookEnv } from "./support/hook-env";

async function fixture() {
  const directory = fileTempDir("follow-hook-");
  const settings = [join(directory, "claude/settings.json"), join(directory, "codex/hooks.json")];
  await mkdir(join(directory, "claude"));
  await writeFile(settings[0], JSON.stringify({ model: "keep", hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command: "existing hook" }] }] } }));
  const hooks = new AgentHooks(directory, "/fixture/client.js", settings);
  await hooks.start();
  const w = workspace({ enable_tracking: true, enable_auto_sends: false });
  const state = { version: 1, workspaces: [w] };
  const save = () => writeFile(join(directory, "state.json"), JSON.stringify(state));
  await save();
  const run = async (event: Record<string, unknown>, env: Record<string, string> = {}) => {
    const child = spawn(process.execPath, [join(directory, "agent-hook.mjs")], { env: hookEnv({ PASEO_AGENT_ID: w.mainAgentId, FOLLOW_UP_RECOVERY: "", ...env }), stdio: ["pipe", "pipe", "pipe"] });
    let output = ""; let error = "";
    child.stdout.on("data", c => { output += c; }); child.stderr.on("data", c => { error += c; });
    const done = new Promise<void>((resolve, reject) => { child.once("error", reject); child.once("exit", code => code === 0 ? resolve() : reject(new Error(error))); });
    child.stdin.end(JSON.stringify({ session_id: "fixture-session", ...event }));
    await done; assert.equal(error, ""); return output ? JSON.parse(output) : null;
  };
  return { directory, settings, hooks, w, save, run, close: () => rm(directory, { recursive: true, force: true }) };
}
test("hook installation preserves other handlers, backs up once, remains idempotent and removes only its own entries", async () => {
  const f = await fixture();
  try {
    const first = await readFile(f.settings[0], "utf8"); await f.hooks.start(); assert.equal(await readFile(f.settings[0], "utf8"), first);
    assert.equal(JSON.parse(first).model, "keep"); assert.equal(JSON.parse(first).hooks.Stop[0].hooks[0].command, "existing hook");
    assert.equal(JSON.parse(await readFile(f.settings[0] + ".follow-up.bak", "utf8")).hooks.Stop.length, 1);
    await f.hooks.stop(); const after = JSON.parse(await readFile(f.settings[0], "utf8")); assert.equal(after.hooks.Stop.length, 1); assert.equal(after.hooks.Stop[0].hooks[0].command, "existing hook");
    assert.equal(await f.run({ hook_event_name: "UserPromptSubmit" }), null);
    const command: string = (reconcileHooks({}, "/tmp/a'b/agent-hook.mjs").hooks!.Stop[0].hooks![0]).command!;
    assert.ok(command.includes("a'\\''b"));
  } finally { await f.close(); }
});
test("a hook script under the home dir is spelled from $HOME, so a settings file in a dotfiles repo reads the same for every user", async () => {
  const commandFor = (script: string, home: string) => reconcileHooks({}, script, home).hooks!.Stop[0].hooks![0].command!;
  const first = commandFor("/home/first/.paseo/plugin-data/follow-up/agent-hook.mjs", "/home/first");
  const second = commandFor("/Users/second/.paseo/plugin-data/follow-up/agent-hook.mjs", "/Users/second");
  assert.equal(first, second, "two users with the default Paseo home get the same command");
  assert.ok(first.includes(`"$HOME"/'.paseo/plugin-data/follow-up/agent-hook.mjs'`), first);
  assert.ok(!first.includes("/home/first"), first);
  assert.ok(commandFor("/opt/paseo/plugin-data/follow-up/agent-hook.mjs", "/home/first").includes("'/opt/paseo/plugin-data/follow-up/agent-hook.mjs'"), "a data dir outside the home dir keeps its absolute path");

  // The shell expands it: the hook runs for whoever's $HOME holds the script, even with quotes and $ in the path.
  const home = fileTempDir("follow-home-");
  try {
    const directory = join(home, `odd "dir" $name \`x\` it's`);
    await mkdir(directory, { recursive: true });
    const script = join(directory, "agent-hook.mjs");
    await writeFile(script, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(join(home, "ran"))}, "yes");`);
    const command = commandFor(script, home);
    assert.ok(command.includes('"$HOME"/'), command);
    const child = spawn("sh", ["-c", command], { env: hookEnv({ HOME: home }), stdio: "ignore" });
    assert.equal(await new Promise(resolve => child.once("exit", resolve)), 0);
    assert.equal(await readFile(join(home, "ran"), "utf8"), "yes");
  } finally { await rm(home, { recursive: true, force: true }); }
});
test("only an enabled, unarchived main agent receives normal-turn instructions, including custom Claude main agents", async () => {
  const f = await fixture();
  try {
    const event = { hook_event_name: "UserPromptSubmit" };
    const result = await f.run({ ...event, agent_type: "custom-main" }); assert.match(result.hookSpecificOutput.additionalContext, /sync_workspace/);
    assert.match(result.hookSpecificOutput.additionalContext, /Do routine bookkeeping silently/); assert.match(result.hookSpecificOutput.additionalContext, /without another recap/);
    const context = result.hookSpecificOutput.additionalContext;
    for (const rule of ["skip resolved tasks", "one PR fully before the next", "/fix-pr", "gt submit --draft for a new PR", "safe reparent", "preserve uncommitted work", "verified serving revision", "acknowledge_batch", "Marking a PR ready, its reviewers, labels, assignees and base branch, closing, merging and archiving are the developer's", "FOLLOW_UP_CLIENT_ENTRY", "/fixture/client.js"]) assert.ok(context.includes(rule), `standing context retains ${rule}`);
    // Invariant 208 (agent-text-has-one-home): a field's after-the-fact rules come in the reply of the call that sets it
    // (agentText.fieldNotes), never in the standing context; Done's preconditions are in declare_done's description.
    assert.doesNotMatch(context, /threadUrl|replyUrl|delayDays/);
    for (const rule of ["read the thread first", "developer's authorization", "Record replyUrl once sent", "a draft isn't sent", "doesn't authorize repairs"]) assert.ok(agentText.communicationNote.includes(rule), `the communication reply keeps: ${rule}`);
    assert.match(tools.find(t => t[0] === "declare_done")![1], /acknowledge a completion batch first/);
    assert.equal(await f.run(event, { PASEO_AGENT_ID: "secondary" }), null);
    assert.equal(await f.run(event, { PASEO_AGENT_ID: "" }), null);
    assert.equal(await f.run(event, { FOLLOW_UP_RECOVERY: "1" }), null);
    assert.equal(await f.run({ ...event, agent_id: "provider-child" }), null);
    f.w.enable_tracking = false; await f.save(); assert.equal(await f.run(event), null);
    f.w.enable_tracking = true; f.w.archived = true; await f.save(); assert.equal(await f.run(event), null);
    f.w.archived = false; await f.save(); await writeFile(join(f.directory, "hooks-enabled.json"), JSON.stringify({ expiresAt: 0, clientEntry: "/fixture/client.js" })); assert.equal(await f.run(event), null);
  } finally { await f.close(); }
});
test("a settled batch acknowledgment counts as the turn's sync, and the continuation is short (invariant 203)", async () => {
  const f = await fixture();
  try {
    await f.run({ hook_event_name: "UserPromptSubmit" });
    await f.hooks.acknowledged(f.w.id, f.w.mainAgentId, "completed", "Fixed the failing check");
    assert.equal(await f.run({ hook_event_name: "Stop" }), null, "an Auto-send repair that acknowledged its batch draws no bookkeeping turn");
    await tick();
    await f.run({ hook_event_name: "UserPromptSubmit" });
    await f.hooks.acknowledged(f.w.id, f.w.mainAgentId, "in_progress", "Still on it");
    const stop = await f.run({ hook_event_name: "Stop" });
    assert.ok(stopSaid(stop), "a batch still in progress isn't a sync");
    assert.ok(stopSaid(stop)!.length < 600, `the continuation asks for the sync only, not the whole workspace context (${stopSaid(stop)!.length} chars)`);
  } finally { await f.close(); }
});
test("a missing sidebar sync continues once; confirmation avoids it and later shell work makes it stale", async () => {
  const f = await fixture();
  try {
    const original = await readFile(join(f.directory, "state.json"), "utf8");
    await f.run({ hook_event_name: "UserPromptSubmit" });
    const stop = await f.run({ hook_event_name: "Stop", stop_hook_active: false }); assert.equal(stop.decision, undefined, "never a block on Claude (invariant 246)"); assert.match(stopSaid(stop)!, /metadata bookkeeping only/);
    await f.run({ hook_event_name: "UserPromptSubmit", prompt: stopSaid(stop) }); assert.equal(await f.run({ hook_event_name: "Stop" }), null);
    // Invariant 203: the continuation is one row of the usage record, once per block.
    const usage = (await readFile(join(f.directory, "usage.jsonl"), "utf8")).trim().split("\n").map(l => usageRowSchema.parse(JSON.parse(l)));
    assert.deepEqual(usage.map(r => [r.kind, r.name, r.workspaceId]), [["agent-turn", "stop-hook", f.w.id]]); assert.ok((usage[0].promptChars ?? 0) > 0);
    await f.run({ hook_event_name: "UserPromptSubmit" }); await f.hooks.confirm(f.w.id, f.w.mainAgentId, "Sidebar matches current work");
    await f.run({ hook_event_name: "PostToolUse", tool_name: "mcp__paseo__follow_sync_workspace", tool_input: { summary: "x" } });
    assert.equal(await f.run({ hook_event_name: "Stop" }), null);
    await tick();
    await f.run({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "gt submit --publish" } });
    assert.ok(stopSaid(await f.run({ hook_event_name: "Stop" })));
    assert.equal(await readFile(join(f.directory, "state.json"), "utf8"), original);
  } finally { await f.close(); }
});
const tick = () => new Promise(r => setTimeout(r, 5));
test("a sync through the bridge satisfies Stop however the call spells it: the record counts, not the tool name", async () => {
  const f = await fixture();
  try {
    for (const command of ['node "$FOLLOW_UP_CLI" call sync_workspace \'{"summary":"x"}\' --compact', "bash ./scripts/finish.sh"]) {
      await f.run({ hook_event_name: "UserPromptSubmit" }); await tick();
      await f.run({ hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: "/fixture/a.ts" } }); await tick();
      // The RPC handler records the confirmation while the shell call runs; PostToolUse fires when it ends.
      await f.hooks.confirm(f.w.id, f.w.mainAgentId, "Synced through the bridge"); await tick();
      await f.run({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command } });
      assert.equal(await f.run({ hook_event_name: "Stop" }), null, command);
    }
  } finally { await f.close(); }
});
test("compaction restores instructions; tracker calls, continued stops and background work do not create loops", async () => {
  const f = await fixture();
  try {
    const oldSession = { hook_event_name: "PostToolUse", session_id: "already-running", tool_name: "Read" };
    assert.match((await f.run(oldSession)).hookSpecificOutput.additionalContext, /Do routine bookkeeping silently/);
    assert.equal(await f.run(oldSession), null, "running sessions receive the quiet policy once without a wake-up message");
    assert.match((await f.run({ hook_event_name: "SessionStart", source: "compact" })).hookSpecificOutput.additionalContext, /after compaction/);
    await f.run({ hook_event_name: "UserPromptSubmit" }); await f.hooks.confirm(f.w.id, f.w.mainAgentId, "No changes");
    await f.run({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: `node '${f.directory}/mcp.mjs' call sync_workspace '{}'` } });
    assert.equal(await f.run({ hook_event_name: "Stop" }), null);
    await f.run({ hook_event_name: "UserPromptSubmit" }); assert.equal(await f.run({ hook_event_name: "Stop", stop_hook_active: true }), null);
    assert.equal(await f.run({ hook_event_name: "Stop", background_tasks: ["running child"] }), null);
    await writeFile(join(f.directory, "state.json"), "broken"); assert.equal(await f.run({ hook_event_name: "Stop" }), null);
  } finally { await f.close(); }
});


test("contributor sessions get PR registration and CLI fallback instructions without goal or completion authority", async () => {
  const f = await fixture();
  try {
    f.w.contributorAgentIds = ["root-session"]; await f.save();
    const result = await f.run({ hook_event_name: "UserPromptSubmit" }, { PASEO_AGENT_ID: "root-session" });
    const context = result.hookSpecificOutput.additionalContext;
    assert.match(context, /secondary git worktrees/); assert.match(context, /register_pr/); assert.match(context, /sync_workspace/); assert.match(context, /CLI fallback/); assert.match(context, /main agent retains/);
    assert.doesNotMatch(context, /enroll_workspace|update_obligation|declare_done/);
    await f.hooks.confirm(f.w.id, "root-session", "Registered session PRs");
    assert.equal(await f.run({ hook_event_name: "Stop" }, { PASEO_AGENT_ID: "root-session" }), null);
  } finally { await f.close(); }
});

test("1.3.0-beta.4: the hook reads the small scopes.json instead of state.json when the worker wrote it", async () => {
  const f = await fixture();
  try {
    const { scopes } = await import("../server/scopes");
    // state.json says untracked; scopes.json (what the worker derives on each save) says main.
    await writeFile(join(f.directory, "state.json"), JSON.stringify({ version: 1, workspaces: [] }));
    assert.equal(await f.run({ hook_event_name: "SessionStart" }), null, "fallback: no scopes.json, so state.json decides");
    await writeFile(join(f.directory, "scopes.json"), JSON.stringify({ version: 1, agents: scopes({ version: 1, workspaces: [f.w] } as any) }));
    const out = await f.run({ hook_event_name: "SessionStart" });
    assert.match(out.hookSpecificOutput.additionalContext, /workspace_status/);
    await writeFile(join(f.directory, "scopes.json"), JSON.stringify({ version: 1, agents: {} }));
    assert.equal(await f.run({ hook_event_name: "SessionStart" }), null);
  } finally { await f.hooks.stop(); await f.close(); }
});
// 2026-11-10: a harness run replaced the seat account's symlinked settings.json with a regular file (rename() onto a
// symlink replaces the link). Settings and hooks writers must write through symlinks: the link survives, the target changes.
test("hook install and uninstall write through a symlinked settings.json and hooks.json, keeping the links", async () => {
  const directory = fileTempDir("follow-hook-link-");
  try {
    const real = join(directory, "dotfiles"); await mkdir(real);
    await mkdir(join(directory, "claude")); await mkdir(join(directory, "codex"));
    await writeFile(join(real, "settings.json"), JSON.stringify({ model: "keep" }));
    await writeFile(join(real, "hooks.json"), JSON.stringify({}));
    const links = [join(directory, "claude/settings.json"), join(directory, "codex/hooks.json")];
    await symlink(join(real, "settings.json"), links[0]); await symlink("../dotfiles/hooks.json", links[1]);
    const hooks = new AgentHooks(directory, "/fixture/client.js", links);
    await hooks.start();
    for (const link of links) assert.ok((await lstat(link)).isSymbolicLink(), `${link} is still a symlink after install`);
    const installed = JSON.parse(await readFile(join(real, "settings.json"), "utf8"));
    assert.equal(installed.model, "keep"); assert.ok(installed.hooks.Stop[0].hooks[0].command.includes(join(directory, "agent-hook.mjs")), "the target got the hooks");
    assert.ok(JSON.parse(await readFile(join(real, "hooks.json"), "utf8")).hooks.UserPromptSubmit, "the relative link's target got the hooks");
    assert.ok((await lstat(join(real, "settings.json.follow-up.bak"))).isFile(), "the backup sits beside the target");
    assert.deepEqual((await readdir(join(directory, "claude"))).sort(), ["settings.json"], "nothing is written beside the link");
    await hooks.stop();
    for (const link of links) assert.ok((await lstat(link)).isSymbolicLink(), `${link} is still a symlink after uninstall`);
    assert.deepEqual(JSON.parse(await readFile(join(real, "settings.json"), "utf8")), { model: "keep", hooks: {} });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
// A dangling link means the user's dotfiles aren't there (unmounted, moved): refuse, never create a file at the target
// or replace the link, and say which path.
test("a dangling settings symlink is refused with a clear error and left untouched", async () => {
  const directory = fileTempDir("follow-hook-dangling-");
  try {
    await mkdir(join(directory, "claude"));
    const link = join(directory, "claude/settings.json"); await symlink(join(directory, "missing/settings.json"), link);
    const hooks = new AgentHooks(directory, "/fixture/client.js", [link]);
    await assert.rejects(hooks.start(), /dangling symlink/);
    assert.ok((await lstat(link)).isSymbolicLink()); assert.equal(await readlink(link), join(directory, "missing/settings.json"));
    await assert.rejects(lstat(join(directory, "missing")), { code: "ENOENT" });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
// Defense in depth: a Follow-up whose data dir is a temp dir is a harness or test; it never writes a settings file
// outside the temp dir, whatever env it inherited.
test("a Follow-up running from a temp data dir never writes settings outside the temp dir", async () => {
  const directory = fileTempDir("follow-hook-escape-");
  try {
    const outside = "/nonexistent-follow-real-home/.claude/settings.json";
    const hooks = new AgentHooks(directory, "/fixture/client.js", [outside, join(directory, "claude/settings.json")]);
    await hooks.start();
    await assert.rejects(lstat("/nonexistent-follow-real-home"), { code: "ENOENT" });
    assert.ok(JSON.parse(await readFile(join(directory, "claude/settings.json"), "utf8")).hooks.Stop, "in-temp settings still install");
    await hooks.stop();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
