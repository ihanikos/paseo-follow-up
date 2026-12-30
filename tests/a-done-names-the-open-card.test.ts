import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost, type Registered } from "./support/hanging-host";
import { seed } from "./support/seed";
import { FIXTURE } from "./support/sample-input";
import { compact } from "../server/mcp.mjs";
import { serveWorkerPaseo } from "./support/worker-paseo";

/**
 * an-ask-can-be-taken-back on the real worker (contribute() from index.server.ts): the reply to a finish names the
 * agent's older card, and withdraw_question "card" closes it. Its own file: the host is made before anything imports the
 * worker. Invented data only.
 */
test("needs_you done names the card that still asks, and withdraw_question \"card\" takes it back", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  await seed(host.directory, 0);
  const path = join(host.directory, "inbox.json"), inbox = JSON.parse(await readFile(path, "utf8")), entry = inbox.entries[FIXTURE.agentId], at = entry.brief.at;
  Object.assign(entry.brief, { kind: "action", ask: "Get dana or lee to approve #12", decisions: [], flagged: true, workspaceId: FIXTURE.workspaceId });
  entry.needs = { reasons: [{ reason: "finished", at, detail: "Get dana or lee to approve #12", dedupeKey: "turn-1" }], since: at };
  await writeFile(path, JSON.stringify(inbox));
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const paseo = { agents: { ref: (id: string) => ({ refresh: async () => id === FIXTURE.agentId ? { agent: { id, parentAgentId: null, provider: "pi", status: "running", workspaceId: FIXTURE.workspaceId, labels: {} } } : null }) } };
  t.after(serveWorkerPaseo(paseo));
  const call = (name: string, input: object) => { const h = handlers.get(name) as Registered; assert.ok(h, name); return h.input.parseAsync({ agentId: FIXTURE.agentId, ...input }).then(i => h.run(i, { paseo })) as Promise<any>; };
  const done = () => call("follow.needs-you", { kind: "done", ask: "Nothing needed. Both are in." });

  const reply = await done(), note = reply.note;
  // What the agent gets is the short form of it, native or over the bridge.
  assert.equal((compact("needs_you", {}, reply) as { note?: string }).note, note);
  assert.match(note, /still open in Needs you: "Get dana or lee to approve #12"/); assert.match(note, /withdraw_question with id "card"/);
  const back = await call("follow.withdraw-question", { id: "card", reason: "It merged." });
  assert.deepEqual([back.brief.state, back.brief.outcome, back.question], ["superseded", "The agent took this back · It merged", undefined]);
  assert.equal((await done()).note, undefined, "nothing is open any more");
  await assert.rejects(call("follow.withdraw-question", { id: "card", reason: "Again." }), /no open card to withdraw/);
});
