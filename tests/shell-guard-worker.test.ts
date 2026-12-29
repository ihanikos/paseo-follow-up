import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
// @ts-expect-error plain JS hook, generated into pr-guard-hook-source.ts
import { ask } from "../server/pr-guard-hook.mjs";
import { fakeServer, hangingHost, HUNG_TOOLS } from "./support/hanging-host";
import { until } from "./support/until";

// a-pr-step-needs-permission, for the shell: the real worker opens the guard's socket and answers through its own gate. Its Paseo is a stand-in. Invented data only.

test("the started worker stops a step, lets the rest run, and takes its socket's answers away when it stops", { timeout: 60_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const page = { hasMore: false, nextCursor: null };
  class DaemonClient {
    connectionState = { status: "connected" };
    async connect() {} async close() {} getLastServerInfoMessage() { return { features: {} }; }
    async fetchWorkspaces() { return { entries: [], pageInfo: page }; } async fetchAgents() { return { entries: [], pageInfo: page }; } async listProjects() { return { projects: [] }; }
  }
  const g = globalThis as { require?: NodeJS.Require }, load = g.require!;
  g.require = Object.assign((id: string) => id === "@getpaseo/client/internal/daemon-client" ? { DaemonClient } : load(id), load);
  t.after(() => { g.require = load; });
  const { default: contribute } = await import("../index.server");
  const stop = contribute(fakeServer().server as never) as unknown as () => Promise<void>;
  let stopped = false; t.after(() => stopped ? undefined : stop());
  const at = join(host.directory, "pr-guard.json");
  await until(() => existsSync(at), "the guard's socket");
  const { socket } = JSON.parse(await readFile(at, "utf8")) as { socket: string }, call = (command: string) => ask(socket, { agent: "agent-new", command, cwd: host.root });
  assert.deepEqual(await call("gh pr view 12"), { allow: true });
  assert.deepEqual(await call("gh pr create --draft --fill"), { allow: true });
  const no = await call("gh pr merge 12 -R example/app") as { allow: boolean; reason: string };
  assert.equal(no.allow, false);
  assert.match(no.reason, /^Follow-up stopped this command before it ran, so nothing in it ran\.\nMerge example\/app#12: /);
  assert.match((await call("gh pr ready $PR -R example/app") as { reason: string }).reason, /Write it with the plain number/);
  stopped = true; await stop();
  assert.equal((await call("gh pr merge 12 -R example/app") as { allow: boolean }).allow, true, "a worker that is gone stops nothing");
});
