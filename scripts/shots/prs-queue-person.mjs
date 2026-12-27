// --only prs-queue-person: a label merge queue that needs a person, and its fast-track (invariants 1235, 1235.2), one
// file per scene (AGENTS.md "Screenshots and the gallery"). Every name is invented: example/app, the labels `merge`,
// `merge-blocked` and `merge-first`, the queue app `acme-queue`.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-queue-person"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ({ shoot, call }) => personShots({ shoot, call }),
};

const FAILED = "Tests failed in batch 12", NEXT = "Fix the failing test invoice-totals and push. The queue tries again by itself.";
/** One PR whose tests failed in the queue, one conflicting there, one fast-tracked, and a stack ready to join. */
function needsPeople(open, { node, green, people: { dana } }) {
  const said = title => ({ __typename: "CheckRun", name: "acme-queue", status: "COMPLETED", conclusion: "NEUTRAL", title, detailsUrl: "https://queue.example.com/pr" });
  const on = (...labels) => ({ labels, events: labels.map(name => ["LabeledEvent", 0.2, { label: { name }, actor: { __typename: "User" } }]) });
  const ok = { decision: "APPROVED", merge: "BLOCKED", reviews: [[dana, "APPROVED", 5]] };
  const set = (title, { number, ...rest }) => { const i = open.findIndex(p => p.title === title && p.repository.nameWithOwner === "example/app"); const next = node({ n: number ?? open[i].number, title, ...rest }); if (i < 0) open.push(next); else open[i] = next; };
  set("Cache the plan lookup per request", { hours: 6, ...ok, add: 46, del: 8, files: 2 });
  set("Add a roles table", { hours: 8, head: "kai/roles-1", ...ok, add: 88, del: 0, files: 3 });
  set("Backfill roles for existing members", { hours: 7, base: "kai/roles-1", head: "kai/roles-2", ...ok, add: 140, del: 12, files: 4 });
  set("Check roles in the admin routes", { hours: 3, base: "kai/roles-2", head: "kai/roles-3", ...ok, add: 96, del: 40, files: 7 });
  set("Round invoice totals to the cent", { number: 286, hours: 0.5, ...ok, checks: [...green, said(FAILED)], ...on("merge", "merge-blocked"), add: 40, del: 12, files: 3 });
  set("Show the renewal date on invoices", { number: 284, hours: 0.6, ...ok, checks: [...green, said("Queued, 1st in line (fast-track)")], ...on("merge", "merge-first"), add: 31, del: 4, files: 2 });
}

/** The red row with its next step, the PR itself, Fast-track in a row's menu, and the setting's four fields. */
async function personShots({ shoot: shootAny, call }) {
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const { DESKTOP, PHONE, PRS_FIXTURE, openHome, openSettingsAt, out, log } = kit;
  const results = []; const visible = l => l.filter({ visible: true }).first();
  const url = (params = {}) => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  const read = async () => { const view = await call("follow.pr-inbox", { fresh: true, wait: true }); for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt }); return view; };
  const open = async (page, vp, params = {}) => { await page.setViewportSize(vp); await openHome(page); await page.goto(url(params)); await visible(page.getByText("Round invoice totals to the cent")).waitFor({ timeout: 60_000 }); await page.waitForTimeout(800); };
  const centre = async (page, l) => { await l.waitFor({ timeout: 30_000 }); await l.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(500); };
  const note = async (page, shot, want, never = []) => {
    const text = await page.evaluate(() => document.body.innerText);
    const wrong = [...want.filter(w => !text.includes(w)).map(w => `missing: ${w}`), ...never.filter(w => text.includes(w)).map(w => `shows: ${w}`)];
    results.push({ shot, overflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), ...(wrong.length ? { error: wrong.join("; ") } : {}) });
  };
  const row = (page, title) => visible(page.locator("[data-pr-key]").filter({ hasText: title }));
  PRS_FIXTURE.edit = needsPeople; PRS_FIXTURE.next = NEXT;
  await call("follow.set-pr-workflow", { repo: "example/app", mergeQueue: { kind: "label", label: "merge", check: "acme-queue", needsYou: "merge-blocked", fast: "merge-first" } });
  for (let i = 0; i < 20; i++) { const v = await read(); if (v.prs?.some(p => p.queueNext)) break; await new Promise(r => setTimeout(r, 500)); }
  for (const [size, vp] of [["1440", DESKTOP], ["390", PHONE]]) for (const theme of size === "1440" ? ["light", "dark"] : ["light"]) {
    const name = s => `prs-lqp-${s}-${size}-${theme}`;
    await shoot(name("list"), vp, theme, async page => { await open(page, vp); await centre(page, row(page, "Round invoice totals to the cent")); await note(page, name("list"), [FAILED, NEXT]); });
    await shoot(name("pane"), vp, theme, async page => { await open(page, vp, { item: "example/app#286" }); await page.waitForTimeout(1200); await note(page, name("pane"), [FAILED, NEXT], ["Can merge"]); });
    if (theme === "dark") continue;
    await shoot(name("fast"), vp, theme, async page => {
      await open(page, vp); const r = row(page, "Check roles in the admin routes"); await centre(page, r); page.keepPointer = true;
      if (size === "1440") await r.click({ button: "right" }); else { const b = await r.boundingBox(); await page.mouse.move(b.x + 200, b.y + 16); await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up(); }
      await visible(page.getByText("Fast-track", { exact: true })).waitFor({ timeout: 10_000 }); await page.waitForTimeout(400); await note(page, name("fast"), ["Fast-track"]);
    });
    // "clash": one label in two fields; both are red, and a line says why Save is off.
    for (const clash of [false, true]) await shoot(name(clash ? "clash" : "setting"), vp, theme, async page => {
      await page.setViewportSize(vp); await openSettingsAt(page, "reviewers", vp); const line = visible(page.getByText(/Adds the label merge/));
      await centre(page, line); await page.getByText("A label · merge", { exact: true }).filter({ visible: true }).last().click();
      await visible(page.getByText("A label · merge", { exact: true })).waitFor(); await page.getByText("A label · merge", { exact: true }).filter({ visible: true }).last().click();
      const field = visible(page.getByLabel("Needs a person")); await centre(page, field); results.push({ shot: name("setting"), overflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), ...(await field.inputValue() === "merge-blocked" ? {} : { error: "the saved label isn't in its field" }) }); await note(page, `${name("setting")} names`, ["Label", "Status check", "Needs a person", "Fast-track"]);
      if (clash) { await visible(page.getByLabel("Fast-track", { exact: true })).fill("Merge-Blocked"); await page.waitForTimeout(400); await note(page, name("clash"), ["Each of these needs its own label"]); }
      return vp.width >= 768 ? { x: 400, y: 0, width: vp.width - 400, height: vp.height } : undefined;
    });
  }
  PRS_FIXTURE.edit = null; PRS_FIXTURE.next = null;
  await fs.writeFile(join(out, "prs-queue-person.json"), JSON.stringify(results, null, 2));
  const bad = results.filter(r => r.error || r.overflow);
  log(`prs-queue-person: ${results.length} checks, ${bad.length} with an error or overflow${bad.length ? `: ${JSON.stringify(bad)}` : ""}`);
}
