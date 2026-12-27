// --only loading-pr: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["loading-pr"],
  review: true,
  traits: ["fake-cgroup"],
  init: k => { kit = k; },
  run: ({ shoot }) => loadingPrShots({ shoot }),
};

/**
 * loading (invariant 819, `loading-is-never-static-text`): each surface's loading state held on screen, by withholding
 * the read it waits on (the page's `plugin.rpc.invoke` frames for those RPCs never reach the daemon), past AfterDelay.
 * Settings (General, Following, Pull requests, Agents, Sources) and Activity at 1440 and 390, light and dark; plus a
 * frame strip of Activity's skeleton breathing (motion on), in loading-strip/. Run it on main too for the before shots.
 */
/**
 * loading-pr (invariant 819): the two Pull requests settings that drew a bare spinner or a "…" line, held loading by
 * withholding their reads past AfterDelay: the Settings → Pull requests page's Statistics section,
 * its reviewer lists and the Turn on sheet while it counts the repository's PRs. 1440 and 390, light and dark. Run it on
 * the base commit too for the before shots.
 */
async function loadingPrShots({ shoot }) {
  const { ACT_TRUST, DESKTOP, PHONE, openSettingsAt } = kit;
  const holding = re => ws => {
    const server = ws.connectToServer();
    ws.onMessage(m => { const t = typeof m === "string" ? m : m.toString("utf8"); if (t.includes("plugin.rpc.invoke") && re.test(t)) return; server.send(m); });
    server.onMessage(m => ws.send(m));
  };
  const opts = re => ({ init: ACT_TRUST, ws: holding(re) });
  const HELD_MS = 1500;
  const top = async (page, words) => { const el = page.getByText(words, { exact: true }).filter({ visible: true }).first(); await el.waitFor({ timeout: 30_000 }); await el.evaluate(e => e.scrollIntoView({ block: "start" })); };
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", { width: DESKTOP.width, height: 900 }], ["phone", PHONE]]) {
    await shoot(`loading-pr-stats-${size}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(vp); await openSettingsAt(page, "reviewers", vp); await top(page, "Statistics"); await page.waitForTimeout(HELD_MS);
    }, opts(/follow\.pr-stats-settings"/));
    await shoot(`loading-pr-reviewers-${size}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(vp); await openSettingsAt(page, "reviewers", vp); await top(page, "Reviewers"); await page.waitForTimeout(HELD_MS);
    }, opts(/follow\.reviewer-settings"/));
    await shoot(`loading-pr-counting-${size}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(vp); await openSettingsAt(page, "reviewers", vp); await top(page, "Statistics");
      await page.getByText("example/docs", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await kit.addSettingsRepo(page, /^Another repository$/, "example/mobile");
      await page.getByText("Turn on PR stats for example/mobile?").filter({ visible: true }).first().waitFor();
      await page.waitForTimeout(HELD_MS);
    }, opts(/follow\.pr-stats-settings"[^]*"estimate":true/));
  }
}
