// dispatch-starts-on-the-chosen-host (AGENTS.md invariant 505). 2026-12-14, the developer: "I want an option to choose
// host in the dispatch screen (when multiple hosts)". With Follow-up on two hosts or more, Dispatch has a Host row, the
// dispatch runs in the chosen host's own copy (its record, toast and Undo live with the workspace), and the agent tools
// `dispatch` and `start_workspace` take `host`; another host's start is queued and the app starts it there. Every id and
// label here is invented (dev-box, laptop, acme/app).
import { chatRows, typedId } from "./support/typed";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { english } from "../shared/i18n";
import {
  carryOverrides, defaultDispatchHost, dispatchHostOptions, hostReason, hostTag, hostsForDryRun, lastDispatchHost, projectChoices, resolveDispatchHost, showHostRow,
} from "../shared/dispatch-host";
import { resolveWhere } from "../shared/dispatch";
import { targetLine } from "../shared/new-view";
import { ASSISTANT_FLEET_CONTRACT, type FleetFacts, type FleetRecord } from "../shared/assistant-host";
import { FleetStore } from "../server/fleet";
import { AgentActions } from "../server/agent-actions";
import { Overseer, type OverseerPaseo } from "../server/overseer";
import { resetAssistantHost, runCourier, settleAssistantHost, type AssistantCopy } from "../client/assistant-host";

const NOW = Date.parse("2026-12-15T09:00:00.000Z");
const hosts = [{ serverId: "srv-dev", label: "dev-box", status: "online" }, { serverId: "srv-lap", label: "laptop", status: "online" }, { serverId: "srv-ci", label: "build-box", status: "online" }];
const record = (here: string): FleetRecord => ({ assistantHost: "srv-dev", assistantLabel: "dev-box", here, hosts: [{ id: "srv-dev", label: "dev-box" }, { id: "srv-lap", label: "laptop" }], at: NOW });

// ---------- the Host row ----------

test("the Host row lists every host Paseo knows, and only hosts with Follow-up online take work", () => {
  const copies = [{ hostId: "srv-dev", online: true }, { hostId: "srv-lap", online: true }];
  const options = dispatchHostOptions(hosts, copies);
  assert.deepEqual(options.map(o => [o.label, o.state]), [["dev-box", "ready"], ["laptop", "ready"], ["build-box", "none"]]);
  const offline = dispatchHostOptions([hosts[0]!, { ...hosts[1]!, status: "offline" }], copies);
  assert.equal(offline[1]!.state, "offline");
  assert.equal(hostReason(offline[1]!, english), "laptop is offline");
  assert.equal(hostTag(offline[1]!, english), "offline");
  assert.equal(hostReason(options[2]!, english), "build-box has no Follow-up");
  assert.equal(hostReason(options[0]!, english), null);
  // One host with Follow-up: no row, Dispatch as before.
  assert.equal(showHostRow([copies[0]]), false);
  assert.equal(showHostRow(copies), true);
});

test("the default host: the one asked for, then where you started last, then most of your workspaces, then here", () => {
  const options = dispatchHostOptions(hosts, [{ hostId: "srv-dev", online: true }, { hostId: "srv-lap", online: true }]);
  const tracked = { "srv-dev": 3, "srv-lap": 9 };
  assert.deepEqual(defaultDispatchHost(options, { asked: "srv-dev", last: "srv-lap", tracked, here: "srv-lap" }), { hostId: "srv-dev", why: "asked" });
  assert.deepEqual(defaultDispatchHost(options, { last: "srv-dev", tracked, here: "srv-lap" }), { hostId: "srv-dev", why: "last" });
  assert.deepEqual(defaultDispatchHost(options, { tracked, here: "srv-dev" }), { hostId: "srv-lap", why: "most" });
  assert.deepEqual(defaultDispatchHost(options, { tracked: { "srv-dev": 4, "srv-lap": 4 }, here: "srv-lap" }), { hostId: "srv-lap", why: "here" });
  // A host that can't take work is never the default, whatever asked for it.
  assert.deepEqual(defaultDispatchHost(options, { asked: "srv-ci", last: "srv-ci", here: "srv-dev" }), { hostId: "srv-dev", why: "here" });
  assert.equal(defaultDispatchHost(dispatchHostOptions(hosts, []), { here: "srv-dev" }), null);
  assert.equal(lastDispatchHost([{ hostId: "srv-dev", records: [{ at: "2026-12-14T10:00:00Z" }] }, { hostId: "srv-lap", records: [{ at: "2026-12-15T08:00:00Z" }, { at: "bad" }] }]), "srv-lap");
  assert.equal(lastDispatchHost([]), null);
});

test("a project only another host has is offered with its host, and changing host keeps the developer's words", () => {
  const byHost = [
    { hostId: "srv-dev", projects: [{ id: "d-app", name: "acme/app" }] },
    { hostId: "srv-lap", projects: [{ id: "l-app", name: "ACME/app" }, { id: "l-api", name: "acme/api" }] },
  ];
  assert.deepEqual(projectChoices("srv-dev", byHost), [{ id: "d-app", name: "acme/app", hostId: "srv-dev" }, { id: "l-api", name: "acme/api", hostId: "srv-lap" }]);
  const carried = carryOverrides({ projectId: "d-app", base: "release", agent: { provider: "codex" }, title: "Fix the login", note: "Use option B" }, byHost[0]!.projects, byHost[1]!.projects);
  assert.deepEqual(carried, { title: "Fix the login", note: "Use option B", projectId: "l-app" });
  assert.deepEqual(carryOverrides({ projectId: "l-api" }, byHost[1]!.projects, byHost[0]!.projects), {});
});

test("the bar's line names the host after the project", () => {
  const plan = { source: { key: "ACME-142", title: "Fix the login" }, where: { projectName: "acme/app" }, base: { name: "main" }, agent: "Claude" } as never;
  assert.equal(targetLine(plan, english("dispatch.host.on", { host: "dev-box" })), "ACME-142 · acme/app on dev-box from main · Claude");
  assert.equal(targetLine(plan), "ACME-142 · acme/app from main · Claude");
});

test("a queued dispatch may name its project: another host's ids aren't known where it was queued", () => {
  const projects = [{ id: "l-api", name: "acme/api", repo: null, worktree: true }];
  const where = resolveWhere({ source: { kind: "text", team: null, repo: null }, projects, picked: "Acme/API", rules: {}, learned: {}, lastProjectId: null, workspaceProjectId: null, noTeam: "last" } as never);
  assert.equal(where.projectId, "l-api");
});

// ---------- the agent tools ----------

test("dispatch's host: here as before, another host's queued for the app, an unknown one refused", async t => {
  const dir = await tempDir(t, "dispatch-host-");
  const fleet = trackPersistence(dir, new FleetStore({ directory: dir, now: () => NOW }));
  await fleet.set(record("srv-dev"));
  const called: string[] = [];
  const rpc = {
    validate: async (_m: string, i: unknown) => i,
    call: async (method: string, input: Record<string, unknown>) => {
      called.push(method);
      assert.equal("host" in input, false, "host never reaches the dispatch RPCs");
      if (method === "follow.dispatch-preview") return { hash: "h", blockers: [], source: { kind: "text", key: null, title: "Fix the login", read: true, state: null }, action: "pr", actions: [{ id: "pr" }], where: { projectId: "d-app", projectName: "acme/app", reason: "Your pick", how: "picked", candidates: [] }, workspace: "worktree", base: { name: "main" }, branch: "fix-login", title: "Fix the login", agent: "Claude", instructions: "Do it" };
      throw new Error(`unexpected ${method}`);
    },
  };
  const agent = new AgentActions({ store: { snapshot: async () => ({ version: 1, workspaces: [] }), mutate: async () => undefined }, inbox: { noteAction: async () => undefined }, rpc,
    fleet: { record: () => fleet.record(), queueDispatch: (h: Parameters<typeof fleet.queueDispatch>[0], i: Parameters<typeof fleet.queueDispatch>[1], text: string) => fleet.queueDispatch(h, i, text) } } as never);
  const here = await agent.run("a1", "dispatch", { source: "Fix the login", projectId: "d-app", host: "dev-box" }) as { planId: string; host: string; hosts: { label: string; here: boolean }[] };
  assert.equal(here.host, "dev-box");
  assert.deepEqual(here.hosts, [{ label: "dev-box", here: true }, { label: "laptop", here: false }]);
  assert.deepEqual(called, ["follow.dispatch-preview"]);
  called.length = 0;
  const away = await agent.run("a1", "dispatch", { source: "Fix the login", projectId: "acme/api", actionId: "pr", host: "LAPTOP" }) as { planId: string; host: string; note: string };
  assert.equal(away.host, "laptop");
  assert.match(away.note, /Starts on laptop/);
  assert.deepEqual(called, [], "this host previews nothing for another host");
  assert.equal(fleet.outbox().length, 0, "the dry run queues nothing");
  const out = await agent.run("a1", "dispatch", { confirm: true, planId: away.planId }) as { queued: boolean; host: string };
  assert.deepEqual([out.queued, out.host], [true, "laptop"]);
  const [item] = await fleet.due();
  assert.deepEqual([item!.hostId, item!.agentId, item!.dispatch], ["srv-lap", "", { source: "Fix the login", projectId: "acme/api", actionId: "pr" }]);
  await assert.rejects(agent.run("a1", "dispatch", { source: "Fix the login", host: "build-box" }), /no host named "build-box"\. Hosts with Follow-up: dev-box, laptop/);
  await assert.rejects(agent.run("a1", "dispatch", { source: "Fix the login", host: "laptop", images: ["/tmp/x.png"] }), /pasted images stay on this host/);
  assert.equal(fleet.outbox().length, 1);
});

test("one host: host changes nothing and the dry run names no hosts", () => {
  assert.deepEqual(resolveDispatchHost("laptop", null, "dispatch"), { kind: "here" });
  assert.deepEqual(resolveDispatchHost(undefined, record("srv-dev"), "dispatch"), { kind: "here" });
  assert.deepEqual(resolveDispatchHost("srv-lap", record("srv-dev"), "dispatch"), { kind: "other", hostId: "srv-lap", label: "laptop" });
  assert.equal(hostsForDryRun(null), null);
  assert.equal(hostsForDryRun({ ...record("srv-dev"), hosts: [{ id: "srv-dev", label: "dev-box" }] }), null);
});

test("start_workspace's host: the developer's ask still gates it, and another host's is queued by project name", async t => {
  const dir = await tempDir(t, "start-host-");
  const queued: { host: string; input: unknown; text: string }[] = [];
  let tail: unknown[] = [];
  const agents: Record<string, { workspaceId: string }> = {};
  const paseo = {
    workspaces: { async create() { return { id: "w-ov", agents: { async create() { agents.ov = { workspaceId: "w-ov" }; return { id: "ov" }; } } }; }, ref: () => ({ refresh: async () => ({ archivedAt: null }) }) },
    agents: { ref: (id: string) => ({ refresh: async () => agents[id] ? { agent: { id, workspaceId: agents[id]!.workspaceId, status: "idle", archivedAt: null, title: "Assistant", activeTurn: null } } : null, send: async () => undefined,
      timeline: { refetch: async () => ({ entries: chatRows(tail, NOW) }) } }) },
  } as unknown as OverseerPaseo;
  const fleet = { elsewhere: () => null, merged: (r: never[]) => r, hostOfAgent: () => null, queue: async () => ({ id: "q" }), record: () => record("srv-dev"),
    queueDispatch: async (h: { label: string }, input: unknown, text: string) => { queued.push({ host: h.label, input, text }); return { id: "d1" }; } };
  const overseer = new Overseer({ directory: dir, store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { async list() { return { rows: [] }; }, async brief() { return null; }, async noteDelivery() {} },
    priorities: { read: async () => [] }, enabled: async () => true, provider: "demo/claude", now: () => NOW, tight: async () => false, workspaces: async () => [], fleet } as never);
  await overseer.start(paseo);
  const previews: unknown[] = [];
  overseer.dispatcher = { preview: async (i: unknown) => { previews.push(i); return { blockers: [], hash: "h", title: "t", branch: "b", base: { name: "main" }, where: { projectName: "acme/app", projectId: "p" }, instructions: "x" }; },
    dispatch: async () => ({ dispatchId: "d", record: { title: "t", branch: "b", projectName: "acme/app" } }), projects: async () => [{ id: "p", name: "acme/app" }] } as never;
  const ov = (await overseer.state()).agentId!;
  // Not asked for: blocked, on any host.
  tail = [{ type: "user_message", messageId: typedId(), text: "what needs me?" }];
  const blocked = await overseer.act(paseo, ov, "start_workspace", { linear_key: "ACME-12", host: "laptop" }) as { planId: string | null; blockers: string[] };
  assert.equal(blocked.planId, null);
  tail = [{ type: "user_message", messageId: typedId(), text: "start ACME-12 on the laptop" }];
  const plan = await overseer.act(paseo, ov, "start_workspace", { linear_key: "ACME-12", project: "p", host: "laptop", asked: "start ACME-12 on the laptop" }) as { planId: string; plan: { host: string; project: string } };
  assert.deepEqual([plan.plan.host, plan.plan.project], ["laptop", "acme/app"], "the project goes by name, never this host's id");
  assert.deepEqual(previews, [], "nothing is previewed here for another host");
  const out = await overseer.act(paseo, ov, "start_workspace", { confirm: true, planId: plan.planId }) as { queued: boolean };
  assert.equal(out.queued, true);
  assert.equal(queued.length, 1);
  assert.equal((queued[0]!.input as { source: string; projectId: string }).projectId, "acme/app");
  await assert.rejects(overseer.act(paseo, ov, "start_workspace", { linear_key: "ACME-12", host: "nowhere" }), /no host named "nowhere"/);
});

// ---------- the courier starts it on its host ----------

type Calls = { name: string; input: unknown }[];
const facts = (tracked: number): FleetFacts => ({ contract: ASSISTANT_FLEET_CONTRACT, assistant: null, sourcesSetUp: tracked > 5, tracked, fleet: null, retired: null });
function fakeCopy(hostId: string, label: string, f: FleetFacts, calls: Calls, extra: Record<string, (input: unknown) => unknown> = {}): AssistantCopy {
  const rpc = (async (contract: { name: string }, input: unknown) => {
    calls.push({ name: `${label}:${contract.name}`, input });
    if (contract.name === "follow.fleet-facts") return f;
    if (contract.name === "follow.set-fleet") return { runsHere: (input as FleetRecord).assistantHost === hostId, retired: false };
    if (extra[contract.name]) return extra[contract.name](input);
    return {};
  }) as unknown as AssistantCopy["rpc"];
  return { hostId, label, online: true, key: `k-${hostId}`, rpc };
}

test("the app starts a queued dispatch through its host's own Dispatch, from the Assistant's host or any other", async t => {
  t.after(resetAssistantHost);
  resetAssistantHost();
  const calls: Calls = [];
  const forLap = { id: "d1", hostId: "srv-lap", hostLabel: "laptop", agentId: "", text: "Fix the login", at: NOW, dispatch: { source: "Fix the login", actionId: "pr" } };
  const forDev = { id: "d2", hostId: "srv-dev", hostLabel: "dev-box", agentId: "", text: "ACME-142", at: NOW, dispatch: { source: "ACME-142" } };
  const dev = fakeCopy("srv-dev", "dev-box", facts(9), calls, { "follow.fleet-rows": () => ({ outbox: [forLap] }) });
  const lap = fakeCopy("srv-lap", "laptop", facts(2), calls, { "follow.fleet-rows-out": () => ({ rows: [], outbox: [forDev] }) });
  await settleAssistantHost(hosts.slice(0, 2), [dev, lap], NOW);
  calls.length = 0;
  await runCourier(NOW + 120_000);
  const names = calls.map(c => c.name);
  assert.deepEqual(names, ["laptop:follow.fleet-rows-out", "dev-box:follow.fleet-rows", "dev-box:follow.fleet-outbox-ack", "laptop:follow.dispatch", "dev-box:follow.fleet-outbox-ack", "laptop:follow.fleet-outbox-ack", "dev-box:follow.dispatch", "laptop:follow.fleet-outbox-ack"]);
  assert.deepEqual(calls[2]!.input, { delivered: [], trying: ["d1"] }, "said before it goes");
  assert.deepEqual(calls[3]!.input, forLap.dispatch);
  assert.deepEqual(calls[4]!.input, { delivered: ["d1"] });
  assert.deepEqual(calls[6]!.input, forDev.dispatch);
});

test("the dialog sends every per-host read and the dispatch through the chosen host's copy", () => {
  const src = readFileSync(new URL("../client/new.tsx", import.meta.url), "utf8");
  for (const rpc of ["dispatchPreviewRpc", "dispatchRpc", "dispatchSettingsRpc", "setDispatchSettingsRpc", "agentSettingsRpc"]) assert.match(src, new RegExp(`via\\(${rpc}, `), `${rpc} goes through via()`);
  // The toast follows the dispatch on the host it went to.
  assert.match(src, /via\(dispatchRecordsRpc, rpcs\.current\.readRecords, sentVia\)/);
  assert.match(src, /via\(dispatchUndoRpc, rpcs\.current\.undoRpc, sentVia\)/);
});
