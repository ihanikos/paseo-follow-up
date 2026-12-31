import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost, type Registered } from "./support/hanging-host";
import { seed } from "./support/seed";
import { FIXTURE } from "./support/sample-input";
import { OVERSEER_LABEL } from "../shared/overseer";
import { until } from "./support/until";
import { serveWorkerPaseo } from "./support/worker-paseo";

/**
 * asks-say-what-they-replace on the real worker (contribute() from index.server.ts): the Assistant closes its own asks
 * with the same tools any agent has. Its own file: the host is made before anything imports the worker. Invented data only.
 */
test("the Assistant records, withdraws and replaces its own asks, and hears what is still open", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  await seed(host.directory);
  await writeFile(join(host.directory, "overseer.json"), JSON.stringify({ version: 1, agentId: "moss-assistant", workspaceId: "wks-moss", startedAt: "2026-11-09T09:00:00.000Z", generation: 1, error: null }));
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const agents: Record<string, object> = {
    "moss-assistant": { workspaceId: "wks-moss", labels: { [OVERSEER_LABEL]: "1" } }, "earlier-assistant": { workspaceId: "wks-moss", labels: { [OVERSEER_LABEL]: "1" } },
    [FIXTURE.agentId]: { workspaceId: FIXTURE.workspaceId, labels: {} }, stranger: { workspaceId: "wks-fern", labels: {} },
  };
  const paseo = { agents: { ref: (id: string) => ({ refresh: async () => agents[id] ? { agent: { id, parentAgentId: null, provider: "pi", status: "idle", ...agents[id] } } : null, timeline: { refetch: async () => ({ entries: [], hasOlder: false }) } }) } };
  t.after(serveWorkerPaseo(paseo));
  const call = (name: string, input: unknown) => { const h = handlers.get(name) as Registered; assert.ok(h, name); return h.input.parseAsync(input).then(i => h.run(i, { paseo })) as Promise<any>; };
  const me = { agentId: "moss-assistant" };
  const decide = (question: string, more: object = {}) => call("follow.needs-you", { ...me, kind: "decision", ask: question, decisions: [{ question, options: [{ label: "Yes" }, { label: "Leave it" }], recommend: 0 }], ...more });
  const open = async () => (await call("follow.overseer-status", {})).asks.map((q: { id: string }) => q.id);

  assert.equal((await decide("Water the fern shelf today?")).note, undefined, "nothing else is open");
  assert.match((await decide("Order more invented clay pots?")).note, /Also still open: Q1 "Water the fern shelf today\?"/);
  await decide("Paint the greenhouse door?"); await decide("Label the seed drawers?");
  assert.deepEqual(await open(), ["Q1", "Q2", "Q3", "Q4"]);

  const recorded = await call("follow.record-answer", { ...me, id: "Q1", choice: "A", words: "yes, water it" });
  assert.deepEqual([recorded.workspaceId, recorded.question.answer.choice, recorded.question.answer.words, recorded.question.closed], ["assistant", "A", "yes, water it", null], "answered, not dismissed");
  const withdrawn = await call("follow.withdraw-question", { ...me, id: "Q2", reason: "The pots came." });
  assert.equal(withdrawn.question.closed.reason, "The pots came.");
  assert.deepEqual(await open(), ["Q3", "Q4"]);

  // An answered one is never closed over, and a refused ask changes nothing.
  await assert.rejects(decide("Tidy the whole greenhouse?", { replaces: ["Q3", "Q1"] }), /Q1 is already answered, so nothing was asked\. Read its answer first/);
  await assert.rejects(decide("Tidy the whole greenhouse?", { replaces: ["Q55"] }), /No question Q55/);
  assert.deepEqual(await open(), ["Q3", "Q4"]);
  const both = await decide("Tidy the whole greenhouse?", { replaces: ["Q3", "Q4"] });
  assert.equal(both.note, undefined, "both closed, so nothing else is open");
  assert.deepEqual(await open(), ["Q5"]);
  // The hook's list is the same one. The worker writes it after the call has answered, so the old one can still be there.
  const listed = async () => (JSON.parse(await readFile(join(host.directory, "assistant-asks.json"), "utf8").catch(() => "{}")).asks ?? []).map((a: { id: string }) => a.id).join();
  await until(async () => await listed() === "Q5", "the hook's list with Q5 alone");

  // Its own workspace's id names the right one, at the dry run already.
  const act = (agentId: string, args: object) => call("follow.agent-act", { agentId, tool: "dismiss_question", args });
  await assert.rejects(act("moss-assistant", { workspaceId: "wks-moss", questionId: "Q5" }), /Use workspaceId "assistant" for Q5\. The Assistant closes its own with record_answer or withdraw_question/);
  await assert.rejects(call("follow.withdraw-question", { agentId: "earlier-assistant", id: "Q5", reason: "Old." }), /earlier one/);
  await assert.rejects(call("follow.withdraw-question", { agentId: "stranger", id: "Q5", reason: "Not mine." }), /Only the main agent/);
  assert.deepEqual(await open(), ["Q5"]);

  // A workspace's main agent: the same words, on its own questions only.
  const ask = (title: string, more: object = {}) => call("follow.ask-question", { agentId: FIXTURE.agentId, title, question: `${title} It is only a test.`, ...more });
  const a = (await ask("Rename the invented shelf?")).question.id, b = (await ask("Move the invented bench?")).question.id;
  const next = await ask("Rebuild the invented corner?", { replaces: [a, b] });
  assert.ok(next.instruction.includes(`it replaces ${a}, ${b}, now closed as superseded`), next.instruction);
  const old = await ask("Sweep the invented floor?", { supersedes: next.question.id });
  assert.equal(old.of, next.question.id, "the old name still works for a session opened before the update");
  assert.deepEqual(await open(), ["Q5"], "the Assistant's own are untouched");
});
