import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AgentHooks, guardOff, reconcileHooks } from "../server/agent-hooks";
import { PrGuardSocket } from "../server/pr-guard-socket";
import { takesSteps, type ShellAnswer, type ShellCall } from "../server/pr-shell-guard";
// @ts-expect-error plain JS hook, generated into pr-guard-hook-source.ts
import { ask, callOf } from "../server/pr-guard-hook.mjs";
import { toolsCheck } from "../shared/onboarding";
import { rm, tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

// The hook an agent's shell command goes through (docs/prs.md#the-shell): the installed entry, the sh filter, the script and the socket. Invented data only.

type Out = { code: number | null; out: string };
/** Runs the hook entry as Claude Code and Codex do: through a shell, the event on stdin. */
const hook = (command: string, event: object, env: Record<string, string | undefined>) => new Promise<Out>((done, fail) => {
  const child = spawn("sh", ["-c", command], { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "ignore"] });
  let out = ""; child.stdout.on("data", d => { out += d; });
  child.on("error", fail); child.on("close", code => done({ code, out }));
  child.stdin.on("error", () => undefined); child.stdin.end(JSON.stringify(event));
});
async function installed(t: TestContext, answer: (call: ShellCall) => Promise<ShellAnswer> = async () => ({ allow: false, reason: "Not now." })) {
  const root = await tempDir(t, "guard-"), files = [join(root, "claude/settings.json"), join(root, "codex/hooks.json")];
  const hooks = new AgentHooks(root, "/fixture/client.js", files), calls: ShellCall[] = [];
  await hooks.start();
  const socket = new PrGuardSocket(root, { takes: takesSteps, check: call => { calls.push(call); return answer(call); } });
  await socket.start();
  t.after(() => socket.stop());
  const entry = async (file: string) => { const g = JSON.parse(await readFile(file, "utf8")).hooks.PreToolUse as { matcher: string; hooks: { command: string; timeout: number }[] }[]; assert.equal(g.length, 1); return { matcher: g[0]!.matcher, ...g[0]!.hooks[0]! }; };
  const [claude, codex] = await Promise.all(files.map(entry));
  const run = (command: unknown, more: { env?: Record<string, string | undefined>; codex?: boolean; input?: object } = {}) => hook((more.codex ? codex : claude)!.command, { hook_event_name: "PreToolUse", tool_name: "Bash", cwd: root, tool_input: { command, ...more.input } }, { PASEO_AGENT_ID: "agent-1", ...more.env });
  return { root, files, hooks, socket, calls, run, claude: claude!, log: () => readFile(join(root, "pr-guard.log"), "utf8").catch(() => "") };
}
const denied = (o: Out) => o.out ? JSON.parse(o.out).hookSpecificOutput : null;

test("a step is stopped for Claude Code and for Codex, with the worker's own words", async t => {
  const f = await installed(t);
  assert.deepEqual([f.claude.matcher, f.claude.timeout], ["Bash|Monitor", 35]);
  for (const codex of [false, true]) assert.deepEqual(denied(await f.run("cd app\ngh pr merge 1", { codex })), { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Not now." });
  assert.deepEqual(f.calls[0], { agent: "agent-1", command: "cd app\ngh pr merge 1", cwd: f.root });
  assert.equal(await f.log(), "");
});

test("an allowed step and a command without one run, and nothing is said", async t => {
  const f = await installed(t, async () => ({ allow: true }));
  for (const c of ["gh pr merge 1", "gh pr view 1", "ls -la", "npm run build"]) assert.deepEqual(await f.run(c), { code: 0, out: "" }, c);
  assert.equal(f.calls.length, 1, "only a command with a step is checked");
});

test("only an agent of this daemon is asked for, and the hook never fails a command by itself", async t => {
  const f = await installed(t);
  assert.deepEqual(await f.run("gh pr merge 1", { env: { PASEO_AGENT_ID: undefined } }), { code: 0, out: "" });
  assert.deepEqual(await f.run("gh pr merge 1", { env: { FOLLOW_UP_DATA_DIR: "/another/daemon" } }), { code: 0, out: "" });
  assert.deepEqual(await hook(f.claude.command, [] as never, { PASEO_AGENT_ID: "agent-1" }), { code: 0, out: "" });
  assert.deepEqual(await f.run({ gh: 1 }), { code: 0, out: "" });
  assert.equal(f.calls.length, 0);
});

test("with the worker gone the command runs, and one line in the log says it wasn't checked", async t => {
  const f = await installed(t);
  await f.socket.stop();
  assert.deepEqual(await f.run("gh pr merge 1 --body secret-words"), { code: 0, out: "" });
  assert.match(await f.log(), /^\S+Z agent agent-1: a command with gh, gt, glab or hub ran unchecked by Follow-up: it isn't running\n$/);
  assert.equal((await stat(join(f.root, "pr-guard.log"))).mode & 0o777, 0o600);
  await f.hooks.stop();
  assert.equal(JSON.parse(await readFile(f.files[0]!, "utf8")).hooks?.PreToolUse, undefined, "turned off, the entry is gone");
});

test("a file named pr-guard.off turns the guard off at once, with or without the worker", async t => {
  const f = await installed(t), off = join(f.root, "pr-guard.off");
  await writeFile(off, "");
  assert.deepEqual(await f.run("gh pr merge 1"), { code: 0, out: "" });
  assert.deepEqual([f.calls.length, await f.log()], [0, ""], "nobody is asked");
  // Never silently: the checks step says it, before the first agent too, and its own command turns the guard on again.
  const row = async (nativeAgents: number) => toolsCheck({ config: null, nativeAgents, hookError: null, guardOff: await guardOff(f.root) }).filter(r => r.id === "shell-guard");
  const said = await row(0);
  assert.deepEqual([said, said.length, said[0]!.state, said[0]!.label], [await row(1), 1, "warn", "Shell commands aren't checked"]);
  execFileSync("sh", ["-c", said[0]!.fix!.command!]);
  assert.deepEqual([await row(0), await row(1)], [[], []], "the file gone, no row");
  assert.equal(denied(await f.run("gh pr merge 1")).permissionDecision, "deny");
});

test("a guard script that is broken, unreadable or gone stops no command", async t => {
  // sh exits with 2 for a script it can't read, and 2 from this hook would stop every shell command of every agent.
  const f = await installed(t), script = join(f.root, "pr-guard.sh"), all = async (why: string) => { for (const codex of [false, true]) for (const c of ["ls", "gh pr merge 1"]) assert.deepEqual(await f.run(c, { codex }), { code: 0, out: "" }, `${why}: ${c}`); };
  await writeFile(script, "if [ ; then\n("); await all("broken");
  await chmod(script, 0o000); await all("unreadable");
  await rm(script); await all("gone");
});

test("once it is known to take a step, no answer stops it; before that, no answer lets it run", async t => {
  const f = await installed(t, call => call.command.includes("ready") ? Promise.reject(new Error("x")) : new Promise(() => undefined)), path = join(f.root, "pr-guard.sock"), call = (command: string) => ({ agent: "agent-1", command, cwd: "/" });
  const late = await ask(path, call("gh pr merge 1"), { answerMs: 60 });
  assert.equal(late.allow, false); assert.match(late.reason, /Try again in a minute/);
  assert.equal((await ask(path, call("gh pr ready 1"))).allow, false, "a check that breaks off");
  const { createServer } = await import("node:net");
  const deaf = createServer(socket => { socket.resume(); }), at = join(f.root, "deaf.sock");
  await new Promise<void>(done => deaf.listen(at, done)); t.after(() => new Promise<void>(done => deaf.close(() => done())));
  assert.deepEqual(await ask(at, call("gh pr merge 1"), { firstMs: 60 }), { allow: true, unasked: "it didn't answer in time" });
});

test("the socket is this user's alone, and a restart takes it over", async t => {
  const f = await installed(t), path = join(f.root, "pr-guard.sock");
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await f.socket.stop();
  await writeFile(path, "");
  const next = new PrGuardSocket(f.root, { takes: () => true, check: async () => ({ allow: false, reason: "The new one." }) });
  await next.start(); t.after(() => next.stop());
  assert.equal(denied(await f.run("gh pr merge 1")).permissionDecisionReason, "The new one.");
});

test("the check knows when the hook stopped waiting", async t => {
  const root = await tempDir(t, "guard-");
  let gone: (() => boolean) | null = null, answer = (_: ShellAnswer) => {};
  const socket = new PrGuardSocket(root, { takes: () => true, check: (_call, left) => { gone = left; return new Promise(done => { answer = done; }); } });
  await socket.start(); t.after(() => socket.stop());
  const { socket: at } = JSON.parse(await readFile(join(root, "pr-guard.json"), "utf8")) as { socket: string };
  const asked = ask(at, { agent: "a", command: "x", cwd: "/" }, { answerMs: 300 });
  await until(() => gone !== null);
  assert.equal(gone!(), false);
  assert.equal((await asked as ShellAnswer).allow, false);
  await until(() => gone!());
  answer({ allow: true });
});

test("a data folder with a long path still gets a socket", async t => {
  const root = join(await tempDir(t, "guard-"), "a".repeat(90)), socket = new PrGuardSocket(root, { takes: () => true, check: async () => ({ allow: true }) });
  await socket.start(); t.after(() => socket.stop());
  const { socket: at } = JSON.parse(await readFile(join(root, "pr-guard.json"), "utf8")) as { socket: string };
  assert.ok(Buffer.byteLength(at) <= 96 && existsSync(at));
  assert.deepEqual(await ask(at, { agent: "a", command: "x", cwd: "/" }), { allow: true });
});

test("the command and its folder, however a provider names them", () => {
  assert.deepEqual(callOf({ cwd: "/w", tool_input: { command: "gh pr view" } }), { command: "gh pr view", cwd: "/w" });
  assert.deepEqual(callOf({ cwd: "/w", tool_input: { command: ["bash", "-lc", "gh pr view"], workdir: "app" } }), { command: "bash -lc 'gh pr view'", cwd: "/w/app" });
  assert.deepEqual(callOf({ cwd: "/w", tool_use_id: "call-1", tool_input: { command: ["gh", "pr", "comment", "1", "-b", "it's; fine"] } }, { GH_REPO: "example/app" }), { command: "gh pr comment 1 -b 'it'\\''s; fine'", cwd: "/w", id: "call-1", repo: "example/app" });
  assert.equal(callOf({ cwd: "/w", tool_input: { file_path: "gh" } }), null);
});

test("the filter's words are the parser's", async () => {
  const sh = await readFile("server/pr-guard.sh", "utf8"), { SHELL_WORDS } = await import("../shared/pr-shell");
  for (const w of ["gh", "gt", "glab", "hub"]) { assert.match(w, SHELL_WORDS); assert.match(sh, new RegExp(`[(|]${w}[|)]`)); }
  assert.ok(sh.includes(String(SHELL_WORDS).split("|").at(-1)!.replace(/\/$/, "")), "api.github.com, in any case");
});

test("another daemon's guard entry stays, and ours is there once", () => {
  const a = "/home/u/.paseo/plugin-data/follow-up/agent-hook.mjs", b = "/home/u/.paseo-two/plugin-data/follow-up/agent-hook.mjs";
  let s = reconcileHooks(reconcileHooks(reconcileHooks({}, a, "/home/u"), b, "/home/u"), b, "/home/u");
  assert.equal(s.hooks!.PreToolUse!.length, 2);
  s = reconcileHooks(s, null, "/home/u", b);
  assert.equal(s.hooks!.PreToolUse!.length, 1);
});
