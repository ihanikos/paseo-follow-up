// --only settings-general: Settings → General (docs/settings.md), whole in one frame: as it comes, then on Beta with every
// fold open, then an npm copy with an update on offer, its past updates open, and that update's notes, then the fold when
// the workspace reports went to is gone. 1440 and the phone, light and dark. Checks: no sideways scroll. Every version and
// name is invented (FOLLOW_UP_UPDATES_DEMO). Two hosts: scripts/check-multi-host.mjs --hosts-card. Writes settings-general.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { keepSettings } from "../keep-settings.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["settings-general"],
  review: true,
  init: k => { kit = k; },
  env: async () => ({ FOLLOW_UP_UPDATES_DEMO: "1" }),
  run: ctx => keepSettings(ctx, () => generalShots(ctx)),
};

async function generalShots({ shoot, call, out, home, seeded }) {
  const { DESKTOP, PHONE, openSettingsAt, openSettingsFold } = kit;
  const results = [];
  const vis = l => l.filter({ visible: true }).first();
  const state = async (name, says, drive, whole = true) => {
    for (const [device, vp] of [["1440", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
      const shot = `settings-general-${name}-${device}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await openSettingsAt(page, "general", vp);
        for (const words of ["Updates", "Help"]) await vis(page.getByText(words, { exact: true })).waitFor({ timeout: 60_000 });
        await drive?.(page);
        for (const words of says) await vis(page.getByText(words)).waitFor({ timeout: 30_000 });
        await page.waitForTimeout(800);
        // As tall as the page's own scroller, so nothing is below the frame.
        const tall = !whole ? 0 : await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter(el => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el => el.scrollHeight - el.clientHeight), 0));
        if (whole) await page.setViewportSize({ width: vp.width, height: Math.min(vp.height + tall + 40, 7000) });
        await page.waitForTimeout(600);
        results.push({ shot, tall, ok: !await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1) });
      }, { noWide: true });
    }
  };
  // Its own starting values: a scene run before it on the same daemon may have left others (report-local: a workspace gone).
  await call("follow.set-report-destination", { workspaceId: null });
  await call("follow.set-updates", { channel: "stable", enable_whats_new: true }).catch(() => null);
  await state("default", ["When a new version is out", "What Follow-up reads and changes"]);
  await call("follow.set-updates", { channel: "beta" }).catch(() => null);
  await state("open", ["Versions", "Release notes and past updates", "Send Follow-up reports to"], async page => {
    await openSettingsFold(page, / versions · /);
    await openSettingsFold(page, /^Keep my reports on this computer/);
  });
  // An npm copy with an update: one version ahead, two past updates.
  const day = 86_400_000;
  await fs.writeFile(join(home, "plugin-data/follow-up/updates-demo.json"), JSON.stringify({
    version: "9.1.0", installKind: "npm", mode: "notify", channel: "stable", channels: { stable: "9.2.0", beta: null }, checkedAt: String(-5 * 60_000), nextCheckAt: null, registryError: null,
    phase: { kind: "available", version: "9.2.0", publishedAt: null },
    pendingNotes: [{ version: "9.2.0", date: "2026-11-30", items: ["**A made-up release:** stands in for an update that is out and not installed.", "**A second line:** so the list reads as one."] }],
    history: [{ at: String(-3 * day), from: "9.0.2", to: "9.1.0", result: "updated", reason: null }, { at: String(-9 * day), from: "9.0.1", to: "9.0.2", result: "rolled-back", reason: "It didn't start within a minute." }],
  }));
  const past = async page => { await openSettingsFold(page, / versions · /); await openSettingsFold(page, /^Past updates/); };
  await state("update", ["Update available: 9.2.0", "9.0.2 → 9.1.0 · "], past);
  await state("update-notes", ["What's new in Follow-up", "A second line"], async page => { await past(page); await vis(page.getByRole("button", { name: "See all" })).click(); }, false);
  await fs.rm(join(home, "plugin-data/follow-up/updates-demo.json"), { force: true });
  // The workspace reports went to is no longer followed.
  const picked = seeded.workspaces[0].workspaceId;
  await call("follow.set-follow-settings", { workspace: { workspaceId: picked, follow: true } });
  await call("follow.set-report-destination", { workspaceId: picked });
  await call("follow.set-follow-settings", { workspace: { workspaceId: picked, follow: false } });
  await state("reports-gone", [/isn't followed any more/], page => openSettingsFold(page, /isn't followed any more/));
  await fs.writeFile(join(out, "settings-general.json"), JSON.stringify(results, null, 2));
  if (results.some(r => !r.ok)) kit.fail?.(`settings-general: ${JSON.stringify(results.filter(r => !r.ok))}`);
}
