// --only card-code-copy (invariant code-copies-in-one-press): code blocks on cards and their Copy. Three cards: two notes
// to send, a long folded one, and an excerpt with a file path; the workspace view (standard and new), the card opened
// from its Needs you item, and a phone, light and dark. On the desktop it presses every Copy and reads the clipboard,
// and copies a selection dragged across a whole block. Writes card-code-copy.json (each Copy's box, for the red boxes, and the clipboard checks).
// CARD_CODE_BEFORE=1 shoots the same on a build without Copy. All data fictional.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const BEFORE = !!process.env.CARD_CODE_BEFORE;
const ASK = "Send Dana and the kitchen their notes";
const NOTE = ["Hi Dana,", "", "The spring menu goes live on Monday. What changes for the kitchen:", "", "  - soups move to the lunch page", "  - the salad bar closes at three", "  - allergen icons sit next to every dish", "", "Please check the prices before Friday noon.", "", "Thanks!"].join("\n");
const SHORT = "Hi all,\nthe menu is frozen from Monday.\nQuestions go to Dana.";
const LONG = Array.from({ length: 32 }, (_, i) => i % 6 === 5 ? "" : `Step ${i + 1}: put tray ${i + 1} back on the shelf by the door`).join("\n");
const DIFF = "@@ opening hours @@\n-const closes = 15\n+const closes = 16\n \n return `Open until ${closes}:00`";
const CARDS = [
  { id: "notes", title: "Two notes to send", blocks: [{ type: "text", md: "One for Dana, one for the kitchen." }, { type: "code", text: NOTE }, { type: "code", text: SHORT }] },
  { id: "long", title: "Closing checklist", blocks: [{ type: "code", text: LONG }] },
  { id: "path", title: "Opening hours change", blocks: [{ type: "code", ref: "src/menu/opening-hours.ts:12-16", lang: "ts", diff: true, text: DIFF }] },
];
const SPEC = { key: "card-code-copy", title: "Spring menu notes", minute: 206, prompt: "Write the notes for the spring menu." };

export default {
  names: ["card-code-copy"],
  review: true,
  init: k => { kit = k; },
  states: () => [{ ...SPEC, steps: [rpc("follow.enroll", { goal: SPEC.title }), ...[...CARDS].reverse().map(c => rpc("follow.show", c)),
    { item: { type: "assistant_message", text: "The notes are on a card." } },
    rpc("follow.needs-you", { kind: "action", ask: ASK, context: "They go out from your account.", links: [{ label: CARDS[0].title, card: "notes" }] })] }],
  run: ctx => shots(ctx),
};

async function shots({ shoot, call, seeded }) {
  const { DESKTOP, PHONE, actPlanned, openChat, openHome, out, fail } = kit;
  const agentId = seeded.workspaces.find(w => w.key === SPEC.key).agentId;
  const done = { boxes: {}, clipboard: [] };
  const card = (page, id) => page.locator(`[data-shown-card="${id}"]`).filter({ visible: true }).first();
  const buttons = (page, id) => card(page, id).getByRole("button", { name: "Copy code" });
  const frame = async (page, id, name) => {
    await card(page, id).waitFor({ timeout: 60_000 }); await page.waitForTimeout(1200);
    await card(page, id).evaluate(el => el.scrollIntoView({ block: "start" })); await page.waitForTimeout(500);
    if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) fail(`${name} scrolls sideways`);
    done.boxes[name] = BEFORE ? [] : await Promise.all((await buttons(page, id).all()).map(b => b.boundingBox()));
  };
  const clip = page => page.evaluate(() => navigator.clipboard.readText());
  const checks = async (page, c, name) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const codes = c.blocks.filter(b => b.type === "code");
    for (const [i, b] of codes.entries()) {
      if (!BEFORE) {
        await buttons(page, c.id).nth(i).click(); await page.waitForTimeout(200);
        const got = await clip(page); const said = await card(page, c.id).getByRole("button", { name: "Copied" }).count();
        done.clipboard.push({ name, block: i, how: "Copy", ok: got === b.text && said === 1 }); await page.waitForTimeout(1600);
      }
      // By hand: from the block's first shown line to its last, as a drag selects it.
      const lines = b.text.split("\n").slice(0, 20);
      await card(page, c.id).evaluate((el, [first, last]) => {
        const leaf = t => [...el.querySelectorAll("*")].find(e => !e.children.length && e.textContent === t);
        const a = leaf(first), z = leaf(last); const r = document.createRange(); r.setStart(a.firstChild, 0); r.setEnd(z.firstChild, z.textContent.length);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      }, [lines[0], lines.at(-1)]);
      await page.keyboard.press("Control+c"); await page.waitForTimeout(200);
      const got = await clip(page);
      done.clipboard.push({ name, block: i, how: "by hand", ok: got === lines.join("\n"), ...(got === lines.join("\n") ? {} : { got: got.slice(0, 120) }) });
      await page.evaluate(() => getSelection().removeAllRanges());
    }
  };
  try {
    for (const view of ["standard", "new"]) {
      await actPlanned(call, agentId, "set_display", { values: { enable_workspace_view_beta: view === "new" } });
      for (const theme of ["light", "dark"]) for (const c of CARDS) {
        const name = `code-${c.id}-${view}-${theme}`;
        await shoot(name, DESKTOP, theme, async page => {
          await page.setViewportSize(DESKTOP); await openChat(page, SPEC.title, SPEC.prompt);
          await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
          if (view === "new") await page.locator('[data-testid="follow-up-index"]').filter({ visible: true }).first().getByRole("button", { name: new RegExp(c.title) }).filter({ visible: true }).first().click({ timeout: 60_000 });
          await frame(page, c.id, name);
          if (theme === "light") { await checks(page, c, name); await page.mouse.move(720, 8); await frame(page, c.id, name); }
        }, { noWide: "one width is enough for a block" });
      }
    }
    await actPlanned(call, agentId, "set_display", { values: { enable_workspace_view_beta: false } });
    for (const theme of ["light", "dark"]) {
      // From the Needs you item: its link opens the card.
      for (const [size, vp] of [["phone", { ...PHONE }], ["desktop", DESKTOP]]) {
        const name = `code-from-needs-you-${size}-${theme}`;
        await shoot(name, vp, theme, async page => {
          await openHome(page); await page.setViewportSize(vp); await openHomeRow(page, SPEC.title);
          await page.getByRole("link", { name: new RegExp(`^${CARDS[0].title}`) }).filter({ visible: true }).first().click({ timeout: 60_000 });
          await frame(page, "notes", name);
        }, { noWide: "one width is enough for a block" });
      }
      for (const c of CARDS.slice(1)) {
        const name = `code-${c.id}-phone-${theme}`;
        await shoot(name, PHONE, theme, async page => { await openHome(page); await page.setViewportSize(PHONE); await openHomeRow(page, SPEC.title); await frame(page, c.id, name); });
      }
    }
  } finally { await actPlanned(call, agentId, "set_display", { values: { enable_workspace_view_beta: false } }).catch(() => undefined); }
  await fs.writeFile(join(out, "card-code-copy.json"), JSON.stringify(done, null, 1));
  const bad = done.clipboard.filter(c => !c.ok);
  if (bad.length && !BEFORE) fail(`card-code-copy: ${bad.map(c => `${c.name} block ${c.block} ${c.how}`).join("; ")}`);
}
