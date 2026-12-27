// --only activity-filter: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["activity-filter"],
  review: true,
  traits: ["repo-ops"],
  init: k => { kit = k; },
  run: ({ shoot, call, seeded }) => activityFilterShots({ shoot, call, seeded }),
};

/**
 * Display's Active filter (`--only activity-filter`, invariant 294), review only: Home on Last month and the sidebar
 * view on Last week at once (each surface its own), Home on a 390 phone, the Display menu on its root and on the
 * Active page (desktop and phone), and Settings → Display's two Active rows, light and dark, the full Paseo
 * window. Logs each surface's Active line and status counts; fails on sideways scroll.
 */
async function activityFilterShots({ shoot: shootAny, call, seeded }) {
  const { AF_NOW_MIN, AF_PINNED, AF_RECENT, BASE, DESKTOP, PHONE, actPlanned, failures, log, openHome, openSettingsAt, setDaemonClock } = kit;
  // Every page reads the shot's now, the ages' reference (seeded minutes are AF_NOW_MIN less each age).
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, async page => { await page.clock.setFixedTime(BASE + AF_NOW_MIN * 60_000); return drive(page); }, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  // The run sets the daemon back to BASE + VIEW after seeding; this shot's now is later, so the worker agrees with the pages.
  await setDaemonClock(BASE + AF_NOW_MIN * 60_000);
  const caller = seeded.workspaces[0].agentId;
  const pinned = seeded.workspaces.find(w => w.title === AF_PINNED[0]);
  await kit.client.setWorkspacePinned(pinned.workspaceId, true);
  await actPlanned(call, caller, "set_display", { values: { home_active: "30", sidebar_active: "7" } });
  await new Promise(r => setTimeout(r, 2500));
  const size = { ...DESKTOP, height: 1000 };
  const visible = l => l.filter({ visible: true }).first();
  const park = async (page, vp) => { page.keepPointer = true; await page.mouse.move(Math.round(vp.width / 2), 6); await page.waitForTimeout(500); };
  const sidebarView = async (page, on) => {
    await page.goto(`${kit.ORIGIN}/settings/sidebar`);
    // Paseo 0.19: the picker's button shows the current choice; "Default view" is Paseo's own list.
    await page.getByText(/^(Follow-up: Needs you|Default view)$/).first().click();
    await page.getByText(on ? "Follow-up: Needs you" : "Default view", { exact: true }).last().click();
    await page.waitForTimeout(300);
  };
  // Signed-off rows sit in Quiet, folded by default (and per project in narrow lists): open them, then every list back
  // to its top, since a fold's click scrolls it into view.
  const unfoldQuiet = async page => {
    await page.getByText(/^Active in the last /).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
    for (const b of await page.getByRole("button", { name: /^Quiet, \d+\. Expand$/i }).filter({ visible: true }).all()) { await b.click().catch(() => {}); await page.waitForTimeout(300); }
    for (let i = 0; i < 12; i++) {
      const b = page.getByRole("button", { name: /^(app|web|ops), \d+\. Expand$/ }).filter({ visible: true }).first();
      if (!await b.count()) break;
      await b.click().catch(() => {}); await page.waitForTimeout(300);
    }
    await page.evaluate(() => { for (const el of document.querySelectorAll("*")) if (el.scrollTop > 0) el.scrollTop = 0; });
    await page.waitForTimeout(400);
  };
  const report = async (page, name) => {
    const r = await page.evaluate(() => {
      const shown = el => el.getClientRects().length > 0;
      const where = el => el.closest('[data-testid="plugin-sidebar-view"]') ? "sidebar" : "home";
      const line = [...new Set([...document.querySelectorAll("div")].filter(el => shown(el) && el.children.length === 0 && /^Active in /.test(el.textContent ?? "")).map(el => `${where(el)}: ${el.textContent}`))];
      const counts = [...new Set([...document.querySelectorAll("[aria-label]")].filter(shown).map(el => `${where(el)}: ${el.getAttribute("aria-label")}`).filter(l => /Show only these/.test(l)))];
      return { line, counts, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    log(`${name}: line ${JSON.stringify(r.line)} | counts ${JSON.stringify(r.counts)}`);
    if (r.overflow > 1) failures.push(`activity-filter: ${name} scrolls sideways (${r.overflow}px)`);
  };
  const recentRow = AF_RECENT[2][0];
  const homeReady = async page => { await unfoldQuiet(page); await visible(page.getByText(recentRow, { exact: true })).waitFor({ timeout: 30_000 }); await page.waitForTimeout(800); };
  const homeDisplay = async page => { for (const b of await page.getByRole("button", { name: /^Display: / }).all()) if (await b.isVisible() && !await b.evaluate(e => !!e.closest('[data-testid="plugin-sidebar-view"]'))) { await b.click(); return; } throw new Error("no Home Display button"); };
  for (const theme of ["light", "dark"]) {
    await shoot(`af-build-home-1440-${theme}`, size, theme, async page => { await page.setViewportSize(size); await sidebarView(page, false); await openHome(page); await homeReady(page); await park(page, size); await report(page, `af-build-home-1440-${theme}`); });
    await shoot(`af-build-sidebar-1440-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await sidebarView(page, true); await openHome(page); await homeReady(page);
      await visible(page.getByTestId("plugin-sidebar-view").getByText(recentRow, { exact: true })).waitFor({ timeout: 30_000 }); await park(page, size); await report(page, `af-build-sidebar-1440-${theme}`);
    });
    await shoot(`af-build-home-390-${theme}`, PHONE, theme, async page => { await sidebarView(page, false); await openHome(page); await page.setViewportSize(PHONE); await homeReady(page); await report(page, `af-build-home-390-${theme}`); });
    for (const [w, vp] of [["1440", size], ["390", PHONE]]) {
      const open = async page => { await sidebarView(page, false); await openHome(page); if (vp === PHONE) await page.setViewportSize(PHONE); await homeReady(page); await homeDisplay(page); await visible(page.getByRole("menuitem", { name: /^Active/ })).waitFor({ timeout: 15_000 }); await page.waitForTimeout(500); };
      await shoot(`af-build-menu-root-${w}-${theme}`, vp, theme, async page => { await open(page); page.keepPointer = true; await report(page, `af-build-menu-root-${w}-${theme}`); });
      await shoot(`af-build-menu-active-${w}-${theme}`, vp, theme, async page => {
        await open(page); await visible(page.getByRole("menuitem", { name: /^Active/ })).click();
        await visible(page.getByText("Last month", { exact: true })).waitFor({ timeout: 15_000 }); await page.waitForTimeout(500); page.keepPointer = true; await report(page, `af-build-menu-active-${w}-${theme}`);
      });
      await shoot(`af-build-settings-${w}-${theme}`, vp, theme, async page => {
        await page.setViewportSize(vp); await openSettingsAt(page, "display", vp);
        await kit.openSettingsFold(page, /^How far back they go/);
        const row = visible(page.getByText("Home shows workspaces active", { exact: true }));
        await row.waitFor({ timeout: 60_000 }); await row.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(800);
        await report(page, `af-build-settings-${w}-${theme}`);
      });
    }
  }
}
