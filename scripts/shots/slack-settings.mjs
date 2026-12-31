// --only slack-settings: Settings → Connections → Slack (docs/channels.md#slack), every step of its setup against a local
// fake Slack (tests/support/fake-slack.ts, every id, name and token invented): off (the switch alone, nothing read),
// create (the name, the button that opens Slack), no name (it asks first), a name in letters Slack doesn't take, pressed (Create was: the app's icon), the two boxes (one good, one wrong), checking, the one-time code, a
// wrong code, five of them, a code that ran out, tokens of two apps, another app's token over a working line (waiting with Change, then dropped), both boxes at once, connected (its Details, and the home-screen help before and after the first message), the app moved to the Slack plugin (moving, there, another agent gets the messages, not connected, not running, removed on the way back, no answer) and connected here again, reconnecting, and a token revoked later. 1440 light and dark, and the phone (light too where the icon is the point).
// Checks: no horizontal overflow; no token on the page or left in a box. Writes slack-settings.json, with the pixels of
// what each shot is about, so scripts can draw a box around it.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
/** The fake Slack, listening on port 0 before the daemon starts, so FOLLOW_UP_SLACK_API names its real port. */
let fake = null;

export default {
  names: ["slack-settings"],
  review: true,
  init: async k => {
    kit = k;
    if (!k.only?.includes("slack-settings")) return;
    const { fakeSlack } = await import("../../tests/support/fake-slack.ts");
    fake = await fakeSlack();
    // The harness drops every FOLLOW_UP_* it inherits and points Slack at a dead port; the script passes this one on.
    process.env.FOLLOW_SHOTS_SLACK_API = fake.base;
    // The suggested name comes from git: an invented one, never this machine's.
    const config = join(await fs.mkdtemp(join(tmpdir(), "slack-shots-git-")), "gitconfig");
    await fs.writeFile(config, "[user]\n\tname = alice acme\n");
    process.env.GIT_CONFIG_GLOBAL = config;
  },
  run: ctx => slackSettingsShots(ctx),
};

/** A user token: the wrong kind for either box. */
const WRONG = `xoxp-1111111111-${"b".repeat(24)}`;
/** The states about the app's icon (not before Create is pressed, after step 1, under the code, gone once setup is done, under Details): both themes on the phone too. */
const ICON = ["create", "pressed", "tokens", "code", "connected", "details"];
/** A second app's bot token: it works, and it isn't the line's. */
const OTHER_BOT = `xoxb-1111111111-3333333333-${"k".repeat(24)}`;

/** A stand-in for the Slack plugin: it answers the one question Follow-up asks before it gives the app away. Nothing of the real one runs. */
const SLACK_STAND_IN = `import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const status = defineRpc({ name: "slack.status", input: z.any(), output: z.any() });
export default function contribute(host) {
  host.handle(status, () => ({ connected: false, state: "off", app: null, person: null, chat: null, shared: true }));
  return () => {};
}
`;
async function installSlackStandIn(cli, home) {
  const dir = join(home, "..", "slack-stand-in"); await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(join(dir, "paseo-plugin.json"), JSON.stringify({ id: "slack", name: "Slack (stand-in)", requirements: { paseo: ">=0.11.0" } }));
  await fs.writeFile(join(dir, "package.json"), JSON.stringify({ name: "slack-stand-in", version: "0.0.1", private: true, type: "module" }));
  await fs.writeFile(join(dir, "index.server.ts"), SLACK_STAND_IN);
  await cli("plugin", "install", dir);
}

async function slackSettingsShots({ shoot, call, cli, out, home }) {
  const { DESKTOP, PHONE, clockFile, fail, openSettingsAt, openSettingsRow, setDaemonClock } = kit;
  const { dmEvent, FAKE_DEVELOPER } = await import("../../tests/support/fake-slack.ts");
  const results = [];
  const visible = l => l.filter({ visible: true }).first();
  const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const leaks = page => page.evaluate(tokens => {
    const held = [document.body.innerText, ...[...document.querySelectorAll("input,textarea")].map(el => el.value)].join("\n");
    return tokens.some(token => held.includes(token));
  }, [fake.appToken, fake.botToken, WRONG, OTHER_BOT]);
  const id = name => page => visible(page.getByTestId(name));
  const words = value => page => visible(page.getByText(value, { exact: false }));
  /** What a shot is about, in its own pixels. */
  const pixels = async (page, marks) => {
    const scale = await page.evaluate(() => window.devicePixelRatio);
    const boxes = [];
    for (const mark of marks) {
      const b = await mark(page).boundingBox();
      if (b) boxes.push([b.x - 6, b.y - 6, b.width + 12, b.height + 12].map(v => Math.max(0, Math.round(v * scale))).join(","));
    }
    return boxes;
  };
  const open = async (page, vp, waitFor, closed = false) => {
    await openSettingsAt(page, "connections", vp);
    const head = visible(page.getByText("Slack", { exact: true }));
    await head.waitFor({ timeout: 60_000 });
    if (!closed) { const set = page.getByTestId("slack-set-up").filter({ visible: true }); if (await set.count()) await set.first().click(); else await openSettingsRow(page, "Slack"); }
    await visible(page.getByText(waitFor, { exact: false })).waitFor({ timeout: 30_000 });
    await head.evaluate(el => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(600);
  };
  /** One state in every size. `marks`: what to look at. `act`: what a person does on the page first. `top`: what to scroll to, when it isn't the section's heading. */
  const state = async (name, waitFor, marks, act, after, top = null, more = {}) => {
    for (const [device, vp, themes] of [["1440", DESKTOP, ["light", "dark"]], ["phone", PHONE, ICON.includes(name) ? ["light", "dark"] : ["dark"]]]) for (const theme of themes) {
      const shot = `slack-settings-${name}-${device}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await open(page, vp, waitFor, name === "off" || name === "read-failed");
        if (act) await act(page);
        // The sections above may still have grown: the section's heading at the top again, whatever the step did.
        await (top ? id(top)(page) : visible(page.getByText("Slack", { exact: true }))).evaluate(el => el.scrollIntoView({ block: "start" }));
        await page.waitForTimeout(300);
        results.push({ shot, ok: !(await overflow(page)) && (name === "checking" || !(await leaks(page))), boxes: await pixels(page, marks) });
      }, { noWide: true, ...more });
      if (after) await after();
    }
  };
  const until = async (check, label) => {
    const end = Date.now() + 60_000;
    while (!(await check())) { if (Date.now() > end) fail(`slack-settings: timed out waiting for ${label}`); await new Promise(r => setTimeout(r, 200)); }
  };
  const status = () => call("follow.slack-status", {});
  const details = async page => {
    const fold = visible(page.getByText("Details", { exact: true }));
    if (!(await page.getByTestId("slack-disconnect").count())) await fold.click();
    await visible(page.getByTestId("slack-disconnect")).waitFor({ timeout: 10_000 });
  };
  try {
    await state("off", "Message your Assistant from Slack", [id("slack-row"), id("slack-set-up")]);
    if (fake.calls.length) fail("slack-settings: a Slack call while off");
    await call("follow.set-feature", { id: "slack", on: true });
    await state("create", "Create your Slack app", [id("slack-create"), id("slack-box-app"), id("slack-box-bot")]);
    // Without a name Create asks first, in its own place; a name Slack can't take says what the app would be called.
    await call("follow.slack-act", { action: "name", name: "" });
    await state("no-name", "Create your Slack app", [id("slack-make")], async page => {
      await id("slack-create")(page).click();
      await visible(page.getByRole("button", { name: "Add a name" })).click();
      if (await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) !== "Name on the app") fail("slack-settings: Add a name didn't go back to the field");
      await id("slack-create")(page).click();
      await visible(page.getByRole("button", { name: "Create without a name" })).waitFor({ timeout: 10_000 });
    });
    await call("follow.slack-act", { action: "name", name: "\u05e0\u05d5\u05e2\u05d4" });
    await state("other-letters", "Create your Slack app", [id("slack-name-note")]);
    await call("follow.slack-act", { action: "name", name: "alice" });
    // Create pressed: Slack's page opens elsewhere (never loaded here), and the icon shows for the app being made.
    await state("pressed", "Create your Slack app", [id("slack-app-icon")], async page => {
      await page.context().route("https://api.slack.com/**", route => route.abort());
      await id("slack-create")(page).click();
      await id("slack-app-icon")(page).waitFor({ timeout: 10_000 });
    });
    // Typing a name saves it by itself; the link comes back with it.
    await shoot("slack-settings-named-1440-light", DESKTOP, "light", async page => {
      await open(page, DESKTOP, "Create your Slack app");
      await visible(page.getByLabel("Name on the app")).fill("bob");
      await until(async () => (await status()).setup?.name === "bob", "the name saved");
      results.push({ shot: "slack-settings-named-1440-light", ok: (await status()).setup.link.includes("bob") && !(await overflow(page)), boxes: await pixels(page, [id("slack-create")]) });
    }, { noWide: true });
    await call("follow.slack-act", { action: "name", name: "alice" });
    // A slow Slack: the box says it's checking. The answer is a refusal, so nothing is kept between the sizes.
    fake.slow("apps.connections.open", 5_000); fake.fail("apps.connections.open", { error: "invalid_auth" }, 100);
    await state("checking", "Create your Slack app", [id("slack-box-app")], async page => {
      await visible(page.getByLabel("App-level token")).fill(fake.appToken);
      await visible(page.getByText("Checking with Slack", { exact: false })).waitFor({ timeout: 10_000 });
    });
    fake.slow("apps.connections.open", 0); fake.fail("apps.connections.open", {}, 0);
    // One good, one wrong: a user token where the bot token goes.
    const pasted = await call("follow.slack-token", { box: "app", text: fake.appToken });
    if (!pasted.paste.ok) fail(`slack-settings: the app token was refused (${pasted.paste.problem})`);
    await state("tokens", "Works", [id("slack-app-icon"), id("slack-change-app"), id("slack-box-bot")], async page => {
      await visible(page.getByLabel("Bot token")).fill(WRONG);
      await visible(page.getByTestId("slack-box-bot")).getByText("xoxb-", { exact: false }).first().waitFor({ timeout: 10_000 });
    });
    const both = await call("follow.slack-token", { box: "bot", text: fake.botToken });
    if (!both.paste.ok) fail(`slack-settings: the bot token was refused (${both.paste.problem})`);
    await until(async () => (await status()).transport.state === "connected" && (await status()).code?.state === "open", "connected, with a code");
    await state("code", "one step left", [id("slack-app-icon"), id("slack-row"), id("slack-code"), id("slack-code-open")]);
    const { code } = (await status()).code;
    fake.push("events_api", dmEvent(code === "AAAAAA" ? "BBBBBB" : "AAAAAA", { user: "U0STRANGER9" }));
    await until(async () => (await status()).code.left === 4, "the wrong code counted");
    await state("wrong-code", "tries left", [words("A wrong code came")]);
    // Four more from the same person: the code is off for them alone, and one button makes a new one.
    for (let left = 3; left >= 0; left--) {
      fake.push("events_api", dmEvent(code === "CCCCCC" ? "DDDDDD" : "CCCCCC", { user: "U0STRANGER9" }));
      await until(async () => (await status()).code.left === left, "another wrong code counted");
    }
    await state("used-up", "five wrong codes", [words("five wrong codes"), id("slack-new-code")]);
    await call("follow.slack-act", { action: "code" });
    const clock = JSON.parse(await fs.readFile(clockFile, "utf8"));
    await setDaemonClock(Math.round(clock.fake + (Date.now() - clock.real) * clock.rate) + 11 * 60_000);
    await until(async () => (await status()).code.state === "expired", "the code expired");
    await state("expired", "That code ran out", [words("That code ran out"), id("slack-new-code")]);
    // The member named by id, and nobody wrote to the app yet: the home-screen help asks for one message, with no script.
    await call("follow.slack-act", { action: "user", user: FAKE_DEVELOPER });
    await state("home-before", "It answers only you", [id("slack-home-screen")], async page => { await details(page); if (await page.getByTestId("slack-home-copy").count()) fail("slack-settings: a script before the DM is known"); }, null, "slack-home-screen");
    const good = (await call("follow.slack-act", { action: "code" })).code.code;
    fake.push("events_api", dmEvent(good));
    await until(async () => (await status()).user === FAKE_DEVELOPER, "the member known");
    await until(() => fake.posts().length > 0, "the first answer");
    await fs.writeFile(join(out, "first-answer.txt"), `${fake.posts().map(p => p.body.text).join("\n---\n")}\n`);
    await state("connected", "It answers only you", [id("slack-row"), id("slack-open-dm")]);
    await state("details", "It answers only you", [id("slack-app-icon"), words("Details"), id("slack-other-member")], details);
    await state("home", "It answers only you", [id("slack-home-screen")], async page => { await details(page); await visible(page.getByTestId("slack-home-copy")).waitFor({ timeout: 10_000 }); }, null, "slack-home-screen");
    // The two tokens come from two apps: both are good and the line is up, but the bot can't post in the app's DM.
    fake.fail("chat.postMessage", { error: "channel_not_found" }, 100);
    fake.push("events_api", dmEvent(good));
    await until(async () => (await status()).answer?.fix, "the refused answer on the card");
    await state("two-apps", "both tokens come from the same app", [words("both tokens come from the same app"), id("slack-box-app"), id("slack-box-bot")]);
    fake.fail("chat.postMessage", {}, 0);
    fake.push("events_api", dmEvent(good));
    await until(async () => (await status()).answer === null, "an answer that went clears it");
    // Another app's bot token over the working line: it waits, with Change beside it; then the line's own app token
    // arrives, so the other one is dropped, and its box says why.
    fake.acceptBot(OTHER_BOT, "U0ELSEB0T1");
    const wait = async () => { if (!(await call("follow.slack-token", { box: "bot", text: OTHER_BOT })).paste.ok) fail("slack-settings: the other app's bot token was refused"); };
    await wait();
    await state("other-app-waiting", "It answers only you", [id("slack-box-app"), id("slack-change-bot")], details, null, "slack-box-app");
    await state("other-app", "It answers only you", [id("slack-box-bot")], async page => {
      await details(page);
      await visible(page.getByLabel("App-level token")).fill(fake.appToken);
      await visible(page.getByText("is from another app", { exact: false })).waitFor({ timeout: 10_000 });
      await until(async () => (await status()).transport.state === "connected", "the line back up");
    }, wait, "slack-box-app");
    // Change brings the box back; then a paste into each box at once: neither check is lost.
    await shoot("slack-settings-both-1440-light", DESKTOP, "light", async page => {
      await open(page, DESKTOP, "It answers only you");
      await details(page);
      await id("slack-change-bot")(page).click();
      await visible(page.getByLabel("Bot token")).waitFor({ timeout: 10_000 });
      const { tokens } = await status();
      await visible(page.getByLabel("App-level token")).fill(WRONG);
      await visible(page.getByLabel("Bot token")).fill(WRONG);
      for (const box of ["app", "bot"]) await visible(page.getByTestId(`slack-box-${box}`)).getByText("user token", { exact: false }).first().waitFor({ timeout: 10_000 });
      await id("slack-box-app")(page).evaluate(el => el.scrollIntoView({ block: "start" }));
      results.push({ shot: "slack-settings-both-1440-light", ok: tokens.app === "kept" && tokens.bot === "kept" && !(await overflow(page)) && !(await leaks(page)), boxes: await pixels(page, [id("slack-box-app"), id("slack-box-bot")]) });
    }, { noWide: true });
    // The app moves to the Slack plugin: a stand-in is there while Follow-up asks it, the scene asks for the app as it
    // would, then settles the record both read. After that the plugin is gone again, as the states below show it.
    await installSlackStandIn(cli, home);
    const record = join(home, "plugin-data", "slack-line"), app = (await status()).app;
    if (!(await call("follow.slack-handover", { v: 1, ask: "give", to: "slack", ms: 600_000 })).given) fail("slack-settings: the app wasn't given");
    await until(async () => (await status()).moved?.state === "moving", "the move begun");
    await state("moving", "This takes a moment", [id("slack-row"), id("slack-moved")]);
    await fs.writeFile(join(record, `${app}.json`), JSON.stringify({ version: 1, app, owner: "slack", trial: null, at: Date.now() }));
    await call("follow.slack-handover", { v: 1, ask: "done" });
    await cli("plugin", "remove", "slack");
    await until(async () => (await status()).moved?.state === "gone", "the app settled there");
    // What that plugin would say of itself, put into the worker's own answer.
    const says = to => ({ ws: ws => {
      const server = ws.connectToServer(), on = to === "on" || to === "unknown";
      ws.onMessage(m => server.send(m));
      server.onMessage(m => ws.send(typeof m === "string" && m.includes('"moved":{') ? m.replace(/(\\*"state\\*":\\*")gone(\\*",\\*"back\\*":)/g, `$1${to}$2`)
        .replace(new RegExp(`(${to}\\\\*",\\\\*"back\\\\*":true},\\\\*"connected\\\\*":)false`, "g"), `$1${on}`)
        .replace(/(\\*"dmUrl\\*":)null/g, on ? '$1"https://slack.com/app_redirect?app=A0ACME0042"' : "$1null")
        .replace(/("transport":{[^}]*"state":")off/g, on ? "$1connected" : "$1off") : m));
    } });
    await state("moved", "What you write there still comes", [id("slack-row"), id("slack-moved"), id("slack-open-dm")], null, null, null, says("on"));
    await state("moved-other", "Your messages go to", [id("slack-row"), id("slack-moved")], null, null, null, says("other"));
    await state("moved-off", "or connect here", [id("slack-row"), id("slack-connect-again")], null, null, null, says("off"));
    await state("moved-unknown", "asks it again in a moment", [id("slack-row"), id("slack-moved")], null, null, null, says("unknown"));
    await state("moved-gone", "nothing arrives while it is off", [id("slack-row"), id("slack-connect-again")]);
    // On its way back when that plugin was removed, and the time is up (long ago: Paseo's clock here is a set one): the
    // same card, and the button works from here too.
    await fs.writeFile(join(record, `${app}.json`), JSON.stringify({ version: 1, app, owner: "follow-up", trial: { id: "0b1e6a52-7c1f-4a55-9d0e-3f1c2b7a9d10", from: "slack", until: 1 }, at: Date.now() }));
    await state("moved-expired", "nothing arrives while it is off", [id("slack-row"), id("slack-connect-again")]);
    // The button takes it back for real: the kept keys, one connection, and the card as it was.
    await shoot("slack-settings-moved-back-1440-light", DESKTOP, "light", async page => {
      await open(page, DESKTOP, "nothing arrives while it is off");
      await id("slack-connect-again")(page).click();
      await until(async () => { const s = await status(); return !s.moved && s.transport.state === "connected"; }, "connected here again");
      await id("slack-connected")(page).waitFor({ timeout: 20_000 });
      results.push({ shot: "slack-settings-moved-back-1440-light", ok: fake.open() === 1 && !(await overflow(page)) && !(await leaks(page)), boxes: await pixels(page, [id("slack-row")]) });
    }, { noWide: true });
    // The page can't read the status: the row says so with a retry, and never offers to set Slack up again. The page's
    // own question goes to a name the worker doesn't have, so what comes back is a real refusal, with plainer words.
    await state("read-failed", "Couldn't read the Slack line", [id("slack-row"), id("slack-retry")], null, null, null, { ws: ws => {
      const server = ws.connectToServer();
      ws.onMessage(m => server.send(typeof m === "string" ? m.replaceAll("follow.slack-status", "follow.slack-gone") : m));
      server.onMessage(m => ws.send(typeof m === "string" ? m.replace(/[^"\\]*follow\.slack-gone[^"\\]*/g, "Follow-up is restarting") : m));
    } });
    // Reconnecting: Slack asks for a refresh and the next open fails.
    fake.fail("apps.connections.open", { error: "ratelimited" }, 5000);
    fake.disconnect("refresh_requested");
    await until(async () => (await status()).transport.state === "backoff", "backoff");
    await state("backoff", "Reconnecting", [id("slack-row")]);
    // Revoked in Slack later (the backoff's queued failures cleared first, so Slack's answer is invalid_auth).
    fake.fail("apps.connections.open", {}, 0);
    fake.revoke();
    await until(async () => (await status()).transport.state === "unauthorized", "unauthorized");
    await state("revoked", "Slack refused a token", [id("slack-row"), id("slack-box-app")]);
  } finally {
    await fake.close();
    await fs.writeFile(join(out, "slack-settings.json"), JSON.stringify(results, null, 2));
  }
  const bad = results.filter(r => !r.ok);
  if (bad.length) fail(`slack-settings: overflow or a token on the page in ${bad.map(r => r.shot).join(", ")}`);
}
