import { testStore, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Alerts, type CallPluginFn } from "../server/alerts";
import { agentWorkspace } from "../server/engine";
import { assistantCaller, assistantHolder } from "../server/assistant-caller";
import { needsYouQuestions } from "../server/questions";
import { SecretRequests, withSecretWrites } from "../server/secret-requests";
import { createSecretStore } from "../server/secret-core/index";
import { Store } from "../server/store";
import { assistantAsksWorkspace } from "../client/assistant-asks";
import { ALERT_TTL } from "../shared/alerts";
import { assistantAlerts, needsYou } from "../shared/attention";
import { sendReply } from "../server/item-reply";
import { DEVELOPER } from "../shared/actor";
import { liveNeedItems } from "../shared/attention";
import { ASSISTANT_KEY, questionHolders, assistantAsks } from "../shared/model";
import { needsYouBlock } from "../shared/needs-block";
import { OVERSEER_LABEL, assistantOpen, overseerRowState } from "../shared/overseer";
import { SECRET_SOURCE } from "../shared/secret-requests";

// a-caller-is-the-assistant-that-runs-now (invariant 1246). 2026-12-22: request_secrets was refused for the Assistant with "expected main
// agent not recorded". Its own workspace is never tracked, so a tool that looks up the caller's workspace has none to
// find; its asks live on its record (invariant 1153), which the secret path never read: not the check, the row, the
// housekeeping or the panel. Every string here is invented; the canary is random per run.

const LABELS = { [OVERSEER_LABEL]: "1" };
const NOW_ID = "assistant-now", BEFORE_ID = "assistant-before";
const CANARY = `xoxb_canary_${randomUUID().replace(/-/g, "")}`;

async function setup(t: Parameters<typeof tempDir>[0]) {
  const dir = await tempDir(t, "assistant-secrets-");
  const data = join(dir, "plugin-data");
  const store = testStore(Store, data);
  let running: string | null = NOW_ID;
  let lifetime: "7d" | "archive" = "7d";
  const told: { agentId: string; text: string }[] = [];
  const secrets = createSecretStore({ root: join(dir, "paseo", "secrets") });
  let alerts!: Alerts;
  const requests = new SecretRequests({ directory: data, store: secrets, guard: null, lifetime: async () => lifetime,
    tell: (agentId, text) => told.push({ agentId, text }), assistant: async () => running, changed: () => undefined, host: () => "dev-box", home: dir });
  alerts = testStore(Alerts, data, store, withSecretWrites((async () => ({ status: "ok", value: {} })) as CallPluginFn, requests));
  const publish = async () => alerts.set({ source: SECRET_SOURCE, ttlMs: ALERT_TTL.max, items: await requests.rows() });
  /** The tool as the worker runs it: the caller's holder, then the ask. */
  const ask = async (agent: { id: string; labels?: Record<string, string> }, name = "SLACK_BOT_TOKEN") => {
    const w = await assistantHolder(agent, async () => running, store) ?? agentWorkspace(await store.snapshot(), agent.id, "read", "ws-assistant", "pr");
    const out = await requests.ask({ workspaceId: w.id, agentId: agent.id, askedBy: "main", agentTitle: "Assistant" }, { why: "Connect the Slack line", secrets: [{ name }] });
    await publish();
    return out;
  };
  const status = async () => { const s = await store.snapshot(); return { enabled: true, agentId: running, error: null, asks: assistantAsks(s, Date.now()), alerts: assistantAlerts(s, Date.now()) }; };
  return { dir, data, store, secrets, requests, alerts, told, publish, ask, status, restart: (id: string) => { running = id; }, setLifetime: (l: typeof lifetime) => { lifetime = l; } };
}

test("the Assistant's request_secrets shows where its asks show: its panel, its row and its chat, never as a workspace", async t => {
  const s = await setup(t);
  assert.deepEqual((await s.ask({ id: NOW_ID, labels: LABELS })).asked, ["SLACK_BOT_TOKEN"]);
  const status = await s.status();
  assert.equal(overseerRowState(status, null)?.line, "Asks you \u00b7 SLACK_BOT_TOKEN", "the sidebar row asks");
  // The panel and the chat card read this one record (client/assistant-side.tsx, deps.workspace in index.client.tsx).
  const w = assistantAsksWorkspace(status)!;
  const [item, ...more] = needsYou(w as never);
  assert.equal(more.length, 0);
  assert.ok(item?.kind === "alert" && item.field?.secret, "with its masked field");
  assert.match(item.detail, /Asked by the Assistant\. Saved to .*SLACK_BOT_TOKEN on dev-box/);
  assert.deepEqual(await s.alerts.homeRows(), [], "never a Home-level row beside it");
  assert.deepEqual((await s.store.snapshot()).workspaces, [], "and never a workspace in the list");
});

test("Write saves the Assistant's file and tells it the path, never the value", async t => {
  const s = await setup(t);
  s.setLifetime("archive");
  await s.ask({ id: NOW_ID, labels: LABELS });
  const row = (await s.status()).alerts[0]!;
  const pressed = await s.alerts.act(SECRET_SOURCE, row.key, CANARY);
  assert.equal(pressed.ok, true, pressed.text);
  const ref = (await s.secrets.list())[0]!;
  assert.equal((await readFile(ref.path, "utf8")).trim(), CANARY);
  assert.equal((await stat(ref.path)).mode & 0o777, 0o600);
  assert.equal(ref.expiresAt - ref.createdAt, 30 * 24 * 60 * 60_000, "its record is never archived, so \"until archived\" is 30 days");
  assert.equal(s.told.length, 1);
  assert.equal(s.told[0]!.agentId, NOW_ID);
  assert.ok(s.told[0]!.text.includes(ref.path));
  assert.ok(!s.told[0]!.text.includes("workspace is archived"), "no workspace of its own to archive");
  await s.publish(); await s.store.flush(); await s.alerts.flush();
  assert.deepEqual((await s.status()).alerts, [], "the row leaves");
  const kept = await Promise.all(["state.json", "secret-requests.json", "attention.json"].map(f => readFile(join(s.data, f), "utf8").catch(() => "")));
  assert.ok(![pressed.text, s.told[0]!.text, ...kept].join("\n").includes(CANARY), "the value is in its file only");
});

test("only the Assistant that runs now gets through: another agent, its subagent and an earlier Assistant are refused", async t => {
  const s = await setup(t);
  await s.ask({ id: NOW_ID, labels: LABELS });
  await assert.rejects(s.ask({ id: "agent-other" }, "OTHER_KEY"), /Only the main agent or its assigned recovery agent has access/);
  await assert.rejects(s.ask({ id: "assistant-child", labels: { "paseo.parent-agent-id": NOW_ID } }, "OTHER_KEY"), /Only the main agent/);
  await assert.rejects(s.ask({ id: BEFORE_ID, labels: LABELS }, "OTHER_KEY"), /earlier one/);
  assert.equal((await s.store.snapshot()).assistant?.mainAgentId, NOW_ID, "an earlier Assistant never takes the record over");
  assert.equal((await s.requests.list()).length, 1);
  // With no Assistant running, a leftover one isn't it either.
  await assert.rejects(assistantCaller({ id: BEFORE_ID, labels: LABELS }, async () => null), /earlier one/);
});

test("its open request outlives the housekeeping and a restart; the Assistant that runs now gets the path", async t => {
  const s = await setup(t);
  await s.ask({ id: NOW_ID, labels: LABELS });
  const live = new Set(questionHolders(await s.store.snapshot()).map(w => w.id));
  assert.equal((await s.requests.sweep(id => live.has(id))).closed, 0);
  s.restart("assistant-next");
  assert.deepEqual((await s.ask({ id: "assistant-next", labels: LABELS })).open, ["SLACK_BOT_TOKEN"], "the same row, not a second one");
  const row = (await s.status()).alerts[0]!;
  assert.equal(row.agentId, "assistant-next");
  await s.alerts.act(SECRET_SOURCE, row.key, CANARY);
  assert.deepEqual(s.told.map(m => m.agentId), ["assistant-next"]);
});

test("the ask request_secrets tells it to end on is the secret's row, never a Done card beside the field", async t => {
  const s = await setup(t);
  await s.ask({ id: NOW_ID, labels: LABELS });
  const call = { kind: "action", ask: "Write SLACK_BOT_TOKEN" };
  const made = await s.store.mutateWorkspace(ASSISTANT_KEY, w => needsYouQuestions(w, NOW_ID, call, "work-around", Date.now(), null, null, { actionCard: true }));
  assert.deepEqual(made.questionIds, []);
  const w = assistantAsksWorkspace(await s.status())!;
  const block = needsYouBlock(needsYou(w as never), { ...call, questionIds: [], agentId: NOW_ID }, w as never);
  assert.equal(block.count, 1);
  // Any other action is still its own Done card.
  const other = await s.store.mutateWorkspace(ASSISTANT_KEY, w => needsYouQuestions(w, NOW_ID, { kind: "action", ask: "Sign in to the staging site" }, "work-around", Date.now(), null, null, { actionCard: true }));
  assert.deepEqual(other.createdIds, ["Q1"]);
});

test("a phone opens the Assistant's panel for a secret that waits alone, as for a question", async t => {
  const s = await setup(t);
  assert.equal(assistantOpen(await s.status()).length, 0);
  await s.ask({ id: NOW_ID, labels: LABELS });
  const status = await s.status();
  assert.equal(status.asks.length, 0);
  assert.equal(assistantOpen(status).length, 1);
  // The phone's branch and the row's words read the same helper, never the questions alone.
  const client = readFileSync(new URL("../client/open-assistant.ts", import.meta.url), "utf8");
  assert.match(client, /\} else if \(assistantOpen\(status\)\.length\) \{[\s\S]{0,250}panel\(workspaceId, client\)/);
  assert.ok(!/status\.asks/.test(client));
});

test("every tool the Assistant lists that acts on the caller's own workspace asks the one check", async () => {
  const { toolList, withOverseer } = await import("../server/mcp.mjs" as string) as { toolList(...a: unknown[]): [string, string, string][]; withOverseer(...a: unknown[]): [string, string, string][] };
  // Tools with a call of their own (the rest go through agent-act or overseer-act, which name their target), plus request_secrets.
  // tell_me_when only reads the PRs it names, wherever they are followed; without one the Assistant is asked which (tests/tell-me-when.test.ts).
  const own = withOverseer(toolList(false, false, true, true, true), true, true).filter(t => !["follow.agent-act", "follow.overseer-act", "local.find-action", "follow.tell-me-when"].includes(t[2])).map(t => t[0]).sort();
  assert.deepEqual(own, ["needs_you", "record_answer", "show_card", "withdraw_question"], "a new one: resolve the caller with server/assistant-caller.ts and add it here");
  const source = readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  const part = (from: string) => { const at = source.indexOf(from); assert.ok(at > 0, from); return source.slice(at, at + 1800); };
  for (const from of ["handle(rpc.needsYouRpc,", "handle(rpc.showRpc,", "const askSecrets = ", "const onOwnAsks = "]) assert.match(part(from), /assistant(?:Caller|Holder)\(\w+, currentAssistant/, from);
  for (const from of ["handle(rpc.recordAnswerRpc,", "handle(rpc.withdrawQuestionRpc,"]) assert.match(part(from).split("handle(")[1]!, /onOwnAsks\(agentId, paseo,/, from);
  assert.match(part("const tidySecrets = "), /new Set\(questionHolders\(/, "the housekeeping counts its record as live");
  assert.ok(!/isOverseerAgent\(/.test(source), "never by label alone: an earlier Assistant keeps its label");
});

test("a Reply on the Assistant's own secret goes to the Assistant that runs now, and the row says so", async t => {
  const s = await setup(t);
  await s.ask({ id: NOW_ID, labels: LABELS });
  const [item] = needsYou(assistantAsksWorkspace(await s.status()) as never);
  assert.ok(item?.kind === "alert" && !item.replied, "nobody replied yet");
  const sent: string[] = [];
  const reply = (running: string | null, words = "Why do you need it?") => sendReply({
    world: async () => ({ workspaces: questionHolders(await s.store.snapshot()), home: [], issues: [], items: w => liveNeedItems(w, Date.now()), assistant: running, alive: id => id === running, card: () => null }),
    look: async () => false, taken: async () => null, send: async to => { sent.push(to.agentId); return true; }, mutate: (id, work) => s.store.mutateWorkspace(id, work), markHome: async () => assert.fail("not a Home row"),
  }, { target: { workspaceId: ASSISTANT_KEY, key: item.key }, words, replyId: "r1" }, DEVELOPER);
  await assert.rejects(reply(null), /Assistant is off/);
  await assert.rejects(reply(NOW_ID, `SLACK_BOT_TOKEN=${CANARY}`), e => !String(e).includes(CANARY));
  assert.deepEqual(sent, []);
  // Restarted since it asked: the words go to the one that runs, not the one the record was made for.
  await reply("assistant-next");
  assert.deepEqual(sent, ["assistant-next"]);
  const [after, ...more] = needsYou(assistantAsksWorkspace(await s.status()) as never);
  assert.ok(after?.kind === "alert" && after.replied, "the row the app draws says You replied, and still waits");
  assert.equal(more.length, 0);
});
