// --only submenus: an item with children opens a submenu beside its menu (submenus-open-beside-their-item): Later in a
// row's menu and Home's Display menu, in the middle and at the right edge, by mouse and by keys, and in place on a phone.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { homeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["submenus"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot }) => submenuShots({ shoot }),
};

const TITLE = "Billing retries";
async function submenuShots({ shoot }) {
  const { BASE, PHONE, VIEW, openHome, out } = kit;
  const VP = { width: 1440, height: 900 };
  const results = [];
  const note = (name, checks) => results.push({ name, ...checks, ok: Object.values(checks).every(v => v !== false) });
  const main = page => page.getByRole("menu", { name: `Actions for ${TITLE}` });
  const fly = (page, name = "Later") => page.getByRole("menu", { name, exact: true });
  const later = page => main(page).getByRole("menuitem", { name: "Later", exact: true });
  const mid = async l => { const b = await l.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, b }; };
  const up = l => l.count().then(n => n > 0);
  const focused = page => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "");
  const keep = page => { page.keepPointer = true; page.keepFocus = true; };
  const openAt = async (page, edge = false, keyboard = false) => {
    await page.setViewportSize(VP); await openHome(page);
    const row = await homeRow(page, TITLE); await row.scrollIntoViewIfNeeded();
    if (keyboard) { await row.focus(); await page.keyboard.press("Shift+F10"); }
    else { const b = await row.boundingBox(); await row.click({ button: "right", position: { x: edge ? b.width - 30 : 160, y: 18 } }); }
    await main(page).waitFor(); await page.waitForTimeout(300);
  };
  /** Milliseconds from the pointer reaching the item to its submenu drawn, timed in the page. */
  const openMs = async (page, at) => {
    const timed = page.evaluate(() => new Promise(done => {
      let from = 0;
      addEventListener("pointermove", e => { if (!from && e.target.closest?.('[data-submenu="later"]')) from = performance.now(); }, true);
      const look = () => { const m = [...document.querySelectorAll('[role="menu"][aria-label="Later"]')].find(m => getComputedStyle(m).opacity === "1"); if (m && from) done(performance.now() - from); else requestAnimationFrame(look); };
      look(); setTimeout(() => done(-1), 5000);
    }));
    await page.waitForTimeout(50); await page.mouse.move(at.x, at.y); return Math.round(await timed);
  };
  const placed = async (page, side) => {
    const m = await main(page).boundingBox(), f = await fly(page).boundingBox(), l = (await mid(later(page))).b, vp = page.viewportSize();
    return (side === "right" ? f.x >= m.x + m.width - 6 : f.x + f.width <= m.x + 6) && f.x >= 0 && f.x + f.width <= vp.width && f.y >= 0 && f.y + f.height <= vp.height && Math.abs(f.y + 4 - l.y) < 6;
  };
  for (const theme of ["light", "dark"]) {
    await shoot(`submenus-right-${theme}`, VP, theme, async page => {
      await openAt(page);
      const at = await mid(later(page)), ms = [];
      for (let i = 0; i < 5; i++) { await page.mouse.move(at.x, at.y + 400); await fly(page).waitFor({ state: "hidden" }); ms.push(await openMs(page, at)); }
      const median = [...ms].sort((a, b) => a - b)[2];
      const right = await placed(page, "right");
      const aria = await later(page).evaluate(e => [e.getAttribute("aria-haspopup"), e.getAttribute("aria-expanded")].join());
      // Slowly on a diagonal over the next items, into the submenu's last choice.
      const last = await mid(fly(page).getByRole("menuitem").last()); let kept = true;
      for (let i = 1; i <= 20; i++) { await page.mouse.move(at.x + (last.x - at.x) * i / 20, at.y + (last.y - at.y) * i / 20); await page.waitForTimeout(30); kept &&= await up(fly(page)); }
      await page.waitForTimeout(500); kept &&= await up(fly(page));
      // Out to a plain item below: it closes; a click opens it at once and never closes it again.
      const plain = await mid(main(page).getByRole("menuitem").last());
      await page.mouse.move(plain.x, plain.y); await page.waitForTimeout(600); const closed = !await up(fly(page));
      await later(page).click(); await fly(page).waitFor(); await page.waitForTimeout(300); const clicked = await up(fly(page));
      await page.keyboard.press("Escape"); await fly(page).waitFor({ state: "hidden" }); const escape = await up(main(page));
      await page.mouse.move(at.x + 4, at.y); await fly(page).waitFor(); await page.waitForTimeout(200);
      note(`right-${theme}`, { ms: ms.join(" "), quick: median > 0 && median <= 150, right, aria, says: aria === "menu,true", kept, closed, clicked, escape });
      keep(page);
    });
    await shoot(`submenus-left-${theme}`, VP, theme, async page => {
      await openAt(page, true);
      // The window's right edge comes close to the menu: too little room there for the submenu.
      const m = await main(page).boundingBox(); await page.setViewportSize({ width: Math.round(m.x + m.width + 60), height: VP.height }); await page.waitForTimeout(400);
      const at = await mid(later(page));
      await page.mouse.move(at.x, at.y); await fly(page).waitFor(); await page.waitForTimeout(200);
      note(`left-${theme}`, { left: await placed(page, "left") }); keep(page);
    });
    await shoot(`submenus-keys-${theme}`, VP, theme, async page => {
      await page.mouse.move(2, 2); await openAt(page, false, true);
      const labels = await main(page).getByRole("menuitem").evaluateAll(els => els.map(e => e.getAttribute("aria-label")));
      for (let i = 0; i < labels.indexOf("Later"); i++) await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowRight"); await fly(page).waitFor(); await page.waitForTimeout(150);
      const all = await fly(page).getByRole("menuitem").evaluateAll(els => els.map(e => e.getAttribute("aria-label")));
      const first = await focused(page) === all[0];
      await page.keyboard.press("ArrowDown"); const down = await focused(page) === all[1];
      await page.keyboard.press("n"); const typed = (await focused(page)).startsWith("N");
      await page.keyboard.press("ArrowLeft"); await fly(page).waitFor({ state: "hidden" });
      const left = await focused(page) === "Later" && await up(main(page));
      await page.keyboard.press("Enter"); await fly(page).waitFor(); await page.waitForTimeout(150);
      const enter = await focused(page) === all[0];
      await page.keyboard.press("Escape"); await fly(page).waitFor({ state: "hidden" });
      const escape = await focused(page) === "Later" && await up(main(page));
      await page.keyboard.press("ArrowDown"); const on = await focused(page) === labels[labels.indexOf("Later") + 1]; await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowRight"); await fly(page).waitFor(); await page.waitForTimeout(200);
      note(`keys-${theme}`, { first, down, typed, left, enter, escape, on }); keep(page);
    });
    await shoot(`submenus-display-${theme}`, VP, theme, async page => {
      await page.setViewportSize(VP); await openHome(page);
      await page.getByRole("button", { name: /^Display: / }).filter({ visible: true }).first().click();
      const display = page.getByRole("menu", { name: "Display", exact: true });
      // The keys walk this menu too, and a pick in Details keeps its submenu open.
      await page.keyboard.press("End"); await page.keyboard.press("ArrowRight"); await fly(page, "Details").waitFor();
      // The mouse rests on the button that opened the menu; bumping it there closes nothing the keys opened.
      const rest = await mid(page.getByRole("button", { name: /^Display: / }).filter({ visible: true }).first()); await page.mouse.move(rest.x + 2, rest.y + 1); await page.waitForTimeout(600);
      const words = async () => (await display.getByRole("menuitem", { name: /^Details/ }).textContent());
      const before = await words(); const change = async from => { for (let i = 0; i < 50 && await words() === from; i++) await page.waitForTimeout(100); return words(); };
      const kept = await focused(page) === "Branch"; await page.keyboard.press("Enter"); const after = await change(before);
      const toggled = after !== before && await up(fly(page, "Details")); await page.keyboard.press("Enter"); const again = await change(after);
      await page.keyboard.press("Escape"); await fly(page, "Details").waitFor({ state: "hidden" }); const stays = await up(display);
      const at = await mid(display.getByRole("menuitem", { name: /^Sort by/ })); await page.mouse.move(at.x, at.y); await fly(page, "Sort by").waitFor(); await page.waitForTimeout(200);
      const f = await fly(page, "Sort by").boundingBox(), m = await display.boundingBox();
      note(`display-${theme}`, { kept, before, after, again, toggled, restored: again === before, stays, beside: f.x + f.width <= m.x + 6 || f.x >= m.x + m.width - 6, noBack: !await up(page.getByRole("menuitem", { name: /^Back from/ })) }); keep(page);
    });
    // A narrow window draws the sheet: Later opens in place, on a click only.
    await shoot(`submenus-narrow-${theme}`, { width: 440, height: 900 }, theme, async page => {
      await openHome(page); await page.setViewportSize({ width: 440, height: 900 }); const row = await homeRow(page, TITLE); await row.scrollIntoViewIfNeeded(); const b = await row.boundingBox();
      await row.click({ button: "right", position: { x: Math.min(100, b.width / 2), y: 18 } });
      await main(page).waitFor(); await page.waitForTimeout(600);
      const at = await mid(later(page)); await page.mouse.move(at.x, at.y); await page.waitForTimeout(500); const still = !await up(fly(page));
      await later(page).click(); await main(page).getByRole("group", { name: "Later" }).waitFor();
      note(`narrow-${theme}`, { still, inPlace: !await up(fly(page)) }); keep(page);
    }, { noWide: "the narrow window is the point" });
    await shoot(`submenus-phone-${theme}`, PHONE, theme, async page => {
      await openHome(page); await page.setViewportSize(PHONE); const row = await homeRow(page, TITLE); await row.scrollIntoViewIfNeeded();
      const cdp = await page.context().newCDPSession(page);
      const touch = async (x, y, ms) => {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); await page.waitForTimeout(ms);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await page.waitForTimeout(700);
      };
      const b = await row.boundingBox(); await touch(b.x + 80, b.y + b.height / 2, 900);
      page.copyClock = (page.copyClock ?? BASE + VIEW) + 1000; await page.clock.setFixedTime(page.copyClock); await page.waitForTimeout(400);
      const at = await mid(page.getByRole("menuitem", { name: "Later", exact: true }).filter({ visible: true }).first()); await touch(at.x, at.y, 60);
      await page.getByRole("group", { name: "Later" }).waitFor();
      note(`phone-${theme}`, { inPlace: !await up(fly(page)) });
    });
  }
  await fs.writeFile(join(out, "submenus.json"), JSON.stringify(results, null, 2));
  const bad = results.filter(r => !r.ok);
  if (bad.length) kit.fail(`submenus: ${JSON.stringify(bad)}`);
}
