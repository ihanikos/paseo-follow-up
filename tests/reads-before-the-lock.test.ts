import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join, relative, sep } from "node:path";
import { fakeServer, hanging, hangingHost, HUNG_TOOLS, settleTime, type Registered } from "./support/hanging-host";
import { FIXTURE, sample } from "./support/sample-input";
import { seed } from "./support/seed";
import { until } from "./support/until";

/**
 * nothing-from-before-the-lock-is-kept, for what doesn't join the rule (server/write-behind.ts `untilLock`). A module
 * may keep a file without it only when nothing reads that file while the previous worker may still save. Here every RPC
 * is called during the wait, and every file of the data folder read by then must be one that is safe to have read.
 */
const safe = (why: string, files: string) => Object.fromEntries(files.split(" ").map(f => [f, why]));
/** Inputs a schema can't spell out. */
const INPUT: Record<string, unknown> = {
  "follow.answer-image": { id: "00000000-0000-4000-8000-000000000001", mimeType: "image/png" },
  "follow.answer-still-needed": { workspaceId: FIXTURE.workspaceId, obligationId: FIXTURE.taskId, answer: "keep" },
  "follow.avatars": { keys: ["github.com/alice"] },
  "follow.browser-exchange": { clientId: "client-1", ready: true, repositories: [FIXTURE.repo] },
  "follow.card-media": { workspaceId: FIXTURE.workspaceId, hash: "a".repeat(64) },
  "follow.compass-note": { action: "pin", workspace: "Exports", what: "Comes first" },
  "follow.dictation": { op: "get", id: "dictation-1" },
  "follow.dismiss": { workspaceId: FIXTURE.workspaceId, key: "Q1" },
  "follow.pr-batch": { action: "ready", keys: [FIXTURE.prKey] },
  "follow.pr-batch-plan": { action: "ready", keys: [FIXTURE.prKey] },
  "follow.record-answer": { agentId: FIXTURE.agentId, id: FIXTURE.questionId, choice: "A" },
  "follow.reply-item": { target: { workspaceId: FIXTURE.workspaceId, key: "Q1" }, words: "Yes", replyId: "reply-0001" },
  "follow.set-agent-setting": { role: "about", entry: null },
  "follow.slack-in": { v: 1, kind: "press", id: "press-1", app: "A0ACME", person: { id: "person-1", user: "U0ACME", team: "T0ACME" }, dm: "D0ACME", ts: "1700000000.000100", at: 1_700_000_000_000, value: "Q1", action: "a" },
  "follow.usage-seen": { period: "today", at: "2026-01-01T10:00:00Z", hosts: [] },
  "follow.withdraw-question": { agentId: FIXTURE.agentId, id: FIXTURE.questionId, reason: "Settled" },
};
const SAFE: Record<string, string> = {
  ...safe("its store joins the rule, or merges with the file once the lock is held", "agents.json attention.json background-agents.json client-time-zone.json context.json fleet-rows.json fleet.json helper-workspaces.json hosts-seen.json inbox.json label-queues.json onboarding.json pr-sections.json pr-seen.json pr-workflow.json provider-capabilities.json reviewers.json settings-sync.json state.json tools-off-cards.json updates.json versions.json"),
  ...safe("a JsonFileStore: read again whenever the file changed", "commands.json compass.json deploy-check.json dispatch.json linear-queue.json linked.json morning-brief.json reports.json source-setup.json"),
  ...safe("read anew for each use or change", "answer-images/ catalog-home.json gh/put-back.json heartbeat.json hook-state/ migrated-from.json move.json overseer.json priorities.json update-watchdog.lock worker.lock"),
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
  // Parsed first: a handler refused for its input never runs, and what it reads would be missed.
  const inputs = new Map<string, unknown>(), wrong: string[] = [];
  for (const [name, h] of handlers) { const r = await h.input.safeParseAsync(INPUT[name] ?? sample(h.input)); if (r.success) inputs.set(name, r.data); else wrong.push(`${name}: ${r.error.issues[0]?.message}`); }
  assert.deepEqual(wrong, [], "give it an input it takes, in INPUT");
  for (const [name, h] of handlers) { const { error } = await settleTime(() => h.run(inputs.get(name), { paseo: hanging() }), 300); if (INPUT[name]) t.diagnostic(`${name}: ${error}`); }
  assert.match(await inbox(), /Waiting/, "still waiting");
  t.diagnostic(`read before the lock: ${[...read].sort().join("  ")}`);
  const name = (file: string) => /^(answer-images|hook-state)\//.exec(file)?.[0] ?? file;
  assert.deepEqual([...new Set([...read].map(name))].filter(f => !SAFE[f]).sort(), [], "join its store to the rule, or say here why reading it early is safe");
});
