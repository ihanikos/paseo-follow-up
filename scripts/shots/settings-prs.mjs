// --only settings-prs: Settings → Pull requests (docs/settings.md), whole in one frame: as it comes, then with one
// repository on a workflow of its own, reviewers and statistics set, first closed (only what differs is listed), then
// with Issue triage on and every row and fold open. 1440 and the phone, light and dark. Checks: no sideways scroll.
// Every name is invented. Writes settings-prs.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { keepSettings } from "../keep-settings.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["settings-prs"],
  review: true,
  init: k => { kit = k; },
  run: ctx => keepSettings(ctx, () => prsSettingsShots(ctx)),
};

async function prsSettingsShots({ shoot, call, out }) {
  const { DESKTOP, PHONE, openSettingsAt, openSettingsRow, openSettingsFold } = kit;
  const results = [];
  const vis = l => l.filter({ visible: true }).first();
  const state = async (name, says, drive) => {
    for (const [device, vp] of [["1440", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
      const shot = `settings-prs-${name}-${device}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await openSettingsAt(page, "prs", vp);
        for (const words of ["Your own repositories", "Everywhere"]) await vis(page.getByText(words, { exact: true })).waitFor({ timeout: 60_000 });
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
  await state("default", ["Another repository that ships differently", "Turn on for a repository"]);
  await call("follow.set-pr-workflow", { repo: "example/app", setting: "graphite" });
  await call("follow.save-reviewers", { repo: null, reviewers: [{ login: "dana-dev", name: "Dana" }, { login: "omar-example", name: "Omar" }] });
  await call("follow.save-reviewers", { repo: "example/web", reviewers: [{ login: "example/frontend", name: null }] });
  await call("follow.set-pr-stats", { repo: "example/app", enable: true });
  await call("follow.set-pr-stats", { repo: "example/app", team: { kind: "people", logins: ["dana-dev", "omar-example"] } });
  await call("follow.set-pr-stats", { repo: "example/web", enable: true });
  await state("changed", ["Dana, Omar", /^90 days · 2 people/]);
  await call("follow.set-feature", { id: "issues", on: true });
  await state("open", ["Suggest a likely duplicate", "Search repositories", "Ship with", "History", "Count time as"], async page => {
    await openSettingsFold(page, /^Buttons/);
    await openSettingsFold(page, /^Another repository that ships differently$/);
    await openSettingsFold(page, /^Ways to ship/);
    await openSettingsRow(page, "Team review");
    await openSettingsRow(page, "Everywhere");
    await openSettingsRow(page, "example/app");
    await openSettingsFold(page, /GitHub's limit/);
  });
  await fs.writeFile(join(out, "settings-prs.json"), JSON.stringify(results, null, 2));
  if (results.some(r => !r.ok)) kit.fail?.(`settings-prs: ${JSON.stringify(results.filter(r => !r.ok))}`);
}
