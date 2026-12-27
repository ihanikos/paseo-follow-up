// --only one-sidebar-row: Follow-up's four sidebar rows (before) and one row with buttons (after), one-sidebar-row.

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
/** What a fresh developer's sidebar shows: one row since 2.9.1 (Display `sidebar_rows` unset). */
const FRESH_ONE = true;

export default {
  names: ["one-sidebar-row"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded, out }) => oneRowShots({ shoot, call, seeded, out }),
};

/**
 * one-sidebar-row: the sidebar's top with Follow-up's four rows (`osr-four-*`) and with One row on (`osr-one-*`), at
 * a phone's drawer, 1440 and 2560, and the Settings card that switches it, light and dark; then One row with Catch up
 * open (its button lit), and first a fresh developer's sidebar (`osr-fresh-*`, one row by default). Paseo's History, Search and Schedules rows are off first, as in sidebar-mark. Fails when the
 * one row draws fewer buttons than rows that are on, a phone button is under 44 px, or the page scrolls sideways.
 */
async function oneRowShots({ shoot: shootAny, call, seeded, out }) {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  /** Each shot's box around Follow-up's sidebar entries, in CSS pixels, for the review marks (osr-boxes.json). */
  const boxes = {};
  const { PHONE, actPlanned, failures, log, openHome, openSettingsAt } = kit;
  const caller = seeded.workspaces[0].agentId;
  const init = { init: `try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch {}`, noWide: true };
  const shoot = (name, vp, theme, drive) => shootAny(`osr-${name}-${theme}`, vp, theme, drive, init);
  const set = async values => { await actPlanned(call, caller, "set_display", { values }); await new Promise(r => setTimeout(r, 1500)); };
  const paseoRows = async page => {
    await page.goto(`${kit.ORIGIN}/settings/sidebar`);
    await page.getByTestId("sidebar-nav-section-header").waitFor({ timeout: 30_000 });
    for (const id of ["history", "search", "schedules"]) {
      const sw = page.getByTestId(`sidebar-nav-toggle-${id}`);
      if (await sw.count() && (await sw.getAttribute("aria-checked")) !== "false") { await sw.click(); await page.waitForTimeout(200); }
    }
  };
  const drawer = async (page, vp) => {
    await page.setViewportSize(vp); await page.waitForTimeout(400);
    const row = page.getByText(/^(New workspace|Workspaces)$/).filter({ visible: true });
    for (let i = 0; i < 3 && !await row.count(); i++) {
      const lead = await page.evaluate(() => [...document.querySelectorAll('[role="button"], button')].map(b => ({ b, r: b.getBoundingClientRect() })).filter(({ r }) => r.width && r.top < 100 && r.left < 120)
        .map(({ r }) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }))[0] ?? null);
      if (!lead) break; await page.mouse.click(lead.x, lead.y); await page.waitForTimeout(1200);
    }
  };
  // Paseo 0.21's phone drawer folds plugin rows under "Plugins": open it.
  const plugins = async page => { const p = page.getByText("Plugins", { exact: true }).filter({ visible: true }); if (await p.count() && !await page.getByText("Follow-up", { exact: true }).filter({ visible: true }).count()) { await p.first().click({ timeout: 5000, force: true }).catch(() => {}); await page.getByText("Follow-up", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 10_000 }); await page.waitForTimeout(1200); } };
  // The sidebar at its top, so Follow-up's entries show whole (a scroll kept from Settings → Sidebar cut the first row).
  const sidebarTop = async page => { await page.evaluate(() => { for (const el of document.querySelectorAll("*")) { const r = el.getBoundingClientRect(); if (el.scrollTop > 0 && r.left < 60) el.scrollTop = 0; } }); await page.waitForTimeout(300); };
  // The union of Follow-up's rows: each label's row (its widest ancestor still inside the sidebar), never Paseo's rows.
  const entriesBox = page => page.evaluate(() => {
    const own = e => [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim();
    const labels = ["Follow-up", "Catch up", "Dispatch", "Pull requests"];
    const hits = [...document.querySelectorAll("div,span")].filter(e => labels.includes(own(e)) && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().left < 120 && e.getBoundingClientRect().top < 700);
    const rects = hits.map(e => { let row = e; while (row.parentElement && row.parentElement.getBoundingClientRect().height < 60 && row.parentElement.getBoundingClientRect().width < innerWidth * 0.5) row = row.parentElement; return row.getBoundingClientRect(); });
    if (!rects.length) return null;
    const x = Math.min(...rects.map(r => r.left)), y = Math.min(...rects.map(r => r.top)), r = Math.max(...rects.map(r => r.right)), b = Math.max(...rects.map(r => r.bottom));
    return { x, y, width: r - x, height: b - y, vw: innerWidth };
  });
  const report = async (page, name, one, phone = false) => {
    boxes[name] = await entriesBox(page);
    const buttons = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="follow-up-one-row-"]')].filter(e => e.getBoundingClientRect().width).map(e => ({ id: e.dataset.testid, w: Math.round(e.getBoundingClientRect().width), label: e.getAttribute("aria-label") })));
    const rows = await page.evaluate(() => [...document.querySelectorAll('[role="button"], a')].map(b => b.innerText?.trim()).filter(t => t && /^(Follow-up|Catch up|Dispatch|Pull requests|New workspace)\b/.test(t)).slice(0, 6));
    log(`one-sidebar-row: ${name}: rows ${rows.map(r => r.replace(/\s+/g, " ")).join(" | ")}; buttons ${buttons.map(b => `${b.label} ${b.w}px`).join(", ")}`);
    if (one && buttons.length < 4) failures.push(`one-sidebar-row: ${name} draws ${buttons.length} buttons, expected 4`);
    if (!one && buttons.length) failures.push(`one-sidebar-row: ${name} draws the one row while it is off`);
    if (phone && buttons.some(b => b.w < 44)) failures.push(`one-sidebar-row: ${name} has a button under 44 px`);
    if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) failures.push(`one-sidebar-row: ${name} scrolls sideways`);
  };
  const settingsCard = async (page, vp) => {
    await page.setViewportSize(vp); await openSettingsAt(page, "display", vp);
    const head = page.getByText("Sidebar", { exact: true }).filter({ visible: true }).first(); await head.waitFor({ timeout: 60_000 });
    await head.evaluate(el => el.scrollIntoView({ block: "start" })); await page.evaluate(() => { for (const el of document.querySelectorAll("*")) if (el.scrollTop > 0) el.scrollTop -= 24; });
    await page.waitForTimeout(800);
  };
  const catchUp = async page => { await openHome(page); await page.waitForTimeout(1500); await page.getByTestId("follow-up-one-row-catchUp").filter({ visible: true }).first().click(); await page.waitForTimeout(2500); };
  const SIZES = [["1440", { width: 1440, height: 900 }], ["2560", { width: 2560, height: 1440 }]];
  // A fresh developer (`osr-fresh-*`): no Display value set by the scene, so the sidebar shows the default.
  for (const theme of ["light", "dark"]) {
    await shoot("fresh-phone", PHONE, theme, async page => { await paseoRows(page); await openHome(page); await page.waitForTimeout(1000); await drawer(page, PHONE); await page.waitForTimeout(800); await plugins(page); await sidebarTop(page); await report(page, `fresh-phone-${theme}`, FRESH_ONE, true); });
    await shoot("fresh-1440", SIZES[0][1], theme, async page => { await page.setViewportSize(SIZES[0][1]); await paseoRows(page); await openHome(page); await page.waitForTimeout(1500); await sidebarTop(page); await report(page, `fresh-1440-${theme}`, FRESH_ONE); });
  }
  for (const [tag, one] of [["four", false], ["one", true]]) {
    await set({ showSidebar: true, enable_catch_up_sidebar_row: true, enable_new_sidebar_row: true, enable_prs_sidebar_row: true, sidebar_rows: one ? "one" : "four" });
    for (const theme of ["light", "dark"]) {
      await shoot(`${tag}-phone`, PHONE, theme, async page => { await paseoRows(page); await openHome(page); await page.waitForTimeout(1000); await drawer(page, PHONE); await page.waitForTimeout(800); await plugins(page); await sidebarTop(page); await report(page, `${tag}-phone-${theme}`, one, true); });
      for (const [w, vp] of SIZES) await shoot(`${tag}-${w}`, vp, theme, async page => { await page.setViewportSize(vp); await paseoRows(page); await openHome(page); await page.waitForTimeout(1500); await sidebarTop(page); await report(page, `${tag}-${w}-${theme}`, one); });
      await shoot(`${tag}-settings`, SIZES[0][1], theme, page => settingsCard(page, SIZES[0][1]));
    }
  }
  for (const theme of ["light", "dark"]) await shoot("one-catchup-1440", SIZES[0][1], theme, async page => { await page.setViewportSize(SIZES[0][1]); await paseoRows(page); await catchUp(page); await sidebarTop(page); await report(page, `one-catchup-1440-${theme}`, true); });
  await set({ sidebar_rows: "one" });
  writeFileSync(join(out, "osr-boxes.json"), JSON.stringify(boxes, null, 1));
  log(`one-sidebar-row: boxes ${JSON.stringify(boxes)}`);
}
