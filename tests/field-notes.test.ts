import test from "node:test";
import { NOTHING_NAMED_NOTE } from "../shared/agent-text.mjs";
import assert from "node:assert/strict";
import { fakeServer, hangingHost, type Registered } from "./support/hanging-host";
import { seed } from "./support/seed";
import { FIXTURE } from "./support/sample-input";
import { communicationNote, triggerNote } from "../shared/agent-text.mjs";
import { compact } from "../server/mcp.mjs";
import { serveWorkerPaseo } from "./support/worker-paseo";

/**
 * Invariant 208 (agent-text-has-one-home): a rule that matters only once a field is set is said in the reply of the
 * call that sets it, not in the tool's description or the session text. update_obligation's trigger and communication
 * rules ride its reply's note, on the real worker (contribute() from index.server.ts), and reach the agent through the
 * compact receipt every provider gets. A call that sets neither gets no note.
 */
test("agent-text-has-one-home: update_obligation's reply says the trigger and communication rules when they're set", { timeout: 120_000 }, async t => {
  const host = await hangingHost();
  t.after(() => host.close());
  await seed(host.directory);
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  (server as { before: unknown }).before = () => () => undefined;
  const stop = contribute(server as never) as unknown as () => Promise<void>;
  t.after(() => stop());
  const agent = (id: string) => ({ id, workspaceId: FIXTURE.workspaceId, labels: {}, parentAgentId: null, provider: "pi", status: "idle" });
  const paseo = { agents: { ref: (id: string) => ({ refresh: async () => ({ agent: agent(id) }) }) } };
  t.after(serveWorkerPaseo(paseo));
  const run = (name: string, input: unknown) => { const h = handlers.get(name) as Registered | undefined; assert.ok(h, `${name} is registered`); return h.input.parseAsync(input).then(i => h.run(i, { paseo })); };
  const update = async (input: Record<string, unknown>) => {
    const args = { title: "Check the invented export job after the change", status: "waiting", new: true, ...input };
    return compact("update_obligation", args, await run("follow.obligation", { agentId: FIXTURE.agentId, ...args })) as { note?: string };
  };

  // This test is about the field rules; a file several tasks change would add its own note (tests/coordination-lanes.test.ts).
  await run("follow.set-feature", { id: "coordination", on: false });
  const plain = await update({});
  // parked-names-its-wake: a waiting task with nothing named to wake it carries the one teach note, no field rules.
  assert.equal(plain.note, NOTHING_NAMED_NOTE, "no field rules when no field with rules is set");
  await run("follow.set-feature", { id: "parked-wakes", on: false });
  assert.equal((await update({ title: "Check the invented import job" })).note, undefined, "the switch off: no note");
  await run("follow.set-feature", { id: "parked-wakes", on: true });
  const timed = await update({ title: "Look at the invented registry again", trigger: { event: "at", inMinutes: 90 } });
  assert.equal(timed.note, triggerNote);
  const reply = await update({ title: "Reply to the invented requester", status: "pending", communication: { threadUrl: "https://acme.slack.com/archives/C0123456/p1767261600000100", recipient: "Requester", purpose: "progress" } });
  assert.equal(reply.note, communicationNote);
});
