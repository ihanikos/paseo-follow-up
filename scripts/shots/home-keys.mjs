// --only home-keys: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["home-keys"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, out }) => homeKeysShots({ shoot, out }),
};

/**
 * shortcut (every-shortcut-is-configurable-and-never-paseo-s): the search-from-anywhere key, end to end. Headless
 * Chromium on Linux is "not a Mac", so the default is Ctrl+Shift+K. From an agent chat with the cursor in the composer it
 * opens Home with the cursor in Home's search; on Home it only moves the cursor; with Paseo's sidebar collapsed (its own
 * Ctrl+B) it still works; None does nothing; Ctrl+Shift+K works by default and Ctrl+/ does nothing, also after a
 * reload. Renders: Settings → General's key rows, Home's search chip and the ⌘K row, light and dark.
 * Writes shortcut.json; any failed check fails the run.
 */
/**
 * the-selected-workspace-opens-with-enter (AGENTS.md invariant 57): every way of selecting a workspace on Home, then
 * Enter (or O), lands in its chat; Enter on another control stays that control's; S toggles the keys sheet. Renders:
 * Home after a search pick (the selection and Open's ↵ hint), and the keys sheet, light and dark. Writes
 * `home-keys.json`.
 */
async function homeKeysShots({ shoot, out }) {
  const { DESKTOP, failures, log, openHome } = kit;
  const checks = [];
  const check = (name, okay, detail = {}) => { checks.push({ name, ok: !!okay, ...detail }); if (!okay) failures.push(`home-keys: ${name}`); log(`home-keys check ${okay ? "ok" : "FAILED"}: ${name} ${JSON.stringify(detail)}`); };
  const TITLE = "Contact import";
  const onHome = page => page.url().includes("/surface/follow-up");
  const settle = async (page, ok) => { for (let i = 0; i < 20; i++) { if (await ok()) return true; await page.waitForTimeout(150); } return false; };
  const search = page => page.getByRole("textbox", { name: /^(Search, or ask the Assistant|Search workspaces, branches, PRs)$/ }).filter({ visible: true }).first();
  // The detail pane shows the pick: its title heading and its Open button (Open full until ae51eb3a6, client/home.tsx).
  const paneShows = async page => await page.getByRole("heading", { name: TITLE }).filter({ visible: true }).count() > 0
    && await page.getByRole("button", { name: /^Open(?: ↵)?$/ }).filter({ visible: true }).count() > 0;
  const searchPick = async page => {
    await openHome(page);
    await page.keyboard.press("/");
    await search(page).fill(TITLE);
    await page.getByText(TITLE).filter({ visible: true }).first().waitFor();
    await page.keyboard.press("Enter");
    return settle(page, () => paneShows(page));
  };
  const leftForChat = async (page, before) => settle(page, async () => !onHome(page) || page.url() !== before);
  await shoot("home-keys-check", DESKTOP, "dark", async page => {
    // The search path: / (or ⌘⇧K), type, Enter shows it, Enter again opens it.
    check("search: the first Enter shows the result in the pane", await searchPick(page));
    const at = page.url();
    const where = () => page.evaluate(() => { const a = document.activeElement; return a === document.body ? "body" : `${a?.tagName}:${a?.getAttribute("aria-label") ?? a?.id ?? ""}`; });
    check("search: the first Enter stays on Home", onHome(page), { url: at, focus: await where() });
    await page.keyboard.press("Enter");
    check("search: Enter again opens the workspace's chat", await leftForChat(page, at), { url: page.url() });
    // Esc out of the search (clear, then leave): Enter opens the selection.
    await searchPick(page);
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    const esc = page.url();
    check("search: Esc twice leaves the selection on Home", onHome(page) && await paneShows(page), { url: esc, focus: await where(), query: await search(page).inputValue() });
    await page.keyboard.press("Enter");
    check("after Esc out of the search, Enter opens the selection", await leftForChat(page, esc), { url: page.url() });
    // A click on the row, then Enter; and O.
    for (const key of ["Enter", "o"]) {
      await openHome(page);
      await openHomeRow(page, TITLE); await page.waitForTimeout(300);
      const before = page.url();
      await page.keyboard.press(key);
      check(`a clicked row opens with ${key}`, await leftForChat(page, before), { url: page.url() });
    }
    // Coming back to Home with a selection and nothing focused (Paseo's sidebar, or Home's own title).
    await openHome(page);
    await openHomeRow(page, TITLE); await page.waitForTimeout(300);
    await page.evaluate(() => (document.activeElement)?.blur?.());
    const body = page.url();
    await page.keyboard.press("Enter");
    check("with nothing focused, Enter opens the selection", await leftForChat(page, body), { url: page.url() });
    // Enter on another control stays that control's: the sort button opens its menu, Home stays.
    await openHome(page);
    await openHomeRow(page, TITLE); await page.waitForTimeout(300);
    const sort = page.getByRole("button", { name: /^Display: / }).filter({ visible: true }).first();
    await sort.focus(); const stay = page.url();
    await page.keyboard.press("Enter"); await page.waitForTimeout(600);
    check("Enter on the Display button opens its menu and stays on Home", page.url() === stay && await page.getByRole("menu").filter({ visible: true }).count() > 0, { url: page.url() });
    await page.keyboard.press("Escape");
    // S toggles the keys sheet; S typed in the search types.
    await openHome(page); await page.waitForTimeout(300);
    await page.evaluate(() => (document.activeElement)?.blur?.());
    const sheet = () => page.getByRole("dialog", { name: "Home keys" }).filter({ visible: true }).count();
    await page.keyboard.press("s");
    check("S shows the keys", await settle(page, async () => await sheet() === 1));
    await page.keyboard.press("s");
    check("S again hides them", await settle(page, async () => await sheet() === 0));
    await page.keyboard.press("/"); await page.keyboard.type("s");
    check("S in the search types", await search(page).inputValue() === "s" && await sheet() === 0);
  });
  for (const theme of ["light", "dark"]) {
    await shoot(`home-keys-picked-${theme}`, DESKTOP, theme, async page => { await searchPick(page); page.keepFocus = true; });
    await shoot(`home-keys-sheet-${theme}`, DESKTOP, theme, async page => {
      await openHome(page); await openHomeRow(page, TITLE); await page.waitForTimeout(300);
      await page.evaluate(() => (document.activeElement)?.blur?.());
      await page.keyboard.press("s");
      await page.getByRole("dialog", { name: "Home keys" }).filter({ visible: true }).first().waitFor();
    });
  }
  // A run filtered to the renders (--shot '^home-keys-sheet') runs no checks: it leaves an earlier home-keys.json alone
  // rather than overwriting its record with an empty list.
  if (checks.length) await fs.writeFile(join(out, "home-keys.json"), JSON.stringify(checks, null, 2));
}
