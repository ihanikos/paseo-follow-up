// --only shortcut: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["shortcut"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, seeded, call, out, billing }) => shortcutShots({ shoot, seeded, call, out, billing }),
};

async function shortcutShots({ shoot, seeded, call, out, billing }) {
  const { DESKTOP, NEW_NAME, PASEO_ACTIONS, actPlanned, failures, log, openChat, openHome, openSettingsAt } = kit;
  const checks = [];
  const check = (name, okay, detail = {}) => { checks.push({ name, ok: !!okay, ...detail }); if (!okay) failures.push(`shortcut: ${name}`); log(`shortcut check ${okay ? "ok" : "FAILED"}: ${name} ${JSON.stringify(detail)}`); };
  const agent = seeded.workspaces.find(w => w.key === "audit").agentId;
  const setKey = value => actPlanned(call, agent, "set_display", { values: { search_shortcut: value } });
  const SEARCH = /^(Search, or ask the Assistant|Search workspaces, branches, PRs)$/;
  const onHome = page => page.url().includes("/surface/follow-up");
  const searchFocused = page => page.evaluate(() => { const a = document.activeElement; return !!a && /^(Search, or ask the Assistant|Search workspaces, branches, PRs)$/.test(a.getAttribute("aria-label") ?? a.getAttribute("placeholder") ?? ""); });
  const settle = async (page, ok) => { for (let i = 0; i < 20; i++) { if (await ok()) return true; await page.waitForTimeout(150); } return false; };
  const inComposer = async page => {
    await openChat(page, billing.title, billing.prompt);
    const composer = page.locator("textarea").filter({ visible: true }).last();
    await composer.click(); await composer.fill("draft");
    return composer;
  };
  await setKey("mod-shift-k");
  await shoot("shortcut-check", DESKTOP, "dark", async page => {
    await page.goto(kit.ORIGIN); await page.getByText("Follow-up", { exact: true }).first().waitFor();
    await inComposer(page);
    const chatBefore = page.url();
    await page.keyboard.press("Control+/"); await page.waitForTimeout(800);
    check("Ctrl+/ does not open Home with the default key", page.url() === chatBefore && !await searchFocused(page));
    await page.keyboard.press("Control+Shift+K");
    check("Ctrl+Shift+K from the composer opens Home with the cursor in its search", await settle(page, async () => onHome(page) && await searchFocused(page)), { url: page.url() });
    // Already on Home, with the cursor elsewhere: only the cursor moves.
    await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur()); await page.waitForTimeout(300);
    const before = page.url();
    await page.keyboard.press("Control+Shift+K");
    check("on Home it only moves the cursor", await settle(page, () => searchFocused(page)) && page.url() === before, { before, after: page.url() });
    // Paseo's sidebar collapsed (its own Ctrl+B): the key needs no sidebar row.
    await inComposer(page);
    await page.keyboard.press("Control+b"); await page.waitForTimeout(400);
    const sidebarRow = await page.getByText("Follow-up", { exact: true }).filter({ visible: true }).count();
    await page.locator("textarea").filter({ visible: true }).last().click();
    await page.keyboard.press("Control+Shift+K");
    check("works with Paseo's sidebar collapsed", await settle(page, async () => onHome(page) && await searchFocused(page)), { sidebarRowsVisible: sidebarRow });
    await page.keyboard.press("Control+b"); await page.waitForTimeout(300);
    // None: nothing happens, and the composer keeps its draft.
    await setKey("none"); await page.reload();
    await inComposer(page);
    const chat = page.url();
    await page.keyboard.press("Control+Shift+K"); await page.waitForTimeout(800);
    check("None does nothing", page.url() === chat && !await searchFocused(page), { url: page.url() });
    // Ctrl+Shift+K: works, and Ctrl+/ no longer does; both after a reload too.
    await setKey("mod-shift-k"); await page.reload();
    for (const pass of ["after choosing it", "after a reload"]) {
      if (pass === "after a reload") await page.reload();
      await inComposer(page);
      const at = page.url();
      await page.keyboard.press("Control+/"); await page.waitForTimeout(800);
      check(`Ctrl+/ does nothing once Ctrl+Shift+K is chosen (${pass})`, page.url() === at, { url: page.url() });
      await page.keyboard.press("Control+Shift+K");
      check(`Ctrl+Shift+K opens Home's search (${pass})`, await settle(page, async () => onHome(page) && await searchFocused(page)), { url: page.url() });
    }
    await setKey("mod-shift-k");
  });
  // Renders: the settings row, Home's search chip, the ⌘K row; light and dark.
  for (const mac of [false, true]) for (const theme of ["light", "dark"]) {
    const suffix = `${mac ? "mac-" : ""}${theme}`;
    // Paseo 0.20+ draws the key with its own badge, in Apple's modifier order on a Mac (⇧⌘K).
    const label = mac ? (PASEO_ACTIONS ? "⇧⌘K" : "⌘⇧K") : "Ctrl+Shift+K";
    const options = mac ? { init: () => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }) } : {};
    await shoot(`shortcut-settings-${suffix}`, DESKTOP, theme, async page => {
      await openSettingsAt(page, "general", DESKTOP);
      const row = page.getByText("Search from anywhere", { exact: true }).filter({ visible: true }).first();
      await row.waitFor(); await row.evaluate(el => el.scrollIntoView({ block: "center" }));
      return { x: 400, y: 0, width: DESKTOP.width - 400, height: DESKTOP.height };
    }, options);
    await shoot(`shortcut-home-${suffix}`, DESKTOP, theme, async page => { await openHome(page); await page.getByRole("textbox", { name: SEARCH }).first().waitFor();
      const chip = page.getByText(label, { exact: true }).filter({ visible: true }).first();
      await chip.waitFor();
      // Paseo 0.20+: Search is a Paseo action whose key the developer can change, so the hover title says "The search
      // key" (client/home-chrome.tsx ANY_KEY) and the chip is Paseo's own badge. Older Paseo names the key itself.
      const title = `${PASEO_ACTIONS ? "The search key" : label} from anywhere · / on Home`;
      check(`${suffix}: Home hover title names both keys`, await page.getByTitle(title, { exact: true }).count() > 0);
      // Paseo 0.20's badge is hidden from accessibility: the Dispatch button names the key it draws.
      if (PASEO_ACTIONS) check(`${suffix}: Dispatch's accessible name names its key`, await page.getByRole("button", { name: new RegExp(`^${NEW_NAME} \\((Ctrl\\+Shift\\+O|⇧⌘O)\\)$`) }).count() > 0);
      await page.getByTitle(title, { exact: true }).first().hover(); page.keepPointer = true;
      return { x: 320, y: 0, width: 840, height: 220 }; }, options);
    await shoot(`shortcut-cmdk-${suffix}`, DESKTOP, theme, async page => {
      await openHome(page); await page.keyboard.press(mac ? "Meta+k" : "Control+k");
      await page.keyboard.type("Follow-up: Search"); await page.getByText(PASEO_ACTIONS ? "Follow-up: Search" : `Follow-up: Search (${label})`, { exact: true }).first().waitFor();
    }, options);
  }
  await fs.writeFile(join(out, "shortcut.json"), JSON.stringify(checks, null, 2));
  log(`shortcut: ${checks.filter(c => c.ok).length}/${checks.length} checks passed`);
}
