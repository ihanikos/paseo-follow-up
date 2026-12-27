// --only icon: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import { prRowName } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["icon"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, billing }) => iconShots({ shoot, billing }),
};

/**
 * icon (follow-up-has-one-mark): every brand surface that draws FOLLOW_UP_ICON, cropped close so the glyph reads at its
 * real size: the sidebar row at 1x and 2x, the header button (with the Needs-you dot on the end dot), the panel tab, the
 * command center row, and the phone's sidebar drawer; light and dark. For the PR: docs/evidence.md.
 */
async function iconShots({ shoot, billing }) {
  const { DESKTOP, PHONE, checkNeedDot, openChat, openHome } = kit;
  const around = async (loc, pad) => {
    const b = await loc.boundingBox();
    if (!b) throw new Error("icon: the surface isn't on screen");
    const [l, t, r, d] = Array.isArray(pad) ? pad : [pad, pad, pad, pad];
    return { x: Math.max(0, b.x - l), y: Math.max(0, b.y - t), width: b.width + l + r, height: b.height + t + d };
  };
  const sidebarRow = page => page.getByText("Follow-up", { exact: true }).filter({ visible: true }).first();
  const openPanel = async page => {
    await openChat(page, "Billing retries", billing.prompt);
    const header = page.getByRole("button", { name: "Follow-up", exact: true }).last();
    await header.waitFor();
    return header;
  };
  for (const theme of ["light", "dark"]) {
    for (const scale of [1, 2]) await shoot(`icon-sidebar-${theme}-${scale}x`, DESKTOP, theme, async page => {
      await openHome(page); const row = sidebarRow(page); await row.waitFor();
      return around(row, [44, 70, 200, 70]);
    }, { scale });
    await shoot(`icon-header-${theme}`, DESKTOP, theme, async page => {
      const header = await openPanel(page); await checkNeedDot(page);
      return around(header, [24, 12, 24, 12]);
    }, { scale: 2 });
    await shoot(`icon-panel-${theme}`, DESKTOP, theme, async page => {
      const header = await openPanel(page); await header.click();
      await page.getByRole("button", { name: prRowName(142) }).first().waitFor();
      const tab = page.getByText("Follow-up", { exact: true }).filter({ visible: true }).last();
      return around(tab, [180, 14, 80, 14]);
    }, { scale: 2 });
    await shoot(`icon-cmdk-${theme}`, DESKTOP, theme, async page => {
      await openPanel(page); await page.keyboard.press("Control+k");
      await page.keyboard.type("follow-up");
      const item = page.getByText(/open for this workspace/).filter({ visible: true }).first();
      await item.waitFor();
      return around(item, [180, 60, 320, 120]);
    }, { scale: 2 });
    await shoot(`icon-phone-${theme}`, PHONE, theme, async page => {
      await openHome(page); await page.setViewportSize(PHONE);
      // On a phone Home is full screen: its back arrow (top left) leaves Home for a Paseo page whose menu button (same
      // spot) opens the sidebar drawer.
      // Home's status strip, drawn on a phone too (scripts/ui-home.mjs); its Morning brief row left in 2.8.0 (f4ada8132).
      const home = page.getByRole("toolbar", { name: "Status", exact: true }).filter({ visible: true }).first();
      await home.waitFor();
      await page.mouse.click(28, 36);
      await home.waitFor({ state: "hidden" }); // Paseo's start page or new-workspace page, both with the menu button
      await page.mouse.click(28, 36);
      const row = sidebarRow(page); await row.waitFor();
      return { x: 0, y: Math.max(0, (await row.boundingBox()).y - 160), width: PHONE.width, height: 360 };
    });
  }
}
