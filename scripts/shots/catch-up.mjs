// --only catch-up: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { clickSidebarGap, openCatchUp } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["catch-up"],
  review: true,
  traits: ["needs-you-states", "pick-notes-states"],
  init: k => { kit = k; },
  run: ({ shoot, call, out }) => catchUpShots({ shoot, call, out }),
};

/**
 * catch-up (docs/design/catch-up.md, docs/needs-you.md#catch-up): Catch up driven the way the developer drives it.
 * Home's "Catch up · N" opens it; Skip walks the deck to a card; More context asks the card's agent for real
 * (follow.context-ask through the screen), and the answer comes back through follow.context-reply as that agent, so the
 * deck parks the workspace and brings it back as the next card. Phone 390×844 and desktop, light and dark.
 */
async function catchUpShots({ shoot, call, out }) {
  const { DESKTOP, PHONE, failures, log, openHome } = kit;
    const visible = (page, what) => page.getByText(what).filter({ visible: true }).first();
  const enter = async (page, size, find) => {
    await openHome(page); if (size === PHONE) await page.setViewportSize(PHONE);
    await openCatchUp(page);
    // A card is found by what only the card shows (its question's words, or its header), never the rail's labels.
    const here = () => typeof find === "string" ? page.locator("[data-catch-up-card]").getByText(find).filter({ visible: true }).first() : page.getByRole("heading", { name: find }).filter({ visible: true }).first();
    if (find) for (let i = 0; !(await here().isVisible()); i++) {
      if (i > 30) throw new Error(`catch-up: no card shows ${find}`);
      await page.getByRole("button", { name: /^Skip this (?!workspace)/ }).filter({ visible: true }).first().click();
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(1200);
  };
  const skips = async (page, n) => { for (let i = 0; i < n; i++) { await page.getByRole("button", { name: /^Skip this (?!workspace)/ }).filter({ visible: true }).first().click(); await page.waitForTimeout(200); } await page.waitForTimeout(1000); };
  const finish = async page => {
    for (let i = 0; !(await visible(page, /^(All caught up|End of the deck)$/).isVisible()); i++) {
      if (i > 80) throw new Error("catch-up: the deck never finished");
      await page.getByRole("button", { name: /^Skip this (?!workspace)/ }).filter({ visible: true }).first().click();
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(800);
  };
  const more = page => page.getByRole("button", { name: /^More context$/ }).filter({ visible: true }).first().click();
  await shoot("cu-entry-phone-light", PHONE, "light", async page => { await openHome(page); await page.setViewportSize(PHONE); await openCatchUp(page, { click: false }); });
  await shoot("cu-entry-desktop-dark", DESKTOP, "dark", async page => { await openHome(page); await openCatchUp(page, { click: false }); });
  // The first cards of the deck in order, on a phone: Home's Needs-you order and each kind of card.
  for (let i = 0; i < 6; i++) await shoot(`cu-deck-${String(i).padStart(2, "0")}-phone-light`, PHONE, "light", async page => { await enter(page, PHONE); await skips(page, i); });
  for (const theme of ["light", "dark"]) {
    await shoot(`cu-question-phone-${theme}`, PHONE, theme, page => enter(page, PHONE, "Which failed charges should retry?"));
    await shoot(`cu-rail-desktop-${theme}`, DESKTOP, theme, page => enter(page, DESKTOP, "Which failed charges should retry?"));
  }
  await shoot("cu-merge-phone-dark", PHONE, "dark", page => enter(page, PHONE, /Search filters/));
  await shoot("cu-more-phone-light", PHONE, "light", async page => { await enter(page, PHONE, "Which failed charges should retry?"); await more(page); await visible(page, "I don't get it").scrollIntoViewIfNeeded(); });
  await shoot("cu-more-desktop-dark", DESKTOP, "dark", async page => { await enter(page, DESKTOP, "Which failed charges should retry?"); await more(page); await visible(page, "I don't get it").scrollIntoViewIfNeeded(); });
  // The real round trip: ask the card's agent, the deck moves on ("1 getting context"), the agent answers with
  // context_reply, and the workspace comes back as the very next card with the answer on it.
  for (const [size, theme, tag] of [[DESKTOP, "dark", "desktop"], [PHONE, "light", "phone"]]) {
    const askAgent = async page => {
      await enter(page, size, "When a CSV row matches an existing contact"); await more(page);
      await page.getByRole("button", { name: /^Ask (?!the Assistant)/ }).filter({ visible: true }).first().click();
      await visible(page, /^1 getting context$/).waitFor();
    };
    await shoot(`cu-asked-${tag}-${theme}`, size, theme, askAgent);
    await shoot(`cu-arrived-${tag}-${theme}`, size, theme, async page => {
      // Asking again while the first ask is open returns that one, so this page parks the same request.
      await askAgent(page);
      const asked = (await call("follow.context-list", {})).requests.filter(r => r.state === "asking").at(-1);
      if (!asked) throw new Error("catch-up: the ask wasn't recorded");
      await call("follow.context-reply", { agentId: asked.askedOf, requestId: asked.id, text: "A CSV row and a contact match when their emails match, ignoring case. **Update** keeps one contact per person and overwrites its name and phone; **skip** leaves the old values and drops the row. Update is safer for re-imports of the same list." });
      await page.getByText(/^1 getting context$/).filter({ visible: true }).first().waitFor({ state: "hidden", timeout: 30000 });
      await skips(page, 1); // the card on screen stays put; the answered one is the very next card
      await visible(page, /emails match/).waitFor({ timeout: 30000 });
      await page.waitForTimeout(600);
    });
  }
  // The keys (desktop): S shows the sheet, B picks by key, R and ↓ walk the queue, M then 2 picks a More context ask.
  for (const theme of ["light", "dark"]) {
    await shoot(`cu-keys-sheet-desktop-${theme}`, DESKTOP, theme, async page => { await enter(page, DESKTOP, "Which failed charges should retry?"); await page.keyboard.press("s"); await page.getByRole("dialog", { name: "Catch up keys" }).waitFor(); });
  }
  await shoot("cu-keys-pick-desktop-dark", DESKTOP, "dark", async page => { await enter(page, DESKTOP, "Which failed charges should retry?"); await page.keyboard.press("b"); await page.waitForTimeout(400); });
  await shoot("cu-keys-rail-desktop-light", DESKTOP, "light", async page => { await enter(page, DESKTOP, "Which failed charges should retry?"); await page.keyboard.press("r"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); page.keepFocus = true; await page.waitForTimeout(400); });
  await shoot("cu-keys-more-desktop-dark", DESKTOP, "dark", async page => { await enter(page, DESKTOP, "Which failed charges should retry?"); await page.keyboard.press("m"); await page.keyboard.press("2"); await page.waitForTimeout(700); });
  // Tom's notes on beta.3. Once a card has an answer, Send to agent is on the move bar too.
  const pickB = page => page.locator("[data-catch-up-card]").getByRole("radio", { name: /^B\. / }).filter({ visible: true }).first().click();
  for (const theme of ["light", "dark"]) {
    await shoot(`cu-footer-send-phone-${theme}`, PHONE, theme, async page => { await enter(page, PHONE, "Which failed charges should retry?"); await pickB(page); await page.waitForTimeout(500); });
    await shoot(`cu-footer-send-desktop-${theme}`, DESKTOP, theme, async page => { await enter(page, DESKTOP, "Which failed charges should retry?"); await pickB(page); await page.waitForTimeout(500); });
  }
  // a-move-bar-action-opens-in-view: More context and Later open where you are, a sheet above the phone's bar (the
  // keyboard down and up, the ask box focused) and a popover on the desktop button. Nothing scrolls them into view here.
  const KB_UP = { width: PHONE.width, height: 508 };
  for (const theme of ["light", "dark"]) {
    await shoot(`cu-more-sheet-phone-${theme}`, PHONE, theme, async page => { await enter(page, PHONE, "Which failed charges should retry?"); await more(page); page.keepFocus = true; await page.waitForTimeout(600); });
    await shoot(`cu-more-sheet-kb-up-phone-${theme}`, KB_UP, theme, async page => {
      await enter(page, PHONE, "Which failed charges should retry?"); await more(page);
      await page.getByLabel("What do you want to know?").filter({ visible: true }).first().focus();
      page.keepFocus = true; await page.setViewportSize(KB_UP); await page.waitForTimeout(800);
    });
    await shoot(`cu-more-popover-desktop-${theme}`, DESKTOP, theme, async page => { await enter(page, DESKTOP, "Which failed charges should retry?"); await more(page); page.keepFocus = true; await page.waitForTimeout(600); });
  }
  await shoot("cu-later-sheet-phone-dark", PHONE, "dark", async page => { await enter(page, PHONE, "Which failed charges should retry?"); await page.getByRole("button", { name: /^Later$/ }).filter({ visible: true }).first().click(); page.keepFocus = true; await page.waitForTimeout(600); });
  await shoot("cu-later-popover-desktop-light", DESKTOP, "light", async page => { await enter(page, DESKTOP, "Which failed charges should retry?"); await page.keyboard.press("l"); page.keepFocus = true; await page.waitForTimeout(600); });
  // a-focused-field-and-its-send-stay-in-view: writing your own answer on a phone, the keyboard down (390x844) and up
  // (390x508, the page resized for it). The bar steps aside; the field and its Send stay in view.
  for (const theme of ["light", "dark"]) for (const [kb, frame] of [["kb-down", PHONE], ["kb-up", KB_UP]]) {
    await shoot(`cu-own-${kb}-phone-${theme}`, frame, theme, async page => {
      await enter(page, PHONE, "Which failed charges should retry?");
      await page.locator("[data-catch-up-card]").getByRole("radio", { name: /^Something else/ }).filter({ visible: true }).first().click();
      await page.getByLabel(/^Your answer.*required$/).filter({ visible: true }).first().fill("Retry soft declines once after a day; hard declines go straight to dunning.");
      page.keepFocus = true; if (kb === "kb-up") await page.setViewportSize(KB_UP); await page.waitForTimeout(800);
    });
  }
  // every-catch-up-key-works-wherever-focus-is (Tom, beta.4: "The keyboard shortcuts on the catch up page in desktop
  // don't work consistently"): after each thing a developer does on the screen, J must move to the next card. A miss
  // records where focus was. Writes catch-up-keys.json; any miss fails the run.
  await shoot("cu-keys-check", DESKTOP, "light", async page => {
    const checks = [];
    const at = () => page.getByRole("heading", { name: /^Catch up/ }).filter({ visible: true }).first().textContent();
    const focus = () => page.evaluate(() => { const a = document.activeElement; if (!a) return "none"; const near = a.closest?.("[data-catch-up-card],[data-catch-up-rail],[data-catch-up-card-moves],[data-move-result]"); return `${a.tagName.toLowerCase()}${a.getAttribute("role") ? `[role=${a.getAttribute("role")}]` : ""}${a.getAttribute("aria-label") ? `[${a.getAttribute("aria-label").slice(0, 40)}]` : ""}${near ? ` in ${[...near.attributes].map(x => x.name).filter(n => n.startsWith("data-")).join(",")}` : ""}${a === document.body ? " (body)" : ""}; mounted cards ${document.querySelectorAll("[data-catch-up-card]").length}, visible ${[...document.querySelectorAll("[data-catch-up-card]")].filter(x => x.checkVisibility()).length}; lists ${document.querySelectorAll("[data-list-keys]").length}`; });
    const probe = async (after, key = "j") => {
      const before = await at(); const where = await focus();
      await page.keyboard.press(key); await page.waitForTimeout(350);
      const moved = (await at()) !== before;
      checks.push({ after, key, ok: moved, focus: where });
      if (!moved) failures.push(`catch-up keys: ${key} did nothing after ${after} (focus: ${where})`);
      log(`catch-up keys ${moved ? "ok" : "MISSED"}: ${key} after ${after} (focus: ${where})`);
    };
    // B and M act through the card's own controls: B picks option B, M opens More context, in the card on screen.
    const visibleCard = () => page.locator("[data-catch-up-card]").filter({ visible: true }).first();
    const probeIn = async (after, key, acted) => {
      const where = await focus();
      await page.keyboard.press(key); await page.waitForTimeout(400);
      const ok = await acted();
      checks.push({ after, key, ok, focus: where });
      if (!ok) failures.push(`catch-up keys: ${key} did nothing after ${after} (focus: ${where})`);
      log(`catch-up keys ${ok ? "ok" : "MISSED"}: ${key} after ${after} (focus: ${where})`);
    };
    const pickB = after => probeIn(after, "b", async () => (await visibleCard().getByRole("radio", { name: /^B\. / }).first().getAttribute("aria-checked")) === "true");
    const moreM = async after => { await probeIn(after, "m", () => page.locator("[data-catch-up-more]").filter({ visible: true }).first().isVisible()); await page.keyboard.press("m"); await page.waitForTimeout(300); };
    await enter(page, DESKTOP);
    await probe("the page opens");
    await probe("J", "j"); await probe("K", "k");
    await enter(page, DESKTOP, "Which failed charges should retry?");
    await page.locator("[data-catch-up-card]").getByRole("radio", { name: /^B\. / }).filter({ visible: true }).first().click(); await page.waitForTimeout(300);
    await probe("clicking an option");
    await page.getByRole("heading", { name: /^Catch up/ }).filter({ visible: true }).first().click(); await page.waitForTimeout(200);
    await probe("clicking the screen header");
    await page.mouse.click(700, 900); await page.waitForTimeout(200);
    await probe("clicking empty space under the card");
    await page.locator("[data-catch-up-rail] [role=button]").filter({ visible: true }).nth(4).click(); await page.waitForTimeout(300);
    await probe("clicking a rail row");
    await page.getByRole("button", { name: /^Skip this (?!workspace)/ }).filter({ visible: true }).first().click(); await page.waitForTimeout(300);
    await probe("clicking Skip");
    await page.getByRole("button", { name: /^Back/ }).filter({ visible: true }).first().click(); await page.waitForTimeout(300);
    await probe("clicking Back");
    const moreButton = page.getByRole("button", { name: /^More context$/ }).filter({ visible: true }).first();
    await moreButton.click(); await page.waitForTimeout(400);
    // Closed with a click where the button is, as a person clicks: the open popover's backdrop takes it (a Playwright
    // click on the button waits 30 s for the backdrop to move), and either way the popover must close.
    { const box = await moreButton.boundingBox(); if (!box) throw new Error("catch-up keys: More context's button left the screen once its popover opened");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await page.waitForTimeout(300); }
    if (await page.locator("[data-catch-up-more]").filter({ visible: true }).count()) failures.push("catch-up keys: a click on More context's button left its popover open");
    await probe("More context opened and closed with its button");
    await page.keyboard.press("l"); await page.waitForTimeout(400); await page.mouse.click(700, 900); await page.waitForTimeout(300);
    await probe("Later opened and closed with a click outside");
    await page.keyboard.press("s"); await page.waitForTimeout(300); await page.keyboard.press("s"); await page.waitForTimeout(300);
    await probe("the keys sheet opened and closed");
    await page.mouse.move(900, 500); await page.mouse.wheel(0, 400); await page.waitForTimeout(300);
    await probe("scrolling the card");
    // A bare spot: a click on one of the sidebar's own buttons leaves focus on it, and it then keeps its keys (invariant 50).
    await clickSidebarGap(page); await page.waitForTimeout(300);
    await probe("clicking Paseo's sidebar, then pressing the key");
    const other = await page.context().newPage(); await other.bringToFront(); await page.waitForTimeout(200); await other.close(); await page.bringToFront(); await page.waitForTimeout(300);
    await probe("the window losing and regaining focus");
    // Leave Catch up for a workspace in Paseo's sidebar, come back to Home and open Catch up again: a surface Paseo kept
    // mounted must not take the keys (or the clicks) of the one on screen.
    await page.getByRole("button", { name: /^Leave Catch up/ }).filter({ visible: true }).first().click(); await page.waitForTimeout(400);
    await enter(page, DESKTOP, "Which failed charges should retry?");
    await pickB("opening Catch up again from Home");
    await moreM("opening Catch up again from Home");
    await page.locator("[data-catch-up-rail] [role=button]").filter({ visible: true }).nth(2).click(); await page.waitForTimeout(300);
    await enter(page, DESKTOP, "Which failed charges should retry?");
    await pickB("walking back to the question card");
    await page.keyboard.press("Control+k"); await page.waitForTimeout(400);
    await page.keyboard.type("Catch up on what needs you"); await page.waitForTimeout(500); await page.keyboard.press("Enter"); await page.waitForTimeout(1500);
    await probe("opening Catch up from the command center");
    // Paseo keeps the first Catch up mounted behind the new one: walk the one on screen to a question card by key and
    // act on it there, with both mounted.
    for (let i = 0; !(await visibleCard().getByRole("radio", { name: /^B\. / }).first().isVisible().catch(() => false)); i++) {
      if (i > 20) throw new Error("catch-up keys: no question card reached by J");
      await page.keyboard.press("j"); await page.waitForTimeout(300);
    }
    await pickB("the command center's Catch up, with the first one still mounted");
    await moreM("the command center's Catch up, with the first one still mounted");
    await fs.writeFile(join(out, "catch-up-keys.json"), JSON.stringify(checks, null, 2));
    log(`catch-up keys: ${checks.filter(c => c.ok).length}/${checks.length} acted`);
  });
  // A drag held halfway: the real gesture (mouse down, move left half the card, still held), so the card follows the
  // finger and the next card's peek shows underneath.
  for (const theme of ["light", "dark"]) {
    await shoot(`cu-drag-half-phone-${theme}`, PHONE, theme, async page => {
      // The harness renders with reduced motion, where the drag rightly doesn't follow the finger: this shot wants motion.
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await enter(page, PHONE, "Which failed charges should retry?");
      const box = await page.locator("[data-catch-up-drag]").filter({ visible: true }).first().boundingBox();
      if (!box) throw new Error("catch-up: no draggable card");
      const y = box.y + 150; const x0 = box.x + box.width * 0.8;
      await page.mouse.move(x0, y); await page.mouse.down();
      for (let i = 1; i <= 12; i++) { await page.mouse.move(x0 - (box.width * 0.45) * i / 12, y + i * 0.3); await page.waitForTimeout(16); }
      await page.waitForTimeout(400);
      // Still held: the capture must not park the pointer, which would carry the drag on to the screen's edge.
      page.keepPointer = true;
    });
  }
  for (const theme of ["light", "dark"]) {
    await shoot(`cu-finished-phone-${theme}`, PHONE, theme, async page => { await enter(page, PHONE); await finish(page); });
    await shoot(`cu-finished-desktop-${theme}`, DESKTOP, theme, async page => { await enter(page, DESKTOP); await finish(page); });
  }
}
