import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join, relative, sep } from "node:path";
import { fakeServer, hanging, hangingHost, HUNG_TOOLS, settleTime, type Registered } from "./support/hanging-host";
import { sample } from "./support/sample-input";
import { seed } from "./support/seed";
import { until } from "./support/until";

/**
 * nothing-from-before-the-lock-is-kept, for what doesn't join the rule (server/write-behind.ts `untilLock`). A module
 * may keep a file without it only when nothing reads that file while the previous worker may still save. Here every RPC
 * is called during the wait, and every file of the data folder read by then must be one that is safe to have read.
 */
const safe = (why: string, files: string) => Object.fromEntries(files.split(" ").map(f => [f, why]));
const SAFE: Record<string, string> = {
  ...safe("its store joins the rule, or merges with the file once the lock is held", "agents.json attention.json background-agents.json client-time-zone.json context.json fleet-rows.json fleet.json helper-workspaces.json hosts-seen.json inbox.json label-queues.json onboarding.json pr-sections.json pr-seen.json pr-workflow.json provider-capabilities.json reviewers.json settings-sync.json state.json tools-off-cards.json updates.json versions.json"),
  ...safe("a JsonFileStore: read again whenever the file changed", "commands.json compass.json deploy-check.json dispatch.json linear-queue.json linked.json morning-brief.json reports.json source-setup.json"),
  ...safe("read anew for each use or change", "catalog-home.json gh/put-back.json heartbeat.json hook-state/ migrated-from.json move.json overseer.json priorities.json update-watchdog.lock worker.lock"),
  ...safe("a log: lines are added, never written back", "trust-bypass.jsonl updates.jsonl usage.jsonl usage.jsonl.1"),
  ...safe("the line keeps nothing it read before the lock (its own `mine`)", "telegram/pairing.json telegram/settings.json telegram/token"),
};

test("nothing reads a file it keeps before the lock is held, whatever the open app calls", { timeout: 180_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  for (const tool of HUNG_TOOLS) await fsp.writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  await seed(host.directory);
  const read = new Set<string>();
  const note = (path: unknown) => { const at = relative(host.directory, String(path)); if (at && !at.startsWith("..")) read.add(at.split(sep).join("/")); };
  const real = { readFile: fsp.readFile, readFileSync: fs.readFileSync };
  fsp.readFile = function (this: unknown, path: unknown, ...rest: unknown[]) { note(path); return (real.readFile as (...a: unknown[]) => unknown).call(this, path, ...rest); } as typeof fsp.readFile;
  fs.readFileSync = function (this: unknown, path: unknown, ...rest: unknown[]) { note(path); return (real.readFileSync as (...a: unknown[]) => unknown).call(this, path, ...rest); } as typeof fs.readFileSync;
  syncBuiltinESMExports();
  t.after(() => { Object.assign(fsp, { readFile: real.readFile }); Object.assign(fs, { readFileSync: real.readFileSync }); syncBuiltinESMExports(); });
  const holder = spawn(process.execPath, [join(import.meta.dirname, "fixtures/plugin-process.mjs"), join(host.directory, "worker.lock"), "170000"], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { if (holder.exitCode === null) holder.kill("SIGKILL"); });
  await once(holder.stdout!, "data");
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const call = (h: Registered, input: unknown) => async () => h.run(await h.input.parseAsync(input), { paseo: hanging() });
  const inbox = async () => (await settleTime(call(handlers.get("follow.inbox-list")!, {}), 300)).error ?? "";
  await until(async () => /Waiting/.test(await inbox()), "the worker waits for the lock", 60_000);
  for (const name of ["follow.list", "follow.updates", "follow.pr-seen"]) assert.ok(handlers.has(name), name);
  for (const h of handlers.values()) await settleTime(call(h, sample(h.input)), 300);
  assert.match(await inbox(), /Waiting/, "still waiting");
  t.diagnostic(`read before the lock: ${[...read].sort().join("  ")}`);
  const name = (file: string) => file.startsWith("hook-state/") ? "hook-state/" : file;
  assert.deepEqual([...new Set([...read].map(name))].filter(f => !SAFE[f]).sort(), [], "join its store to the rule, or say here why reading it early is safe");
});
