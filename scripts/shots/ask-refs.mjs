// --only ask-refs (invariant an-ask-shows-its-links): an ask that names PRs ("acme-sandbox #83, #84, #85 (links below)")
// whose links are only in its task's evidence. Each number is a link on Home's pane, wide, the side panel, a phone and in
// Catch up; a number two repositories share isn't, and its links stand under the ask as chips; a needs_you action names a
// PR another task links. Light and dark. Writes ask-refs.json (the ask's box in each shot). All data fictional.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openCatchUp, openHomeRow } from "../ui-home.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const pull = (repo, n) => `https://github.com/acme/${repo}/pull/${n}`;
const CASES = [
  { key: "ask-refs-task", title: "Sandbox reviews", minute: 206, links: 7, ask: "Get Dana to approve acme-sandbox #83, #84, #85 (links below), then put the merge label on #85 only",
    evidence: `All three are green and wait for a review: ${[83, 84, 85].map(n => pull("acme-sandbox", n)).join(" , ")}` },
  { key: "ask-refs-shared", title: "Menu reviews", minute: 207, links: 2, chips: true, ask: "Approve #83 in both repositories (links below)", evidence: `${pull("acme-menu", 83)} and ${pull("acme-kitchen", 83)}` },
  { key: "ask-refs-action", title: "Sandbox label", minute: 208, links: 1, ask: "Put the merge label on acme-sandbox #85", action: true, evidence: `Waits for ${pull("acme-sandbox", 85)}` },
];

export default {
  names: ["ask-refs"],
  review: true,
  init: k => { kit = k; },
  states: () => CASES.map(s => ({ key: s.key, title: s.title, minute: s.minute, prompt: `Look after the reviews: ${s.title}.`, steps: [rpc("follow.enroll", { goal: s.title }),
    rpc("follow.obligation", { title: s.title === "Sandbox label" ? "Sandbox cleanup" : `Reviews for ${s.title.split(" ")[0].toLowerCase()}`, status: s.action ? "waiting" : "blocked", ...(s.action ? {} : { need: "action", ask: s.ask }), evidence: s.evidence, enable_follow_up: false }),
    msg("The PRs are open and green."),
    ...(s.action ? [rpc("follow.needs-you", { kind: "action", ask: s.ask })] : [])] })),
  run: ({ shoot }) => shots({ shoot }),
};

async function openPanel(page, title, view) {
  await page.setViewportSize(view); await page.getByText(title, { exact: true }).first().click({ timeout: 30_000 }); await page.waitForTimeout(1500);
  await page.mouse.move(view.width * 0.45, 6); // off the sidebar's row, or its hover card covers the panel
  await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
  await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
  await page.locator('[data-testid="follow-up-view-panel"], [data-testid="follow-up-panel"]').filter({ visible: true }).first().waitFor({ timeout: 60_000 }).catch(() => {}); await page.waitForTimeout(2000);
}

async function shots({ shoot }) {
  const { DESKTOP, PHONE, openHome, out } = kit;
  const boxes = {};
  const surfaces = s => s.key === "ask-refs-task" ? ["phone", "desktop", "panel", "catchup"] : ["phone", "desktop"];
  for (const theme of ["light", "dark"]) for (const s of CASES) for (const size of surfaces(s)) {
    const name = `${s.key}-${size}-${theme}`, view = size === "phone" || size === "catchup" ? PHONE : { ...DESKTOP };
    await shoot(name, view, theme, async page => {
      if (size === "panel") await openPanel(page, s.title, view);
      else {
        await openHome(page); if (view === PHONE) await page.setViewportSize(view);
        if (size === "catchup") {
          await openCatchUp(page);
          const here = page.locator("[data-catch-up-card]").getByText("put the merge label on").filter({ visible: true }).first();
          for (let i = 0; !(await here.isVisible()); i++) { if (i > 30) throw new Error(`${name}: no card shows the ask`); await page.getByRole("button", { name: /^Skip this (?!workspace)/ }).filter({ visible: true }).first().click(); await page.waitForTimeout(250); }
        } else await openHomeRow(page, s.title);
      }
      const links = page.locator('a[href*="/pull/8"], [role="link"][aria-label^="Open acme-"]').filter({ visible: true });
      await links.first().waitFor({ timeout: 60_000 });
      if (view !== PHONE) await page.mouse.move(view.width * 0.45, 6); // off the row, or its hover card opens over the pane
      // The page settles after its first reads: the boxes count once three readings agree.
      const read = async () => (await Promise.all((await links.all()).map(l => l.boundingBox()))).filter(Boolean);
      let all = [];
      for (let same = 0, i = 0; same < 3; i++) { if (i > 60) throw new Error(`${name} never settles`); await page.waitForTimeout(500); const now = await read(); same = JSON.stringify(now) === JSON.stringify(all) ? same + 1 : 0; all = now; }
      if (all.length < s.links) throw new Error(`${name} draws ${all.length} of ${s.links} links`);
      if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
      const width = page.viewportSize().width;
      boxes[width === view.width ? name : `${name}-w${width}`] = all;
    }, size === "panel" ? { noWide: "the side panel keeps its width" } : {});
  }
  await fs.writeFile(join(out, "ask-refs.json"), JSON.stringify(boxes, null, 1));
}
