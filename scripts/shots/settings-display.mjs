// --only settings-display: Settings → Display (docs/settings.md), whole in one frame: as it comes, then with a row each in
// the sidebar and the fold open. 1440 and the phone, light and dark. Checks: no sideways scroll. Writes settings-display.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { keepSettings } from "../keep-settings.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["settings-display"],
  review: true,
  init: k => { kit = k; },
  run: ctx => keepSettings(ctx, () => displayShots(ctx)),
};

async function displayShots({ shoot, call, out, seeded }) {
  const { DESKTOP, PHONE, openSettingsAt, openSettingsFold } = kit;
  const results = [];
  const vis = l => l.filter({ visible: true }).first();
  const state = async (name, says, drive) => {
    for (const [device, vp] of [["1440", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
      const shot = `settings-display-${name}-${device}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await openSettingsAt(page, "display", vp);
        for (const words of ["Follow-up shows as", "Cards in the chat"]) await vis(page.getByText(words, { exact: true })).waitFor({ timeout: 60_000 });
        await drive?.(page);
        for (const words of says) await vis(page.getByText(words)).waitFor({ timeout: 30_000 });
        await page.waitForTimeout(800);
        // As tall as the page's own scroller, so nothing is below the frame.
        const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter(el => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el => el.scrollHeight - el.clientHeight), 0));
        await page.setViewportSize({ width: vp.width, height: Math.min(vp.height + tall + 40, 7000) });
        await page.waitForTimeout(600);
        results.push({ shot, tall, ok: !await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1) });
      }, { noWide: true });
    }
  };
  // Its own starting values: a scene run before it on the same daemon may have left others (activity-filter: 30 days).
  await kit.actPlanned(call, seeded.workspaces[0].agentId, "set_display", { values: { sidebar_rows: "one", enable_prs_sidebar_row: true, home_active: "any", sidebar_active: "any" } });
  await state("default", ["Its buttons", "How far back they go: Home any time, sidebar any time"]);
  await kit.actPlanned(call, seeded.workspaces[0].agentId, "set_display", { values: { sidebar_rows: "four", enable_prs_sidebar_row: false } });
  // Dispatch off: its choice stays, and one line says why the sidebar leaves it out.
  await call("follow.set-feature", { id: "dispatch", on: false });
  await state("open", ["Home shows workspaces active", "Off for now, so not shown: Dispatch."], page => openSettingsFold(page, /^How far back they go/));
  await fs.writeFile(join(out, "settings-display.json"), JSON.stringify(results, null, 2));
  if (results.some(r => !r.ok)) kit.fail?.(`settings-display: ${JSON.stringify(results.filter(r => !r.ok))}`);
}
