import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CODE_TRIES, CODE_TTL_MS, codeIn, HINT_EVERY_MS, redactWithin, TelegramChannel, TOKEN_FILE, type InboundMessage } from "../server/telegram";
import { redactionRuleSchema, riskyPattern } from "../shared/channel";
import { fakeTelegram, type FakeTelegram } from "./support/fake-telegram";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

const DANA = 7001, MALLORY = 6666;
const HERE = "In Paseo, open Follow-up's settings (Connections, Telegram)";
const ASK = `Send me the code Follow-up shows you in Paseo. No code yet? ${HERE} and get one there.`;
const msg = (text: string, from = DANA, extra: Record<string, unknown> = {}) => ({ message: { message_id: Math.floor(Math.random() * 1e6), date: 1_700_000_000, chat: { id: from, type: "private" as const }, from: { id: from, is_bot: false, first_name: from === DANA ? "Dana" : "Mallory" }, text, ...extra } });

async function setup(t: { after(fn: () => unknown): void }, fake: FakeTelegram, token = fake.token) {
  const root = await tempDir(t, "tg-pair-");
  const secrets = join(root, "secrets");
  await mkdir(join(secrets, "s1"), { recursive: true });
  const secretFile = join(secrets, "s1", "TELEGRAM_BOT_TOKEN");
  await writeFile(secretFile, token + "\n", { mode: 0o600 });
  const got: InboundMessage[] = [];
  const logs: string[] = [];
  const channel = new TelegramChannel({ directory: join(root, "telegram"), secretsDirectory: secrets, base: fake.base, onMessage: async m => { got.push(m); }, log: l => logs.push(l), poll: { timeoutS: 1, backoff: { min: 20, max: 100 } } });
  channel.start();
  t.after(() => channel.stop());
  return { root, secrets, secretFile, channel, got, logs };
}

test("telegram pairing: connect keeps a 0600 copy of the token and never returns it", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const { root, secretFile, channel } = await setup(t, fake);
  assert.equal((await channel.status()).connected, false);
  const status = await channel.connect(secretFile);
  assert.equal(status.connected, true);
  assert.equal(status.bot, "@acme_assistant_bot");
  assert.ok(!JSON.stringify(status).includes(fake.token), "status never carries the token");
  const kept = join(root, "telegram", TOKEN_FILE);
  assert.equal((await stat(kept)).mode & 0o777, 0o600);
  assert.equal((await readFile(kept, "utf8")).trim(), fake.token);
  const pairing = await readFile(join(root, "telegram", "pairing.json"), "utf8");
  assert.ok(!pairing.includes(fake.token), "pairing.json never holds the token");
  await until(() => fake.open() === 1, "polling started");
});

test("telegram pairing: connect reads only a token-shaped file under the secrets folder", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const { root, secrets, channel } = await setup(t, fake);
  const outside = join(root, "elsewhere.txt");
  await writeFile(outside, fake.token);
  await assert.rejects(channel.connect(outside), /secrets folder/);
  const link = join(secrets, "s1", "LINK");
  await symlink(outside, link);
  await assert.rejects(channel.connect(link), /secrets folder/, "a link out of the folder is refused");
  const notToken = join(secrets, "s1", "OTHER");
  await writeFile(notToken, "hello");
  await assert.rejects(channel.connect(notToken), /doesn't look like a bot token/);
  assert.equal((await channel.status()).connected, false);
});

test("telegram pairing: a refused token isn't kept, and the error never shows it", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const wrong = "1234:abcdefghijklmnopqrstuvwxyz0123456789";
  const { root, secretFile, channel } = await setup(t, fake, wrong);
  const error = await channel.connect(secretFile).then(() => null, (e: Error) => e);
  assert.match(String(error?.message), /didn't accept that token/);
  assert.ok(!String(error?.message).includes(wrong));
  await assert.rejects(stat(join(root, "telegram", TOKEN_FILE)));
});

test("telegram pairing: the one-time code pairs its sender; once someone is paired, strangers are dropped and counted, never answered", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const { secretFile, channel, got } = await setup(t, fake);
  await channel.connect(secretFile);
  await until(() => fake.open() === 1);
  fake.push(msg("hi, who is this?", MALLORY));
  await until(async () => (await channel.status()).dropped === 1);
  await until(() => fake.sent.length === 1, "nobody is paired yet: the bot says what to send");
  assert.equal(fake.sent[0].text, ASK);
  const { pairing } = await channel.pair();
  assert.ok(pairing?.code && pairing.link === `https://t.me/acme_assistant_bot?start=${pairing.code}`);
  fake.push(msg(`/start ${pairing.code}`));
  await until(async () => (await channel.status()).paired.length === 1);
  const status = await channel.status();
  assert.deepEqual(status.paired.map(p => p.name), ["Dana"]);
  assert.equal(status.pairing, null, "a used code is gone");
  await until(() => fake.sent.length === 2, "the pairing reply");
  assert.deepEqual(fake.sent.map(m => m.chat.id), [MALLORY, DANA]);
  fake.push(msg("ship the fix", DANA));
  fake.push(msg(pairing.code, MALLORY));
  fake.push(msg("hello?", MALLORY));
  await until(() => got.length === 1);
  await until(async () => (await channel.status()).dropped === 3, "a reused code pairs nobody");
  assert.equal(got[0].message.text, "ship the fix");
  assert.equal(got[0].channel, "telegram");
  assert.equal((await channel.status()).paired.length, 1);
  assert.equal(fake.sent.length, 2, "a bot in use, with no code waiting, never answers strangers");
});

test("telegram pairing: group chats, bots and expired or guessed codes never pair", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const { secretFile, channel } = await setup(t, fake);
  await channel.connect(secretFile);
  const { pairing } = await channel.pair();
  fake.push({ message: { ...msg(pairing!.code).message, chat: { id: -100, type: "group" } } });
  fake.push({ message: { ...msg(pairing!.code).message, from: { id: 9, is_bot: true, first_name: "Other bot" } } });
  // Five wrong guesses void the code, so the right one after them fails too.
  for (let i = 0; i < CODE_TRIES; i++) fake.push(msg("ZZZZZZ", MALLORY));
  fake.push(msg(pairing!.code, MALLORY));
  await until(async () => (await channel.status()).dropped === CODE_TRIES + 3);
  assert.equal((await channel.status()).paired.length, 0);
});

test("telegram pairing: another bot resets pairing; disconnect deletes the token and stops polling", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const { root, secrets, secretFile, channel } = await setup(t, fake);
  await channel.connect(secretFile);
  const { pairing } = await channel.pair();
  fake.push(msg(pairing!.code));
  await until(async () => (await channel.status()).paired.length === 1);
  // The same bot again keeps pairing.
  await channel.connect(secretFile);
  assert.equal((await channel.status()).paired.length, 1);
  // Another bot (a new token) resets it.
  const other = await fakeTelegram({ token: "5151:another-fake-token-for-the-tests-xyz", bot: { id: 5151, is_bot: true, first_name: "Other", username: "acme_other_bot" } });
  t.after(() => other.close());
  const second = new TelegramChannel({ directory: join(root, "telegram"), secretsDirectory: secrets, base: other.base, poll: { timeoutS: 1 } });
  const otherFile = join(secrets, "s1", "OTHER_TOKEN");
  await writeFile(otherFile, other.token);
  await channel.stop();
  const status = await second.connect(otherFile);
  assert.equal(status.bot, "@acme_other_bot");
  assert.equal(status.paired.length, 0, "pairing resets when the bot changes");
  const off = await second.disconnect();
  assert.deepEqual([off.connected, off.bot, off.paired.length], [false, null, 0]);
  await assert.rejects(stat(join(root, "telegram", TOKEN_FILE)), "the kept copy is deleted");
  await second.stop();
});

test("telegram pairing: the code is read the way people type it", () => {
  assert.equal(codeIn("/start K7M2QX"), "K7M2QX");
  assert.equal(codeIn("/start@acme_assistant_bot k7m2qx"), "K7M2QX");
  assert.equal(codeIn("k7m-2qx"), "K7M2QX");
  assert.equal(codeIn("hello there"), null);
  assert.equal(codeIn("K7M2Q0"), null, "0 isn't in the alphabet");
});

test("telegram token: only the channel reads the kept copy; sync, transfer and reports never touch telegram/", async () => {
  const { readdir } = await import("node:fs/promises");
  const files = ["index.server.ts", ...(await readdir("server")).filter(f => /\.(ts|mjs)$/.test(f)).map(f => `server/${f}`),
    ...(await readdir("server/report-issue")).map(f => `server/report-issue/${f}`), ...(await readdir("shared")).filter(f => /\.(ts|mjs)$/.test(f)).map(f => `shared/${f}`)];
  const readers: string[] = [];
  for (const f of files) {
    const text = await readFile(f, "utf8");
    if (/TOKEN_FILE|telegram\/token|"token"\)/.test(text) && /telegram/i.test(text)) readers.push(f);
  }
  assert.deepEqual(readers.sort(), ["server/telegram.ts"], "only the channel names the kept token");
  for (const f of ["server/settings-sync.ts", "shared/settings-sync.ts", "shared/workspace-transfer.ts", "server/report-issue-adapter.ts", "server/report-send.ts", "server/report-local.ts", ...(await readdir("server/report-issue")).map(f => `server/report-issue/${f}`)]) {
    assert.ok(!/telegram/i.test(await readFile(f, "utf8")), `${f} never reads the Telegram folder`);
  }
});

test("telegram redaction: off by default, the token always cut out, rules apply only while on and survive a restart and disconnect", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const { root, secrets, secretFile, channel } = await setup(t, fake);
  await channel.connect(secretFile);
  const before = await channel.status();
  assert.deepEqual(before.redaction, { enable_redaction: false, rules: [] }, "off, no rules, no exclusions by default");
  assert.match(before.privacy, /cloud chats, not end-to-end encrypted/);
  // Off: the words go as written, but the token never does.
  assert.equal(await channel.outgoing(`ticket ACME-42 is done; token ${fake.token}`, "plain"), "ticket ACME-42 is done; token <token>");
  await assert.rejects(channel.setRedaction({ rules: [{ pattern: "(", replace: "x" }] }), "a broken pattern is refused, nothing kept");
  await channel.setRedaction({ enable_redaction: true, rules: [{ pattern: "ACME-\\d+", replace: "[issue]" }, { pattern: "dana@example\\.com", ignoreCase: true }] });
  assert.equal(await channel.outgoing("ACME-42 for DANA@example.com", "html"), "[issue] for [redacted]");
  // Kept server side: a new channel on the same folder reads it back, and disconnect keeps it.
  const again = new TelegramChannel({ directory: join(root, "telegram"), secretsDirectory: secrets, base: fake.base });
  assert.equal((await again.redaction()).rules.length, 2);
  await channel.disconnect();
  assert.equal((await channel.status()).redaction.enable_redaction, true);
  await channel.setRedaction({ enable_redaction: false });
  assert.equal(await channel.outgoing("ACME-42", "html"), "ACME-42", "off again: rules kept, not applied");
  assert.equal((await channel.redaction()).rules.length, 2);
});

test("telegram redaction (1063, #1032): rules match the text the developer reads, not the HTML that carries it", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const { secretFile, channel } = await setup(t, fake);
  await channel.connect(secretFile);
  await channel.setRedaction({ enable_redaction: true, rules: [{ pattern: "ACME-\\d+", replace: "[issue]" }, { pattern: "R&D", replace: "[team]" }, { pattern: "BETA-(\\d+)", replace: "[beta $1]" }] });
  // An entity renders as its character: the rule sees ACME-42, R&D.
  assert.equal(await channel.outgoing("ticket ACME-&#52;2 ships", "html"), "ticket [issue] ships");
  assert.equal(await channel.outgoing("ticket ACME-&#x34;2 ships", "html"), "ticket [issue] ships");
  assert.equal(await channel.outgoing("R&amp;D signed off", "html"), "[team] signed off");
  // Markup inside a match doesn't split it; the tags stay balanced, the replacement goes where the match began.
  assert.equal(await channel.outgoing("<b>ACME</b>-42 is next", "html"), "<b>[issue]</b> is next");
  assert.equal(await channel.outgoing("<i>BETA-</i><b>7</b> done", "html"), "<i>[beta 7]</i><b></b> done");
  // What the bot puts back is escaped, so it reads as written; escaped text around it stays escaped.
  assert.equal(await channel.outgoing("&lt;ACME-7&gt; R&amp;D", "html"), "&lt;[issue]&gt; [team]");
  // A link's address is sent too.
  assert.equal(await channel.outgoing('<a href="https://example.com/t/ACME-42">the ticket</a>', "html"), '<a href="https://example.com/t/[issue]">the ticket</a>');
  // Plain sends (pairing replies, button labels) read as written: an entity there is just text.
  assert.equal(await channel.outgoing("R&D and ACME-&#52;2", "plain"), "[team] and ACME-&#52;2");
  // The token is cut out however it is written, and the cut reads "<token>" in both modes.
  const encoded = fake.token.replace(":", "&#58;");
  assert.equal(await channel.outgoing(`key ${encoded}`, "html"), "key &lt;token&gt;");
  assert.equal(await channel.outgoing(`key ${fake.token}`, "plain"), "key <token>");
});

test("telegram redaction: a ReDoS pattern is refused when set, and a slow rule at send time drops the message, never stalls", async t => {
  // Known catastrophic patterns, refused by the set-time check; ordinary ones pass.
  for (const p of ["(a+)+$", "(a|aa)*b", "(\\w+\\s?)*$", "^(a*)*$", "(x+x+)+y", "(a)\\1"]) assert.equal(riskyPattern(p), true, p);
  for (const p of ["ACME-\\d+", "dana@example\\.com", "(?:ACME|DEMO)-\\d+", "[a-z]+-\\d{2,4}", "\\b(token|key)\\b"]) assert.equal(riskyPattern(p), false, p);
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const { secretFile, channel, logs } = await setup(t, fake);
  await channel.connect(secretFile);
  await assert.rejects(channel.setRedaction({ enable_redaction: true, rules: [{ pattern: "(a+)+$" }] }), /exponential time/);
  await assert.rejects(channel.setRedaction({ rules: [{ pattern: "a".repeat(201) }] }), "too long");
  await assert.rejects(channel.setRedaction({ rules: Array.from({ length: 21 }, (_, i) => ({ pattern: `r${i}` })) }), "too many rules");
  assert.deepEqual((await channel.redaction()).rules, [], "nothing kept from a refused change");
  // Past the static check (a rule written to the file by hand): the time limit holds. 30 a's then a b take minutes
  // to backtrack without it.
  const evil = { enable_redaction: true, rules: [{ pattern: "(a+)+$", replace: "x" }] };
  const started = Date.now();
  assert.throws(() => redactWithin("a".repeat(30) + "b", evil, 50), /timed out/i);
  assert.ok(Date.now() - started < 2_000, "stopped at the limit");
  (channel as unknown as { settingsKept: unknown }).settingsKept = { redaction: evil, reactions: true };
  assert.equal(await channel.outgoing("a".repeat(30) + "b", "html"), null, "fail closed: not sent unchecked");
  assert.ok(logs.some(l => l.includes("redaction rule failed")) && !logs.some(l => l.includes("a".repeat(30))), "logged without the words");
});

// Invariant 1021: what the pairing step handles never reaches the Assistant, also on a replay or a retry.
const CONNECTED = "Already connected. Just write or send a voice note.";
const update = (id: number, text: string, from = DANA) => ({ update_id: id, ...msg(text, from) });

/** A connected channel driven by hand (`handle`, as the poller's journal calls it), with a clock the test moves. */
async function byHand(t: { after(fn: () => unknown): void }, alsoTokens: string[] = []) {
  const fake = await fakeTelegram({ alsoTokens }); t.after(() => fake.close());
  const root = await tempDir(t, "tg-pair-hand-");
  const secrets = join(root, "secrets");
  await mkdir(join(secrets, "s1"), { recursive: true });
  const secretFile = join(secrets, "s1", "TELEGRAM_BOT_TOKEN");
  await writeFile(secretFile, fake.token + "\n", { mode: 0o600 });
  const got: InboundMessage[] = [];
  let now = 1_800_000_000_000;
  const clock = { now: () => now, move: (ms: number) => { now += ms; } };
  const channel = new TelegramChannel({ directory: join(root, "telegram"), secretsDirectory: secrets, base: fake.base, onMessage: async m => { got.push(m); }, now: clock.now });
  await channel.connect(secretFile);
  const said = async (n: number) => { await until(() => fake.sent.length >= n, `${n} bot answers`); return fake.sent.map(m => m.text); };
  return { fake, channel, got, clock, said, root, secrets };
}

test("telegram pairing (1021): the link pairs, then the same code typed again is consumed, not forwarded", async t => {
  const { channel, got, said } = await byHand(t);
  const { pairing } = await channel.pair();
  // Tapping t.me/<bot>?start=<code> shows "/start" in the chat but sends "/start <code>".
  await channel.handle(update(501, `/start ${pairing!.code}`));
  assert.equal((await channel.status()).paired.length, 1);
  await channel.handle(update(502, pairing!.code)); // the developer types the code too
  await channel.handle(update(503, pairing!.code.toLowerCase().replace(/(...)/, "$1 ")));
  assert.equal(got.length, 0, "the code never reaches the Assistant");
  const texts = await said(3);
  assert.ok(texts[0].startsWith("Paired."));
  assert.deepEqual(texts.slice(1), [CONNECTED, CONNECTED]);
  await channel.handle(update(504, "ship the fix"));
  assert.deepEqual(got.map(m => m.message.text), ["ship the fix"], "after it, messages go through");
});

test("telegram pairing (1021): a replayed or retried pairing update does nothing the second time", async t => {
  const { channel, got, fake, said } = await byHand(t);
  const { pairing } = await channel.pair();
  const pairs = update(601, pairing!.code);
  await channel.handle(pairs);
  await said(1);
  await channel.handle(pairs); // the poller's journal hands it over again (a crash before it was marked done)
  assert.deepEqual(got, [], "a replay of the pairing update never counts as the paired person's message");
  // A wrong code replayed costs one try, not two.
  const { pairing: next } = await channel.pair();
  const wrong = update(602, "ZZZZZZ", MALLORY);
  await channel.handle(wrong);
  await channel.handle(wrong);
  assert.equal((await channel.status()).pairing?.code, next!.code, "the code still works");
  await said(2);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(fake.sent.length, 2, "the replay isn't answered again");
  assert.match(fake.sent[1].text, /\(4 tries left\)/);
});

test("telegram pairing: a bare /start never pairs; it gets told what to send, once every few minutes", async t => {
  const { channel, got, clock, fake, said } = await byHand(t);
  await channel.pair();
  assert.equal(codeIn("/start"), null);
  assert.equal(codeIn("/start   "), null);
  await channel.handle(update(701, "/start"));
  await channel.handle(update(702, "/start"));
  assert.equal((await channel.status()).paired.length, 0, "an empty code matches nothing");
  assert.deepEqual(await said(1), [ASK]);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(fake.sent.length, 1, "the second /start within a few minutes isn't answered");
  clock.move(HINT_EVERY_MS);
  await channel.handle(update(703, "hello"));
  assert.deepEqual(await said(2), [ASK, ASK]);
  assert.deepEqual(got, []);
});

test("telegram pairing: a wrong, used-up, expired or unexpected code each says what happened and what to do", async t => {
  const { channel, clock, said } = await byHand(t);
  // The code that opened with the bot ran out, and this isn't it.
  clock.move(CODE_TTL_MS + 1);
  await channel.handle(update(801, "K7M2QX"));
  const { pairing } = await channel.pair();
  for (let i = 0; i < CODE_TRIES; i++) await channel.handle(update(810 + i, "ZZZZZZ"));
  await channel.handle(update(820, pairing!.code)); // after five wrong tries: within the hint pause, so silent
  const { pairing: late } = await channel.pair();
  clock.move(CODE_TTL_MS + 1);
  await channel.handle(update(830, late!.code));
  assert.equal((await channel.status()).paired.length, 0);
  assert.deepEqual(await said(7), [
    `That isn't a code I'm expecting. ${HERE} and get one there.`,
    "That code doesn't match. Check it and send it again (4 tries left), or get a new one in Follow-up's settings.",
    "That code doesn't match. Check it and send it again (3 tries left), or get a new one in Follow-up's settings.",
    "That code doesn't match. Check it and send it again (2 tries left), or get a new one in Follow-up's settings.",
    "That code doesn't match. Check it and send it again (1 try left), or get a new one in Follow-up's settings.",
    `That code doesn't match, and after 5 wrong tries it no longer works. ${HERE} and get a new one.`,
    `That code has expired (codes work for 10 minutes). ${HERE} and get a new one.`,
  ]);
});

test("telegram pairing: pair's result says what to do, word for word; Paired explains the marks only while they're on", async t => {
  const { channel, said } = await byHand(t);
  const { pairing } = await channel.pair();
  assert.equal(pairing!.say, `Tap this link on your phone, then tap Start. That's all: https://t.me/acme_assistant_bot?start=${pairing!.code}\nIf the link doesn't open, send the bot this code instead: ${pairing!.code} (works for 10 minutes).`);
  await channel.handle(update(901, pairing!.code));
  assert.equal((await said(1))[0], "Paired. Write or send a voice note here and it goes to your Assistant; its answers come back here. 👀 means I have it, 👍 means the Assistant has it. /to sends to a workspace instead.");
  assert.equal((await channel.setReactions(false)).reactions, false);
  await channel.unpair();
  const { pairing: again } = await channel.pair();
  await channel.handle(update(902, again!.code));
  assert.equal((await said(2))[1], "Paired. Write or send a voice note here and it goes to your Assistant; its answers come back here. /to sends to a workspace instead.");
});

test("telegram pairing: replies to one chat keep their order when the first has to be sent again; another chat doesn't wait", async t => {
  const { channel, fake, said } = await byHand(t);
  const { pairing } = await channel.pair();
  fake.fail("sendMessage", 502, "Bad Gateway");
  await channel.handle(update(961, "ZZZZZZ"));
  await until(() => fake.calls.some(c => c.method === "sendMessage"), "the first try, refused");
  await channel.handle(update(962, "YYYYYY", MALLORY)); // someone else, in their own chat
  await channel.handle(update(963, pairing!.code));
  const texts = await said(3);
  assert.match(texts[0]!, /3 tries left/, "the other chat has its answer while the first waits for its retry");
  assert.match(texts[1]!, /4 tries left/, "then the wrong code's answer, sent again");
  assert.match(texts[2]!, /^Paired\./, "and what came after it");
});

test("telegram pairing: the pairing reply goes again when Telegram can't be reached the first time", async t => {
  const { channel, fake, said } = await byHand(t);
  const { pairing } = await channel.pair();
  fake.fail("sendMessage", 502, "Bad Gateway");
  await channel.handle(update(951, pairing!.code));
  assert.ok((await said(1))[0].startsWith("Paired."));
});

test("telegram settings: two changes at once both land (redaction on, and rules), never one over the other", async t => {
  const fake = await fakeTelegram(); t.after(() => fake.close());
  const { channel } = await setup(t, fake);
  await Promise.all([channel.setRedaction({ enable_redaction: true }), channel.setRedaction({ rules: [{ pattern: "ACME-\\d+" }] }), channel.setReactions(false)]);
  const fresh = new TelegramChannel({ directory: join((channel as unknown as { o: { directory: string } }).o.directory), secretsDirectory: "/nonexistent" });
  const r = await fresh.redaction();
  assert.deepEqual([r.enable_redaction, r.rules.map(x => x.pattern), await fresh.reactions()], [true, ["ACME-\\d+"], false]);
});

test("telegram redaction: a pattern over the length limit is refused for its length alone, never compiled or scanned", () => {
  const issues = redactionRuleSchema.safeParse({ pattern: "[".repeat(5_000) });
  assert.equal(issues.success, false);
  assert.deepEqual(issues.error!.issues.map(i => i.code), ["too_big"]);
});

// CodeRabbit on #1021 (review 6398113084).
test("telegram pairing: once someone is paired, a used-up or expired code gets a stranger no answer", async t => {
  const { channel, clock, fake, said } = await byHand(t);
  const { pairing } = await channel.pair();
  await channel.handle(update(1101, pairing!.code));
  await said(1);
  await channel.pair();
  for (let i = 0; i < CODE_TRIES; i++) await channel.handle(update(1110 + i, "ZZZZZZ", MALLORY));
  await said(1 + CODE_TRIES); // four tries left notes, then used up for the guess that used it up (the code was open)
  clock.move(HINT_EVERY_MS);
  await channel.handle(update(1120, "YYYYYY", MALLORY)); // no code open now, someone is paired: silent
  const { pairing: late } = await channel.pair();
  clock.move(CODE_TTL_MS + HINT_EVERY_MS);
  await channel.handle(update(1121, late!.code, MALLORY)); // expired, no code open: silent
  await channel.handle(update(1122, late!.code)); // Dana sends it: answered, so every answer before it went out
  const texts = await said(2 + CODE_TRIES);
  assert.equal(texts.at(-1), CONNECTED);
  assert.equal(fake.sent.length, 2 + CODE_TRIES, "no used-up or expired answer to a stranger once someone is paired");
});

test("telegram pairing: the bot's own answers go through the redaction rules too", async t => {
  const { channel, said } = await byHand(t);
  await channel.setRedaction({ enable_redaction: true, rules: [{ pattern: "Follow-up", replace: "[helper]" }] });
  await channel.handle(update(1201, "/start", MALLORY));
  const redacted = ASK.replaceAll("Follow-up", "[helper]");
  assert.notEqual(redacted, ASK, "the rule matches the answer");
  assert.deepEqual(await said(1), [redacted]);
});

test("telegram pairing: a pairing answer still retrying never goes out through a bot connected meanwhile", async t => {
  const other = "4343:another-fake-token-for-the-tests-xyz";
  const { channel, fake, secrets } = await byHand(t, [other]);
  const { pairing } = await channel.pair();
  fake.fail("sendMessage", 502, "Bad Gateway");
  await channel.handle(update(1301, pairing!.code));
  await until(() => fake.calls.some(c => c.method === "sendMessage"), "the first, failed answer");
  await channel.handle(update(1302, pairing!.code)); // its answer waits behind that one
  await writeFile(join(secrets, "s1", "OTHER"), other + "\n", { mode: 0o600 });
  await channel.connect(join(secrets, "s1", "OTHER"));
  await until(() => fake.calls.filter(c => c.token === other).length > 0, "the new bot connected");
  await channel.handle(update(1, "/start", MALLORY)); // the new bot answers this one
  await until(() => fake.sent.length >= 1, "the new bot's answer");
  await until(() => fake.calls.filter(c => c.method === "sendMessage").length >= 3, "the old answer's retry ran", 4_000).catch(() => {});
  assert.deepEqual(fake.sent.map(m => m.text), [ASK], "neither answer goes through the other bot");
});

test("telegram pairing: the code shown changes only once its write landed", async t => {
  const { channel, root } = await byHand(t);
  const { pairing } = await channel.pair();
  const file = join(root, "telegram", "pairing.json");
  await unlink(file); await mkdir(join(file, "x"), { recursive: true }); // the next write can't land, even as root
  await assert.rejects(channel.pair());
  assert.equal((await channel.status()).pairing?.code, pairing!.code, "a failed pair keeps showing the code that still works");
  await assert.rejects(channel.handle(update(1401, pairing!.code)));
  assert.equal((await channel.status()).pairing?.code, pairing!.code, "a pairing whose write failed keeps the code shown");
});
