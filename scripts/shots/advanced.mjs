// --only advanced: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["advanced"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot }) => advancedShots({ shoot }),
};

/**
 * advanced (Q177, invariant 133): Settings → Agents's fold (when Auto-send pauses, fixes sent at once),
 * desktop light and dark and a phone dark, scrolled to it. Desktop crops from Paseo's "Back to plugins" (0.16+), else
 * Follow-up's pane.
 */
async function advancedShots({ shoot }) {
  const { DESKTOP, PHONE, nativeSettingsTabs, openSettingsAt } = kit;
  const pane = async (page, vp) => {
    await page.setViewportSize(vp);
    await openSettingsAt(page, "agents", vp);
    await kit.openSettingsFold(page, /^Fixes pause after/);
    const row = page.getByText("Fixes sent at once", { exact: true }).filter({ visible: true }).first();
    await row.waitFor();
    await row.evaluate(el => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(300);
    if (vp.width < 768) return undefined;
    const back = nativeSettingsTabs ? await page.getByText("Back to plugins").filter({ visible: true }).first().boundingBox({ timeout: 15000 }) : null;
    const x = back ? Math.max(0, Math.floor(back.x) - 32) : 400;
    return { x, y: 0, width: vp.width - x, height: vp.height };
  };
  await shoot("advanced-desktop-light", DESKTOP, "light", page => pane(page, DESKTOP));
  await shoot("advanced-desktop-dark", DESKTOP, "dark", page => pane(page, DESKTOP));
  await shoot("advanced-phone-dark", PHONE, "dark", page => pane(page, PHONE));
}
