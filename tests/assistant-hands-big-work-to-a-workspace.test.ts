import { typedId } from "./support/typed";
import { rm, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { Overseer, type OverseerPaseo } from "../server/overseer";
import { askersChat, keptChat } from "../server/telegram-people";
import { Handoffs, HANDOFFS_FILE } from "../server/handoffs";
import { asksForWork } from "../shared/overseer";
import { channelInput } from "../shared/channel";
import { BUILTIN_ACTIONS, HANDOFF_ACTION, HANDOFF_LINE, actionsFor, renderAction } from "../shared/dispatch";
import { handoffReport, workspaceLink } from "../shared/handoff";
import { messageSender } from "../shared/message-sender";
import { noticeOrigin } from "../shared/relay";
import { assistantSubagentNudge, startsSubagent } from "../shared/agent-text.mjs";
import { shipped } from "./support/shipped";
import { hookEnv } from "./support/hook-env";
import type { State } from "../shared/model";

// Invariant assistant-hands-big-work-to-a-workspace: work that needs subagents, code or a long run goes from the
// Assistant to a new followed workspace with its own main agent (start_workspace pr=false), never to the Assistant's
// own subagents; the developer hears where it went, and when it finishes or asks, where they asked. Invented data only.

const NOW = Date.parse("2026-11-23T09:00:00.000Z");

test("asksForWork: an instruction is a request; a question, a no and the channel's envelope aren't", () => {
  assert.equal(asksForWork("Go over all my workspaces and archive the finished ones"), true);
  assert.equal(asksForWork("can you clean up the stale branches in acme-app?"), true);
  assert.equal(asksForWork("what needs me?"), false);
  assert.equal(asksForWork("is the export done?"), false);
  assert.equal(asksForWork("don't touch the release workspaces"), false);
  assert.equal(asksForWork("thanks"), false);
  assert.equal(asksForWork("ok"), false);
  // A Telegram message: the developer's words count, never the header or the reply line Follow-up wraps them in.
  assert.equal(asksForWork(channelInput({ channel: "telegram", name: "", items: [{ kind: "text", text: "what needs me?", at: NOW }] })), false);
  assert.equal(asksForWork(channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "sort out every workspace that waits on review", at: NOW }] })), true);
});

test("New's hidden Do the work action: no PR line, the handoff's line, offered only when picked", () => {
  const task = BUILTIN_ACTIONS.find(a => a.id === HANDOFF_ACTION)!;
  assert.equal(task.hidden, true);
  assert.ok(!actionsFor(BUILTIN_ACTIONS, "text").some(a => a.id === HANDOFF_ACTION), "never one of New's buttons by default");
  const prompt = renderAction(task, { title: "Archive finished workspaces", url: "", key: "", body: "Archive finished workspaces", words: "Archive finished workspaces", kind: "task", team: "", repo: "acme-app", base: "main", branch: "archive-finished", why: "" });
  assert.ok(prompt.includes(HANDOFF_LINE));
  assert.doesNotMatch(prompt, /open a PR from/);
});

async function fixture(t: { after(fn: () => unknown): void }, over: Record<string, unknown> = {}) {
  const dir = await tempDir(t, "handoff-");
  let tail: unknown[] = [];
  let n = 0;
  const created: { prompt: string }[] = [];
  const agents: Record<string, { workspaceId: string }> = {};
  const paseo: OverseerPaseo = {
    workspaces: {
      async create() { const id = `w${++n}`; return { id, agents: { async create(o: { prompt: string }) { created.push(o); const aid = `a${n}`; agents[aid] = { workspaceId: id }; return { id: aid }; } } }; },
      ref: () => ({ refresh: async () => ({ archivedAt: null }) }),
    },
    agents: { ref: (id: string) => ({
      refresh: async () => agents[id] ? { agent: { id, workspaceId: agents[id].workspaceId, status: "idle", archivedAt: null, title: "Assistant", activeTurn: null } } : null,
      send: async () => undefined,
      timeline: { refetch: async () => ({ entries: tail.map((item, i) => ({ seqStart: i, item })) }) },
    }) },
    projects: { list: async () => ({ entries: [{ projectId: "p", projectName: "acme-app" }] }) },
  } as unknown as OverseerPaseo;
  const inbox = { async list() { return { rows: [] }; }, async brief() { return null; }, async noteDelivery() {} };
  const started: unknown[] = [];
  const overseer = new Overseer({ directory: dir, store: { snapshot: async () => ({ version: 1, workspaces: [] }) as unknown as State }, inbox, priorities: { read: async () => [] }, enabled: async () => true,
    provider: "demo/claude", now: () => NOW, tight: async () => false, workspaces: async () => [], handoffs: { started: async (x: unknown) => { started.push(x); } }, ...over } as never);
  await overseer.start(paseo);
  const ov = (await overseer.state()).agentId!;
  const typed = (text: string) => { tail = [{ type: "user_message", messageId: typedId(), text }]; };
  const start = async (args: Record<string, unknown>) => await overseer.act(paseo, ov, "start_workspace", { project: "acme-app", ...args }) as { planId: string | null; blockers: string[]; plan: { firstMessage: string } };
  const confirm = async (planId: string) => await overseer.act(paseo, ov, "start_workspace", { confirm: true, planId }) as { started: boolean; note?: string };
  return { typed, start, confirm, started, created };
}

test("the developer's request is the go-ahead for a handoff, and only for one", async t => {
  const f = await fixture(t);
  f.typed("Clean up all my workspaces and archive the finished ones");
  const job = { task: "Go over every workspace; archive the finished ones. Found 3 candidates in workstreams (group quiet)." };
  // As Create PR, work with no key still needs a start request ("start a workspace for it").
  assert.ok((await f.start(job)).blockers.length, "a PR start isn't approved by a request for the job alone");
  const plan = await f.start({ ...job, pr: false });
  assert.deepEqual(plan.blockers, []);
  assert.ok(plan.plan.firstMessage.includes(HANDOFF_LINE), "the new main agent is told how to run the job");
  const out = await f.confirm(plan.planId!);
  assert.equal(out.started, true);
  assert.match(out.note!, /in this chat/);
  assert.match(out.note!, /Don't start subagents/);
  assert.deepEqual(f.started, [{ workspaceId: "w2", agentId: "a2", title: (f.started[0] as { title: string }).title, origin: null }]);
  // A question is not a request: nothing is handed over.
  f.typed("what needs me?");
  assert.match((await f.start({ ...job, pr: false })).blockers.join(" "), /Nothing the developer asked for covers this work/);
});

test("a handoff asked on Slack is told on Slack", async t => {
  const f = await fixture(t);
  f.typed(channelInput({ channel: "slack", name: "", items: [{ kind: "text", text: "go through the review queue and nudge the stale ones", at: NOW, thread: { id: "1700000001.000100", words: "", posts: [] } }] }));
  const plan = await f.start({ task: "Go through the review queue; nudge the stale ones.", pr: false });
  assert.deepEqual(plan.blockers, []);
  const out = await f.confirm(plan.planId!);
  assert.match(out.note!, /on Slack with slack_send and thread "1700000001\.000100"/);
  assert.deepEqual((f.started[0] as { origin: unknown }).origin, { channel: "slack", thread: "1700000001.000100" });
  const report = handoffReport({ name: "acme review queue", link: null, origin: { channel: "slack", thread: "1700000001.000100" }, event: { kind: "done", summary: "yes, start ACME-12" } });
  assert.deepEqual(noticeOrigin(report), { channel: "slack", thread: "1700000001.000100" }, "what the Assistant asks an agent about it goes back there");
  assert.equal(messageSender(report).kind, "follow-up", "never the developer's own message, whatever the workspace said");
});

test("a handoff asked on Telegram keeps whose message it was, and what it says about the work goes with it (a-line-answers-the-person-who-asked)", async t => {
  const text = channelInput({ channel: "telegram", name: "Dana", items: [{ kind: "text", text: "go through the review queue and nudge the stale ones", at: NOW }] }), asked: unknown[] = [];
  const f = await fixture(t, { asker: async (channel: string, prompt: string) => { asked.push([channel, prompt]); return "7001"; } });
  f.typed(text);
  const plan = await f.start({ task: "Go through the review queue; nudge the stale ones.", pr: false });
  const out = await f.confirm(plan.planId!);
  assert.deepEqual([(f.started[0] as { origin: unknown }).origin, asked[0]], [{ channel: "telegram", chat: "7001" }, ["telegram", text]]);
  assert.doesNotMatch(out.note!, /7001/, "never printed");
  const told: unknown[] = [], h = new Handoffs({ directory: await tempDir(t, "handoffs-"), now: () => NOW, tell: async (_text, key, chat) => { told.push([key, chat]); }, link: async () => null, name: async () => "Review queue" });
  await h.started({ workspaceId: "ws-9", title: "Review queue", origin: { channel: "telegram", chat: "7001" } }); await h.started({ workspaceId: "ws-10", title: "Old one", origin: { channel: "telegram" } });
  await h.started({ workspaceId: "ws-11", title: "Nobody known", origin: { channel: "telegram", chat: null } });
  assert.deepEqual(told, [["handoff:ws-9:started", "7001"], ["handoff:ws-10:started", undefined], ["handoff:ws-11:started", null]]);
});

test("a handoff keeps that several people were there and nobody knows who asked, so it never becomes the one who is left", async t => {
  const text = channelInput({ channel: "telegram", name: "Dana", items: [{ kind: "text", text: "go through the review queue and nudge the stale ones", at: NOW }] });
  const [dana, sam] = [7001, 7002].map(id => ({ userId: id, chatId: id, name: id === 7001 ? "Dana" : "Sam", at: 1 }));
  for (const [asker, kept, left] of [[null, { channel: "telegram", chat: null }, null], [undefined, { channel: "telegram" }, 7002]] as const) {
    const f = await fixture(t, { asker: async () => asker });
    f.typed(text);
    await f.confirm((await f.start({ task: "Go through the review queue; nudge the stale ones.", pr: false })).planId!);
    const { origin } = f.started[0] as { origin: { channel: "telegram"; chat?: string | null } };
    assert.deepEqual(origin, kept);
    const directory = await tempDir(t, "handoffs-"), make = () => new Handoffs({ directory, now: () => NOW, tell: async () => undefined, link: async () => null, name: async () => "Review queue" });
    await make().started({ workspaceId: "ws-9", title: "Review queue", origin });
    const after = await make().originOf("ws-9");
    assert.equal(keptChat(after!.chat, [sam!]), left, "Dana left before the first decision; after a restart too");
    assert.equal(askersChat(after!.chat, [sam!]), left, "and what the notice says");
    assert.equal(keptChat(after!.chat, [dana!, sam!]), null);
  }
});

test("Handoffs: the Assistant hears of the start, each new ask and the Done once, with the link; nothing is copied", async t => {
  const dir = await tempDir(t, "handoffs-");
  const told: { text: string; key: string }[] = [];
  const keys = new Set<string>();
  const make = () => new Handoffs({ directory: dir, now: () => NOW,
    tell: async (text, key) => { if (keys.has(key)) return; keys.add(key); told.push({ text, key }); },
    link: async id => workspaceLink("srv-demo", id), name: async id => id === "ws-9" ? "Archive finished workspaces" : "" });
  const h = make();
  await h.started({ dispatchId: "d-1", title: "Archive finished workspaces", origin: { channel: "telegram" } });
  assert.equal(told.length, 0, "nothing to say before the workspace exists");
  await h.created({ dispatchId: "d-1", workspaceId: "ws-9", agentId: "ag-9" });
  assert.match(told[0].text, /Archive finished workspaces \(https:\/\/app\.paseo\.sh\/h\/srv-demo\/workspace\/ws-9\) started/);
  assert.match(told[0].text, /on Telegram with telegram_send/);
  await h.asked("ws-9", [{ id: "Q1", title: "Archive the two with open PRs too?" }]);
  await h.asked("ws-9", [{ id: "Q1", title: "Archive the two with open PRs too?" }]);
  await h.asked("ws-other", [{ id: "Q1", title: "Not ours" }]);
  assert.equal(told.filter(x => /asks the developer/.test(x.text)).length, 1, "one message per ask, none for other workspaces");
  assert.match(told[1].text, /Needs you; tell the developer .* Don't answer it yourself/);
  assert.deepEqual(await h.originOf("ws-9"), { channel: "telegram" }, "its decisions go where the work was asked for");
  assert.equal(await h.originOf("ws-other"), null);
  // A new worker reads the file: the Done is told once, and the start isn't told again.
  const again = make();
  await again.done("ws-9", "Archived 7 workspaces; 2 with open PRs left for you.");
  await again.created({ dispatchId: "d-1", workspaceId: "ws-9", agentId: "ag-9" });
  assert.equal(told.length, 3);
  assert.match(told[2].text, /is done: Archived 7 workspaces/);
  const file = JSON.parse(await readFile(join(dir, HANDOFFS_FILE), "utf8"));
  assert.deepEqual(file.handoffs[0].told, ["started", "ask:Q1", "done:1"]);
});

test("workspaceLink follows Paseo's route, and is null without a server id", () => {
  assert.equal(workspaceLink("srv-demo", "ws-1"), "https://app.paseo.sh/h/srv-demo/workspace/ws-1");
  assert.equal(workspaceLink("srv-demo", "/tmp/acme app"), `https://app.paseo.sh/h/srv-demo/workspace/b64_${Buffer.from("/tmp/acme app").toString("base64url")}`);
  assert.equal(workspaceLink(null, "ws-1"), null);
  assert.doesNotMatch(handoffReport({ name: "acme", link: null, origin: null, event: { kind: "done", summary: null } }), /\(null\)/);
});

test("a subagent the Assistant starts anyway gets one plain nudge toward a workspace, not a block", async t => {
  assert.equal(startsSubagent("Agent", {}), true);
  assert.equal(startsSubagent("mcp__paseo__create_agent", {}), true);
  assert.equal(startsSubagent("Bash", { command: "paseo run --mode bypassPermissions 'go'" }), true);
  assert.equal(startsSubagent("Bash", { command: "ls ~/paseo" }), false);
  assert.equal(startsSubagent("Read", {}), false);
  const dir = await tempDir(t, "handoff-hook-");
  await writeFile(join(dir, "agent-hook.mjs"), shipped("agent-hook.mjs"));
  await writeFile(join(dir, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 60_000, clientEntry: "/x" }));
  await mkdir(join(dir, "hook-state"), { recursive: true });
  const run = (event: object) => new Promise<string>(resolve => {
    const p = spawn(process.execPath, [join(dir, "agent-hook.mjs")], { env: hookEnv({ FOLLOW_UP_HOOK_IMPORT: "", PASEO_AGENT_ID: "ov", FOLLOW_UP_OVERSEER: "1", FOLLOW_UP_BRIEF: "claude" }) });
    let out = ""; p.stdout.on("data", d => { out += d; }); p.on("close", () => resolve(out)); p.stdin.end(JSON.stringify(event));
  });
  assert.equal(await run({ hook_event_name: "PostToolUse", session_id: "s", tool_name: "Read", tool_input: { file_path: "x" } }), "");
  const nudged = JSON.parse(await run({ hook_event_name: "PostToolUse", session_id: "s", tool_name: "Agent", tool_input: { prompt: "go" } }));
  assert.equal(nudged.hookSpecificOutput.additionalContext, assistantSubagentNudge);
  assert.equal(await run({ hook_event_name: "PostToolUse", session_id: "s", tool_name: "Agent", tool_input: { prompt: "again" } }), "", "once, not on every call");
});

void rm;
