// --only header-button: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import { chatComposer } from "../composer.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["header-button"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded }) => headerButtonShots({ shoot, call, seeded }),
};

/**
 * What the header button opens (`--only header-button`, invariant 352), desktop 1440 light and dark, on Paseo 0.19
 * (HARNESS_PASEO=newest, agent-pins.json's newestPaseo): Settings → Display → Opening with what the header button opens and its
 * choices open; then from a chat, each choice after one press and after a second press. Workspace view: the tab in
 * front, then the chat again. Side panel: the chat with Follow-up docked beside it, then the side panel hidden. Each
 * fails when a press shows the wrong place, and on sideways scroll. Fictional only (example/app).
 */
async function headerButtonShots({ shoot, call, seeded }) {
  const { DESKTOP, WORKSPACES, actPlanned, openChat, openSettingsAt } = kit;
  const spec = WORKSPACES.find(w => w.key === "billing");
  const agent = seeded.workspaces.find(w => w.key === "billing").agentId;
  const size = DESKTOP;
  const shown = (page, place) => page.locator(`[data-testid="follow-up-view-${place}"]`).filter({ visible: true });
  const chatShown = page => page.getByText(spec.prompt).or(chatComposer(page)).filter({ visible: true });
  // The header's icon button, not the Follow-up tab (also a "Follow-up" button once the view is open): the narrow one.
  const press = async page => {
    const all = page.getByRole("button", { name: "Follow-up", exact: true }).filter({ visible: true });
    for (let i = 0; i < await all.count(); i++) { const box = await all.nth(i).boundingBox(); if (box && box.width < 60 && box.y < 80) return all.nth(i).click(); }
    throw new Error("no header button");
  };
  const noSideways = async (page, name) => { if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`); };
  const vis = (page, text) => page.getByText(text, { exact: true }).filter({ visible: true }).first();
  const fromChat = async page => { await page.setViewportSize(size); await openChat(page, spec.title, spec.prompt); await chatShown(page).first().waitFor({ timeout: 60_000 }); };
  for (const theme of ["light", "dark"]) {
    await actPlanned(call, agent, "set_display", { values: { header_button_opens: "side" } });
    await shoot(`hb-settings-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openSettingsAt(page, "display", size);
      await vis(page, "The button in a workspace's header opens").waitFor({ timeout: 60_000 });
      await vis(page, "Opening").evaluate(el => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(600); await noSideways(page, "hb-settings");
    });
    await shoot(`hb-settings-choices-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openSettingsAt(page, "display", size);
      await vis(page, "The button in a workspace's header opens").waitFor({ timeout: 60_000 });
      await vis(page, "Opening").evaluate(el => el.scrollIntoView({ block: "start" }));
      await vis(page, "Side panel").click();
      await page.getByText("Nothing: no button", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 10_000 });
      await page.waitForTimeout(600);
    });
    await actPlanned(call, agent, "set_display", { values: { header_button_opens: "view" } });
    await shoot(`hb-view-press-${theme}`, size, theme, async page => {
      await fromChat(page); await press(page);
      await shown(page, "tab").first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(1200);
      if (await shown(page, "panel").count()) throw new Error("hb-view-press: Workspace view docked the side panel");
      await noSideways(page, "hb-view-press");
    });
    await shoot(`hb-view-press-again-${theme}`, size, theme, async page => {
      await fromChat(page); await press(page);
      await shown(page, "tab").first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
      await press(page);
      await chatShown(page).first().waitFor({ timeout: 30_000 }); await page.waitForTimeout(1200);
      if (await shown(page, "tab").count()) throw new Error("hb-view-press-again: the second press left the tab in front");
      await noSideways(page, "hb-view-press-again");
    });
    await actPlanned(call, agent, "set_display", { values: { header_button_opens: "side" } });
    await shoot(`hb-side-press-${theme}`, size, theme, async page => {
      await fromChat(page); await press(page);
      await shown(page, "panel").first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(1200);
      if (await shown(page, "tab").count()) throw new Error("hb-side-press: Side panel opened the tab");
      if (!await chatShown(page).count()) throw new Error("hb-side-press: the chat left the front");
      await noSideways(page, "hb-side-press");
    });
    await shoot(`hb-side-press-again-${theme}`, size, theme, async page => {
      await fromChat(page); await press(page);
      await shown(page, "panel").first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
      await press(page);
      await page.waitForTimeout(1500);
      if (await shown(page, "panel").count()) throw new Error("hb-side-press-again: the second press left the side panel open");
      if (!await chatShown(page).count()) throw new Error("hb-side-press-again: the chat isn't showing");
      await noSideways(page, "hb-side-press-again");
    });
  }
  await actPlanned(call, agent, "set_display", { values: { header_button_opens: "view" } });
}
