// --only ask-card-link (invariant an-ask-carries-what-it-points-at): an agent ends its turn with a needs_you action
// about a text it wrote. The text is on a shown card the action links, drawn as the card's row under the ask, on
// Home's pane and on a phone. Writes ask-card-link.json (the row's box in each shot, for the red box). Fictional data.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const SPEC = { key: "ask-card-link", title: "Menu freeze", minute: 203, prompt: "ACME-418: tell the kitchen about the menu freeze." };
const ASK = "Send Dana the note about the menu freeze";
const CARD = "Note for Dana";

export default {
  names: ["ask-card-link"],
  review: true,
  init: k => { kit = k; },
  states: () => [{ ...SPEC, steps: [rpc("follow.enroll", { goal: "ACME-418 Menu freeze" }),
    rpc("follow.show", { id: "note-for-dana", title: CARD, blocks: [{ type: "text", md: "Hi Dana, the menu is frozen from Monday until the new prices are in.\n\nPlease send changes by Friday noon." }] }),
    { item: { type: "assistant_message", text: "The note is written. It goes out from your account." } },
    rpc("follow.needs-you", { kind: "action", ask: ASK, context: "She plans next week's menu tonight.", links: [{ label: CARD, card: "note-for-dana" }] })] }],
  run: ({ shoot }) => shots({ shoot }),
};

async function shots({ shoot }) {
  const { PHONE, openHome, out } = kit;
  const boxes = {};
  for (const theme of ["light", "dark"]) for (const [size, view] of [["phone", { ...PHONE }], ["desktop", { width: 1440, height: 900 }]]) {
    const name = `ask-card-link-${size}-${theme}`;
    await shoot(name, view, theme, async page => {
      await openHome(page); if (size === "phone") await page.setViewportSize(view); await openHomeRow(page, SPEC.title);
      await page.getByText(ASK).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      const row = page.getByRole("link", { name: new RegExp(`^${CARD}`) }).filter({ visible: true }).first();
      await row.waitFor({ timeout: 60_000 }); await page.waitForTimeout(1000);
      if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
      boxes[name] = await row.boundingBox();
    });
  }
  await fs.writeFile(join(out, "ask-card-link.json"), JSON.stringify(boxes, null, 1));
}
