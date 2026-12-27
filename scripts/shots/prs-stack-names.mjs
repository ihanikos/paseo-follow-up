// --only prs-stack-names: what each stack is called (invariant 1003), over ten invented stacks whose branches share only an
// issue key, a slug or nothing, grouped by stack; and, on the roomy list, rows with four reviewers and large counts.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-stack-names"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ({ shoot, call, home }) => stackNameShots({ shoot, call, home }),
};

/** Invented stacks, base first: [branch, title]. */
export const STACKS = [
  [["acme-120-orchard-map", "Draw the orchard map from saved tiles"], ["acme-120-labels", "Label each orchard row on the map"], ["acme-120-smoke", "Smoke test for the orchard map"]],
  [["acme-214", "ACME-214: Keep a harvest report's filters in its link"], ["acme-214-email", "ACME-214: Open an emailed report with its filters"]],
  [["kai/acme-305-queue", "ACME-305: Brisk printing 2 #17 - Queue label prints when the printer is offline"], ["kai/acme-305-retry", "ACME-305: Brisk printing 2 #18 - Retry a failed label print twice"], ["kai/acme-305-banner", "ACME-305: Brisk printing 2 #19 - Say which labels are still waiting to print"]],
  [["acme-88-schema", "Add a table for crate weights"], ["acme-88-import", "Import crate weights from the scale's CSV"], ["acme-88-page", "Show crate weights on the delivery page"]],
  [["kai/web-totals-1", "Sum the basket on the server"], ["kai/web-totals-2", "Show the server's total at checkout"]],
  [["acme_451_index", "Index pickers by season"], ["acme_451_search", "Search pickers by name and season"]],
  [["acme-532-a", "feat(sms): Text a grower when a pickup moves"], ["acme-533-b", "feat(sms): Let a grower stop the texts"]],
  [["acme-610-flag", "Hide the old weather widget behind a flag"], ["acme-610-remove", "Delete the old weather widget"], ["acme-610-docs", "Drop the weather widget from the guide"]],
  [["acme-702-cache", "Cache soil readings for ten minutes"], ["acme-702-stale", "Mark a soil reading older than an hour"]],
  [["kai/acme-815-roles", "Add a role for seasonal staff"], ["kai/acme-815-shifts", "Let seasonal staff see only their shifts"], ["kai/acme-815-invite", "Invite seasonal staff by phone number"]],
];

/** What Haiku called each of STACKS, in that order (one call on 2026-12-27, server/stack-names.ts): the harness runs no model. Null: its titles share a name, so it isn't asked. */
const GIVEN = ["Orchard map drawing and labels", "Shareable harvest report filters", null, "Crate weights from scale imports", "Server-side checkout basket totals",
  "Season-aware picker search", "Grower pickup change texts", "Removing the old weather widget", "Soil reading caching and staleness", "Seasonal staff roles and invites"];
/** The file the worker's job writes: each stack's name under the hash of its repository and titles (`stacksToName`). */
const nameFile = () => ({ version: 1, daily: null, names: Object.fromEntries(STACKS.map((stack, i) => [
  createHash("sha256").update(JSON.stringify(["example/app", stack.map(([, title]) => title).sort()])).digest("hex").slice(0, 24), { name: GIVEN[i], at: Date.now() }]).filter(([, e]) => e.name)) });

const list = (open, { node }) => {
  const person = (login, name) => ({ __typename: "User", login, name });
  const four = [person("yasmine-h", "Yasmine Haddad"), person("yevgenia-p", "Yevgenia Park"), person("theodora-w", "Theodora West"), person("noor-h", "Noor Haddad")];
  open.splice(0, open.length, ...STACKS.flatMap((stack, s) => stack.map(([head, title], i) => node({
    n: 5200 + s * 10 + i, title, head, base: i ? stack[i - 1][0] : "main", hours: 2 + s,
    // The first stack is ready to merge, so the page draws its action column and has the least room for names.
    ...(s === 0 ? { decision: "APPROVED", merge: "CLEAN", reviews: four.map(p => [p, "APPROVED", 3]) } : { asked: s % 3 === 1 ? four.slice(0, 2) : four }),
    add: s === 0 ? 16240 : 40 + s * 31, del: s === 0 ? 13170 : 6 + i, files: 3 + i,
  }))));
};

/** Grouped at 1440, 1920 with Paseo's sidebar closed (a roomy list) and 2560 light, and 1920 dark, every section shown whole. Writes prs-stack-names.json: each stack line's words and box, and each Reviewers and Changes cell that is cut or wraps. */
async function stackNameShots({ shoot: shootAny, call, home }) {
  const { openHome, out, PRS_FIXTURE, scrollsSideways, log } = kit;
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const url = () => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?param.n=${Date.now()}`;
  PRS_FIXTURE.edit = list;
  await fs.writeFile(join(home, "plugin-data", "follow-up", "stack-names.json"), JSON.stringify(nameFile()));
  const view = await call("follow.pr-inbox", { fresh: true, wait: true });
  for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
  const results = [];
  const sizes = { 1440: { width: 1440, height: 1700 }, 1920: { width: 1920, height: 1700 }, 2560: { width: 2560, height: 1700 } };
  for (const [size, theme] of [["1440", "light"], ["1920", "light"], ["2560", "light"], ["1920", "dark"]]) {
    const vp = sizes[size];
    const shot = `prs-stack-names-${size}-${theme}`;
    await shoot(shot, vp, theme, async page => {
      await page.setViewportSize(vp); await openHome(page); await page.goto(url());
      const toggle = page.getByRole("switch", { name: "Group by stack" }).filter({ visible: true }).first();
      await toggle.waitFor({ timeout: 60_000 }); await page.locator("[data-pr-key]").first().waitFor({ timeout: 60_000 });
      if ((await toggle.getAttribute("aria-checked")) !== "true") await toggle.click();
      if (size === "1920") { const menu = page.locator('[data-testid="menu-button"]').filter({ visible: true }).first(); if ((await menu.getAttribute("aria-expanded").catch(() => null)) === "true") await menu.click(); }
      const all = page.getByText(/^Show all \d+$/).filter({ visible: true }).first(); if (await all.count()) await all.click();
      await page.mouse.move(2, 2); await page.waitForTimeout(1200);
      const lines = await page.evaluate(() => [...document.querySelectorAll('[role="heading"][aria-label^="Stack "]')].map(n => { const r = n.getBoundingClientRect(), d = devicePixelRatio; return { name: n.getAttribute("aria-label"), x: Math.round(r.left * d), y: Math.round(r.top * d), w: Math.round(r.width * d), h: Math.round(r.height * d) }; }));
      const cells = await page.evaluate(() => [...document.querySelectorAll("[data-pr-key] div")].filter(n => n.childElementCount === 0 && n.textContent.length < 12 && (n.scrollWidth > n.clientWidth + 1 || n.textContent && getComputedStyle(n.parentElement).overflowX === "hidden" && n.getBoundingClientRect().right > n.parentElement.getBoundingClientRect().right + 1)).map(n => n.textContent));
      results.push({ shot, lines, cut: cells, overflow: await scrollsSideways(page) });
    });
  }
  PRS_FIXTURE.edit = null;
  await fs.writeFile(join(out, "prs-stack-names.json"), JSON.stringify(results, null, 2));
  log(`prs-stack-names: ${results[0]?.lines.map(l => l.name).join(" | ")}; cut ${results.flatMap(r => r.cut).length}, overflow ${results.filter(r => r.overflow).length}`);
}
