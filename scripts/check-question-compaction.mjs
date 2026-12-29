// A question to an agent stays open until the agent really had it (a-turn-answers-only-what-it-had, docs/testing.md), on a
// real agent in an isolated Paseo: it is asked while the agent runs /compact, must still be open when the compaction ends,
// and must end with the agent's own answer. Then two agents that work with a question owed go away, one archived and one
// deleted: each question must fail at once. Every name and word here is invented.
//   HARNESS_PASEO=system ~/paseo-harness/tools/harness-slot node scripts/check-question-compaction.mjs [--pack <tgz>] [--model haiku] --out <dir>
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { waitUntil } from "./harness.mjs";
import { arg, client, daemon, items, log, pluginId, refresh, report, root, runChecks, turn } from "./agent-check-harness.mjs";

const model = arg("--model", "haiku"), WORD = "Kestrel";
const call = (method, input) => client.invokePluginRpc(pluginId, method, input);
const running = id => daemon.agentManager.getAgent(id)?.lifecycle === "running";
const compacted = async id => (await refresh(id), items(id).some(i => i.type === "compaction" && i.status === "completed"));

async function agentIn(name, provider) {
  const cwd = join(root, "projects", name); await mkdir(cwd, { recursive: true }); await writeFile(join(cwd, "README.md"), `# ${name}\n`);
  const { workspace } = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title: name });
  const agent = await client.createAgent({ provider, model, modeId: "bypassPermissions", cwd, workspaceId: workspace.id, title: `${name} agent` });
  await call("follow.refresh", {}).catch(() => {});
  await waitUntil(`${name} is followed`, () => call("follow.activate", { workspaceId: workspace.id }).then(() => true, () => false), { baseMs: 60_000 });
  return { agentId: agent.id, workspaceId: workspace.id };
}
const ask = async (to, text) => (await call("follow.context-ask", { ...to, via: "field", ask: text })).request.id;
const question = async id => (await call("follow.context-list", {})).requests.find(r => r.id === id);

async function duringCompaction(provider) {
  const to = await agentIn("acme-harbor", provider);
  await turn(to.agentId, `Remember: the code name of the harbor release is ${WORD}. Don't save it anywhere. Then write 500 words about how a harbor works, as plain text.`, "the agent has something to compact");
  await client.sendMessage(to.agentId, "/compact");
  await waitUntil("the compaction runs", () => running(to.agentId), { baseMs: 60_000 });
  const id = await ask(to, "What is the code name of the harbor release?");
  const seen = []; let deliveredInside = false, openAfter = false;
  const settled = await waitUntil("the question is settled", async () => {
    const r = await question(id), done = await compacted(to.agentId), now = { state: r.state, delivered: !!r.deliveredAt, compacted: done, running: running(to.agentId) };
    if (JSON.stringify(now) !== JSON.stringify(seen.at(-1)?.now)) seen.push({ at: Date.now(), now });
    deliveredInside ||= !!r.deliveredAt && !done; openAfter ||= done && r.state === "asking";
    return r.state !== "asking" && r;
  }, { baseMs: 240_000 });
  const result = { state: settled.state, answer: settled.answer, deliveredInside, openAfter, seen: seen.map(s => ({ ms: s.at - seen[0].at, ...s.now })) };
  log("compaction", result);
  assert.ok(deliveredInside, "the question came after the compaction, so this run shows nothing: run it again");
  assert.ok(openAfter, "settled by the end of the compaction");
  assert.match(settled.answer ?? "", new RegExp(WORD, "i"), "the agent's own answer");
  return result;
}

async function goneWithOne(name, provider, leave) {
  const to = await agentIn(name, provider);
  await client.sendMessage(to.agentId, "Run this in your shell, in the foreground, and wait for it: sleep 150. Then end your turn with the word done.");
  await waitUntil(`${name}: the agent works`, () => running(to.agentId), { baseMs: 60_000 });
  const id = await ask(to, "Is the pier open today?");
  await waitUntil(`${name}: it has the question`, async () => (await question(id)).deliveredAt, { baseMs: 60_000 });
  assert.equal((await question(id)).state, "asking");
  const at = Date.now(); await leave(to.agentId);
  const r = await waitUntil(`${name}: the question closes`, async () => { const q = await question(id); return q.state !== "asking" && q; }, { baseMs: 90_000 });
  const result = { state: r.state, error: r.error, ms: Date.now() - at };
  log(name, result);
  assert.equal(r.state, "failed");
  return result;
}

await runChecks(async provider => {
  report.providers[provider] = { compaction: await duringCompaction(provider) };
  report.providers[provider].archived = await goneWithOne("acme-archived", provider, id => client.archiveAgent(id));
  report.providers[provider].deleted = await goneWithOne("acme-deleted", provider, id => client.deleteAgent(id));
}, { note: "This is an isolated synthetic test.", env: { FOLLOW_UP_QUEUE_TIME_SCALE: "0.1" }, finish: () => log("DONE", {}) });
