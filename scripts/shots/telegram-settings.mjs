// --only telegram-settings: Settings → Connections → Telegram (docs/channels.md#settings-and-tools), every step of its setup
// against a local fake Telegram (tests/support/fake-telegram.ts, every id, name and token invented): the one row, the
// steps, checking, a token refused, Telegram out of reach, the one-time code, a wrong code, used up, ran out, connected
// (and its Details), one more person, reconnecting, another program on the bot, and a token revoked later. 1440 light
// and dark, and the phone.
// Checks: no horizontal overflow; no token on the page or left in a box. Writes telegram-settings.json, with the pixels
// of what each shot is about, so scripts can draw a box around it.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
/** The fake Telegram, listening on port 0 before the daemon starts, so FOLLOW_UP_TELEGRAM_API names its real port. */
let fake = null;

export default {
  names: ["telegram-settings"],
  review: true,
  init: async k => {
    kit = k;
    if (!k.only?.includes("telegram-settings")) return;
    const { fakeTelegram } = await import("../../tests/support/fake-telegram.ts");
    fake = await fakeTelegram();
    // The harness drops every FOLLOW_UP_* it inherits and points Telegram at a dead port; the script passes this one on.
    process.env.FOLLOW_SHOTS_TELEGRAM_API = fake.base;
  },
  run: ctx => telegramSettingsShots(ctx),
};

/** A token-shaped text Telegram doesn't know. */
const WRONG = `9999:${"b".repeat(32)}`;
const ALICE = 7001, BOB = 7002, STRANGER = 6666;
const NAMES = { [ALICE]: "Alice", [BOB]: "Bob", [STRANGER]: "Mallory" };

async function telegramSettingsShots({ shoot, call, out }) {
  const { DESKTOP, PHONE, clockFile, fail, openSettingsAt, openSettingsRow, setDaemonClock } = kit;
  const results = [];
  let message = 1;
  const visible = l => l.filter({ visible: true }).first();
  const id = name => page => visible(page.getByTestId(name));
  const words = value => page => visible(page.getByText(value, { exact: false }));
  const heading = page => visible(page.getByText("Telegram", { exact: true }));
  const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const leaks = page => page.evaluate(tokens => {
    const held = [document.body.innerText, ...[...document.querySelectorAll("input,textarea")].map(el => el.value)].join("\n");
    return tokens.some(token => held.includes(token));
  }, [fake.token, WRONG]);
  const pixels = async (page, marks) => {
    const scale = await page.evaluate(() => window.devicePixelRatio);
    const boxes = [];
    for (const mark of marks) {
      const b = await mark(page).boundingBox();
      if (b) boxes.push([b.x - 6, b.y - 6, b.width + 12, b.height + 12].map(v => Math.max(0, Math.round(v * scale))).join(","));
    }
    return boxes;
  };
  /** One state in every size. `marks`: what to look at. `act`: what a person does on the page first. `holds`: a token is in the masked box on purpose. */
  const state = async (name, waitFor, marks, { act, holds = false } = {}) => {
    for (const [device, vp, themes] of [["1440", DESKTOP, ["light", "dark"]], ["phone", PHONE, ["dark"]]]) for (const theme of themes) {
      const shot = `telegram-settings-${name}-${device}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await openSettingsAt(page, "connections", vp);
        await heading(page).waitFor({ timeout: 60_000 });
        if (act) await act(page);
        await visible(page.getByText(waitFor, { exact: false })).waitFor({ timeout: 30_000 });
        await page.waitForTimeout(600);
        await heading(page).evaluate(el => el.scrollIntoView({ block: "start" }));
        await page.waitForTimeout(300);
        results.push({ shot, ok: !(await overflow(page)) && (holds || !(await leaks(page))), boxes: await pixels(page, marks) });
      }, { noWide: true });
    }
  };
  const until = async (check, label) => {
    const end = Date.now() + 60_000;
    while (!(await check())) { if (Date.now() > end) fail(`telegram-settings: timed out waiting for ${label}`); await new Promise(r => setTimeout(r, 200)); }
  };
  const status = () => call("follow.telegram-status", {});
  const say = (from, text) => fake.push({ message: { message_id: message++, date: 1_700_000_000, chat: { id: from, type: "private" }, from: { id: from, is_bot: false, first_name: NAMES[from] }, text } });
  /** The steps are behind the row's button; each page opens on its own device's folds. */
  const steps = async page => {
    if (await page.getByTestId("telegram-steps").count()) return;
    await visible(page.getByRole("button", { name: "Set up: Telegram", exact: true })).click();
    await id("telegram-steps")(page).waitFor({ timeout: 10_000 });
  };
  /** The row, opened by its button, whatever is inside. */
  const row = page => visible(page.getByRole("button", { name: "Set up: Telegram", exact: true })).click();
  /** The row of a bot that already answers someone, opened. */
  const opened = page => openSettingsRow(page, "Telegram");
  const paste = (token, then) => async page => {
    await steps(page);
    await visible(page.getByLabel("Bot token")).fill(token);
    await words(then)(page).waitFor({ timeout: 15_000 });
  };
  const details = async page => {
    await openSettingsRow(page, "Telegram");
    if (!(await page.getByTestId("telegram-disconnect").count())) await visible(page.getByTestId("telegram-connected")).getByText("Details", { exact: true }).click();
    await id("telegram-disconnect")(page).waitFor({ timeout: 10_000 });
  };
  try {
    await state("start", "Write or send voice notes from your phone", [id("telegram-row")]);
    if (fake.calls.length) fail("telegram-settings: a Telegram call before setup");
    await state("steps", "Make your bot", [id("telegram-botfather"), id("telegram-box")], { act: steps });
    await state("refused", "Telegram refused this token", [id("telegram-box")], { act: paste(WRONG, "Telegram refused this token") });
    fake.fail("getMe", 502, "Bad Gateway", 1000);
    // Its box keeps the masked token for Try again.
    await state("unreachable", "Couldn't reach Telegram", [id("telegram-box")], { act: paste(fake.token, "Couldn't reach Telegram"), holds: true });
    fake.clear("getMe");
    const pasted = await call("follow.telegram-token", { text: fake.token });
    if (!pasted.paste.ok) fail(`telegram-settings: the token was refused (${pasted.paste.problem})`);
    await state("code", "Waiting for you to press Start", [id("telegram-row"), id("telegram-pair-open"), id("telegram-code")], { act: row });
    const wrong = (await status()).pairing.code === "ZZZZZZ" ? "YYYYYY" : "ZZZZZZ";
    say(STRANGER, wrong);
    await until(async () => (await status()).code.left === 4, "the wrong code counted");
    await state("wrong-code", "4 tries left", [words("A wrong code arrived")], { act: row });
    for (let i = 0; i < 4; i++) say(STRANGER, wrong);
    await until(async () => (await status()).code.state === "used-up", "the code used up");
    await state("used-up", "Five wrong codes", [words("Five wrong codes"), id("telegram-new-code")], { act: row });
    await call("follow.telegram-act", { action: "pair" });
    const clock = JSON.parse(await fs.readFile(clockFile, "utf8"));
    await setDaemonClock(Math.round(clock.fake + (Date.now() - clock.real) * clock.rate) + 11 * 60_000);
    await until(async () => (await status()).code?.state === "gone", "the code ran out");
    await state("expired", "That code ran out", [words("That code ran out"), id("telegram-new-code")], { act: row });
    say(ALICE, (await call("follow.telegram-act", { action: "pair" })).pairing.code);
    await until(async () => (await status()).paired.length === 1, "Alice paired");
    await state("connected", "answers only Alice", [id("telegram-row"), id("telegram-open-chat")], { act: opened });
    await state("details", "Answers only", [id("telegram-more")], { act: details });
    await call("follow.telegram-act", { action: "pair" });
    await state("someone", "Add someone", [id("telegram-code"), id("telegram-pair-open")], { act: opened });
    say(BOB, (await status()).pairing.code);
    await until(async () => (await status()).paired.length === 2, "Bob paired");
    fake.fail("getUpdates", 502, "Bad Gateway", 1000);
    await until(async () => (await status()).transport.failures > 1, "backoff");
    await state("backoff", "Reconnecting to Telegram", [id("telegram-row")]);
    fake.clear("getUpdates");
    fake.fail("getUpdates", 409, "Conflict: terminated by other getUpdates request", 1000);
    await until(async () => (await status()).transport.state === "conflict", "another program on the bot");
    await state("conflict", "Another program is reading", [id("telegram-row")]);
    fake.clear("getUpdates");
    fake.fail("getUpdates", 401, "Unauthorized", 1000);
    await call("follow.telegram-token", { text: fake.token }); // wakes the poller at once instead of after the conflict's wait
    await until(async () => (await status()).transport.state === "unauthorized", "revoked");
    await state("revoked", "Telegram refused the token", [id("telegram-row"), id("telegram-box")], { act: opened });
  } finally {
    await fake.close();
    await fs.writeFile(join(out, "telegram-settings.json"), JSON.stringify(results, null, 2));
  }
  const bad = results.filter(r => !r.ok);
  if (bad.length) fail(`telegram-settings: overflow or a token on the page in ${bad.map(r => r.shot).join(", ")}`);
}
