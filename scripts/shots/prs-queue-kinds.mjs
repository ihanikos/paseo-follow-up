// --only prs-queue-kinds: merge queues that work otherwise (invariants 1243, 1243.2): one where every PR of a stack
// needs the label, and one Follow-up only shows. One file per scene (AGENTS.md "Screenshots and the gallery"). Every name
// is invented: example/app, the label `merge`, the queue app `acme-queue`.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-queue-kinds"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ({ shoot, call }) => kindShots({ shoot, call }),
};

const LINE = "Queued, 3rd in line";
/** A stack with the label on each PR, and one ready PR whose queue's check says where it is. */
const list = labelled => (open, { node, green, people: { dana } }) => {
  const said = title => ({ __typename: "CheckRun", name: "acme-queue", status: "IN_PROGRESS", conclusion: null, title, detailsUrl: "https://queue.example.com/pr" });
  const on = labelled ? { labels: ["merge"], events: [["LabeledEvent", 0.2, { label: { name: "merge" }, actor: { __typename: "User" } }]] } : {};
  const ok = { decision: "APPROVED", merge: "BLOCKED", reviews: [[dana, "APPROVED", 5]] };
  const set = (title, rest) => { const i = open.findIndex(p => p.title === title && p.repository.nameWithOwner === "example/app"); open[i] = node({ n: open[i].number, title, ...rest }); };
  const checks = title => labelled ? { checks: [...green, said(title)] } : {};
  set("Cache the plan lookup per request", { hours: 6, ...ok, checks: [...green, said(LINE)], add: 46, del: 8, files: 2 });
  set("Add a roles table", { hours: 8, head: "kai/roles-1", ...ok, ...on, ...checks("Testing now"), add: 88, del: 0, files: 3 });
  set("Backfill roles for existing members", { hours: 7, base: "kai/roles-1", head: "kai/roles-2", ...ok, ...on, ...checks("Waits for the PR below it"), add: 140, del: 12, files: 4 });
  set("Check roles in the admin routes", { hours: 3, base: "kai/roles-2", head: "kai/roles-3", ...ok, ...on, ...checks("Waits for the PR below it"), add: 96, del: 40, files: 7 });
};

/** Both settings, the queued stack with a Remove on each row, and a status-only row and pane. Writes prs-queue-kinds.json. */
async function kindShots({ shoot: shootAny, call }) {
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const { DESKTOP, PHONE, PRS_FIXTURE, openHome, openSettingsAt, out, log } = kit;
  const results = []; const visible = l => l.filter({ visible: true }).first();
  const url = (params = {}) => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  const read = async () => { const view = await call("follow.pr-inbox", { fresh: true, wait: true }); for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt }); return view; };
  const open = async (page, vp, params = {}) => { await page.setViewportSize(vp); await openHome(page); await page.goto(url(params)); await visible(page.getByText("Cache the plan lookup per request")).waitFor({ timeout: 60_000 }); await page.waitForTimeout(800); };
  const centre = async (page, l) => { await l.waitFor({ timeout: 30_000 }); await l.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(500); };
  const note = async (page, shot, want, never = []) => {
    const text = await page.evaluate(() => document.body.innerText);
    const wrong = [...want.filter(w => !text.includes(w)).map(w => `missing: ${w}`), ...never.filter(w => text.includes(w)).map(w => `shows: ${w}`)];
    results.push({ shot, overflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), ...(wrong.length ? { error: wrong.join("; ") } : {}) });
  };
  const row = (page, title) => visible(page.locator("[data-pr-key]").filter({ hasText: title }));
  const half = vp => vp.width >= 768 ? { x: 400, y: 0, width: vp.width - 400, height: vp.height } : undefined;
  /** Settings at example/app's Merge queue line, its choice pressed so the fields are open. */
  const fields = async (page, vp, line, choice) => {
    await page.setViewportSize(vp); await openSettingsAt(page, "reviewers", vp); const at = visible(page.getByText(line));
    await centre(page, at); const pick = () => page.getByText(choice, { exact: true }).filter({ visible: true }).last();
    await pick().click(); await page.waitForTimeout(500); await pick().click();
    const check = visible(page.getByLabel("Status check")); await centre(page, check);
    if (await check.inputValue() !== "acme-queue") results.push({ shot: choice, error: "the saved check isn't in its field" });
  };
  const sizes = [["1440", DESKTOP, ["light", "dark"]], ["390", PHONE, ["light"]]];

  PRS_FIXTURE.edit = list(true);
  await call("follow.set-pr-workflow", { repo: "example/app", mergeQueue: { kind: "label", label: "merge", check: "acme-queue", every: true } });
  await read();
  for (const [size, vp, themes] of sizes) for (const theme of themes) {
    const name = s => `prs-lqk-${s}-${size}-${theme}`;
    await shoot(name("every"), vp, theme, async page => { await open(page, vp); const low = row(page, "Add a roles table"); await centre(page, low); if (size === "1440") { page.keepPointer = true; await low.hover(); await page.waitForTimeout(500); } await note(page, name("every"), ["Testing now", "Waits for the PR below it", ...(size === "1440" ? ["Remove 3 from merge queue"] : [])]); });
    await shoot(name("every-setting"), vp, theme, async page => { await fields(page, vp, /Adds the label merge to every PR/, "A label · merge"); await note(page, name("every-setting"), ["Label goes on", "Every PR"]); return half(vp); });
  }

  PRS_FIXTURE.edit = list(false);
  await call("follow.set-pr-workflow", { repo: "example/app", mergeQueue: { kind: "other", check: "acme-queue" } });
  await read();
  for (const [size, vp, themes] of sizes) for (const theme of themes) {
    const name = s => `prs-lqk-${s}-${size}-${theme}`;
    await shoot(name("status"), vp, theme, async page => { await open(page, vp); await centre(page, row(page, "Cache the plan lookup per request")); await note(page, name("status"), [LINE, "Merges another way here"], ["Set merge queue…", "Add to merge queue"]); });
    await shoot(name("status-pane"), vp, theme, async page => { const key = (await read()).prs.find(p => p.title === "Cache the plan lookup per request"); await open(page, vp, { item: `${key.repo}#${key.number}` }); await page.waitForTimeout(1200); await note(page, name("status-pane"), [LINE, "Open queue"], ["Merge when ready"]); });
    await shoot(name("status-setting"), vp, theme, async page => { await fields(page, vp, /Shows the status check acme-queue/, "Only its status"); await note(page, name("status-setting"), ["Only its status"]); return half(vp); });
  }
  PRS_FIXTURE.edit = null;
  await fs.writeFile(join(out, "prs-queue-kinds.json"), JSON.stringify(results, null, 2));
  const bad = results.filter(r => r.error || r.overflow);
  log(`prs-queue-kinds: ${results.length} checks, ${bad.length} with an error or overflow${bad.length ? `: ${JSON.stringify(bad)}` : ""}`);
}
