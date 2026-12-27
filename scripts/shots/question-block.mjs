// --only question-block: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["question-block"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded }) => questionBlockShots({ shoot, call, seeded }),
};

/** `--only question-block`: see QB_STATES. Logs each block's height and its element counts (`qb-cost`). */
async function questionBlockShots({ shoot, call, seeded }) {
  const { DESKTOP, PHONE, QB_STATES, actPlanned, argv, openChat, openHome, openSettingsAt } = kit;
  const before = argv.includes("--question-block-before");
  const name = n => `${before ? "before-" : ""}qb-${n}`;
  const long = QB_STATES[0], stop = QB_STATES[1];
  const TALL = { width: 1440, height: 1100 };
  const vis = l => l.filter({ visible: true }).first();
  const view = (page, place) => page.locator(`[data-testid="follow-up-view-${place}"]`).filter({ visible: true }).first();
  const sideways = async (page, n) => { if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${n} scrolls sideways`); };
  // The block: from the question's text to its Send, the smallest element holding both (the question, its context, the
  // options and the actions), the same span before and after. Its height and how many elements and text runs it draws.
  const cost = async (page, n) => {
    const r = await page.evaluate(() => {
      const asks = ["How should checkout retry", "Should refund emails"];
      const sends = [...document.querySelectorAll('[role="button"], button')].filter(b => b.offsetParent && /^Send/.test(b.getAttribute("aria-label") ?? b.textContent.trim()));
      const seen = new Set(), out = [];
      for (const s of sends) {
        let el = s;
        while (el && el !== document.body && !asks.some(q => (el.textContent ?? "").includes(q))) el = el.parentElement;
        if (!el || el === document.body || seen.has(el)) continue;
        seen.add(el);
        const box = el.getBoundingClientRect();
        const texts = [...el.querySelectorAll("*")].filter(x => [...x.childNodes].some(t => t.nodeType === 3 && t.textContent.trim())).length;
        out.push({ height: Math.round(box.height), views: el.querySelectorAll("div").length, texts, x: Math.round(box.left) });
      }
      return out;
    });
    for (const x of r) console.log(`qb-cost ${n} @x${x.x}: height ${x.height}px, ${x.views} views, ${x.texts} texts`);
  };
  // Off the sidebar row openChat clicked: its card (the host and the fixture path) opens on hover and on keyboard focus,
  // so move the pointer away and drop the row's focus until the card is gone.
  const offHoverCard = async page => {
    const card = page.getByText("/tmp/follow-up-shots-fixture/", { exact: false }).filter({ visible: true });
    for (let i = 0; i < 10; i++) {
      await page.mouse.move(1200, 1050); await page.evaluate(() => (document.activeElement)?.blur?.());
      await page.waitForTimeout(400); if (!await card.count()) return;
    }
    throw new Error("a sidebar hover card stays open");
  };
  const openPanel = async (page, spec = long) => {
    await page.setViewportSize(TALL); await openChat(page, spec.title, spec.prompt);
    await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
    await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
    const v = view(page, "panel"); await v.waitFor({ timeout: 60_000 }); await vis(v.getByRole("radiogroup", { name: /Options for Q1/ })).waitFor({ timeout: 60_000 });
    await vis(v.getByRole("radiogroup", { name: /Options for Q1/ })).scrollIntoViewIfNeeded(); await page.waitForTimeout(600);
    return v;
  };
  const openTab = async page => {
    await page.setViewportSize({ width: 1440, height: 900 }); await openChat(page, long.title, long.prompt);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    const v = view(page, "tab"); await v.waitFor({ timeout: 60_000 }); await vis(v.getByRole("radiogroup", { name: /Options for Q1/ })).waitFor({ timeout: 60_000 }); await page.waitForTimeout(1200);
    return v;
  };
  const other = async root => {
    await vis(root.getByRole("radio", { name: /^Something else/ })).click();
    await vis(root.getByLabel(/^Your answer to Q1/)).fill("Retry soft declines once, but only after the backfill lands; ship the message first.");
  };
  const note = async root => {
    await vis(root.getByRole("radio", { name: /^B\. Retry with backoff/ })).click();
    const add = root.getByRole("button", { name: /^Add a note for the agent about Q1/ }).filter({ visible: true });
    if (await add.count()) await add.first().click();
    await vis(root.getByLabel(/^Note for the agent/)).fill("Only after the backfill; cap it at three.");
  };
  for (const theme of ["light", "dark"]) {
    await shoot(name(`panel-${theme}`), TALL, theme, async page => { await openPanel(page); await cost(page, name(`panel-${theme}`)); await sideways(page, "panel"); });
    await shoot(name(`panel-other-${theme}`), TALL, theme, async page => { const v = await openPanel(page); await other(v); await page.waitForTimeout(300); await cost(page, name(`panel-other-${theme}`)); });
    // A bare pick: its optional note is one quiet line until it has words or the caret.
    await shoot(name(`panel-pick-${theme}`), TALL, theme, async page => { const v = await openPanel(page); await vis(v.getByRole("radio", { name: /^B\. Retry with backoff/ })).click(); await page.mouse.click(5, 5); await page.waitForTimeout(300); await cost(page, name(`panel-pick-${theme}`)); });
    await shoot(name(`panel-note-${theme}`), TALL, theme, async page => { const v = await openPanel(page); await note(v); await page.waitForTimeout(300); await cost(page, name(`panel-note-${theme}`)); });
    await shoot(name(`tab-${theme}`), { width: 1440, height: 900 }, theme, async page => { await openTab(page); await cost(page, name(`tab-${theme}`)); await sideways(page, "tab"); });
    await shoot(name(`chat-${theme}`), TALL, theme, async page => {
      await page.setViewportSize(TALL); await openChat(page, long.title, long.prompt);
      const radio = vis(page.getByRole("radio", { name: /^A\. Retry soft declines once/ }).or(page.getByRole("button", { name: /^A\. Retry soft declines once|Retry soft declines once after a day/ })));
      await radio.waitFor({ timeout: 60_000 }); await radio.scrollIntoViewIfNeeded(); await page.waitForTimeout(600);
      await cost(page, name(`chat-${theme}`)); await sideways(page, "chat");
    });
    await shoot(name(`phone-${theme}`), PHONE, theme, async page => {
      await openHome(page); await page.setViewportSize(PHONE); await openHomeRow(page, long.title);
      await vis(page.getByRole("radiogroup", { name: /Options for Q1/ })).waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
      await cost(page, name(`phone-${theme}`)); await sideways(page, "phone");
    });
    await shoot(name(`phone-other-${theme}`), PHONE, theme, async page => {
      await openHome(page); await page.setViewportSize(PHONE); await openHomeRow(page, long.title);
      await vis(page.getByRole("radiogroup", { name: /Options for Q1/ })).waitFor({ timeout: 60_000 });
      await other(page); await page.waitForTimeout(400); await sideways(page, "phone-other");
    });
  }
  // The agent stopped for its question: Settings → Agents → While a question waits for you → Stop, then the agent asks.
  // Its setup puts the mode back to the default, so a wide copy (invariant 301) presses Stop again, not finds it set.
  const stopAgent = seeded.workspaces.find(w => w.key === "qb-stop").agentId;
  const defaultMode = { setup: () => actPlanned(call, stopAgent, "set_question_mode", { mode: "work-around" }) };
  await shoot(name("stop-settings"), DESKTOP, "light", async page => {
    await openSettingsAt(page, "agents");
    await vis(page.getByText("While a question waits for you")).waitFor({ timeout: 60_000 });
    const select = vis(page.getByRole("button", { name: /While a question waits for you/ }).or(page.getByRole("combobox", { name: /While a question waits for you/ })));
    await select.click(); await vis(page.getByText("Stop", { exact: true })).click(); await page.waitForTimeout(800);
  }, defaultMode);
  await call("follow.ask-question", { agentId: stopAgent, title: "Send refund emails from the shop's domain?", question: "Should refund emails come from the shop's own domain? It needs a DNS record the shop has to add.", options: [{ letter: "A", label: "The shop's domain", consequence: "Looks right to shoppers; each shop adds one DNS record." }, { letter: "B", label: "Our domain", consequence: "Works today; some shoppers read it as spam." }], recommend: "B" });
  for (const theme of ["light", "dark"]) await shoot(name(`stop-panel-${theme}`), TALL, theme, async page => { await openPanel(page, stop); await offHoverCard(page); await cost(page, name(`stop-panel-${theme}`)); });
}
