import test from "node:test";
import assert from "node:assert/strict";
import * as agentText from "../shared/agent-text.mjs";
import { overseerTools, toolList } from "../server/mcp.mjs";
import { WAIT_TOOLS } from "../server/wait";

/**
 * Invariant `tools-are-there-on-the-first-turn`. Every tool Follow-up's text names resolves under that name when
 * Claude Code defers MCP tools (check-wait --cases adoption on 2.1.220, 2026-12-17, an intermittent race: a search for
 * wait_prepare_job while Paseo's MCP was still connecting found nothing, and the agent ran the command with plain Bash).
 * Measured on 2.1.337 (2026-12-18): Claude Code already holds the first turn for the servers Paseo passes with the
 * session, so Follow-up sets no startup wait of its own; Wait's text carries a one-retry backstop for older versions.
 */

/**
 * Every tool name Follow-up's text tells an agent to call resolves to a tool the session
 * has. Claude Code's ToolSearch resolves a bare name to the deferred `mcp__<server>__<name>` once that server is up, so
 * a name resolves when it is the exact tool name or the suffix after `mcp__paseo__`.
 */
const roles = [[false, false, true, false, true], [false, true, true, false, true], [false, false, true, true, true], [true, false, false, false, false]] as const;
const sessionTools = new Set([...roles.flatMap(r => toolList(...r)), ...overseerTools].map(t => `mcp__paseo__follow_${t[0]}`).concat(WAIT_TOOLS.map(n => `mcp__paseo__${n}`)));
const resolves = (name: string) => [...sessionTools].some(tool => tool === name || tool.endsWith(`__${name}`));

test("tools-are-there-on-the-first-turn: every tool name in Follow-up's agent text resolves to a session tool", () => {
  const texts = Object.entries(agentText).filter((e): e is [string, string] => typeof e[1] === "string");
  assert.ok(texts.length > 20, "the text module's strings are read");
  const named = new Set<string>();
  for (const [key, text] of texts) {
    const native = agentText.named(text, true);
    for (const m of native.matchAll(/(?<![\w])((?:follow|wait)_[a-z_]+)(?![\w])/g)) {
      named.add(m[1]!);
      assert.ok(resolves(m[1]!), `${key} tells agents to call ${m[1]}, which no session has`);
    }
  }
  for (const name of ["follow_needs_you", "follow_tell_me_when", "wait_prepare_job", "wait_for_job"]) assert.ok(named.has(name), `${name} is checked`);
  assert.equal(resolves("wait_prepare_job"), true, "a bare name resolves once the server is up");
  assert.equal(resolves("wait_prepare"), false);
});

test("tools-are-there-on-the-first-turn: on any Claude Code, Wait's text retries a search that found no Wait tool once", () => {
  // The backstop where a server is still connecting when the first search runs (seen on 2.1.220 with Paseo 0.15).
  assert.match(agentText.waitInstruction, /If a Wait tool isn't found, retry that search once after a few seconds\./);
});
