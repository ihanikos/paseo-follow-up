// --only prs-find: ⌘F / Ctrl+F on the Pull requests page (invariant 379), in a real browser.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-find"],
  review: true,
  traits: ["pr-stats", "prs-api"],
  init: k => { kit = k; },
  run: ({ shoot }) => prsFindShots({ shoot }),
};

/**
 * prs-find: Ctrl+F opens the search with the caret in it, a second press selects its words, Esc closes it; the keys
 * sheet and the button's hint name the key; a press in the open PR stays the browser's. At 1440 and at a phone's width
 * (a narrow browser window has the key too). Writes prs-find.json.
 */
async function prsFindShots({ shoot }) {
  const { PHONE, fail, openHome, out } = kit;
  const results = [];
  const url = () => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?param.n=${Date.now()}`;
  const visible = l => l.filter({ visible: true }).first();
  const field = page => visible(page.getByLabel(/^Search titles, numbers/));
  const DESK = { width: 1440, height: 900 };
  const open = async (page, vp) => {
    await page.setViewportSize(vp); await openHome(page); await page.goto(url());
    await visible(page.getByText("Retry failed webhook deliveries with backoff")).waitFor({ timeout: 60_000 });
    // Whether the page took each Ctrl+F: a press it leaves is the browser's. Read once every
    // listener ran: a microtask runs between two listeners, before the page's own.
    await page.evaluate(() => { window.__finds = []; window.addEventListener("keydown", e => { if (e.ctrlKey && e.key === "f") { const ev = e; setTimeout(() => window.__finds.push(ev.defaultPrevented), 0); } }, true); });
  };
  const taken = page => page.evaluate(() => new Promise(r => setTimeout(() => r(window.__finds.at(-1) ?? null), 50)));
  const caret = page => page.evaluate(() => { const el = document.activeElement; return el?.tagName === "INPUT" ? { value: el.value, selected: el.value.slice(el.selectionStart, el.selectionEnd) } : null; });
  const note = (shot, checks) => results.push({ shot, ...checks, ok: Object.values(checks).every(Boolean) });

  for (const theme of ["light", "dark"]) for (const [size, vp] of [["1440", DESK], ["phone", PHONE]]) {
    await shoot(`prs-find-${size}-${theme}`, vp, theme, async page => {
      await open(page, vp);
      await page.keyboard.press("Control+f");
      await field(page).waitFor({ timeout: 15_000 });
      const opened = await caret(page);
      await page.keyboard.type("webhook");
      await visible(page.getByText(/\d+ found/)).waitFor({ timeout: 15_000 });
      await page.keyboard.press("Control+f");
      const again = await caret(page);
      note(`prs-find-${size}-${theme}`, { caretInField: opened?.value === "", took: await taken(page) === true, selected: again?.selected === "webhook" });
    });
  }
  await shoot("prs-find-keys-1440-light", DESK, "light", async page => {
    await open(page, DESK);
    await page.keyboard.press("Control+f"); await field(page).waitFor({ timeout: 15_000 });
    await page.keyboard.type("webhook"); await page.keyboard.press("Escape");
    await field(page).waitFor({ state: "detached", timeout: 15_000 });
    await page.keyboard.press("j"); await page.keyboard.press("s");
    const sheet = visible(page.locator('[aria-label$="keys"][role="dialog"]')); await sheet.waitFor({ timeout: 15_000 });
    const hint = await visible(page.getByRole("button", { name: /^Search \(/ })).getAttribute("aria-label");
    note("prs-find-keys-1440-light", { sheet: (await sheet.innerText()).includes("Ctrl F or /"), hint: hint === "Search (Ctrl F or /)" });
  });
  await shoot("prs-find-pane-1440-light", DESK, "light", async page => {
    await open(page, DESK);
    await page.keyboard.press("j"); await page.keyboard.press("Enter");
    const pane = visible(page.getByTestId("follow-up-pr-pane")); await pane.waitFor({ timeout: 30_000 });
    await page.keyboard.press("Control+f"); await field(page).waitFor({ timeout: 15_000 });
    const fromRow = await taken(page);
    await page.keyboard.press("Escape"); await field(page).waitFor({ state: "detached", timeout: 15_000 });
    // A click on the PR's own words: focus goes nowhere, and Ctrl+F is the browser's.
    const title = await page.evaluate(() => { const side = document.querySelector('[data-testid="follow-up-prs-split-side"]'); const w = document.createTreeWalker(side, NodeFilter.SHOW_TEXT); let best = null; for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.trim().length > 25 && !n.parentElement.closest('button,a,[role="button"],[role="link"]')) { best = n; break; } if (!best) return null; const r = document.createRange(); r.selectNodeContents(best); const b = r.getBoundingClientRect(); return { x: b.x + 12, y: b.y + b.height / 2 }; });
    if (title) await page.mouse.click(title.x, title.y);
    await page.keyboard.press("Control+f");
    note("prs-find-pane-1440-light", { fromRow: fromRow === true, clicked: !!title, leftToBrowser: await taken(page) === false, closed: await field(page).count() === 0 });
  });
  await fs.writeFile(join(out, "prs-find.json"), JSON.stringify(results, null, 2));
  const bad = results.filter(r => !r.ok);
  if (bad.length) fail(`prs-find: ${JSON.stringify(bad)}`);
}
