// --only pr-stats-settings: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["pr-stats-settings"],
  review: true,
  traits: ["fake-cgroup"],
  init: k => { kit = k; },
  run: ({ shoot, call, home }) => prStatsSettingsShots({ shoot, call, home }),
};

/** pr-stats-settings only: Settings → Pull requests → Statistics, its options fold and the opt-in sheet, both sizes and themes. */
async function prStatsSettingsShots({ shoot, call, home }) {
  const { DESKTOP, DIALOG_FIT_SIZES, PHONE, clockFile, footerInView, only, openSettingsAt, until, writeDialogFit } = kit;
  const TALL = { width: DESKTOP.width, height: 1400 }, PHONE_TALL = { width: PHONE.width, height: 1800 };
  const section = async (page, vp) => {
    await page.setViewportSize(vp);
    await openSettingsAt(page, "prs", vp);
    const heading = page.getByText("Statistics", { exact: true }).filter({ visible: true }).first();
    await heading.waitFor({ timeout: 30_000 });
    await page.getByText("example/docs", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    await heading.evaluate(el => el.scrollIntoView({ block: "start" }));
    const body = await page.evaluate(() => document.body.innerText);
    const bad = body.match(/Something went wrong|Invalid input|Couldn't load PR statistics/i);
    if (bad) throw new Error(`pr-stats-settings: the page shows "${bad[0]}"`);
    await kit.openSettingsFold(page, /GitHub's limit/);
    // No saved schedule in a Friday–Saturday-weekend zone: the Clock row names the zone's own week.
    if (!await page.getByText(/Sun–Thu 9–18, Africa\/Cairo/).filter({ visible: true }).first().waitFor({ timeout: 10_000 }).then(() => true, () => false)) throw new Error("pr-stats-settings: the Clock row doesn't say the zone's week (Sun–Thu 9–18, Africa/Cairo)");
    if (vp.width === PHONE.width && await page.evaluate(() => document.documentElement.scrollWidth) > PHONE.width) throw new Error("pr-stats-settings: the phone page scrolls sideways");
  };
  const addRepo = (page, repo) => kit.addSettingsRepo(page, /^Another repository$/, repo);
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", TALL], ["phone", PHONE_TALL]]) {
    await shoot(`pss-section-${size}-${theme}`, vp, theme, async page => { await section(page, vp); });
    await shoot(`pss-options-${size}-${theme}`, vp, theme, async page => {
      await section(page, vp);
      // The last one: Reviewers above can have a row for the same repository.
      const fold = page.getByRole("button", { name: /^(Show|Hide) example\/app's settings$/ }).filter({ visible: true }).last();
      await fold.click(); await page.getByText("History", { exact: true }).filter({ visible: true }).first().waitFor();
      // Nothing edited yet: both Saves are off (a Save that saves nothing is a dead invitation).
      const live = await page.getByRole("button", { name: "Save", exact: true }).filter({ visible: true }).evaluateAll(els => els.filter(e => e.getAttribute("aria-disabled") !== "true" && !e.hasAttribute("disabled")).length);
      if (live) throw new Error(`pr-stats-settings: ${live} Save button(s) enabled before any edit`);
      await fold.evaluate(el => el.scrollIntoView({ block: "start" }));
    });
    await shoot(`pss-clock-${size}-${theme}`, size === "phone" ? PHONE : DESKTOP, theme, async page => {
      await section(page, vp);
      await page.setViewportSize(size === "phone" ? PHONE : DESKTOP);
      await page.getByText("Count time as", { exact: true }).filter({ visible: true }).first().evaluate(el => el.scrollIntoView({ block: "center" }));
    });
    await shoot(`pss-optin-${size}-${theme}`, size === "phone" ? PHONE : DESKTOP, theme, async page => {
      await section(page, vp);
      await addRepo(page, "example/mobile");
      await page.getByText("Turn on PR stats for example/mobile?").filter({ visible: true }).first().waitFor();
      await page.getByText(/1,840/).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await page.setViewportSize(size === "phone" ? PHONE : DESKTOP);
    });
  }
  // dialog-fit: the opt-in sheet in a short window keeps Cancel and Turn on in view (DialogFrame, invariant 43).
  if (only.includes("dialog-fit")) for (const [size, vp] of Object.entries(DIALOG_FIT_SIZES)) for (const theme of ["light", "dark"]) {
    const name = `df-pr-stats-${size}-${theme}`;
    await shoot(name, vp, theme, async page => {
      await section(page, DESKTOP);
      await addRepo(page, "example/mobile");
      await page.getByText(/1,840/).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await page.setViewportSize(vp); await page.waitForTimeout(700);
      await footerInView(page, name, /^Turn on$/);
    });
  }
  if (only.includes("dialog-fit")) await writeDialogFit();
  // a-read-the-developer-starts-never-waits-on-the-governor (invariant 106): the sheet while the machine is busy (the
  // count still loads, Turn on live) and with GitHub's limit low (no count, why and when in plain words, Turn on live).
  // Desktop light and 390×844 dark.
  const sheet = async (page, vp, repo, wait) => {
    await section(page, vp);
    await addRepo(page, repo);
    await page.getByText(`Turn on PR stats for ${repo}?`).filter({ visible: true }).first().waitFor();
    await page.getByText(wait).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    const body = await page.evaluate(() => document.body.innerText);
    if (/machine is busy/i.test(body)) throw new Error("pr-stats-settings: the sheet says the machine is busy");
    const off = await page.getByRole("button", { name: "Turn on", exact: true }).filter({ visible: true }).last().evaluate(e => e.getAttribute("aria-disabled") === "true" || e.hasAttribute("disabled"));
    if (off) throw new Error(`pr-stats-settings: Turn on is off in the ${repo} sheet`);
    await page.setViewportSize(vp.width === PHONE.width ? PHONE : DESKTOP);
    if (vp.width === PHONE.width && await page.evaluate(() => document.documentElement.scrollWidth) > PHONE.width) throw new Error("pr-stats-settings: the phone sheet scrolls sideways");
  };
  const pairs = [["desktop", TALL, "light"], ["phone", PHONE_TALL, "dark"]];
  await fs.writeFile(process.env.FOLLOW_SHOTS_CGROUP, JSON.stringify({ high: 1000, current: 780 }));
  await until("the governor holds background work", async () => (await call("follow.usage", {})).resources?.level === "constrained", { tries: 120, every: 500 });
  for (const [size, vp, theme] of pairs) await shoot(`pss-optin-busy-${size}-${theme}`, vp, theme, async page => { await sheet(page, vp, "example/mobile", /1,840/); });
  await fs.writeFile(process.env.FOLLOW_SHOTS_CGROUP, JSON.stringify({ high: 1000, current: 100 }));
  const fixture = join(home, "gh-fixture.json");
  const d = JSON.parse(await fs.readFile(fixture, "utf8"));
  // GitHub's reset 40 minutes ahead on the daemon's (fake) clock, as --github-wait-review does.
  const c = JSON.parse(await fs.readFile(clockFile, "utf8"));
  const resetAt = new Date(c.fake + (Date.now() - c.real) * c.rate + 40 * 60_000).toISOString();
  await fs.writeFile(fixture, JSON.stringify({ ...d, _rate: { cost: 1, remaining: 640, limit: 5000, resetAt } }));
  await until("stats see GitHub's limit low", async () => (await call("follow.pr-stats-settings", { repo: "example/mobile", estimate: true })).estimate?.wait?.reason === "budget", { tries: 120, every: 1000 });
  for (const [size, vp, theme] of pairs) await shoot(`pss-optin-low-${size}-${theme}`, vp, theme, async page => {
    await sheet(page, vp, "example/mobile", /Less than 40% of your GitHub limit is left/);
    // The reason line says the 40% rule; the pause fact doesn't repeat it.
    if (await page.getByText(/^Stats pause whenever/).filter({ visible: true }).count()) throw new Error("pr-stats-settings: the budget-low sheet says the 40% rule twice");
  });
  await fs.writeFile(fixture, JSON.stringify(d));
}
