// --only settings-pages: Settings' six pages (docs/settings.md), each whole in one frame: 1440 and the phone, light and
// dark. Checks: every page draws, no sideways scroll. Writes settings-pages.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";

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

async function settingsPages({ shoot, out }) {
  const { DESKTOP, PHONE, openSettingsAt } = kit;
  const results = [];
  for (const [name, last] of PAGES) for (const [device, vp] of [["1440", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
    const shot = `settings-pages-${name}-${device}-${theme}`;
    await shoot(shot, vp, theme, async page => {
      await openSettingsAt(page, name, vp);
      await page.getByText(last, { exact: true }).filter({ visible: true }).last().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1500);
      // As tall as the page's own scroller, so nothing is below the frame.
      const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter(el => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el => el.scrollHeight - el.clientHeight), 0));
      await page.setViewportSize({ width: vp.width, height: Math.min(vp.height + tall + 40, 7000) });
      await page.waitForTimeout(600);
      results.push({ shot, tall, ok: !await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1) });
    }, { noWide: true });
  }
  await fs.writeFile(join(out, "settings-pages.json"), JSON.stringify(results, null, 2));
}
