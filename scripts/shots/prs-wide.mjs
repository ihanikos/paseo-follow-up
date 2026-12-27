// --only prs-wide (invariant `pr-pages-use-the-width`): the Pull requests page on the developer's review monitor, 2560
// first, then 1920, 1440 and a phone: the list, a PR beside it (the pane at the developer's own wide share), one with no
// conversation, and the files as a list, a tree and every diff. Measures where the columns, the facts and a file's counts
// stand and that nothing hangs past the side. Writes prs-wide.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-wide"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ({ shoot }) => wideShots({ shoot }),
};

const LIST_W = 660;
const TALKED = "Move the audit log writes off the request path", QUIET = "Rename the billing contact field";

async function wideShots({ shoot }) {
  const { PHONE, openHome, out } = kit;
  const url = (params = {}) => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  const visible = l => l.filter({ visible: true }).first();
  const results = [];
  const SIZES = [["2560", { width: 2560, height: 1330 }, ["light", "dark"]], ["1920", { width: 1920, height: 1080 }, ["light"]], ["1440", { width: 1440, height: 900 }, ["light"]], ["phone", PHONE, ["dark"]]];
  const list = async (page, vp) => { await page.setViewportSize(vp); await openHome(page); await page.goto(url()); await visible(page.locator("[data-pr-key]")).waitFor({ timeout: 60_000 }); await page.waitForTimeout(800); };
  /** Drags the divider to the pane's widest share, as the developer keeps it on a large monitor. */
  const widen = async page => {
    const b = await visible(page.getByTestId("follow-up-prs-split-handle")).boundingBox(), x = b.x + b.width / 2, y = b.y + 300;
    if (Math.abs(x - LIST_W) < 20) return; // kept from an earlier shot
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move((x + LIST_W) / 2, y, { steps: 6 }); await page.mouse.move(LIST_W, y, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(600);
  };
  const open = async (page, vp, title, key) => {
    if (vp === PHONE) { await page.setViewportSize(vp); await openHome(page); await page.goto(url({ item: key })); }
    else { await list(page, vp); await visible(page.getByRole("button", { name: new RegExp(title) })).click(); }
    await visible(page.getByTestId("follow-up-pr-detail").getByText("Description", { exact: true })).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
    if (vp.width === 2560) await widen(page);
  };
  const files = async (page, view) => {
    await visible(page.getByRole("radio", { name: view, exact: true })).click(); await page.waitForTimeout(400);
    await visible(page.getByTestId("follow-up-pr-files")).evaluate(el => el.scrollIntoView({ block: "start" })); await page.waitForTimeout(900);
  };
  const facts = page => page.evaluate(() => {
    const box = sel => { const e = [...document.querySelectorAll(sel)].find(x => x.getBoundingClientRect().width > 0); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x), right: Math.round(r.right), y: Math.round(r.y), w: Math.round(r.width) }; };
    return { sideways: document.documentElement.scrollWidth > innerWidth + 1, rows: [...document.querySelectorAll("[data-pr-key]")].filter(e => e.getBoundingClientRect().width > 0).length,
      detail: box('[data-testid="follow-up-pr-detail"]'), talk: box('[data-testid="follow-up-pr-conversation"]'), files: box('[data-testid="follow-up-pr-files"]'),
      tab: [...document.querySelectorAll('[data-testid="follow-up-pr-sections"] [role="tab"][aria-selected="true"]')].filter(e => e.getClientRects().length).map(e => e.innerText.split("\n")[0]).join() };
  });
  for (const [size, vp, themes] of SIZES) for (const theme of themes) {
    const shot = (what, drive) => shoot(`prs-wide-${what}-${size}-${theme}`, vp, theme, async page => { await drive(page); results.push({ shot: `${what}-${size}-${theme}`, ...await facts(page) }); }, { noWide: "the scene has its own wide sizes" });
    await shot("list", page => list(page, vp));
    // One section with more rows than five: a tall window shows as many as fit.
    if (vp !== PHONE) await shot("all", async page => { await list(page, vp); await visible(page.getByLabel("Sections").getByText("All", { exact: true })).click(); await page.waitForTimeout(700); });
    await shot("pr", page => open(page, vp, TALKED, "example/app#2201"));
    await shot("quiet", page => open(page, vp, QUIET, "example/app#2207"));
    if (theme === "light" || size === "phone") for (const view of ["List", "Tree"]) await shot(`files-${view.toLowerCase()}`, async page => { await open(page, vp, TALKED, "example/app#2201"); await files(page, view); });
    await shot("files-all", async page => { await open(page, vp, TALKED, "example/app#2201"); await files(page, "All"); });
    // Beside the description both sections are in view: the pressed tab stays picked once its jump has settled.
    if (size === "2560" && theme === "light") await shot("tab", async page => {
      await open(page, vp, TALKED, "example/app#2201");
      await page.evaluate(() => { const at = Date.now(), t = performance.now(); Date.now = () => at + Math.round(performance.now() - t); });
      await visible(page.getByTestId("follow-up-pr-sections").getByRole("tab", { name: /^Conversation/ })).click(); await page.waitForTimeout(1500);
    });
  }
  await fs.writeFile(join(out, "prs-wide.json"), JSON.stringify(results, null, 1));
  for (const r of results) console.log("prs-wide", JSON.stringify(r));
  if (results.some(r => r.sideways)) throw new Error("prs-wide: something hangs past the side");
}
