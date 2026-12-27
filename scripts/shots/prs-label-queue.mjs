// --only prs-label-queue: a repository that merges by a label (invariant 1234), one file per scene (AGENTS.md
// "Screenshots and the gallery"). Every name is invented: example/app, the label `merge`, the queue app `acme-queue`.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-label-queue"],
  review: true,
  traits: ["prs-api"],
  states: () => [kit.MERGE_CLICK_STATES[0]],
  init: k => { kit = k; },
  run: ({ shoot, call }) => labelQueueShots({ shoot, call }),
};

const QUEUE_PAGE = "https://queue.example.com/pr";
/** The roles stack ready, two PRs testing, one waiting for its approval in the queue, one waiting that isn't in it yet. */
function inTheQueue(open, { node, green, people: { dana, rin } }) {
  const said = title => ({ __typename: "CheckRun", name: "acme-queue", status: "IN_PROGRESS", conclusion: null, title, detailsUrl: QUEUE_PAGE });
  const on = { labels: ["merge"], events: [["LabeledEvent", 0.2, { label: { name: "merge" }, actor: { __typename: "User" } }]] };
  // GitHub calls every PR there blocked: only the queue's app may push to main.
  const ok = { decision: "APPROVED", merge: "BLOCKED", reviews: [[dana, "APPROVED", 5]] };
  // A PR the fixture already has keeps its number; a new one names it.
  const set = (title, { number, ...rest }) => { const i = open.findIndex(p => p.title === title && p.repository.nameWithOwner === "example/app"); const next = node({ n: number ?? open[i].number, title, ...rest }); if (i < 0) open.push(next); else open[i] = next; };
  set("Cache the plan lookup per request", { hours: 6, ...ok, add: 46, del: 8, files: 2 });
  set("Add a roles table", { hours: 8, head: "kai/roles-1", ...ok, add: 88, del: 0, files: 3 });
  set("Backfill roles for existing members", { hours: 7, base: "kai/roles-1", head: "kai/roles-2", ...ok, add: 140, del: 12, files: 4 });
  set("Check roles in the admin routes", { hours: 3, base: "kai/roles-2", head: "kai/roles-3", ...ok, add: 96, del: 40, files: 7 });
  set("Add a table for saved filters", { number: 281, hours: 0.5, head: "kai/filters-1", ...ok, checks: [...green, said("Testing in batch 12")], add: 74, del: 2, files: 3 });
  set("Save filters from the search bar", { number: 282, hours: 0.4, base: "kai/filters-1", head: "kai/filters-2", ...ok, checks: [...green, said("Testing in batch 12")], ...on, add: 118, del: 20, files: 6 });
  set("Show the renewal date on invoices", { number: 284, hours: 0.6, asked: [rin], checks: [...green, said("Waiting: needs approval")], ...on, add: 31, del: 4, files: 2 });
  set("Rename the billing contact field", { hours: 30, asked: [rin], add: 22, del: 22, files: 5 });
}
/** example/app just switched: its rule names the new app, and nothing it landed says which label asks for a merge. */
const JUST_SWITCHED = {
  defaultBranchRef: { name: "main", rules: { nodes: [{ type: "UPDATE", repositoryRuleset: { enforcement: "ACTIVE", bypassActors: { nodes: [{ actor: { __typename: "App", slug: "acme-queue" }, bypassMode: "ALWAYS" }] } } }] } },
  labels: { nodes: [{ name: "billing", description: "" }, { name: "merge", description: "Merges the PR once it is approved" }, { name: "merge-queue", description: "" }] },
  landed: { nodes: [] }, open: { nodes: [] },
};

/**
 * The stack's buttons, the queue's lines, a queued PR, the ask in Needs you, the setting, and a repository whose label
 * isn't known yet (its row and the likely labels in Settings). Desktop and phone. Writes prs-label-queue.json.
 */
async function labelQueueShots({ shoot: shootAny, call }) {
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const { DESKTOP, PHONE, PRS_FIXTURE, MERGE_CLICK_STATES, openChat, openHome, openSettingsAt, out, log } = kit;
  const results = [];
  const url = (params = {}) => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  const visible = l => l.filter({ visible: true }).first();
  const read = async () => {
    const view = await call("follow.pr-inbox", { fresh: true, wait: true });
    for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
    return view;
  };
  const open = async (page, vp, params = {}, wait = "Retry failed webhook deliveries with backoff") => {
    await page.setViewportSize(vp); await openHome(page); await page.goto(url(params));
    await visible(page.getByText(wait)).waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
  };
  const centre = async (page, l) => { await l.waitFor({ timeout: 30_000 }); await l.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(500); };
  const note = async (page, shot, want) => {
    const text = await page.evaluate(() => document.body.innerText);
    const missing = want.filter(w => !text.includes(w));
    results.push({ shot, overflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), ...(missing.length ? { error: `not on screen: ${missing.join(", ")}` } : {}) });
  };
  const settingsRow = async (page, vp, text) => {
    await page.setViewportSize(vp); await openSettingsAt(page, "reviewers", vp);
    const line = visible(page.getByText(text));
    await centre(page, line);
  };
  const half = vp => vp.width >= 768 ? { x: 400, y: 0, width: vp.width - 400, height: vp.height } : undefined;
  const sizes = [["1440", DESKTOP], ["390", PHONE]];

  PRS_FIXTURE.edit = inTheQueue;
  await call("follow.set-pr-workflow", { repo: "example/app", mergeQueue: { kind: "label", label: "merge", check: "acme-queue" } });
  await read();
  for (const theme of ["light", "dark"]) for (const [size, vp] of sizes) {
    const name = s => `prs-lq-${s}-${size}-${theme}`;
    await shoot(name("stack"), vp, theme, async page => { await open(page, vp); await centre(page, visible(page.getByText("Add 3 to merge queue", { exact: true }))); await note(page, name("stack"), ["Add 2 to merge queue", "Add to merge queue"]); });
    await shoot(name("queued"), vp, theme, async page => { await open(page, vp); await centre(page, visible(page.getByText("Save filters from the search bar"))); await note(page, name("queued"), ["Testing in batch 12", "Waiting: needs approval"]); });
    await shoot(name("waiting"), vp, theme, async page => {
      await open(page, vp); const row = visible(page.locator("[data-pr-key]").filter({ hasText: "Rename the billing contact field" })); await centre(page, row); if (size === "1440") { page.keepPointer = true; await row.hover(); } await page.waitForTimeout(500);
      const button = await row.getByRole("button", { name: "Add to merge queue" }).filter({ visible: true }).count();
      await note(page, name("waiting"), ["Add to merge queue"]); if (!button) results.push({ shot: name("waiting"), error: "the waiting row has no button" });
    });
    await shoot(name("pane"), vp, theme, async page => { await open(page, vp, { item: "example/app#282" }, "Save filters from the search bar"); await page.waitForTimeout(1200); await note(page, name("pane"), ["Testing in batch 12", "Open queue", "Remove from merge queue"]);
      const text = await page.evaluate(() => document.body.innerText); if (/Merge when ready/.test(text)) results.push({ shot: name("pane"), error: "a queued PR shows Merge when ready" }); });
    await shoot(name("settings"), vp, theme, async page => { await settingsRow(page, vp, /Adds the label merge/); await note(page, name("settings"), ["set by you"]); return half(vp); });
  }
  const { title, prompt } = MERGE_CLICK_STATES[0];
  const TALL = { width: DESKTOP.width, height: 1100 };
  await shoot("prs-lq-ask-1440-light", TALL, "light", async page => { await page.setViewportSize(TALL); await openChat(page, title, prompt); await page.getByRole("button", { name: "Follow-up", exact: true }).last().click(); await visible(page.getByText("Add 3 to merge queue")).waitFor({ timeout: 60_000 }); await page.waitForTimeout(500); await note(page, "ask-1440", ["Adds the label to #252. #250 and #251 land with it"]); });
  await shoot("prs-lq-ask-390-light", PHONE, "light", async page => { await openHome(page); await page.setViewportSize(PHONE); await openHomeRow(page, title); await visible(page.getByText("Add 3 to merge queue")).waitFor({ timeout: 60_000 }); await page.waitForTimeout(500); await note(page, "ask-390", ["Adds the label to #252. #250 and #251 land with it"]); });

  // The same repository with nothing set and nothing to read the label from: detection answers "another way".
  PRS_FIXTURE.edit = (list, kitNow) => { inTheQueue(list, kitNow); for (const p of list) p.labels.nodes = p.labels.nodes.filter(l => l.name !== "merge"); };
  PRS_FIXTURE.detect = JUST_SWITCHED;
  await call("follow.set-pr-workflow", { repo: "example/app", mergeQueue: null });
  for (let i = 0; i < 20; i++) { const v = await read(); if (v.prs?.some(p => p.repo === "example/app" && p.queue?.kind === "other")) break; await new Promise(r => setTimeout(r, 500)); }
  for (const [size, vp] of sizes) {
    await shoot(`prs-lq-other-${size}-light`, vp, "light", async page => { await open(page, vp); await centre(page, visible(page.getByText("Set merge queue…"))); await note(page, `other-${size}`, ["Merges another way here"]); });
    await shoot(`prs-lq-pick-${size}-light`, vp, "light", async page => {
      await settingsRow(page, vp, /only an app can push to its main branch/);
      await page.getByText("Detect", { exact: true }).filter({ visible: true }).last().click();
      await visible(page.getByText("A label", { exact: true })).click();
      await centre(page, visible(page.getByText("Likely labels"))); await note(page, `pick-${size}`, ["Likely labels"]); return half(vp);
    });
  }
  PRS_FIXTURE.edit = null; PRS_FIXTURE.detect = null;
  await fs.writeFile(join(out, "prs-label-queue.json"), JSON.stringify(results, null, 2));
  const bad = results.filter(r => r.error || r.overflow);
  log(`prs-label-queue: ${results.length} checks, ${bad.length} with an error or overflow${bad.length ? `: ${JSON.stringify(bad)}` : ""}`);
}
