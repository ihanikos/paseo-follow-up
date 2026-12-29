// --only feature-switches: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";
import { tmpdir } from "node:os";
import { chatComposer } from "../composer.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["feature-switches"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded }) => featureSwitchShots({ shoot, call, seeded }),
};

/** enable_cards' switch in Settings → Display ("Agent cards" before e8232b0a0). */
const CARDS_SWITCH = "Screenshots and reports from agents";

/**
 * The 2.6 feature switches (`--only feature-switches`, settings-turn-features-off-for-agents): Settings → Display →
 * Screenshots and reports from agents (enable_cards) and Questions you ask in chat, and Settings → Display → Show Follow-up beside a chat, desktop 1440 and 390, light and dark;
 * then each feature off: a workspace with cards shows none in Home's pane (desktop and phone), and with the chat setting
 * and Show Follow-up beside a chat off a sidebar row opens the chat alone (desktop: a phone never docks). Each shot
 * fails on what the switch should have removed, and on sideways scroll.
 */
async function featureSwitchShots({ shoot, call, seeded }) {
  const { CARD_STATES, DESKTOP, PHONE, actPlanned, cardSpecs, openHome, openSettingsAt, writeCardFixtures } = kit;
  const checkout = seeded.workspaces.find(w => w.key === "cards-checkout");
  const spec = CARD_STATES[0];
  await writeCardFixtures(join(tmpdir(), "follow-up-shots-fixture", "app"));
  for (const c of cardSpecs().slice(0, 2)) await call("follow.show", { agentId: checkout.agentId, ...c });
  const vis = (page, text) => page.getByText(text, { exact: true }).filter({ visible: true }).first();
  const noSideways = async (page, name) => { if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`); };
  const set = values => actPlanned(call, checkout.agentId, "set_display", { values });
  for (const theme of ["light", "dark"]) for (const [device, size] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    await set({ enable_cards: true, enable_chat_questions: true, enable_dock_beside_chat: true });
    await shoot(`fs-settings-agents-${device}-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openSettingsAt(page, "display", size);
      await vis(page, CARDS_SWITCH).waitFor({ timeout: 60_000 });
      await vis(page, "Chats").evaluate(el => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(600); await noSideways(page, "fs-settings-agents");
    });
    await shoot(`fs-settings-display-${device}-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openSettingsAt(page, "display", size);
      await vis(page, "Show Follow-up beside a chat").waitFor({ timeout: 60_000 });
      await vis(page, "Opening").evaluate(el => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(600); await noSideways(page, "fs-settings-display");
    });
    // Settings → Agents → Keep tasks moving: the tips switch (the how-to and the load line).
    await shoot(`fs-settings-coordination-${device}-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openSettingsAt(page, "agents", size);
      await kit.openSettingsRow(page, "Keep tasks moving");
      const sw = vis(page, "Give tips to an agent that runs other agents");
      await sw.waitFor({ timeout: 60_000 });
      // The page still lays out after the label appears (a phone's tabs and search), so scroll until it holds on screen.
      for (let i = 0; i < 5; i++) {
        await sw.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(600);
        if (await sw.evaluate(el => { const b = el.getBoundingClientRect(); return b.top > 0 && b.bottom < innerHeight; })) break;
      }
      await noSideways(page, "fs-settings-coordination");
      const r = await sw.evaluate(el => { const b = el.closest("[role=switch]")?.parentElement?.getBoundingClientRect() ?? el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round); });
      console.log(`fs-settings-coordination box ${device}-${theme} ${r.join(",")}`);
    });
    await set({ enable_cards: false, enable_chat_questions: false });
    await shoot(`fs-cards-off-settings-${device}-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openSettingsAt(page, "display", size);
      await vis(page, CARDS_SWITCH).waitFor({ timeout: 60_000 });
      await vis(page, "Chats").evaluate(el => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(600);
    });
    await shoot(`fs-cards-off-home-${device}-${theme}`, size, theme, async page => {
      await openHome(page); await page.setViewportSize(size); await openHomeRow(page, spec.title);
      await page.locator('[data-testid^="follow-up-view-"]').filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(2500);
      if (await page.locator("[data-shown-card]").filter({ visible: true }).count()) throw new Error("fs-cards-off-home: a card is drawn with cards off");
      await noSideways(page, "fs-cards-off-home");
    });
  }
  // A sidebar row on the chat setting, Show Follow-up beside a chat off: the chat alone (a phone never docks).
  const shown = (page, place) => page.locator(`[data-testid="follow-up-view-${place}"]`).filter({ visible: true });
  for (const theme of ["light", "dark"]) {
    await set({ open_workspace_on: "chat", enable_dock_beside_chat: false });
    await shoot(`fs-dock-off-desktop-${theme}`, DESKTOP, theme, async page => {
      await openHome(page); await page.setViewportSize(DESKTOP); await openHomeRow(page, spec.title);
      await page.getByRole("button", { name: "Open", exact: true }).filter({ visible: true }).first().click();
      await page.getByText(spec.prompt).or(chatComposer(page)).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(2000);
      if (await shown(page, "panel").count()) throw new Error("fs-dock-off: the side panel docked with Show Follow-up beside a chat off");
      if (await shown(page, "tab").count()) throw new Error("fs-dock-off: a chat open showed the tab");
      await noSideways(page, "fs-dock-off");
    });
  }
  await set({ open_workspace_on: "view", enable_dock_beside_chat: true, enable_cards: true, enable_chat_questions: true });
}
