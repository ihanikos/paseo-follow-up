import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deployNoCheckNote, deployNotWorkingNote } from "../shared/agent-text.mjs";
import { compact } from "../server/mcp.mjs";
import { fakeServer, hangingHost, type Registered } from "./support/hanging-host";
import { SHOP_DEPLOY, shopService } from "./support/shop-deploy";
import { seed } from "./support/seed";
import { FIXTURE } from "./support/sample-input";
import { serveWorkerPaseo } from "./support/worker-paseo";

/**
 * a-deploy-check-that-cant-work-says-so on the real worker (contribute() from index.server.ts): the reply of the call
 * that makes a task wait names what is wrong. Its own file: the host is made before anything imports the worker.
 * Every name is invented.
 */
test("an agent that sets a task to wait for a deploy hears at once that the check doesn't work", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  // gcloud and Cloud Run are this test's own: only the api role runs.
  await writeFile(join(host.root, "bin", "gcloud"), "#!/bin/sh\necho invented-token\n"); await chmod(join(host.root, "bin", "gcloud"), 0o755);
  const run = createServer((_q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ items: [shopService("api")] })); });
  await new Promise<void>(r => run.listen(0, "127.0.0.1", r)); t.after(() => { run.closeAllConnections(); run.close(); });
  process.env.FOLLOW_UP_CLOUD_RUN_API = `http://127.0.0.1:${(run.address() as { port: number }).port}`;
  t.after(() => { delete process.env.FOLLOW_UP_CLOUD_RUN_API; });
  await seed(host.directory);
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(); (server as { before: unknown }).before = () => () => undefined;
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const paseo = { agents: { ref: (id: string) => ({ refresh: async () => ({ agent: { id, workspaceId: FIXTURE.workspaceId, labels: {}, parentAgentId: null, provider: "pi", status: "idle" } }) }) } };
  t.after(serveWorkerPaseo(paseo));
  const call = (name: string, input: unknown) => { const h = handlers.get(name) as Registered; assert.ok(h, name); return h.input.parseAsync(input).then(i => h.run(i, { paseo })) as Promise<any>; };
  const update = async (input: Record<string, unknown>) => { const args = { title: "Check the invented export after it ships", status: "waiting", new: true, ...input }; return compact("update_obligation", args, await call("follow.obligation", { agentId: FIXTURE.agentId, ...args })) as { note?: string }; };
  await call("follow.set-feature", { id: "coordination", on: false });
  const after = [FIXTURE.prKey];

  assert.match((await update({ title: "Read the invented report", afterPrs: after, trigger: { event: "deploy", delayDays: 0 } })).note!, new RegExp(deployNoCheckNote([FIXTURE.repo]).slice(0, 30)), "a deploy trigger with no deploy check never fires");
  // Saved first; its reply then reads Paseo for the repositories' paths, and this host never answers.
  await call("follow.set-pr-workflow", { repo: FIXTURE.repo, deploy: { ...SHOP_DEPLOY, roles: ["api", "site"] } }).catch(e => assert.match(String(e), /can't connect to Paseo/));
  const words = deployNotWorkingNote([{ repo: FIXTURE.repo, reason: "no Cloud Run service for site" }]);
  assert.ok((await update({ afterPrs: after })).note!.includes(words), "the default stage waits for the deploy");
  const byMerge = await update({ title: "Tell the invented team it merged", afterPrs: after, dependencyStage: "merged" });
  assert.ok(!byMerge.note?.includes("deploy check"), "a merge needs no deploy check");
  const w = (await call("follow.get", { workspaceId: FIXTURE.workspaceId })).workspace;
  const o = w.obligations.find((x: { title: string }) => x.title.startsWith("Tell the invented team"));
  const set = await call("follow.set-task-trigger", { workspaceId: w.id, obligationId: o.id, expectedRevision: o.revision, trigger: { event: "deploy", delayDays: 0 }, afterPrs: after });
  assert.equal(set.note, words, "set_task_trigger says it too");
});
