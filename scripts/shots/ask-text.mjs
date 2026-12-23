// --only ask-text (invariant an-ask-carries-its-text): a text the developer sends or pastes, on the item with Copy: a
// short one on an Action, a long one (folded after 12 lines) on a question; Home's pane, wide, the side panel, and a phone, light and
// dark. Writes ask-text.json (the block's box in each shot, for the red box). All data fictional.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const SHORT = "Hi Dana, the menu is frozen from Monday until the new prices are in.\n\nPlease send changes by Friday noon.";
const LONG = ["Hi all,", "", "The spring menu goes live on Monday. Here is what changes for the kitchen:", "", "- Soups move to the lunch page, and the soup of the day keeps its own line.", "- The salad bar closes at three, so late orders get the cold plate instead.",
  "- Allergen icons sit next to every dish. If one is missing, tell the front desk before you send the plate out.", "- Prices are printed on the board and on the paper menu. They have to match, so the board changes last.", "",
  "On Sunday evening we swap the printed menus. Please leave the old ones in the box by the door; they go back to the printer for the next run.", "", "Questions go to Dana until Friday, and to Lee over the weekend.", "", "Thanks,", "The menu team"].join("\n");
const CASES = [
  { key: "ask-text-short", title: "Menu freeze", minute: 204, ask: "Send Dana the note about the menu freeze", text: SHORT, kind: "action" },
  { key: "ask-text-long", title: "Spring menu", minute: 205, ask: "Can this go to the whole kitchen?", text: LONG, kind: "decision" },
];

export default {
  names: ["ask-text"],
  review: true,
  init: k => { kit = k; },
  states: () => CASES.map(s => ({ key: s.key, title: s.title, minute: s.minute, prompt: `Write the note: ${s.title}.`, steps: [rpc("follow.enroll", { goal: s.title }), msg("The text is written. It goes out from your account."),
    rpc("follow.needs-you", { kind: s.kind, ask: s.ask, text: s.text, ...(s.kind === "decision" ? { decisions: [{ question: s.ask, options: [{ label: "Send it as it is" }, { label: "Shorten it first" }], recommend: 0 }] } : {}) })] })),
  run: ({ shoot }) => shots({ shoot }),
};

async function openPanel(page, title, view) {
  await page.setViewportSize(view); await page.getByText(title, { exact: true }).first().click({ timeout: 30_000 }); await page.waitForTimeout(1500);
  // Off the sidebar's row, or its hover card covers the panel.
  await page.mouse.move(view.width * 0.45, view.height * 0.5);
  await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
  await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
  await page.locator('[data-testid="follow-up-view-panel"], [data-testid="follow-up-panel"]').filter({ visible: true }).first().waitFor({ timeout: 60_000 }).catch(() => {}); await page.waitForTimeout(2000);
}

async function shots({ shoot }) {
  const { PHONE, openHome, out } = kit;
  const boxes = {};
  for (const theme of ["light", "dark"]) for (const s of CASES) for (const [size, view] of [["phone", { ...PHONE, height: 1000 }], ["desktop", { width: 1440, height: 900 }], ["panel", { width: 1440, height: 900 }]]) {
    const name = `${s.key}-${size}-${theme}`;
    await shoot(name, view, theme, async page => {
      if (size === "panel") await openPanel(page, s.title, view);
      else { await openHome(page); if (size === "phone") await page.setViewportSize(view); await openHomeRow(page, s.title); }
      const copy = page.getByRole("button", { name: "Copy text" }).filter({ visible: true }).first();
      await copy.waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
      if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
      const words = await page.getByLabel(/^Text to send: /).filter({ visible: true }).first().boundingBox(), button = await copy.boundingBox();
      const width = page.viewportSize().width;
      boxes[width === view.width ? name : `${name}-w${width}`] = { x: words.x - 12, y: words.y - 10, width: words.width + 24, height: button.y + button.height + 8 - words.y + 10 };
    }, size === "panel" ? { noWide: "the side panel keeps its width" } : {});
  }
  await fs.writeFile(join(out, "ask-text.json"), JSON.stringify(boxes, null, 1));
}
