// --only settings-search: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["settings-search"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, out }) => settingsSearchShots({ shoot, out }),
};

/**
 * Settings search (`--only settings-search`, invariant 268, docs/settings.md#search): the field empty and focused with /,
 * a query reaching several categories, a typo, no match (with and without a closest category), and a picked result
 * marked in its own tab after the switch, desktop and 390 px, light and dark. Writes settings-search.json; any failed
 * check fails the run.
 */
async function settingsSearchShots({ shoot, out }) {
  const { DESKTOP, PHONE, failures, log, nativeSettingsTabs, openSettingsAt } = kit;
  // Paseo 0.19 asks before running a plugin: the page's init says yes (harness-paseo-019-plugin-approval).
  const trust = () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } };
  const plain = shoot;
  shoot = (name, vp, theme, drive) => plain(name, vp, theme, drive, { init: trust });
  const checks = [];
  const check = (name, okay, detail = {}) => { checks.push({ name, ok: !!okay, ...detail }); if (!okay) failures.push(`settings-search: ${name}`); log(`settings-search check ${okay ? "ok" : "FAILED"}: ${name} ${JSON.stringify(detail)}`); };
  const field = page => page.getByLabel("Search all settings").filter({ visible: true }).first();
  const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  const clip = async (page, vp) => {
    if (vp.width < 768) return undefined;
    const back = nativeSettingsTabs ? await page.getByText("Back to plugins").filter({ visible: true }).first().boundingBox({ timeout: 15000 }) : null;
    const x = back ? Math.max(0, Math.floor(back.x) - 32) : 400;
    return { x, y: 0, width: vp.width - x, height: vp.height };
  };
  const search = async (page, category, vp, query) => {
    await page.setViewportSize(vp);
    await openSettingsAt(page, category, vp);
    await field(page).waitFor({ timeout: 60_000 });
    await field(page).click();
    if (query) await field(page).pressSequentially(query, { delay: 15 });
    await page.waitForTimeout(400);
  };
  // Typed on the wrong keyboard layout (invariant 283): גשט is "day" on the Hebrew layout; the quiet line says so.
  // LAYOUT_SHOTS_ONLY=1 shoots only these (and the history's) for a quick look.
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", DESKTOP], ["phone", PHONE]]) await shoot(`ss-layout-${size}-${theme}`, vp, theme, async page => {
    await search(page, "general", vp, "גשט");
    check(`${size} ${theme} גשט says it searched as day`, await page.getByText("Showing results for “\u2068day\u2069”").filter({ visible: true }).count() > 0);
    check(`${size} ${theme} גשט finds a day setting`, await page.getByRole("button", { name: /\bday\b/i }).filter({ visible: true }).count() > 0);
    check(`${size} ${theme} layout: no horizontal page scroll`, !await overflow(page));
    return clip(page, vp);
  });
  if (process.env.LAYOUT_SHOTS_ONLY) { await fs.writeFile(join(out, "settings-search.json"), JSON.stringify(checks, null, 2)); return; }
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    await shoot(`ss-empty-${size}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(vp);
      await openSettingsAt(page, "agents", vp);
      await field(page).waitFor({ timeout: 60_000 }); await page.waitForTimeout(600);
      if (size === "desktop") {
        // Keyboard first: / from the page puts the cursor in the field.
        await page.mouse.click(vp.width - 40, vp.height - 40); await page.keyboard.press("/"); await page.waitForTimeout(200);
        check(`${theme}: / focuses the field`, await field(page).evaluate(el => el === document.activeElement));
      }
      check(`${size} ${theme} empty: no horizontal page scroll`, !await overflow(page));
      return clip(page, vp);
    });
    await shoot(`ss-many-${size}-${theme}`, vp, theme, async page => {
      await search(page, "general", vp, "review");
      const heads = await page.getByRole("heading").filter({ visible: true }).allTextContents();
      // Reviewer lists and review comments live in Pull requests since e8232b0a0 (was Reviewers).
      check(`${size} ${theme} "review" reaches Agents and Pull requests`, heads.some(h => /Agents/i.test(h)) && heads.some(h => /Pull requests/i.test(h)), { heads });
      check(`${size} ${theme} many: no horizontal page scroll`, !await overflow(page));
      return clip(page, vp);
    });
    await shoot(`ss-typo-${size}-${theme}`, vp, theme, async page => {
      await search(page, "agents", vp, "langauge");
      check(`${size} ${theme} the typo finds Language`, await page.getByRole("button", { name: /^Language/ }).filter({ visible: true }).count() > 0);
      return clip(page, vp);
    });
    await shoot(`ss-none-${size}-${theme}`, vp, theme, async page => {
      await search(page, "display", vp, "composer workdays");
      check(`${size} ${theme} no match says so, with the closest category`, await page.getByText(/No settings match/).filter({ visible: true }).count() > 0 && await page.getByText(/^Closest: /).filter({ visible: true }).count() > 0);
      return clip(page, vp);
    });
    await shoot(`ss-picked-${size}-${theme}`, vp, theme, async page => {
      // From General, pick a setting in Agents' fold: its tab opens and the row is marked.
      await search(page, "general", vp, "fixes sent at once");
      if (size === "desktop") await page.keyboard.press("Enter"); else await page.getByRole("button", { name: /^Fixes sent at once/ }).filter({ visible: true }).first().click();
      const row = page.getByText("Fixes sent at once", { exact: true }).filter({ visible: true }).first();
      await row.waitFor({ timeout: 30_000 });
      // The scroll is smooth: wait for the row to settle in view (up to 5 s), then shoot while it is still marked.
      const inViewNow = () => row.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
      let inView = false;
      for (let i = 0; i < 25 && !inView; i++) { inView = await inViewNow(); if (!inView) await page.waitForTimeout(200); }
      // The mark: a running animation on the row that holds the label (client/settings-search.tsx revealSetting).
      const mark = await page.evaluate(() => document.getAnimations().map(a => { const el = a.effect?.target; return { text: (el?.textContent ?? "").slice(0, 60), time: Math.round(a.currentTime ?? 0), h: Math.round(el?.getBoundingClientRect().height ?? 0) }; }));
      check(`${size} ${theme} the picked row is marked`, mark.some(m => m.text.startsWith("Fixes sent at once")), { mark });
      const path = new URL(page.url()).pathname;
      check(`${size} ${theme} a pick opens Agents with the row in view`, (nativeSettingsTabs ? path.endsWith("/plugins/follow-up/agents") : true) && inView, { path, inView });
      return clip(page, vp);
    });
  }
  // Escape clears and the tab is as it was.
  await shoot("ss-escape-check", DESKTOP, "dark", async page => {
    await search(page, "display", DESKTOP, "pill");
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    check("Escape clears and the category shows again", await field(page).inputValue() === "" && await page.getByText("What needs you, above the message box", { exact: true }).filter({ visible: true }).count() > 0);
    return clip(page, DESKTOP);
  });
  await fs.writeFile(join(out, "settings-search.json"), JSON.stringify(checks, null, 2));
}
