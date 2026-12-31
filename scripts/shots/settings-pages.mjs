// --only settings-pages: Settings' six pages (docs/settings.md), each whole in one frame: 1440 and the phone, light and
// dark, on a computer that has one host and (`-two`) one that knows a second, made-up one without Follow-up: Paseo 0.23
// draws a plugin's settings inside a card per host then. `-open`: every row and fold opened. Checks: every page draws, no
// sideways scroll, and every row begins and ends on the same rail (one-rail-for-every-row). Writes settings-pages.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { REGISTRY_KEY, hostProfile } from "../multi-host.mjs";
import { offRail, rowsOnPage } from "../settings-rail.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
/** Each page and the last thing it draws. */
const PAGES = [["general", "Help"], ["connections", "Works well with"], ["agents", "What they used"], ["prs", "Statistics"], ["new", "New branches start from"], ["display", "New, still changing"]];

export default {
  names: ["settings-pages"],
  review: true,
  init: k => { kit = k; },
  run: ctx => settingsPages(ctx),
};

/** What one row's content stands at from its card's edges, and one under another row (client/settings-rows.tsx). */
const RAIL = { 1440: { own: 16, under: 56 }, phone: { own: 16, under: 24 } };
/** The app's host list gets a second host nobody answers for, once the app wrote its own: the page's next load has both. */
const SECOND = [REGISTRY_KEY, hostProfile({ serverId: "srv_made_up_workshop", label: "workshop", port: 1 })];
const addHost = ([key, host]) => { try { const all = JSON.parse(localStorage.getItem(key) ?? "[]"); if (all.length === 1) localStorage.setItem(key, JSON.stringify([...all, host])); } catch { /* the check below says so */ } };

async function settingsPages({ shoot, out }) {
  const { DESKTOP, PHONE, openSettingsAt } = kit;
  const results = [];
  for (const [name, last] of PAGES) for (const hosts of ["", "-two"]) for (const open of ["", "-open"]) for (const [device, vp] of [["1440", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
    const shot = `settings-pages-${name}${hosts}${open}-${device}-${theme}`;
    await shoot(shot, vp, theme, async page => {
      if (hosts) {
        await page.waitForFunction(key => JSON.parse(localStorage.getItem(key) ?? "[]").length > 0, SECOND[0]);
        await page.evaluate(addHost, SECOND);
      }
      await openSettingsAt(page, name, vp);
      await page.getByText(last, { exact: true }).filter({ visible: true }).last().waitFor({ timeout: 60_000 });
      const known = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]").length, REGISTRY_KEY);
      if (known !== (hosts ? 2 : 1)) throw new Error(`${shot}: the app knows ${known} hosts`);
      await page.waitForTimeout(1500);
      // Each opened row can hold another one.
      const shut = page.getByTestId("follow-up-rows").locator('[aria-expanded="false"]:not([aria-disabled="true"]):not([aria-haspopup]):not([data-tried])').filter({ visible: true });
      if (open) for (let i = 0; i < 80 && await shut.count(); i++) {
        const id = `opened-${i}`;
        await shut.first().evaluate((el, id) => { el.setAttribute("data-tried", id); el.click(); }, id);
        await page.waitForTimeout(150);
        // A select opens a menu, which holds no rows: shut it again.
        const menu = page.locator('[role^="menuitem"], [role="option"]').filter({ visible: true });
        if (await menu.count()) { await page.keyboard.press("Escape"); await page.waitForTimeout(200); }
        if (await menu.count()) { await page.locator(`[data-tried="${id}"]`).evaluate(el => el.click()); await page.waitForTimeout(200); }
      }
      const left = await page.locator('[role^="menuitem"], [role="option"]').filter({ visible: true }).count();
      if (open && left) throw new Error(`${shot}: a menu stayed open`);
      // As tall as the page's own scroller, so nothing is below the frame.
      const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter(el => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el => el.scrollHeight - el.clientHeight), 0));
      await page.setViewportSize({ width: vp.width, height: Math.min(vp.height + tall + 40, 7000) });
      await page.waitForTimeout(600);
      const cards = await page.evaluate(rowsOnPage), off = offRail(cards, RAIL[device]);
      results.push({ shot, tall, sideways: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), cards: [...new Set(cards.map(c => c.left))], rows: cards.flatMap(c => c.rows).length, off });
    }, { noWide: true });
  }
  // A group's tip, open: its words lie over the rows below it, whole, and over the next group where its own card is short.
  for (const [short, category, group] of [["", "general", "Keys"], ["-short", "connections", "Connected"]]) for (const hosts of ["", "-two"]) for (const [device, vp] of [["1440", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
    const shot = `settings-pages-tip${short}${hosts}-${device}-${theme}`;
    await shoot(shot, vp, theme, async page => {
      if (hosts) {
        await page.waitForFunction(key => JSON.parse(localStorage.getItem(key) ?? "[]").length > 0, SECOND[0]);
        await page.evaluate(addHost, SECOND);
      }
      await openSettingsAt(page, category, vp);
      const tip = page.getByRole("button", { name: `About ${group}`, exact: true }).filter({ visible: true }).last();
      await tip.waitFor({ timeout: 60_000 });
      await tip.evaluate(el => el.scrollIntoView({ block: "center" }));
      // Nothing connected and not read yet: the card draws no row and says nothing.
      if (short) await tip.evaluate(el => { [...document.querySelectorAll('[data-testid="follow-up-rows"]')].find(card => el.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).parentElement.style.display = "none"; });
      await tip.click();
      await page.waitForTimeout(400);
      const covered = await page.evaluate(name => {
        const icon = [...document.querySelectorAll(`[aria-label="${name}"]`)].at(-1), head = icon.parentElement.parentElement.parentElement.parentElement, bubble = [...head.children].at(-1), r = bubble.getBoundingClientRect();
        // The bubble lets clicks through with an !important rule, so a plain style would leave it out of elementFromPoint.
        bubble.style.setProperty("pointer-events", "auto", "important");
        const at = [[r.left + 4, r.top + 4], [r.right - 4, r.bottom - 4]].map(([x, y]) => bubble.contains(document.elementFromPoint(x, y)));
        bubble.style.removeProperty("pointer-events");
        return { at, height: r.height, left: r.left, right: innerWidth - r.right };
      }, `About ${group}`);
      if (covered.at.includes(false) || covered.height < 20 || covered.right < 0) throw new Error(`${shot}: the tip is cut or covered: ${JSON.stringify(covered)}`);
    }, { noWide: true });
  }
  await fs.writeFile(join(out, "settings-pages.json"), JSON.stringify(results, null, 2));
  const bad = results.filter(r => r.sideways || r.off.length || r.cards.length > 1 || !r.rows);
  for (const r of bad) console.error(`[shots] ${r.shot}: ${r.sideways ? "scrolls sideways; " : ""}cards at ${r.cards.join(", ")}; ${r.rows} rows, off the rail: ${r.off.map(o => `"${o.words}" ${o.inset}/${o.end}`).join(", ") || "none"}`);
  if (bad.length) throw new Error(`settings-pages: ${bad.length} of ${results.length} pages have rows off the rail (settings-pages.json)`);
}
