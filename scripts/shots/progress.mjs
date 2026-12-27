// --only progress: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openCatchUp } from "../ui-home.mjs";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["progress"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded, cli }) => progressShots({ shoot, call, seeded, progress: seeded.progress, cli }),
};

/**
 * The Progress renders (`--only progress`): every state of the design, desktop and 390x844, light and dark, named
 * <state>-<desktop|phone>-<light|dark>. Each phone shot fails when the page scrolls sideways.
 */
async function progressShots({ shoot: shootAll, call, seeded, progress, cli }) {
  const { DESKTOP, PHONE, PROGRESS_STATES, arg, at, clockFile, openChat, openHome, openSettingsAt, openSettingsFold, setDaemonClock } = kit;
  // `--progress-from <state>`: skip the page work before that state (the server steps between still run), to re-shoot
  // the scene's tail without its first 20 minutes.
  let skipping = !!arg("--progress-from");
  const startAt = state => { if (skipping && state === arg("--progress-from")) skipping = false; return !skipping; };
  const shoot = (name, ...rest) => startAt(name.replace(/-(desktop|phone)-(light|dark)$/, "")) ? shootAll(name, ...rest) : undefined;
  const TALL = { width: DESKTOP.width, height: 1000 };
  const spec = key => PROGRESS_STATES.find(s => s.key === key);
  const wsOf = key => seeded.workspaces.find(w => w.key === key);
  const vis = (page, text) => page.getByText(text).filter({ visible: true }).first();
  // A line that may sit below the fold: wait for it in the page, then scroll it to the middle.
  const reveal = async (page, text, block = "center") => { const el = page.getByText(text).last(); await el.waitFor({ state: "attached", timeout: 60_000 }); await el.evaluate((n, b) => n.scrollIntoView({ block: b }), block); await page.waitForTimeout(400); };
  const noSideways = async (page, name) => { const w = await page.evaluate(() => document.documentElement.scrollWidth); if (w > PHONE.width) throw new Error(`${name} scrolls sideways (${w}px)`); };
  const each = async (state, drive, { tall = false } = {}) => {
    if (!startAt(state)) return;
    for (const theme of ["light", "dark"]) for (const device of ["desktop", "phone"]) {
      const name = `${state}-${device}-${theme}`;
      await shoot(name, device === "phone" ? PHONE : tall ? TALL : DESKTOP, theme, async page => {
        await drive(page, device === "phone");
        if (device === "phone") await noSideways(page, name);
        await page.waitForTimeout(500);
      });
    }
  };
  const refresh = async () => { await call("follow.refresh", {}); await new Promise(r => setTimeout(r, 1500)); };
  // The daemon's clock crawls (setDaemonClock), so time-gated reads (the owner's plugin row, once a minute) step it.
  const stepClock = async ms => { const c = JSON.parse(await fs.readFile(clockFile, "utf8")); await setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + ms); };
  const home = async (page, phone) => { await openHome(page); if (phone) await page.setViewportSize(PHONE); };
  const selectRow = async (page, phone, title) => {
    await home(page, phone);
    await openHomeRow(page, title);
    await page.waitForTimeout(800);
  };
  // The workspace view: on desktop the chat's Follow-up tab beside it; on a phone Home's row opens it.
  const view = async (page, phone, key, wait) => {
    if (phone) { await selectRow(page, true, spec(key).title); }
    else { await page.setViewportSize(TALL); await openChat(page, spec(key).title, spec(key).prompt); await page.getByRole("button", { name: "Follow-up", exact: true }).last().click(); }
    if (wait) await reveal(page, wait);
  };
  await refresh();

  // The first time: Home's notice line, then Read (once per host).
  await each("notice", async (page, phone) => { await home(page, phone); await vis(page, /^Progress runs show here now/).waitFor({ timeout: 60_000 }); });
  // Read always runs (even under --progress-from), so later Home shots never carry the notice.
  await shootAll("progress-gotit-scratch", DESKTOP, "light", async page => { await openHome(page); await vis(page, "Read").click(); await vis(page, /^Progress runs show here now/).waitFor({ state: "hidden" }); });

  // Home: every workspace's run on its agent line, Progress Q1 in Needs you.
  await each("home", async (page, phone) => { await home(page, phone); await page.getByText(/Ticket 02: Receipt template/).first().waitFor({ state: "attached", timeout: 60_000 }); });
  // An idle agent waiting on a Progress question, selected on Home.
  await each("idle-waiting", async (page, phone) => { await selectRow(page, phone, spec("pg-coupons").title); await reveal(page, /waiting on your answer to Progress Q1/i, "nearest"); });
  // The workspace view: agent line, Needs you with Progress Q1, the stuck item, the outputs card.
  await each("workspace", async (page, phone) => { await view(page, phone, "pg-coupons", /Stuck · Ticket 04/); }, { tall: true });
  // Catch up's Progress card.
  await each("catch-up", async (page, phone) => {
    await home(page, phone);
    await openCatchUp(page);
    for (let i = 0; i < 20 && !await vis(page, /Should a coupon apply to items that are already on sale/).isVisible().catch(() => false); i++) { if (phone) await page.getByRole("button", { name: /^Skip (?!workspace)/ }).filter({ visible: true }).last().click(); else await page.keyboard.press("j"); await page.waitForTimeout(600); }
    await vis(page, /Should a coupon apply to items that are already on sale/).waitFor({ timeout: 10_000 });
  });
  // Answered in Progress: Address book's Q1, out of the count.
  await each("answered-in-progress", async (page, phone) => { await view(page, phone, "pg-address", /Q1 answered in Progress/); }, { tall: true });
  // Settings → Agents: the switch and the Questions line.
  await each("settings", async (page, phone) => { if (phone) await page.setViewportSize(PHONE); await openSettingsAt(page, "agents"); await openSettingsFold(page, /^Fixes pause after/); await vis(page, "Show Progress runs").waitFor({ timeout: 60_000 }); await vis(page, "Show Progress runs").evaluate(el => el.scrollIntoView({ block: "center" })); });
  // The chat: both pills, Follow-up's not listing Progress Q1; the brief card says whose question it waits on.
  await each("chat", async (page, phone) => {
    await openChat(page, spec("pg-returns").title, spec("pg-returns").prompt);
    if (phone) await page.setViewportSize(PHONE);
    await reveal(page, /Waiting on your answer to Progress Q1/);
    { const v = page.viewportSize(); await page.mouse.move(v.width - 4, Math.round(v.height / 2)); await page.waitForTimeout(600); }
  });
  await each("chat-pill", async (page, phone) => {
    await openChat(page, spec("pg-coupons").title, spec("pg-coupons").prompt);
    if (phone) await page.setViewportSize(PHONE);
    await page.getByRole("button", { name: /^Follow-up · / }).filter({ visible: true }).first().click();
    await page.waitForTimeout(1200);
  });
  // A finished run: "Progress run finished · 4 of 4 done" until the next turn; on Home's Finished row, said once.
  await each("finished", async (page, phone) => { await selectRow(page, phone, spec("pg-search").title); await reveal(page, /Progress run finished/i); });
  await each("finished-row", async (page, phone) => {
    await home(page, phone); await vis(page, /Progress run · 4 of 4 done/).waitFor({ timeout: 60_000 });
    if (await page.getByText(/^Progress run finished/).filter({ visible: true }).count()) throw new Error("Finished said twice on Home's row");
  });
  // Activity: the run's start and finish rows.
  await each("activity", async (page, phone) => { await view(page, phone, "pg-search"); await reveal(page, /^Activity$/, "start"); const more = page.getByText(/^Show all \d+$/).filter({ visible: true }).last(); if (await more.isVisible().catch(() => false)) await more.click(); await reveal(page, /Progress: Search filters finished/); }, { tall: true });
  // Remove on a stuck item: hidden in Follow-up only, and the toast says Progress still shows it open.
  await shoot("remove-stuck-desktop-light", TALL, "light", async page => {
    await view(page, false, "pg-coupons", /Stuck · Ticket 04/);
    await vis(page, /Stuck · Ticket 04/).hover();
    await page.getByRole("button", { name: /^Remove Stuck · Ticket 04/ }).filter({ visible: true }).first().click();
    await page.getByText("Remove", { exact: true }).filter({ visible: true }).last().click();
    await vis(page, /Progress still shows it open/).waitFor({ timeout: 20_000 });
  });
  await call("follow.dismiss", { workspaceId: wsOf("pg-coupons").workspaceId, key: "stuck:blocked:T04", undo: true }).catch(() => null);
  // An answer sent from Follow-up that Progress still shows open after the agent's next turn comes back once.
  await call("follow.answer-question", { workspaceId: wsOf("pg-returns").workspaceId, questionId: "Progress Q1", choice: "A", action: "send" });
  let back = null;
  for (let i = 0; i < 30 && !back?.comeback; i++) { await stepClock(5_000); await refresh(); back = (await call("follow.get", { workspaceId: wsOf("pg-returns").workspaceId }))?.workspace?.outsideAnswers?.[0] ?? null; }
  if (back?.comeback) await each("comeback", async (page, phone) => { await view(page, phone, "pg-returns", /Progress still shows it open/); }, { tall: true });
  else console.log(`[shots] comeback not shot: no comeback after the send (${JSON.stringify(back?.answer?.delivery ?? null)})`);
  // Progress disabled: its own pill is gone from the chat, so Follow-up's pill lists Progress Q1 (read within a minute).
  await cli("plugin", "disable", "progress");
  await stepClock(61_000);
  let ownerOn;
  for (let i = 0; i < 20 && ownerOn !== false; i++) { await refresh(); ownerOn = (await call("follow.get", { workspaceId: wsOf("pg-coupons").workspaceId }))?.workspace?.outsideRun?.ownerOn; if (ownerOn !== false) await new Promise(r => setTimeout(r, 1500)); }
  if (ownerOn !== false) throw new Error(`Progress disabled, but the run still reads ownerOn=${ownerOn}; plugin ls: ${JSON.stringify((await cli("plugin", "ls")))}`);
  await each("chat-pill-owner-off", async (page, phone) => {
    await openChat(page, spec("pg-coupons").title, spec("pg-coupons").prompt);
    if (phone) await page.setViewportSize(PHONE);
    await page.getByRole("button", { name: /^Follow-up · / }).filter({ visible: true }).first().click();
    // The popover's own stepper (the brief card above also names Q1): its first option.
    await vis(page, "Never stack").waitFor({ timeout: 30_000 });
  });
  await cli("plugin", "enable", "progress");
  await stepClock(61_000); await refresh();

  // Answering a Progress question in Follow-up: Sending (the toast; the row leaves Needs you at once), then gone for
  // good once the agent records it in Progress. Each width sends its own question, so each shows the real Sending.
  let n = 0;
  for (const theme of ["light", "dark"]) for (const device of ["desktop", "phone"]) {
    n++;
    const q = `Gift card amounts in ${["North America", "Europe", "Asia Pacific", "Latin America"][n - 1]}`;
    await shoot(`answer-sending-${device}-${theme}`, device === "phone" ? PHONE : TALL, theme, async page => {
      await view(page, device === "phone", "pg-gift", q);
      const opt = vis(page, "Three amounts: 25, 50, 100");
      if (!(await opt.isVisible().catch(() => false))) { await vis(page, q).click(); await page.waitForTimeout(500); }
      await opt.click();
      await page.getByRole("button", { name: /^Send/ }).filter({ visible: true }).first().click();
      await vis(page, /^Sending/).waitFor({ timeout: 20_000 });
      if (device === "phone") await noSideways(page, "answer-sending");
    });
    // The agent records it the way Progress does (question.answer), and Follow-up's next read drops the ask.
    await progress.append("pg-gift", 175 + n, "question.answer", { id: `Q${n}`, choice: "A" });
    await refresh();
    await shoot(`answer-gone-${device}-${theme}`, device === "phone" ? PHONE : TALL, theme, async page => {
      await view(page, device === "phone", "pg-gift");
      await page.waitForTimeout(1500);
      if (await vis(page, q).isVisible().catch(() => false)) throw new Error(`${q} still shows after the agent recorded it`);
      if (device === "phone") await noSideways(page, "answer-gone");
    });
  }

  // Off: Settings → Agents → Show Progress runs off. Every Progress line and item leaves; Progress is untouched.
  await call("follow.set-outside-runs", { progress: false });
  await refresh(); await refresh();
  await each("off", async (page, phone) => { await home(page, phone); await vis(page, "Acme checkout coupons").waitFor({ timeout: 60_000 }); await page.waitForTimeout(1000); if (await vis(page, /Ticket 03: Coupon field/).isVisible().catch(() => false)) throw new Error("off still shows the run"); });
  await each("off-settings", async (page, phone) => { if (phone) await page.setViewportSize(PHONE); await openSettingsAt(page, "agents"); await openSettingsFold(page, /^Fixes pause after/); await vis(page, "Show Progress runs").waitFor({ timeout: 60_000 }); await vis(page, "Show Progress runs").evaluate(el => el.scrollIntoView({ block: "center" })); });
  // Unknown format: a line from a newer Progress turns the reader off and says so (last: it latches for the worker).
  await call("follow.set-outside-runs", { progress: true });
  await progress.append("pg-coupons", 179, "ticker.set", { text: "x" });
  await fs.appendFile(join(progress.dir, "progress.jsonl"), JSON.stringify({ v: 2, ts: new Date(at(179.5)).toISOString(), type: "run.start", title: "Newer format" }) + "\n");
  await refresh(); await refresh();
  await each("unknown-format", async (page, phone) => { if (phone) await page.setViewportSize(PHONE); await openSettingsAt(page, "agents"); await openSettingsFold(page, /^Fixes pause after/); await vis(page, /file format changed, so Follow-up stopped showing Progress runs/).waitFor({ timeout: 60_000 }); await vis(page, "Show Progress runs").evaluate(el => el.scrollIntoView({ block: "center" })); });
  await each("unknown-format-notice", async (page, phone) => { await home(page, phone); await vis(page, /^Follow-up stopped showing Progress runs/).waitFor({ timeout: 60_000 }); });
}
