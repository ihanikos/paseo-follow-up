// --only prs-queue: merge queues on the Pull requests page and in Settings (invariant 491), one file per scene (AGENTS.md
// "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-queue"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ({ shoot, call }) => prsQueueShots({ shoot, call }),
};

/**
 * prs-queue (invariant 491): example/app on a Graphite merge queue (the developer's override, label merge-queue) and
 * example/web on GitHub's. The list (Add to merge queue on a ready row, "Queued" on #2207, "Queued, 3rd" on #327,
 * "Removed from queue: Failed checks" on #334), #2207's pane head, and Settings' merge queue line for example/app.
 */
async function prsQueueShots({ shoot: shootAny, call }) {
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const { DESKTOP, PHONE, PRS_FIXTURE, openHome, openSettingsAt, out, log } = kit;
  const results = [];
  PRS_FIXTURE.queue = true;
  await call("follow.set-pr-workflow", { repo: "example/app", mergeQueue: { kind: "graphite", label: "merge-queue" } });
  const view = await call("follow.pr-inbox", { fresh: true, wait: true });
  for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
  const url = (params = {}) => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  const visible = l => l.filter({ visible: true }).first();
  const open = async (page, vp, params = {}, wait = "Retry failed webhook deliveries with backoff") => {
    await page.setViewportSize(vp); await openHome(page); await page.goto(url(params));
    await visible(page.getByText(wait)).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
  };
  const note = async (page, name) => {
    const text = await page.evaluate(() => document.body.innerText);
    results.push({ shot: name, overflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
      add: /Add to merge queue|Add \d+ to merge queue/.test(text), queued: /Queued/.test(text), third: /Queued, 3rd/.test(text), removed: /Removed from queue/.test(text),
      error: text.match(/Something went wrong|Invalid input|Plugin failed/i)?.[0] ?? null });
  };
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["1440", DESKTOP], ["390", PHONE]]) {
    const phone = size === "390";
    await shoot(`prs-q-list-${size}-${theme}`, vp, theme, async page => { await open(page, vp); await note(page, `prs-q-list-${size}-${theme}`); });
    await shoot(`prs-q-stack-${size}-${theme}`, vp, theme, async page => {
      await open(page, vp);
      const button = visible(page.getByText("Add #336 to merge queue", { exact: true }));
      await button.waitFor({ timeout: 30_000 });
      await button.evaluate(el => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(500);
      results.push({ shot: `prs-q-stack-${size}-${theme}`, button: await button.innerText() });
    });
    await shoot(`prs-q-list-merging-${size}-${theme}`, vp, theme, async page => {
      await open(page, vp);
      // The list draws the rows near the screen: jump with the section's link (phones: scroll to the section).
      const link = visible(page.getByText("Merging, merged", { exact: true }));
      if (await link.isVisible().catch(() => false)) await link.click();
      else await page.mouse.wheel(0, 4000);
      // The section starts folded: open it.
      const head = visible(page.getByText("Merging and recently merged", { exact: true }));
      await head.waitFor({ timeout: 30_000 }); await head.scrollIntoViewIfNeeded();
      if (!await visible(page.getByText("Bump the date picker")).isVisible().catch(() => false)) await head.click();
      await visible(page.getByText("Bump the date picker")).waitFor({ timeout: 30_000 });
      await visible(page.getByText("Bump the date picker")).scrollIntoViewIfNeeded(); await page.waitForTimeout(600);
      await note(page, `prs-q-list-merging-${size}-${theme}`);
    });
    await shoot(`prs-q-pane-${size}-${theme}`, vp, theme, async page => {
      await open(page, vp, { item: "example/app#2207" }, "Rename the billing contact field"); await page.waitForTimeout(1200);
      await note(page, `prs-q-pane-${size}-${theme}`);
    });
    await shoot(`prs-q-settings-${size}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(vp);
      await openSettingsAt(page, "reviewers", vp);
      const line = page.getByText(/Graphite, label merge-queue/).filter({ visible: true }).first();
      await line.waitFor({ timeout: 30_000 });
      await line.evaluate(el => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(500);
      // A repository with no queue found and none set draws no Merge queue line (invariant 491).
      const empty = await page.getByText(/nothing found/).filter({ visible: true }).count();
      results.push({ shot: `prs-q-settings-${size}-${theme}`, line: await line.innerText(), emptyLines: empty, ...(empty ? { error: "a Merge queue line with nothing found is drawn" } : {}) });
      return vp.width >= 768 ? { x: 400, y: 0, width: vp.width - 400, height: vp.height } : undefined;
    });
    await shoot(`prs-q-settings-menu-${size}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(vp);
      await openSettingsAt(page, "reviewers", vp);
      const repo = page.getByText("example/web", { exact: true }).filter({ visible: true }).first();
      await kit.addSettingsRepo(page, /^Another repository that ships differently$/, "example/web"); await repo.waitFor({ timeout: 30_000 });
      await repo.evaluate(el => el.scrollIntoView({ block: "center" }));
      // example/web was just added, so its workflow select is the last "By the rule" trigger.
      await page.getByText(/^By the rule · /).filter({ visible: true }).last().click();
      const item = page.getByText("Set merge queue…").filter({ visible: true }).first();
      await item.waitFor({ timeout: 15_000 });
      await page.waitForTimeout(400);
      results.push({ shot: `prs-q-settings-menu-${size}-${theme}`, item: await item.innerText() });
      return vp.width >= 768 ? { x: 400, y: 0, width: vp.width - 400, height: vp.height } : undefined;
    });
  }
  PRS_FIXTURE.queue = false;
  // Later sets merge example/app's PRs plainly ("Merge #250"): the override goes with the set. Saving it re-resolves the
  // stored snapshots before it answers, and every later observation leaves with the cleared setting (Github.observe,
  // invariant 829), so nothing waits on a background read. Checked here, so a later set never starts on a stale queue.
  await call("follow.set-pr-workflow", { repo: "example/app", mergeQueue: null });
  const after = await call("follow.pr-inbox", { fresh: true, wait: true });
  const stale = (after.prs ?? []).filter(p => p.repo === "example/app" && p.queue?.from === "setting");
  if (stale.length) throw new Error(`prs-queue: example/app still reads the cleared override on ${stale.map(p => `#${p.number}`).join(", ")}`);
  await fs.writeFile(join(out, "prs-queue.json"), JSON.stringify(results, null, 2));
  log(`prs-queue: ${results.length} shots, ${results.filter(r => r.error || r.overflow).length} with an error or overflow`);
}
