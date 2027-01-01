import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pr } from "./fixtures";
import { fakeServer, hangingHost, type Registered } from "./support/hanging-host";
import { FIXTURE } from "./support/sample-input";
import { seed } from "./support/seed";
import { serveWorkerPaseo } from "./support/worker-paseo";

// an-answer-is-plain-data, through the real worker (index.server.ts) and what it gives Paseo to send. Invented data only.

test("the real worker: a handler that lets a draft out still answers with plain data", { timeout: 120_000 }, async t => {
  // First: the worker's folder is read as its files load.
  const host = await hangingHost();
  await seed(host.directory);
  const file = join(host.directory, "state.json"), state = JSON.parse(await readFile(file, "utf8"));
  state.workspaces[0].prs = [pr({ key: "acme/app#1", repo: "acme/app", number: 1, stack: "one" }), pr({ key: "acme/app#2", repo: "acme/app", number: 2, stack: "two" })];
  await writeFile(file, JSON.stringify(state));
  const { default: contribute } = await import("../index.server"), { Store } = await import("../server/store");
  const { server, handlers } = fakeServer(), sent = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>(), handle = server.handle;
  (server as any).handle = (contract: any, run: any) => { if (!contract.event) { sent.set(contract.name, run); handle(contract as never, run); } };
  const agent = { id: FIXTURE.agentId, workspaceId: FIXTURE.workspaceId, labels: {}, parentAgentId: null, provider: "claude", cwd: host.root, status: "idle", archivedAt: null };
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent }) }) } }, pageInfo = { hasMore: false, nextCursor: null };
  t.after(serveWorkerPaseo(paseo, { fetchAgents: async () => ({ entries: [{ agent }], pageInfo }), fetchWorkspaces: async () => ({ entries: [{ id: FIXTURE.workspaceId, projectId: "p", name: "Migration rollout", workspaceDirectory: host.root, archivedAt: null }], pageInfo }), listProjects: async () => ({ projects: [], entries: [] }) }));
  const stop = contribute(server as never) as unknown as () => Promise<void>;
  t.after(async () => { await stop(); await host.close(); });
  // The fault of 2027-01-01 put back under the real handler: the write hands on its record as a Proxy.
  const write = Store.prototype.mutate;
  t.mock.method(Store.prototype, "mutate", async function (this: unknown, ...args: any[]) {
    const out = await (write as any).apply(this, args);
    return out?.excluded ? { ...out, excluded: new Proxy(out.excluded, {}) } : out;
  });
  const input = (handlers.get("follow.exclude-stack") as Registered).input;
  const lines: string[] = [];
  t.mock.method(console, "warn", (...a: unknown[]) => { lines.push(a.join(" ")); });
  const out = await sent.get("follow.exclude-stack")!(await input.parseAsync({ agentId: FIXTURE.agentId, stack: "one", reason: "Wrong slug" }), { paseo });
  const answer = structuredClone(out) as any;
  assert.deepEqual([answer.excluded.name, answer.excluded.prs.map((p: any) => p.key)], ["one", ["acme/app#1"]]);
  assert.equal(lines.filter(l => l.includes("follow.exclude-stack answered with a part")).length, 1);
});
