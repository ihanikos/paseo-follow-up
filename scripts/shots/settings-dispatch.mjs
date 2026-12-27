// --only settings-dispatch: Settings → Dispatch (docs/settings.md), whole in one frame: as it comes, then with two actions
// hidden, a rule and a base of its own, and every fold open. 1440 and the phone, light and dark. Checks: no sideways
// scroll. Every name is invented. Writes settings-dispatch.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { keepSettings } from "../keep-settings.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["settings-dispatch"],
  review: true,
  init: k => { kit = k; },
  run: ctx => keepSettings(ctx, () => dispatchSettingsShots(ctx)),
};

async function dispatchSettingsShots({ shoot, call, out }) {
  const { DESKTOP, PHONE, openSettingsAt, openSettingsRow, openSettingsFold } = kit;
  const results = [];
  const vis = l => l.filter({ visible: true }).first();
  const state = async (name, says, drive) => {
    for (const [device, vp] of [["1440", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
      const shot = `settings-dispatch-${name}-${device}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await openSettingsAt(page, "new", vp);
        for (const words of ["Create PR", "Where work goes"]) await vis(page.getByText(words, { exact: true })).waitFor({ timeout: 60_000 });
        await drive?.(page);
        for (const words of says) await vis(page.getByText(words).or(page.getByPlaceholder(words))).waitFor({ timeout: 30_000 });
        await page.waitForTimeout(800);
        // As tall as the page's own scroller, so nothing is below the frame.
        const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter(el => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el => el.scrollHeight - el.clientHeight), 0));
        await page.setViewportSize({ width: vp.width, height: Math.min(vp.height + tall + 40, 7000) });
        await page.waitForTimeout(600);
        results.push({ shot, tall, ok: !await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1) });
      }, { noWide: true });
    }
  };
  await state("default", ["What it offers, in this order", "Every project"]);
  const { projects } = await call("follow.dispatch-settings", {});
  const web = projects.find(p => p.worktree && /web/.test(p.name)) ?? projects.find(p => p.worktree);
  for (const id of ["open", "do"]) await call("follow.set-dispatch-actions", { change: { op: "hide", id, hidden: true } }).catch(() => null);
  if (web) await call("follow.set-dispatch-settings", { bases: { [web.id]: "develop" }, rules: { ACME: web.id } });
  await state("open", ["Its key", "Move up", "Search projects"], async page => {
    await openSettingsRow(page, "Create PR");
    await openSettingsFold(page, /^A Linear team$/);
    await openSettingsFold(page, /^Another project$/);
    const hidden = page.getByRole("button", { name: /^\d+ hidden:/ }).filter({ visible: true });
    if (await hidden.count()) await openSettingsFold(page, /^\d+ hidden:/);
  });
  await fs.writeFile(join(out, "settings-dispatch.json"), JSON.stringify(results, null, 2));
  if (results.some(r => !r.ok)) kit.fail?.(`settings-dispatch: ${JSON.stringify(results.filter(r => !r.ok))}`);
}
