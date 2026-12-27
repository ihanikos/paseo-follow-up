// --only loading: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["loading"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, out }) => loadingShots({ shoot, out }),
};

async function loadingShots({ shoot, out }) {
  const { ACT_TRUST, DESKTOP, PHONE, openHome, openSettingsAt } = kit;
  const holding = re => ws => {
    const server = ws.connectToServer();
    ws.onMessage(m => { const t = typeof m === "string" ? m : m.toString("utf8"); if (t.includes("plugin.rpc.invoke") && re.test(t)) return; server.send(m); });
    server.onMessage(m => ws.send(m));
  };
  const SETTINGS_READS = /follow\.(follow-settings|project-settings|pr-workflow|agent-settings|updates|brief-sources|brief-settings|compass|dispatch-actions|dispatch-settings)"/;
  const opts = re => ({ init: ACT_TRUST, ws: holding(re) });
  const tid = (page, id) => page.locator(`[data-testid="${id}"]`).filter({ visible: true });
  const HELD_MS = 1500; // past LOADING_DELAY_MS, so the shapes show
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", { width: DESKTOP.width, height: 1100 }], ["phone", { width: PHONE.width, height: 1400 }]]) {
    for (const category of ["general", "reviewers", "agents", "brief"])
      await shoot(`loading-settings-${category}-${size}-${theme}`, vp, theme, async page => { await page.setViewportSize(vp); await openSettingsAt(page, category, vp); await page.waitForTimeout(HELD_MS); }, opts(SETTINGS_READS));
    await shoot(`loading-activity-${size}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(vp); await openHome(page);
      await tid(page, "follow-up-activity-button").first().click({ timeout: 60_000 });
      await tid(page, "follow-up-activity").first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(HELD_MS);
    }, opts(/follow\.plugin-activity"/));
  }
  // The strip: Activity at 1440 dark with motion on, a frame every ~120 ms for 2.4 s from the click.
  await shoot("loading-strip-end", { width: DESKTOP.width, height: 900 }, "dark", async page => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: DESKTOP.width, height: 900 }); await openHome(page);
    const dir = join(out, "loading-strip"); await fs.mkdir(dir, { recursive: true });
    await tid(page, "follow-up-activity-button").first().click({ timeout: 60_000 }); const t0 = Date.now();
    for (let i = 0; Date.now() - t0 < 2400; i++) { const at = Date.now() - t0; await fs.writeFile(join(dir, `f${String(i).padStart(3, "0")}-${String(at).padStart(5, "0")}ms.png`), await page.screenshot({ animations: "allow" })); await page.waitForTimeout(120); }
  }, opts(/follow\.plugin-activity"/));
}
