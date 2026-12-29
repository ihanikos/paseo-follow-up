// --only side-panel: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import { openHomeRow } from "../ui-home.mjs";
import { chatComposer } from "../composer.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["side-panel"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded }) => sidePanelShots({ shoot, call, seeded }),
};

/**
 * Where a picked row opens (`--only side-panel`, invariant 135) at 1280, light and dark: the workspace view's tab alone
 * (a view open), and the agent's chat with Follow-up docked in the side panel after a chat open from Follow-up's
 * sidebar list, Home's Open, Home's pane More → Open chat and the tab's Open chat. Each fails when a chat open shows the
 * tab, or leaves the side panel without Follow-up. Then the tab with the side panel opened beside it.
 */
async function sidePanelShots({ shoot, call, seeded }) {
  const { WORKSPACES, actPlanned, openChat, openHome } = kit;
  const spec = WORKSPACES.find(w => w.key === "billing");
  const agent = seeded.workspaces.find(w => w.key === "billing").agentId;
  const size = { width: 1280, height: 900 };
  const shown = (page, place) => page.locator(`[data-testid="follow-up-view-${place}"]`).filter({ visible: true });
  const sidebarList = async page => {
    await page.goto(`${kit.ORIGIN}/settings/sidebar`);
    await page.getByText("Default view", { exact: true }).first().click();
    await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
    await openHome(page); await page.setViewportSize(size);
    const view = page.getByTestId("plugin-sidebar-view");
    await view.getByRole("button", { name: new RegExp(`^${spec.title}`) }).first().waitFor({ timeout: 60_000 });
    return view;
  };
  // The chat is on screen: its first prompt, or (a chat already scrolled to its end) its composer.
  const chatShown = page => page.getByText(spec.prompt).or(chatComposer(page)).filter({ visible: true });
  const chatWithSide = async (page, name) => {
    await chatShown(page).first().waitFor({ timeout: 60_000 });
    await shown(page, "panel").first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1200);
    if (await shown(page, "tab").count()) throw new Error(`${name}: a chat open showed the Follow-up tab`);
    if (!await chatShown(page).count()) throw new Error(`${name}: the chat isn't showing`);
    if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
  };
  for (const theme of ["light", "dark"]) {
    await actPlanned(call, agent, "set_display", { values: { open_workspace_on: "view" } });
    await shoot(`side-tab-alone-${theme}`, size, theme, async page => {
      const view = await sidebarList(page);
      await view.getByRole("button", { name: new RegExp(`^${spec.title}`) }).first().click();
      await shown(page, "tab").first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1200);
      if (await shown(page, "panel").count()) throw new Error("side-tab-alone: a view open docked the side panel too");
    });
    await actPlanned(call, agent, "set_display", { values: { open_workspace_on: "chat" } });
    await shoot(`side-chat-sidebar-${theme}`, size, theme, async page => {
      const view = await sidebarList(page);
      await view.getByRole("button", { name: new RegExp(`^${spec.title}`) }).first().click();
      await chatWithSide(page, "side-chat-sidebar");
    });
    await shoot(`side-chat-home-${theme}`, size, theme, async page => {
      await openHome(page); await page.setViewportSize(size); await openHomeRow(page, spec.title);
      await page.getByRole("button", { name: "Open", exact: true }).filter({ visible: true }).first().click();
      await chatWithSide(page, "side-chat-home");
    });
    // Every other Open chat runs the same plan (2.6.0-beta.12: the pane's More opened the chat alone, live only).
    await shoot(`side-chat-home-menu-${theme}`, size, theme, async page => {
      await openHome(page); await page.setViewportSize(size); await openHomeRow(page, spec.title);
      await page.getByRole("button", { name: "More actions for this workspace" }).filter({ visible: true }).first().click({ timeout: 30_000 });
      await page.getByRole("menuitem", { name: /^Open chat/ }).filter({ visible: true }).first().click({ timeout: 30_000 });
      await chatWithSide(page, "side-chat-home-menu");
    });
    await actPlanned(call, agent, "set_display", { values: { open_workspace_on: "view" } });
    await shoot(`side-chat-from-tab-${theme}`, size, theme, async page => {
      const view = await sidebarList(page);
      await view.getByRole("button", { name: new RegExp(`^${spec.title}`) }).first().click();
      await shown(page, "tab").first().waitFor({ timeout: 60_000 });
      await shown(page, "tab").getByRole("button", { name: "Open chat", exact: true }).first().click({ timeout: 30_000 });
      await chatWithSide(page, "side-chat-from-tab");
    });
    await shoot(`side-tab-and-panel-${theme}`, size, theme, async page => {
      await page.setViewportSize(size);
      await openChat(page, spec.title, spec.prompt);
      await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
      await shown(page, "tab").first().waitFor({ timeout: 60_000 });
      await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
      await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
      // Q198: the tab is on screen, so the side panel's copy is one line, never the view twice.
      await page.getByTestId("follow-up-view-panel-in-tab").filter({ visible: true }).first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(1200);
      if (await shown(page, "panel").count()) throw new Error("side-tab-and-panel: the side panel repeats the view the tab shows");
    });
    // The chat in front of the tab: the side panel draws the full view again. The tab is opened from ⌘K, then the
    // sidebar list's row (open on chat) brings the chat to the front with the panel docked.
    await actPlanned(call, agent, "set_display", { values: { open_workspace_on: "chat" } });
    await shoot(`side-chat-with-tab-${theme}`, size, theme, async page => {
      const view = await sidebarList(page);
      const row = () => view.getByRole("button", { name: new RegExp(`^${spec.title}`) }).first();
      await row().click();
      await chatWithSide(page, "side-chat-with-tab (first open)");
      await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open for this workspace");
      await page.getByText("Follow-up: open for this workspace").first().waitFor(); await page.keyboard.press("Enter");
      await shown(page, "tab").first().waitFor({ timeout: 60_000 });
      await page.getByTestId("follow-up-view-panel-in-tab").filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await row().click();
      await chatWithSide(page, "side-chat-with-tab");
      if (await page.getByTestId("follow-up-view-panel-in-tab").filter({ visible: true }).count()) throw new Error("side-chat-with-tab: the panel stayed one line with the tab hidden");
    });
  }
}
