// --only catch-up-later-keys: Catch up's Later times are chosen from the keyboard (ihanikos/paseo-follow-up#12). L opens
// them with focus on the first; Tab, Shift+Tab, and Down and Up walk them; Enter applies the focused one once and the
// deck moves on; Escape changes nothing. Real key presses on the real screen; what a key applied is read from the worker.
import { openCatchUp } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["catch-up-later-keys"],
  review: true,
  traits: ["seed-audit-billing-email"], // three workspaces: the deck has a card to move on to, and to walk past
  init: k => { kit = k; },
  run: ({ shoot, call }) => laterKeyShots({ shoot, call }),
};

const ASK = "Which failed charges should retry?";
async function laterKeyShots({ shoot, call }) {
  const { DESKTOP, failures, log, openHome } = kit;
  const snoozed = async () => (await call("follow.inbox-list", {})).rows.filter(r => r.snooze);
  const restore = async () => { const agentIds = (await snoozed()).map(r => r.agentId); if (agentIds.length) await call("follow.inbox-act", { action: "unsnooze", agentIds }); };
  const place = page => page.getByRole("heading", { name: /^Catch up/ }).filter({ visible: true }).first().textContent();
  const times = page => page.locator("[data-catch-up-later]").getByRole("button");
  const focused = page => page.evaluate(() => { const a = document.activeElement; return a?.closest("[data-catch-up-later]") ? a.getAttribute("aria-label") ?? a.textContent : "outside Later"; });
  /** Catch up on the question's card, Later opened with L: the times it offers and a check that records what differs. */
  const open = async (page, name) => {
    const check = (what, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); log(`${name} ${ok ? "ok" : "FAIL"}: ${what}${ok ? "" : ` (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`); if (!ok) failures.push(`${name}: ${what}`); };
    await openHome(page); await openCatchUp(page);
    const card = page.locator("[data-catch-up-card]").getByText(ASK).filter({ visible: true }).first();
    for (let i = 0; !(await card.isVisible()); i++) { if (i > 30) throw new Error(`no card shows ${ASK}`); await page.keyboard.press("j"); await page.waitForTimeout(250); }
    const start = await place(page);
    await page.keyboard.press("l"); await times(page).first().waitFor(); await page.waitForTimeout(300);
    const all = await times(page).evaluateAll(els => els.map(e => e.getAttribute("aria-label") ?? e.textContent));
    check("L focuses the first time", await focused(page), all[0]);
    const press = async (key, want) => { await page.keyboard.press(key); await page.waitForTimeout(200); check(`${key} focuses ${want}`, await focused(page), want); };
    const unchanged = async after => { check(`${after} keeps the card`, await place(page), start); check(`${after} puts nothing off`, (await snoozed()).length, 0); };
    // Enter on the second time, "Tonight 18:00" (the page's clock is noon UTC): applied once, to this card, and J walks on.
    const enter = async () => {
      await page.keyboard.press("Enter"); await times(page).first().waitFor({ state: "hidden" }); await page.waitForTimeout(800);
      check("Enter applies the second time once", (await snoozed()).map(r => r.snooze.until), ["2026-03-04T18:00:00.000Z"]);
      const next = await place(page); check("Enter moves the deck on", next !== start, true);
      await page.keyboard.press("j"); await page.waitForTimeout(300); check("J walks on after Enter", await place(page) !== next, true);
    };
    page.keepFocus = true;
    return { all, press, unchanged, enter, check };
  };
  const options = { setup: restore, noWide: "the keys are the point, not the layout" };

  await shoot("catch-up-later-keys-tab", DESKTOP, "light", async page => {
    const { all, press, unchanged, enter } = await open(page, "Later by Tab");
    await press("Tab", all[1]); await press("Shift+Tab", all[0]); await press("Tab", all[1]);
    await unchanged("Tab"); await enter();
  }, options);
  await shoot("catch-up-later-keys-escape", DESKTOP, "light", async page => {
    const { unchanged, check } = await open(page, "Later by Escape");
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    check("Escape closes Later", await times(page).count(), 0); await unchanged("Escape");
  }, options);
  await shoot("catch-up-later-keys-arrows", DESKTOP, "light", async page => {
    const { all, press, unchanged, enter } = await open(page, "Later by arrows");
    await press("ArrowDown", all[1]); await press("ArrowUp", all[0]); await press("ArrowDown", all[1]);
    await unchanged("Down and Up"); await enter();
  }, options);
  await restore();
}
