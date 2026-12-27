// --only prs-colleague-stack (invariant 326): a colleague's stack of five on the Pull requests page. The developer
// approved the lowest two; the ones above still ask for their review. Every name, number and title is invented.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-colleague-stack"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ({ shoot, call }) => colleagueStackShots({ shoot, call }),
};

const FIRST = 2301;
const PARTS = ["Add an archive table for exports", "Copy finished exports to the archive", "Read old exports from the archive", "Show archived exports in the list", "Archive exports every night"];
/** Dana's stack over two of the developer's own PRs. GitHub gives a review decision only for the PR into main. */
function danasStack(open, { node, people: { dana, rin, kai } }) {
  open.length = 0;
  PARTS.forEach((title, i) => open.push(node({
    n: FIRST + i, title, author: ["dana-l", "Dana Lind"], hours: 9 - i, pushed: 30, base: i ? `dana/archive-${i}` : "main", head: `dana/archive-${i + 1}`, permission: "READ",
    decision: i ? null : "APPROVED", merge: i ? "CLEAN" : "BLOCKED", ...(i < 2 ? { reviews: [[kai, "APPROVED", 6 - i]] } : { asked: [kai] }), add: 40 + i * 9, del: 4 + i, files: 2 + i,
    ...(i ? { baseRef: { associatedPullRequests: { nodes: [{ number: FIRST + i - 1, state: "OPEN" }] } } } : {}) })));
  open.push(node({ n: 4501, title: "Rename the billing contact field", hours: 5, asked: [rin], add: 22, del: 22, files: 5 }), node({ n: 4502, title: "Cache the plan lookup per request", hours: 6, decision: "APPROVED", merge: "CLEAN", reviews: [[dana, "APPROVED", 5]], add: 46, del: 8, files: 2 }));
}

/** Grouped by stack, on a desktop, a phone, and with a PR open. Writes prs-colleague-stack.json: where the two sections' headings are, as image pixels. */
async function colleagueStackShots({ shoot, call }) {
  const { DESKTOP, PHONE, PRS_FIXTURE, openHome, out, scrollsSideways } = kit;
  const results = [];
  PRS_FIXTURE.edit = danasStack;
  try {
    const view = await call("follow.pr-inbox", { fresh: true, wait: true });
    for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
    const url = `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?param.n=${Date.now()}`;
    for (const [size, vp, themes, pane] of [["1440", DESKTOP, ["light", "dark"]], ["phone", PHONE, ["light", "dark"]], ["pane", DESKTOP, ["light", "dark"], true]]) for (const theme of themes) {
      const shot = `prs-colleague-stack-${size}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await page.setViewportSize(vp); await openHome(page); await page.goto(url);
        const toggle = page.getByRole("switch", { name: "Group by stack" }).filter({ visible: true }).first();
        await toggle.waitFor({ timeout: 60_000 });
        await page.locator("[data-pr-key]").first().waitFor({ timeout: 60_000 });
        if ((await toggle.getAttribute("aria-checked")) !== "true") await toggle.click();
        // The pane of one that still asks: its Status and the stack's own line say it needs the review.
        if (pane) await page.getByText(PARTS[3], { exact: true }).filter({ visible: true }).first().click();
        await page.waitForTimeout(pane ? 3000 : 1200);
        const rows = await page.evaluate(() => { const d = window.devicePixelRatio; return [...document.querySelectorAll("[data-pr-key]")].map(n => { const r = n.getBoundingClientRect(); return { key: n.getAttribute("data-pr-key"), box: [r.left, r.top, r.width, r.height].map(v => Math.round(v * d)).join(",") }; }); });
        results.push({ shot, rows, overflow: await scrollsSideways(page) });
      });
    }
  } finally { PRS_FIXTURE.edit = null; }
  await fs.writeFile(join(out, "prs-colleague-stack.json"), JSON.stringify(results, null, 2));
}
