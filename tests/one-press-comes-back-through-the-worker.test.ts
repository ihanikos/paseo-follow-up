import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ASSISTANT_KEY } from "../shared/model";
import { fakeSlack, FAKE_DEVELOPER, FAKE_TEAM, pressPayload } from "./support/fake-slack";
import { fakeTelegram } from "./support/fake-telegram";
import { fakeServer, hangingHost, HUNG_TOOLS } from "./support/hanging-host";
import { until } from "./support/until";

/**
 * a-press-runs-its-plan. A card of the Assistant's that comes back after its start in chat came to nothing goes where
 * its last message is, through the real worker (index.server.ts): Slack or Telegram, in the same chat and thread,
 * though nobody asked anything on that line and Telegram's questions setting is off. A card that never went to a line
 * stays in Paseo. Local stand-ins for both lines; every name, id and token is invented.
 */
test("a card that comes back goes where its last message is: Slack, Telegram, or nowhere", { timeout: 120_000 }, async t => {
  // First: the worker's folder is read as its files load, and the fixture's are the worker's own.
  const host = await hangingHost();
  const { heldFixture } = await import("./support/held-plans");
  // Three cards, each being started in chat as the worker dies: nothing was recorded, so each comes back.
  const f = await heldFixture(t), ids: string[] = [], works = ["Refunds column", "Footer pass", "Search box"].map(title => ({ title, task: `${title}: the small one.`, project: "acme/app" }));
  for (const work of works) ids.push(await f.card(`Start on "${work.title}"?`, [{ label: "Yes", approves: [(await f.plan(work)).askPlanId!] }, { label: "Leave it" }]));
  const cards = await Promise.all(ids.map(id => f.question(id)));

  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const sl = await fakeSlack(), tg = await fakeTelegram();
  Object.assign(process.env, { PASEO_DAEMON_URL: "ws://127.0.0.1:9/ws", FOLLOW_UP_SLACK_API: sl.base, FOLLOW_UP_TELEGRAM_API: tg.base });
  const [{ default: contribute }, { ChannelDecisions, TelegramDecisions }, { slackText }, { appKey }] = await Promise.all([import("../index.server"), import("../server/telegram-decisions"), import("../server/slack-text"), import("../server/slack-socket")]);

  // The first went to Telegram and then to Slack, in the thread the developer wrote in; the second to Telegram; the third to neither.
  const DM = "D0ACMEDM01", ROOT = "1700000001.000200", app = appKey(sl.appToken), common = { cards: async () => [], name: async () => "Assistant", edit: async () => undefined, answer: async () => undefined };
  for (const line of ["telegram", "slack"]) await mkdir(join(host.directory, line), { recursive: true });
  let at = Date.now() - 60_000;
  const slack = new ChannelDecisions<string>({ ...common, directory: join(host.directory, "slack"), channel: "slack", text: slackText, bot: async () => app, now: () => at, threadOf: (route, ts) => route.replyTo ?? ts, send: async () => "1700000002.000100" });
  let n = 40; const telegram = new TelegramDecisions({ ...common, directory: join(host.directory, "telegram"), bot: async () => String(tg.bot.id), now: () => at, send: async () => ++n });
  for (const q of cards.slice(0, 2)) await telegram.forward({ chatId: 7, bot: String(tg.bot.id) }, "a1", ASSISTANT_KEY, q);
  at += 1_500;
  await slack.forward({ chatId: DM, bot: app, replyTo: ROOT }, "a1", ASSISTANT_KEY, cards[0]!);

  void f.held.stallNext();
  for (const work of works) { f.typed(`yes, start a new workspace for ${work.title}`); void f.confirm((await f.plan(work)).planId ?? "").catch(() => undefined); await until(async () => !!(await f.question(ids[works.indexOf(work)]!)).closed, "the start in chat has its card"); }
  await f.parts.store.flush();
  for (const file of ["state.json", "overseer.json"]) await copyFile(join(f.root, file), join(host.directory, file));
  const saved: Record<string, string> = {
    "telegram/token": tg.token, "telegram/settings.json": JSON.stringify({ version: 1, redaction: { enable_redaction: true, rules: [] }, reactions: false, questions: false }),
    "telegram/pairing.json": JSON.stringify({ version: 1, bot: { id: tg.bot.id, username: tg.bot.username, key: "k" }, paired: [{ userId: 7, chatId: 7, name: "Dana", at: 1 }], code: null }),
    "slack/app-token": sl.appToken, "slack/bot-token": sl.botToken, "slack/line.json": JSON.stringify({ version: 1, team: { id: FAKE_TEAM.id, name: FAKE_TEAM.name }, user: FAKE_DEVELOPER, bot: { userId: "U0ACMEB0T1", key: app } }),
    "slack/inbound.json": JSON.stringify({ version: 1, dm: DM, app, member: FAKE_DEVELOPER, items: [], batches: [], lastAt: 0, seen: [], delivered: [], threads: [], sent: [], last: { root: "1700000009.000200", ts: "1700000009.000200" } }),
  };
  for (const [file, text] of Object.entries(saved)) await writeFile(join(host.directory, file), text);

  const { server } = fakeServer(), settings = server.registerSettings;
  server.registerSettings = definition => { const s = settings(definition); return { ...s, read: async () => { const now = await s.read(); return "enable_inbox" in (now.values as object) ? { ...now, values: { ...now.values as object, enable_slack: true } } : now; } }; };
  const stop = contribute(server as never) as unknown as () => Promise<void>; // In this order: the worker lets go of its lines before they are gone.
  t.after(async () => { await stop(); await Promise.all([sl.close(), tg.close(), host.close()]); });

  const posted = () => sl.calls.filter(c => c.method === "chat.postMessage"), told = () => tg.sent.filter(m => /Footer pass|Refunds column|Search box/.test(m.text));
  await until(() => posted().length > 0 && told().length > 0, "both cards went out again", 60_000);
  const card = posted()[0]!.body;
  assert.deepEqual([card.channel, card.thread_ts], [DM, ROOT], "in the thread its last message is in, not the newest one");
  assert.match(JSON.stringify(card), /The start in chat failed: Follow-up restarted before it began\./);
  assert.match(JSON.stringify(card), /Refunds column/);
  assert.match(told()[0]!.text, /The start in chat failed: Follow-up restarted before it began\.[\s\S]*Footer pass/);

  // Its buttons work, and nothing else went anywhere.
  const value = JSON.stringify(card).match(/qa:[a-z0-9]+:B/)![0];
  sl.push("interactive", pressPayload(value, { channel: DM, ts: "1700000001.000100" }));
  await until(() => sl.calls.some(c => c.method === "chat.update" && /You chose \*B\. Leave it\*/.test(JSON.stringify(c.body))), "the press was taken", 60_000);
  assert.equal(posted().filter(c => /Start 1 workspace/.test(JSON.stringify(c.body))).length, 1, "once on Slack");
  assert.equal(told().length, 1, "once on Telegram");
  // The cards come back in any order. When another one's save is first, the line still sees this card closed, and its old message says that.
  const old = () => sl.calls.filter(c => c.method === "chat.update" && c.body.ts === "1700000002.000100");
  await until(() => old().length > 0, "the old message is updated", 60_000);
  assert.match(String(old().at(-1)!.body.text), /(sent again as it is now|Closed in Paseo)\.$/, "it says that nothing is done from there");
  assert.doesNotMatch(JSON.stringify(old().at(-1)!.body), /qa:/, "and has no buttons");
  assert.doesNotMatch(JSON.stringify([posted(), told()]), /Search box/, "never on a line: it stays in Paseo");
});
