import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

// The real checks' fake agent (scripts/fake-acp-agent.mjs) reads a tool's arguments out of its prompt. An older Paseo
// escapes the prompt (&quot;), and a call that lost its arguments looked like a fault of Follow-up.

test("the fake ACP agent reads a tool's arguments as they are and escaped, and never calls with none when it can't", async t => {
  const calls: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    const m = JSON.parse(body) as { id?: number; method: string; params?: { arguments?: unknown } };
    if (m.method === "tools/call") calls.push(m.params!.arguments);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: m.method === "tools/list" ? { tools: [{ name: "follow_ask_question" }] } : m.method === "tools/call" ? { content: [{ type: "text", text: "asked" }] } : {} }));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const record = join(await tempDir(t, "fake-acp-"), "record.jsonl");
  const agent = spawn(process.execPath, ["scripts/fake-acp-agent.mjs"], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, FAKE_ACP_RECORD: record } });
  t.after(() => agent.kill());
  let out = ""; agent.stdout.on("data", d => { out += d; });
  const send = (id: number, method: string, params: object) => agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  send(1, "session/load", { sessionId: "s1", mcpServers: [{ type: "http", name: "follow-up", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, headers: [] }] });
  const ask = async (id: number, words: string) => { send(id, "session/prompt", { sessionId: "s1", prompt: [{ type: "text", text: words }] }); await until(() => out.includes(`"id":${id},`), "the turn ended"); };
  const wanted = { title: `Dana's "menu" <v2> & more`, text: "a literal &lt;b&gt;" }, json = JSON.stringify(wanted);
  const escaped = json.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  await ask(2, `Please call follow_ask_question ${json}`);
  await ask(3, `<paseo-system>\nPlease call follow_ask_question ${escaped}\n</paseo-system>`);
  assert.deepEqual(calls, [wanted, wanted]);
  await ask(4, "Please call follow_ask_question {title: broken}");
  assert.equal(calls.length, 2, "no call without its arguments");
  assert.match(out, /Couldn't call follow_ask_question: its arguments aren't JSON/);
  const last = (await readFile(record, "utf8")).trim().split("\n").map(l => JSON.parse(l) as { kind: string; error?: string }).findLast(r => r.kind === "mcp");
  assert.match(last!.error!, /aren't JSON: \{title: broken\}/);
  await ask(5, "Please call follow_ask_question");
  assert.deepEqual(calls[2], {}, "one asked for without arguments has none");
});
