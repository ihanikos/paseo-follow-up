// a-person-sets-who-a-line-answers: the Telegram and Slack lines answer whom a person sets in Settings. An agent's
// tools can't set it, and no answer to an agent has the one-time code or the link with it. Every name, id and code is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AgentActions, type AgentActionDeps } from "../server/agent-actions";
import { actionTools } from "../server/mcp.mjs";
import { TelegramChannel } from "../server/telegram";
import { personFor } from "../server/telegram-people";
import { slackActRpc, telegramActRpc } from "../shared/contracts";
import { fakeTelegram } from "./support/fake-telegram";
import { tempDir } from "./support/store-temp-dir";

const CODE = "K7QM2X";
const pairing = { code: CODE, link: `https://t.me/acme_bot?start=${CODE}`, expiresAt: 1, say: `Send ${CODE}` };
const STATUS: Record<string, object> = {
  telegram: { connected: true, bot: "@acme_bot", paired: [{ name: "Dana", at: 1 }], pairing, code: { state: "open", left: 3 }, dropped: 2 },
  slack: { connected: true, user: "U0DANA", code: { state: "open", code: CODE, expiresAt: 1, left: null }, dropped: 2 },
};
const lineOf = (method: string) => method.includes("telegram") ? "telegram" : "slack";

/** `grown`: a confirm's answer too long to go whole, so the agent gets what changed. */
function agent(grown = false) {
  const calls: { method: string; input: unknown }[] = [];
  const rpc = {
    validate: async (method: string, input: unknown) => (method === "follow.telegram-act" ? telegramActRpc : slackActRpc).input.parse(input),
    call: async (method: string, input: unknown) => { calls.push({ method, input }); return method.endsWith("-act") && grown ? { ...STATUS[lineOf(method)], long: Array.from({ length: 4000 }, (_, i) => `line ${i}`) } : STATUS[lineOf(method)]; },
  };
  const deps = { store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, prActions: {}, engine: {}, inbox: { noteAction: async () => undefined }, rpc } as unknown as AgentActionDeps;
  const actions = new AgentActions(deps);
  return { calls, run: (tool: string, args: Record<string, unknown>) => actions.run("a1", tool as never, args) as Promise<Record<string, unknown>> };
}

test("an agent reads that a code is open and where a person sees it, never the code", async () => {
  const a = agent();
  for (const [tool, name] of [["telegram_status", "Telegram"], ["slack_status", "Slack"]] as const) {
    const seen = await a.run(tool, {});
    assert.ok(!JSON.stringify(seen).includes(CODE), tool);
    assert.equal((seen.code as { state: string }).state, "open"); assert.match(String(seen.next), new RegExp(`Settings → Connections → ${name}`));
    assert.equal(seen.dropped, 2, "the rest is there");
  }
});

test("a change an agent makes says nothing of the code either: not its dry run, not its result, whole or cut", async () => {
  for (const [tool, args] of [["telegram_act", { action: "reactions", enable_reactions: true }], ["telegram_act", { action: "unpair", who: "Dana" }], ["slack_act", { action: "name", name: "alice" }]] as const) for (const grown of [false, true]) {
    const a = agent(grown), plan = await a.run(tool, args), done = await a.run(tool, { confirm: true, planId: plan.planId });
    assert.ok(a.calls.some(c => c.method.endsWith("-act")), `${tool} ran`);
    assert.ok(!JSON.stringify([plan, done]).includes(CODE), `${tool}, ${grown ? "cut" : "whole"}`);
  }
});

test("no agent's call sets whom a line answers: refused at the dry run, and not offered", async () => {
  const a = agent(), files = { app_token_file: "/a", bot_token_file: "/b" };
  for (const [tool, args] of [["telegram_act", { action: "pair" }], ["slack_act", { action: "code" }], ["slack_act", { action: "user", user: "U0DANA" }], ["slack_act", { action: "connect", ...files, user: "U0DANA" }]] as const) {
    await assert.rejects(a.run(tool, args), /./, JSON.stringify(args));
  }
  assert.deepEqual(a.calls, [], "nothing was asked or changed");
  const offered = (tool: string) => (actionTools as unknown as [string, string, string, Record<string, { enum?: string[] }>][]).find(t => t[0] === tool)!;
  assert.deepEqual(offered("telegram_act")[3].action!.enum, ["connect", "unpair", "disconnect", "redaction", "reactions", "questions"]);
  assert.deepEqual(offered("slack_act")[3].action!.enum, ["connect", "name", "disconnect"]); assert.ok(!("user" in offered("slack_act")[3]));
  // Settings' own calls keep them.
  assert.ok(telegramActRpc.input.parse({ action: "pair" })); assert.ok(slackActRpc.input.parse({ action: "code" })); assert.ok(slackActRpc.input.parse({ action: "user", user: "U0DANA" }));
});

test("no text sends an agent to an action that is gone: with nobody paired, telegram_send says where the developer pairs", async () => {
  assert.throws(() => personFor(undefined, []), /Settings → Connections → Telegram/);
  const gone = /telegram_act[\s`\\"'{:(]*(?:action[\s`\\"':]*)?pair\b|slack_act[\s`\\"'{:(]*(?:action[\s`\\"':]*)?(?:user|code)\b/;
  for (const old of ['telegram_act { action: \\"pair\\" } makes a code', "`slack_act` `code`", "slack_act { action: \"user\" }"]) assert.match(old, gone);
  assert.doesNotMatch("telegram_act { action: \"unpair\" }", gone);
  const root = join(import.meta.dirname, ".."), files = ["index.server.ts"];
  for (const dir of ["server", "shared", "skills", "docs"]) for (const f of await readdir(join(root, dir), { recursive: true })) if (/\.(ts|tsx|mjs|md)$/.test(f)) files.push(join(dir, f));
  assert.ok(files.length > 200, "the scan finds the sources");
  const named = (await Promise.all(files.map(async f => gone.test(await readFile(join(root, f), "utf8")) ? f : null))).filter(Boolean);
  assert.deepEqual(named, []);
});

test("a bot an agent connected has its first code open in Settings; with somebody paired, none opens by itself", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const root = await tempDir(t, "tg-person-"), secrets = join(root, "secrets"), file = join(secrets, "TELEGRAM_BOT_TOKEN");
  await mkdir(secrets, { recursive: true }); await writeFile(file, fake.token, { mode: 0o600 });
  const channel = new TelegramChannel({ directory: join(root, "telegram"), secretsDirectory: secrets, base: fake.base, onMessage: async () => undefined, log: () => undefined, poll: { timeoutS: 1, backoff: { min: 20, max: 100 } } });
  t.after(() => channel.stop());
  const first = await channel.connect(file);
  assert.equal(first.code?.state, "open"); assert.ok(first.pairing?.code);
  assert.equal((await channel.connect(file)).pairing?.code, first.pairing!.code, "connecting again keeps the open one");
  await channel.handle({ update_id: 1, message: { message_id: 1, date: 1_700_000_000, chat: { id: 7001, type: "private" }, from: { id: 7001, is_bot: false, first_name: "Dana" }, text: first.pairing!.code } } as never);
  const again = await channel.connect(file);
  assert.deepEqual([again.paired.length, again.pairing], [1, null]);
});

/** A connected bot with nobody paired, and the line's own steps to hold or fail. */
async function connected(t: { after(fn: () => unknown): void }) {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const root = await tempDir(t, "tg-first-"), secrets = join(root, "secrets"), file = join(secrets, "TELEGRAM_BOT_TOKEN"), logs: string[] = [];
  await mkdir(secrets, { recursive: true }); await writeFile(file, fake.token, { mode: 0o600 });
  const make = () => {
    const channel = new TelegramChannel({ directory: join(root, "telegram"), secretsDirectory: secrets, base: fake.base, onMessage: async () => undefined, log: l => logs.push(l), poll: { timeoutS: 1, backoff: { min: 20, max: 100 } } });
    t.after(() => channel.stop());
    return { channel, inner: channel as unknown as { save(p: { code?: unknown }): Promise<void>; firstCode(check: number): Promise<void> } };
  };
  return { make, file, logs };
}

// CodeRabbit on #1425 (review 6519114524).
test("a code that opens by itself never replaces the one Settings is just writing", async t => {
  const { make, file } = await connected(t);
  await make().channel.connect(file);
  const { channel, inner } = make(); // after a restart no code can be shown, so one may open by itself
  const save = inner.save.bind(channel); let codes = 0;
  inner.save = async p => { codes++; await save(p); };
  const [shown] = await Promise.all([channel.pair(), inner.firstCode(0)]);
  assert.equal(codes, 1, "only Settings' code was written");
  await channel.handle({ update_id: 1, message: { message_id: 1, date: 1_700_000_000, chat: { id: 7001, type: "private" }, from: { id: 7001, is_bot: false, first_name: "Dana" }, text: shown.pairing!.code } } as never);
  assert.equal((await channel.status()).paired.length, 1, "the code on screen still pairs");
});

test("a first code that can't be written isn't a failed connect: the bot is kept and Settings can make a code", async t => {
  const { make, file, logs } = await connected(t);
  const { channel, inner } = make(), save = inner.save.bind(channel);
  inner.save = async p => { if (p.code) throw new Error("disk full"); await save(p); };
  const status = await channel.connect(file);
  assert.deepEqual([status.connected, status.pairing], [true, null]);
  assert.ok(logs.some(l => /first code wasn't written \(disk full\)/.test(l)));
  inner.save = save;
  assert.ok((await channel.pair()).pairing?.code);
});
