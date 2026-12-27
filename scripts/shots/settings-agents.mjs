// --only settings-agents: Settings → Agents (docs/settings.md#agents), whole in one frame: as it comes, then with two
// parts of Keep tasks moving off, one setting in the fold changed and one workspace set differently, first closed (all
// three say so), then with every row open. 1440 and the phone, light and dark. Checks: no sideways scroll, and what the
// closed rows say. Every name is invented. Writes settings-agents.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { keepSettings } from "../keep-settings.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["settings-agents"],
  review: true,
  init: k => { kit = k; },
  run: ctx => keepSettings(ctx, () => agentsShots(ctx)),
};

async function agentsShots({ shoot, call, out }) {
  const { DESKTOP, PHONE, openSettingsAt, openSettingsRow, openSettingsFold } = kit;
  const results = [];
  const vis = l => l.filter({ visible: true }).first();
  const state = async (name, says, drive) => {
    for (const [device, vp] of [["1440", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
      const shot = `settings-agents-${name}-${device}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await openSettingsAt(page, "agents", vp);
        await vis(page.getByText("Keep tasks moving", { exact: true })).waitFor({ timeout: 60_000 });
        await vis(page.getByRole("button", { name: /^Assistant model: / })).waitFor({ timeout: 60_000 });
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
  // Its own starting values: a scene run before it on the same daemon may have left others (sending: one at once).
  await call("follow.set-follow-settings", { activeWindowDays: 3, maxAutoSends: 2, archive_review: null });
  const { features } = await call("follow.features", {});
  // Keep tasks moving is listed before its parts, which can only go on once it is.
  for (const f of features.filter(x => x.category === "agents")) await call("follow.set-feature", { id: f.id, on: true });
  await state("default", ["Fixes pause after 3 days, 2 at once · old tasks after 2 weeks · secrets kept 30 days"]);
  for (const id of ["task-nudges", "turn-dispositions"]) await call("follow.set-feature", { id, on: false });
  const { workspaces } = await call("follow.follow-settings", {}).catch(() => ({ workspaces: [] }));
  if (workspaces?.[0]) await call("follow.set-follow-settings", { workspace: { workspaceId: workspaces[0].id, enable_auto_sends: !workspaces[0].enable_auto_sends } });
  await call("follow.set-follow-settings", { maxAutoSends: 4 });
  const said = ["2 parts off", "1 changed", ...workspaces?.length ? [/set differently\.$/] : []];
  await state("changed", said);
  await state("open", ["Search projects and workspaces", "Say on each task what it waits for", "Keep secrets I gave agents", /^Summaries written in the background for workspaces/], async page => {
    await openSettingsRow(page, "Follow every workspace");
    await openSettingsRow(page, "Keep tasks moving");
    await openSettingsFold(page, /^Fixes pause after/);
    await vis(page.getByRole("button", { name: /^Summaries model: / })).click();
  });
  await fs.writeFile(join(out, "settings-agents.json"), JSON.stringify(results, null, 2));
  if (results.some(r => !r.ok)) kit.fail?.(`settings-agents: ${JSON.stringify(results.filter(r => !r.ok))}`);
}
