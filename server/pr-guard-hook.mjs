#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { connect } from "node:net";
import { appendFile, readFile, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Asks Follow-up's worker whether an agent's shell command may run (server/pr-guard-socket.ts; docs/prs.md#the-shell).
 * Holds no rule of its own. Nobody there, or no first answer in 3 s: the command runs, and one line in pr-guard.log says
 * so. Once the worker said that the command takes a step, it waits for the answer, and without one the command stops.
 */
const FIRST_MS = 3_000, ANSWER_MS = 25_000, LOG_MAX = 200_000;
const directory = dirname(fileURLToPath(import.meta.url));
const TRY_AGAIN = "Follow-up stopped this command before it ran: it takes a step on a pull request, and whether it may couldn't be checked just now. Try again in a minute.";

/** One word of a command as a shell would need it written. */
const quoted = word => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
/** The command and its folder, however this provider names them, the call's own id and GH_REPO; null for what is no shell call. */
export function callOf(event, env = process.env) {
  const input = event?.tool_input ?? {}, given = input.command ?? input.cmd;
  // A list of words is one command, also when the first is a shell with its text behind -c.
  const command = Array.isArray(given) ? given.filter(x => typeof x === "string").map(quoted).join(" ") : given;
  if (typeof command !== "string" || !command) return null;
  const cwd = [input.workdir, input.cwd, event.cwd].find(x => typeof x === "string" && x) ?? process.cwd();
  const id = event.tool_use_id ?? event.call_id;
  return { command, cwd: resolve(typeof event.cwd === "string" ? event.cwd : process.cwd(), cwd), ...(typeof id === "string" && id ? { id } : {}), ...(env.GH_REPO ? { repo: env.GH_REPO } : {}) };
}
/** {allow}, or why nobody answered. */
export function ask(socketPath, call, { firstMs = FIRST_MS, answerMs = ANSWER_MS } = {}) {
  return new Promise(done => {
    let text = "", steps = false, timer;
    const socket = connect(socketPath);
    const end = answer => { clearTimeout(timer); socket.destroy(); done(answer); };
    const lost = why => end(steps ? { allow: false, reason: TRY_AGAIN } : { allow: true, unasked: why });
    timer = setTimeout(() => lost("it didn't answer in time"), firstMs);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(JSON.stringify(call) + "\n"));
    socket.on("data", chunk => {
      text += chunk;
      for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n")) {
        const line = text.slice(0, i); text = text.slice(i + 1);
        let said; try { said = JSON.parse(line); } catch { return lost("its answer couldn't be read"); }
        if (said.step) { steps = true; clearTimeout(timer); timer = setTimeout(() => lost("it didn't answer in time"), answerMs); }
        else return end(said.allow === false ? { allow: false, reason: String(said.reason ?? TRY_AGAIN) } : { allow: true });
      }
    });
    socket.on("error", () => lost("it isn't running"));
    socket.on("close", () => lost("it closed without an answer"));
  });
}
async function main() {
  const agent = process.env.PASEO_AGENT_ID, stamp = process.env.FOLLOW_UP_DATA_DIR;
  // Every daemon of this OS user has its own entry in the one settings file; only the agent's own daemon answers.
  if (!agent || !/^[\w-]+$/.test(agent) || (stamp && resolve(stamp) !== resolve(directory))) return;
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const call = callOf(JSON.parse(raw));
  if (!call) return;
  const at = await readFile(join(directory, "pr-guard.json"), "utf8").then(t => JSON.parse(t).socket, () => null);
  const answer = typeof at === "string" ? await ask(at, { agent, ...call }) : { allow: true, unasked: "it isn't running" };
  if (answer.allow === false) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: answer.reason } }) + "\n");
  else if (answer.unasked) {
    // Never the command: only that one went unchecked.
    const log = join(directory, "pr-guard.log");
    if ((await stat(log).catch(() => null))?.size > LOG_MAX) await rm(log, { force: true });
    await appendFile(log, `${new Date().toISOString()} agent ${agent}: a command with gh, gt, glab or hub ran unchecked by Follow-up: ${answer.unasked}\n`, { mode: 0o600 });
  }
}
if ((() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })()) await main().catch(() => undefined);
