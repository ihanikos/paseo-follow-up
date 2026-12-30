import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hanging, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { FIXTURE, sample } from "./support/sample-input";
import { seed } from "./support/seed";
import { testStore } from "./support/store-temp-dir";
import { until } from "./support/until";
import { checkedApi } from "./support/checked-graphql";

/** nothing-from-before-the-lock-is-kept with two workers over one folder; the rule by itself is in files-before-the-lock.test.ts. */
const seen = (target: string) => ({ at: 1, target, hosts: [{ id: "a", label: "dev-box", here: true, online: true, assistant: false, followUp: true, version: target, seenAt: 1, state: "Up to date", behind: false }] });
const ask = (cardKey: string, words: string) => ({ workspaceId: FIXTURE.workspaceId, agentId: FIXTURE.agentId, cardKey, card: "x", target: "agent" as const, ask: words });

test("the real worker: the previous worker's last save of every small file is still there after the new one's next change", { timeout: 180_000 }, async (t: TestContext) => {
  const host = await hangingHost(); t.after(() => host.close());
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n"); // only the lock is slow here
  const dir = host.directory; await seed(dir);
  const json = async (file: string) => { try { return JSON.parse(await readFile(join(dir, file), "utf8")); } catch { return null; } };
  const put = (file: string, value: unknown) => writeFile(join(dir, file), JSON.stringify(value), { mode: 0o600 });
  const { AgentSettingsStore } = await import("../server/agent-settings"); // after hangingHost(): server/daemon.ts reads PASEO_HOME as it is imported
  const { ContextRequests } = await import("../server/context-requests");
  const { OnboardingStore } = await import("../server/onboarding");
  const { LabelQueues } = await import("../server/label-queues");
  const queues = (...repos: string[]) => ({ version: 1, repos: Object.fromEntries(repos.map(r => [r, { at: Date.now(), queue: null, likely: [] }])) });

  // The previous worker: its own stores, and a live process that holds its lock.
  const old = { settings: testStore(AgentSettingsStore, dir), context: testStore(ContextRequests, dir), setup: new OnboardingStore(dir) };
  await old.setup.init(["state.json"]);
  await old.settings.setAgentMessagesPerHour(40); await old.settings.flush();
  await old.context.ask(ask("k0", "first") as never, "developer", FIXTURE.agentId); await old.context.flush();
  await put("updates.json", { mode: "notify" }); await put("pr-seen.json", { "acme/one#1": 1 }); await put("pr-sections.json", {});
  await put("label-queues.json", queues("acme/one")); await put("hosts-seen.json", seen("2.0.0")); await put("client-time-zone.json", { timeZone: "Europe/Paris" });
  await put("provider-capabilities.json", { providers: {} }); await put("tools-off-cards.json", { carded: ["agent-one"] });
  const holder = spawn(process.execPath, [join(import.meta.dirname, "fixtures/plugin-process.mjs"), join(dir, "worker.lock"), "170000"], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { if (holder.exitCode === null) holder.kill("SIGKILL"); });
  await once(holder.stdout!, "data");

  // The new worker starts beside it, and an open app calls it.
  let queuesOf!: InstanceType<typeof LabelQueues>;
  const load = LabelQueues.prototype.load; t.mock.method(LabelQueues.prototype, "load", function (this: InstanceType<typeof LabelQueues>) { queuesOf = this; return load.call(this); });
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer();
  const stop = contribute(server as never) as unknown as () => Promise<void>;
  let stopped = false; t.after(() => stopped ? undefined : stop());
  const call = async (name: string, input?: unknown) => { const h = handlers.get(name) as Registered; return h.run(await h.input.parseAsync(input ?? sample(h.input)), { paseo: hanging() }); };
  const waiting = async () => /Waiting/.test(await Promise.race([call("follow.inbox-list", {}).then(() => "", e => String(e)), new Promise<string>(r => setTimeout(r, 200, ""))]));
  await until(waiting, "the worker waits for the lock", 60_000);
  for (const name of ["follow.updates", "follow.context-list", "follow.pr-sections"]) void call(name, name === "follow.context-list" ? {} : undefined).catch(() => undefined);
  await assert.rejects(call("follow.pr-seen", { key: "acme/one#2", updatedAt: 2 }), /waiting for its previous worker/, "a change is refused, not accepted and lost");
  await assert.rejects(call("follow.client-time-zone", { timeZone: "Asia/Tokyo" }), /waiting for its previous worker/);
  await assert.rejects(call("follow.hosts-seen", seen("2.0.1")), /waiting for its previous worker/);
  assert.deepEqual([await json("pr-seen.json"), (await json("hosts-seen.json")).target], [{ "acme/one#1": 1 }, "2.0.0"], "and nothing was written");

  // The previous worker's last saves; then it is killed.
  await old.settings.setAgentMessagesPerHour(77); await old.settings.flush();
  await old.context.ask(ask("k1", "last-ask") as never, "developer", FIXTURE.agentId); await old.context.flush();
  await old.setup.act("dismiss" as never, null).catch(async () => put("onboarding.json", { ...await json("onboarding.json"), offerDismissed: true }));
  await put("updates.json", { mode: "auto" }); await put("pr-seen.json", { "acme/one#1": 1, "acme/last#9": 9 });
  await put("label-queues.json", queues("acme/one", "acme/last")); await put("client-time-zone.json", { timeZone: "Asia/Jerusalem" });
  await put("tools-off-cards.json", { carded: ["agent-one", "agent-last"] });
  const before = Object.fromEntries(await Promise.all(["agents.json", "context.json", "updates.json", "pr-seen.json", "label-queues.json", "onboarding.json"].map(async f => [f, await readFile(join(dir, f), "utf8")])));
  const gone = once(holder, "exit"); holder.kill("SIGKILL"); await gone;
  await until(async () => !(await waiting()), "the new worker started", 60_000);

  // One ordinary change by the new worker to each file.
  const later: [string, unknown][] = [["follow.context-ask", undefined], ["follow.set-updates", { enable_whats_new: false }], ["follow.pr-seen", { key: "acme/later#3", updatedAt: 3 }], ["follow.set-wait", { enable_wait: false }]];
  for (const [name, input] of later) await call(name, input).catch(() => undefined); // some answer with a view that asks Paseo, after the change is saved
  (queuesOf as unknown as { api: unknown }).api = checkedApi({ graphql: async () => ({ data: { repository: { defaultBranchRef: { name: "main", rules: { nodes: [] } }, landed: { nodes: [] } } } }) });
  await queuesOf.detect("acme/later", true);
  assert.deepEqual(await call("follow.client-time-zone", { timeZone: "Asia/Jerusalem" }), { ok: true });
  await stop(); stopped = true;

  const kept = {
    "agents.json": (await json("agents.json")).agent_messages_per_hour === 77,
    "context.json": JSON.stringify(await json("context.json")).includes("last-ask"),
    "onboarding.json": (await json("onboarding.json")).offerDismissed === true,
    "updates.json": (await json("updates.json")).mode === "auto",
    "pr-seen.json": (await json("pr-seen.json"))["acme/last#9"] === 9,
    "label-queues.json": !!(await json("label-queues.json")).repos["acme/last"],
    "client-time-zone.json": (await json("client-time-zone.json")).timeZone === "Asia/Jerusalem",
    "tools-off-cards.json": (await json("tools-off-cards.json")).carded.includes("agent-last"),
  };
  assert.deepEqual(Object.entries(kept).filter(([, ok]) => !ok).map(([f]) => f), [], "no file lost the previous worker's last save");
  // Without a later write the test would prove nothing for that file.
  for (const f of ["agents.json", "context.json", "updates.json", "pr-seen.json", "label-queues.json"]) assert.notEqual(await readFile(join(dir, f), "utf8"), before[f], `${f} was written again by the new worker`);
});
