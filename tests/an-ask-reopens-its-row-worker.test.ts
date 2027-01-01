import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost, type Registered } from "./support/hanging-host";
import { seed } from "./support/seed";
import { FIXTURE } from "./support/sample-input";
import { serveWorkerPaseo } from "./support/worker-paseo";

/**
 * an-ask-from-a-live-agent-reaches-the-developer (invariant 111) on the real worker: an agent that calls a tool runs, so
 * its archived Needs-you row opens again, and a failure from before the archive is over. Its own file: the host is made
 * before anything imports the worker.
 */
test("a running agent's own call opens its archived row, and the failure from before the archive is over", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  await seed(host.directory, 0);
  const at = (file: string) => join(host.directory, file), json = async (file: string) => JSON.parse(await readFile(at(file), "utf8"));
  const state = await json("state.json"), inbox = await json("inbox.json"), gone = new Date().toISOString();
  // A second one, whose workspace Follow-up reads as archived too.
  state.workspaces.push({ ...structuredClone(state.workspaces[0]), id: "ws-archived", mainAgentId: "archived-main", archived: true, enable_tracking: true });
  inbox.entries["archived-main"] = { ...structuredClone(inbox.entries[FIXTURE.agentId]), agentId: "archived-main" };
  for (const e of Object.values(inbox.entries) as { goneAt: string; needs: object; brief: object }[]) {
    e.goneAt = gone; e.needs = { reasons: [{ reason: "error", at: gone, detail: "Compile failed", dedupeKey: "error" }], since: gone };
    Object.assign(e.brief, { source: "error", kind: "error", ask: "Retry it", decisions: [], questionIds: [], flagged: true });
  }
  await writeFile(at("state.json"), JSON.stringify(state)); await writeFile(at("inbox.json"), JSON.stringify(inbox));
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(), stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const homes: Record<string, string> = { [FIXTURE.agentId]: FIXTURE.workspaceId, "archived-main": "ws-archived" };
  const paseo = { agents: { ref: (id: string) => ({ refresh: async () => homes[id] ? { agent: { id, parentAgentId: null, provider: "pi", status: "running", archivedAt: null, workspaceId: homes[id], labels: {} } } : null }) } };
  t.after(serveWorkerPaseo(paseo));
  const call = async (name: string, input: object) => { const h = handlers.get(name) as Registered; return h.run(await h.input.parseAsync(input), { paseo }); };
  const row = async (id: string) => { const e = (await json("inbox.json")).entries[id]; return [e.goneAt, e.needs, e.brief.state]; };

  await call("follow.needs-you", { agentId: FIXTURE.agentId, kind: "action", ask: "Bring the clay pots in" });
  await call("follow.sync", { agentId: "archived-main", summary: "Moved the pots." });
  await stop(); // writes what is waiting
  assert.deepEqual([await row(FIXTURE.agentId), await row("archived-main")], [[null, null, "superseded"], [null, null, "superseded"]]);
});
