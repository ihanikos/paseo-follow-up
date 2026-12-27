import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { planCatchUp, type SyncView } from "../shared/settings-sync";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { testStore } from "./support/store-temp-dir";
import { until } from "./support/until";

/**
 * a-setting-is-cleared-only-when-its-entry-is-gone, the other half: a base branch or a team rule the developer clears in
 * Settings → Dispatch must still reach the other hosts, also while another stored project can't be told. The real worker, and
 * the RPC the screen calls (client/new-settings.tsx).
 */
test("a base branch and a team rule cleared in Settings go to the other host", { timeout: 60_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const page = { hasMore: false, nextCursor: null };
  class DaemonClient {
    connectionState = { status: "connected" }; async connect() {} async close() {}
    getLastServerInfoMessage() { return { version: "0.22.4", features: {} }; }
    async fetchWorkspaces() { return { entries: [], pageInfo: page }; }
    async fetchAgents() { return { entries: [], pageInfo: page }; }
    async listProjects() { return { projects: [{ projectId: "project-1", projectKey: "remote:github.com/example/app", projectDisplayName: "App", projectRootPath: host.root, projectKind: "git" }] }; }
  }
  const g = globalThis as { require?: NodeJS.Require }; const load = g.require!;
  g.require = Object.assign((id: string) => id === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : load(id), load); t.after(() => { g.require = load; });
  // Another project's settings, stored here since before that project left Paseo.
  const { DispatchStore } = await import("../server/dispatch"); const { dispatchFileSchema } = await import("../shared/dispatch");
  await writeFile(join(host.directory, "dispatch.json"), JSON.stringify({ ...dispatchFileSchema.parse(await testStore(DispatchStore, host.directory).read()), bases: { "project-lost": "main" }, rules: { LOST: "project-lost" } }));
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(); const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const call = async (name: string, input: unknown) => { const rpc = handlers.get(name) as Registered; return rpc.run(await rpc.input.parseAsync(input), { paseo: {} }); };
  const view = async () => await call("follow.settings-sync", {}) as SyncView;
  const BASE = "dispatch.bases:example/app", RULE = "dispatch.rules:ACME";
  await call("follow.set-dispatch-settings", { bases: { "project-1": "develop" }, rules: { ACME: "project-1" } });
  let set!: SyncView; await until(async () => { set = await view(); return set.fields[BASE]?.value === "develop" && set.fields[RULE]?.value === "example/app"; }, "both settings, with their project's repository");

  await call("follow.set-dispatch-settings", { bases: { "project-1": null } }); await call("follow.set-dispatch-settings", { rules: { ACME: null } });
  const cleared = await view();
  const writes = planCatchUp([{ hostId: "srv-dev", label: "dev-box", view: cleared }, { hostId: "srv-lap", label: "laptop", view: set }]).writes;
  assert.deepEqual([...writes.keys()], ["srv-lap"]);
  assert.deepEqual(Object.entries(writes.get("srv-lap")!).map(([key, w]) => [key, w.value]), [[BASE, null], [RULE, null]]);
});
