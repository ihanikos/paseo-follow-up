// --only prs-hide-sidebar (invariant 1301): the Pull requests page with Paseo's sidebar closed while it is open. The scene
// drives the real app: every step's sidebar state is asserted, so a Paseo that moves its button fails here.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
const rpc = (name, input) => ({ rpc: name, input });

export default {
  names: ["prs-hide-sidebar"],
  review: true,
  traits: ["prs-api"],
  pulls: () => ({ 2210: { title: "Retry failed webhook deliveries with backoff", state: "OPEN", author: "dana", checks: ["test", "lint"].map(name => ({ name, status: "COMPLETED", conclusion: "SUCCESS" })) } }),
  // The workspace that owns #2210, so the page has a workspace to leave for.
  states: () => [{ key: "hs-retries", title: "Webhook retry window", minute: 182, prompt: "Retry failed webhook deliveries with backoff.", flag: false,
    steps: [rpc("follow.enroll", { goal: "Webhook retries with backoff" }), rpc("follow.register-pr", { repo: "example/app", number: 2210, stack: "Webhook retries" }),
      { item: { type: "assistant_message", text: "Opened example/app#2210; checks passed." } }] }],
  init: k => { kit = k; },
  run: ({ shoot }) => hideSidebarShots({ shoot }),
};

const LABEL = "Hide Paseo's sidebar on this page";

async function hideSidebarShots({ shoot }) {
  const { PHONE, openHome, out } = kit;
  const url = () => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?param.n=${Date.now()}`;
  const steps = [], boxes = {};
  const expanded = page => page.evaluate(() => [...document.querySelectorAll('[data-testid="menu-button"]')].filter(b => b.getClientRects().length > 0).map(b => b.getAttribute("aria-expanded")));
  const step = async (page, name, want) => {
    let got; const until = Date.now() + 8000;
    do { got = await expanded(page); if (got[0] === want) break; await page.waitForTimeout(50); } while (Date.now() < until);
    steps.push({ name, want, got });
    console.log(`[prs-hide-sidebar] ${name}: ${JSON.stringify(got)} at ${new URL(page.url()).pathname.split("/").slice(-2).join("/")}`);
    if (got[0] !== want) { await fs.writeFile(join(out, "prs-hide-sidebar.json"), JSON.stringify({ steps, boxes }, null, 2)); throw new Error(`prs-hide-sidebar: ${name}: the sidebar's button says ${JSON.stringify(got)}, not ${want}`); }
  };
  const list = page => page.locator("[data-pr-key]").filter({ visible: true }).first().waitFor({ timeout: 60_000 });
  // Home itself drawn, so a press on it isn't lost to the navigation still under way.
  const back = async page => { await page.goBack(); await page.getByRole("toolbar", { name: "Status", exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30_000 }); };
  const display = page => page.getByRole("button", { name: "Display", exact: true }).filter({ visible: true }).first();
  const row = page => page.getByRole("menuitem", { name: LABEL });
  const choose = async (page, on) => {
    await display(page).click(); await row(page).waitFor();
    if ((await row(page).getAttribute("aria-selected") === "true") !== on) await row(page).click(); else await page.keyboard.press("Escape");
    await row(page).waitFor({ state: "hidden" });
  };
  const homeUrl = `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/follow-up`;
  const press = page => page.evaluate(() => { [...document.querySelectorAll('[data-testid="menu-button"]')].find(b => b.getClientRects().length > 0).click(); });
  const box = async (shot, locator) => { const b = await locator.boundingBox(); if (b) (boxes[shot] ??= []).push(b); };
  // By test id: under the pointer the whole row takes the button's name, so a label finds the row.
  const openPrs = page => page.getByTestId("follow-up-one-row-prs").filter({ visible: true }).first().click();
  // A cold load under load can end on Home: loaded again, and said.
  const visit = async page => {
    for (let n = 1; ; n++) {
      await page.goto(url()); await list(page); await page.waitForTimeout(300);
      if (page.url().includes("/surface/prs")) return;
      if (n === 3) throw new Error("prs-hide-sidebar: three loads of the page ended elsewhere");
      console.log(`[prs-hide-sidebar] RETRY: the page's load ended at ${new URL(page.url()).pathname}`);
    }
  };
  const wide = { width: 1440, height: 900 };
  for (const theme of ["dark", "light"]) {
    const named = n => `prs-hide-sidebar-${n}-${theme}`;
    // Every drive starts with no choice saved (forgetPageChoices), so this one sees what the page does by default.
    await shoot(named("default"), wide, theme, async page => {
      await openHome(page); await step(page, "Home: open", "true");
      await openPrs(page); await list(page); await step(page, "never chosen: closed on the page", "false");
      await page.waitForTimeout(600); await step(page, "and it stays closed", "false");
      await back(page); await step(page, "Back to Home: open", "true");
      await openPrs(page); await list(page); await step(page, "a second visit: closed", "false");
      await page.mouse.move(wide.width / 2, wide.height - 20); await page.waitForTimeout(400);
    });
    // Each drive runs once per width, so each one sets the choice itself, never toggles what the last one left.
    await shoot(named("off"), wide, theme, async page => {
      await openHome(page); await visit(page); await choose(page, false);
      await step(page, "off: the page leaves the sidebar alone", "true");
      // Off is a saved choice: a reload keeps it.
      await page.waitForTimeout(800); await page.reload(); await list(page); await page.waitForTimeout(1500); await step(page, "off, after a reload: still open", "true");
      await display(page).click(); await row(page).waitFor();
      await box(named("off"), display(page)); await box(named("off"), row(page));
    });
    await shoot(named("on"), wide, theme, async page => {
      await openHome(page); await visit(page); await choose(page, false); await step(page, "off", "true");
      await choose(page, true); await step(page, "turned on: closed at once", "false");
      await page.goto(homeUrl); await step(page, "a load elsewhere with the page left open: open again", "true");
      // While the page opens: drawn beside a sidebar about to go, it would jump. The script's fixed clock stops animation
      // frames, so this looks after every task (more often than the browser paints), and where the page's title stands.
      await page.evaluate(() => {
        const shown = q => [...document.querySelectorAll(q)].find(e => e.getClientRects().length > 0), seen = window.__opening = { looks: 0, beside: 0, lefts: [], on: true };
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
          const at = shown('[aria-label="Display"][aria-expanded]') && shown("[data-pr-key]");
          seen.looks++;
          if (at) {
            if (shown('[data-testid="menu-button"][aria-expanded="true"]')) seen.beside++;
            const left = Math.round(at.getBoundingClientRect().left); if (seen.lefts[seen.lefts.length - 1] !== left) seen.lefts.push(left);
          }
          if (seen.on) port2.postMessage(0);
        };
        port2.postMessage(0);
      });
      await openPrs(page); await list(page); await step(page, "opened from the sidebar's row: closed", "false"); await page.waitForTimeout(600);
      const opening = await page.evaluate(() => { window.__opening.on = false; const { looks, beside, lefts } = window.__opening; return { looks, beside, lefts }; });
      steps.push({ name: "opening: looks that saw the page beside the open sidebar", want: 0, got: opening.beside, ...opening });
      console.log(`[prs-hide-sidebar] opening ${JSON.stringify(opening)}`);
      if (!opening.lefts.length || opening.beside || opening.lefts.length > 1) throw new Error(`prs-hide-sidebar: the page jumped as it opened: ${JSON.stringify(opening)}`);
      await page.reload(); await list(page); await step(page, "a reload on the page: still closed", "false");
      await page.waitForTimeout(1500); await step(page, "and it stays closed", "false");
      await page.mouse.move(700, 880); await page.waitForTimeout(400);
    });
    await shoot(named("menu"), wide, theme, async page => {
      await openHome(page); await visit(page); await choose(page, true); await step(page, "on", "false");
      await display(page).click(); await row(page).waitFor();
      await box(named("menu"), display(page)); await box(named("menu"), row(page));
    });
    await shoot(named("workspace"), wide, theme, async page => {
      await openHome(page); await visit(page); await choose(page, true); await step(page, "on", "false");
      await page.goto(homeUrl); await step(page, "Home: open", "true");
      await openPrs(page); await list(page); await step(page, "closed on the page", "false");
      await back(page); await step(page, "Back to Home: open", "true");
      await openPrs(page); await list(page); await step(page, "a second visit: closed", "false");
      await press(page); await step(page, "the person opens it", "true");
      await page.waitForTimeout(1500); await step(page, "and it stays open on the page", "true");
      await back(page); await page.waitForTimeout(800); await step(page, "Home keeps it open", "true");
      await openPrs(page); await list(page); await step(page, "a third visit: closed", "false");
      // A workspace the page itself opens, from a PR's pane.
      const open = page.getByRole("button", { name: /^Open workspace/ }).filter({ visible: true }).first();
      // A press within half a second of the rows moving does nothing (invariant 489): pressed again, and said.
      for (let n = 1; ; n++) {
        await page.locator('[data-pr-key="example/app#2210"]').filter({ visible: true }).first().click();
        if (await open.waitFor({ timeout: 8000 }).then(() => true, () => false)) break;
        if (n === 3) throw new Error("prs-hide-sidebar: three presses on #2210 opened no pane");
        console.log("[prs-hide-sidebar] RETRY: the press on #2210 opened nothing");
      }
      await open.click();
      await step(page, "left for a workspace: open", "true");
      await page.waitForTimeout(1500);
    });
    await shoot(named("phone"), PHONE, theme, async page => {
      await page.setViewportSize(PHONE); await openHome(page); await visit(page); await page.waitForTimeout(500);
      const buttons = await display(page).count(); steps.push({ name: "phone: no Display button", want: 0, got: buttons });
      if (buttons) throw new Error("prs-hide-sidebar: the phone shows the Display button");
    });
    await shoot(named("1920-off-again"), { width: 1920, height: 1080 }, theme, async page => {
      await page.setViewportSize({ width: 1920, height: 1080 }); await openHome(page); await visit(page); await choose(page, true); await step(page, "on, at 1920", "false");
      await choose(page, false); await step(page, "turned off on the page: open again", "true");
      await page.waitForTimeout(400);
    });
  }
  await fs.writeFile(join(out, "prs-hide-sidebar.json"), JSON.stringify({ steps, boxes }, null, 2));
  console.log("prs-hide-sidebar", JSON.stringify(steps));
}
