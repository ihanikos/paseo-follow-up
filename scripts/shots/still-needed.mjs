// --only still-needed: old tasks ask "Still needed?" in one Needs-you row (invariants 1165 and 1165.2,
// docs/needs-you.md#old-tasks-still-needed). --only still-needed-hide: its x (invariant 1165.3) at rest, with the two
// choices and after Hide for 2 weeks; each frame's parts to look at go to still-needed-hide.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const task = (title, extra = {}) => rpc("follow.obligation", { title, status: "waiting", evidence: "", enable_follow_up: false, ...extra });

/** Three workspaces whose agents recorded follow-up tasks; the scene moves the clock so most of them go quiet. */
const SN_STATES = [
  { key: "sn-web", title: "acme-web: checkout copy", minute: 8, prompt: "Rewrite the checkout copy for the new plans.",
    steps: [rpc("follow.enroll", { goal: "New checkout copy" }), task("Tell Dana's support team the plan names changed"), task("Check the checkout funnel numbers next week"), msg("Copy is live. Two follow-ups recorded.")] },
  { key: "sn-api", title: "acme-api: export endpoint", minute: 9, prompt: "Add a CSV export endpoint for invoices.",
    steps: [rpc("follow.enroll", { goal: "Invoice CSV export" }), task("Remove the old export flag once customers moved"), msg("Export shipped behind a flag. One follow-up recorded.")] },
  { key: "sn-docs", title: "acme-docs: API guide", minute: 10, prompt: "Update the API guide for the export endpoint.",
    steps: [rpc("follow.enroll", { goal: "Export docs" }), msg("Guide updated.")] },
];

export default {
  names: ["still-needed", "still-needed-hide"],
  review: true,
  paseo: 16,
  states: () => SN_STATES,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded }) => stillNeededShots({ shoot, call, seeded }),
};

async function stillNeededShots({ shoot: shootAny, call, seeded }) {
  const { DESKTOP, PHONE, clockFile, failures, log, openHome, openSettingsAt, out, setDaemonClock, until } = kit;
  const shoot = (name, vp, theme, drive, options = {}) => shootAny(name, vp, theme, drive, { ...options, init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const ws = key => seeded.workspaces.find(w => w.key === key);
  const DAY = 86_400_000;
  const stepClock = async ms => { const c = JSON.parse(await fs.readFile(clockFile, "utf8")); await setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + ms); };
  await until("the seeded tasks", async () => (await call("follow.list", {})).workspaces.filter(w => w.obligations?.length).length >= 2, { tries: 240, every: 500 });
  // Ten days on, the docs agent records its own task; fifteen more, and the first three have been quiet 25 days, this
  // one 15. One more recorded now stays out of the row (it just changed).
  await stepClock(10 * DAY);
  const docs = ws("sn-docs");
  await call("follow.obligation", { agentId: docs.agentId, title: "After the guide deploys, ask Ravi to link it from the dashboard", status: "waiting", evidence: "", enable_follow_up: false });
  await stepClock(15 * DAY);
  await call("follow.obligation", { agentId: ws("sn-api").agentId, title: "Watch the export error rate this week", status: "waiting", evidence: "", enable_follow_up: false });
  let listed = null;
  await until("the docs task still needed?", async () => { listed = await call("follow.still-needed", {}); return listed.tasks.some(t => t.workspaceTitle === "acme-docs: API guide"); }, { tries: 120, every: 500 })
    .catch(e => { throw new Error(`${e.message}: ${JSON.stringify(listed)}`); });
  log(`still-needed: ${listed.tasks.map(t => `${t.title} (${t.quietDays} d)`).join(" | ")}`);
  const n = listed.tasks.length;
  const row = page => page.getByText(`${n} tasks: still needed?`, { exact: true }).filter({ visible: true }).first();
  const review = page => page.getByRole("button", { name: /^Show the \d+ tasks/ }).filter({ visible: true }).first();
  const sideways = async (page, name) => { if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) failures.push(`still-needed: ${name} scrolls sideways`); };
  const park = async (page, vp) => { page.keepPointer = true; await page.mouse.move(Math.round(vp.width / 2), 6); await page.waitForTimeout(400); };
  if (kit.only.includes("still-needed-hide")) return hideShots({ shoot, call, n });
  const size = DESKTOP;
  for (const theme of ["light", "dark"]) {
    // Folded: one row for all of them, at the head of Needs you.
    await shoot(`still-needed-home-1440-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openHome(page); await row(page).waitFor({ timeout: 60_000 });
      await park(page, size); await sideways(page, `home-1440-${theme}`);
    });
    // Opened: each task with its workspace, how long it has been quiet, Keep and Drop.
    await shoot(`still-needed-open-1440-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openHome(page); await row(page).waitFor({ timeout: 60_000 });
      await review(page).click(); await page.getByRole("button", { name: "Keep" }).filter({ visible: true }).first().waitFor({ timeout: 10_000 });
      await park(page, size); await sideways(page, `open-1440-${theme}`);
    });
    await shoot(`still-needed-phone-390-${theme}`, PHONE, theme, async page => {
      await openHome(page); await page.setViewportSize(PHONE); await row(page).waitFor({ timeout: 60_000 });
      await review(page).click(); await page.getByRole("button", { name: "Keep" }).filter({ visible: true }).first().waitFor({ timeout: 10_000 });
      await page.waitForTimeout(500); await sideways(page, `phone-390-${theme}`);
    });
    // The setting, in Settings → Agents, in its fold.
    await shoot(`still-needed-settings-1440-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openSettingsAt(page, "agents", size);
      await kit.openSettingsFold(page, /^Fixes pause after/);
      const label = page.getByText("Ask about tasks nobody touched for", { exact: true }).filter({ visible: true }).first();
      await label.waitFor({ timeout: 30_000 }); await label.scrollIntoViewIfNeeded(); await page.mouse.wheel(0, 200); await page.waitForTimeout(500);
      await park(page, size); await sideways(page, `settings-1440-${theme}`);
    });
  }
  // A Drop (the developer's): that task leaves the row, waived with the default note; the row counts one fewer.
  const first = listed.tasks[0];
  const dropped = await call("follow.answer-still-needed", { workspaceId: first.workspaceId, obligationId: first.obligationId, expectedRevision: first.revision, answer: "drop" });
  log(`still-needed: drop → ${dropped.text} (left ${dropped.left})`);
  if (dropped.left !== n - 1) failures.push(`still-needed: a Drop left ${dropped.left}, not ${n - 1}`);
  await shoot("still-needed-after-drop-1440-light", size, "light", async page => {
    await page.setViewportSize(size); await openHome(page);
    await page.getByText(`${n - 1} tasks: still needed?`, { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
    await park(page, size);
  });
  await fs.writeFile(join(out, "still-needed.json"), JSON.stringify({ listed, dropped }, null, 2)).catch(() => undefined);
}

async function hideShots({ shoot, call, n }) {
  const { DESKTOP, ORIGIN, PHONE, SIDEBAR, failures, openHome, openSettingsAt, out } = kit;
  const frames = {};
  const X = `Hide: ${n} tasks: still needed?`;
  const views = [["home-1440", DESKTOP], ["home-1024", { width: 1024, height: 800 }], ["sidebar", SIDEBAR], ["phone-390", PHONE]];
  for (const [view, size] of views) for (const theme of ["light", "dark"]) await shoot(`still-needed-hide-${view}-${theme}`, size, theme, async page => {
    page.keepPointer = true;
    if (view === "sidebar") {
      await page.goto(`${ORIGIN}/settings/sidebar`);
      await page.getByText("Default view", { exact: true }).first().click();
      await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
    }
    await openHome(page); await page.setViewportSize(size);
    const root = view === "sidebar" ? page.getByTestId("plugin-sidebar-view") : page;
    const see = l => l.filter({ visible: true }).first();
    const button = name => see(root.getByRole("button", { name, exact: true }));
    await see(root.getByText(`${n} tasks: still needed?`, { exact: true })).waitFor({ timeout: 60_000 });
    const frame = async (state, parts) => {
      await page.waitForTimeout(400);
      const dpr = await page.evaluate(() => devicePixelRatio), name = `${view}-${theme}-${state}`;
      if (await page.evaluate(() => document.documentElement.scrollWidth) > size.width) failures.push(`still-needed-hide: ${name} scrolls sideways`);
      const edge = view === "sidebar" ? await root.boundingBox() : { x: 0, width: size.width };
      frames[name] = []; for (const p of parts) { const b = await p.boundingBox(); if (state !== "hidden" && (!b || b.x < edge.x || b.x + b.width > edge.x + edge.width + 8)) failures.push(`still-needed-hide: ${name} cuts ${p}`); if (b) frames[name].push([b.x - 4, b.y - 4, b.width + 8, b.height + 8].map(v => Math.max(0, Math.round(v * dpr))).join(",")); }
      await fs.writeFile(join(out, `still-needed-hide-${name}.png`), await page.screenshot());
    };
    await see(root.getByText(`${n} tasks: still needed?`, { exact: true })).hover();
    await frame("rest", [button(X)]);
    await button(X).click(); await button("Hide for 2 weeks").waitFor({ timeout: 5000 });
    await frame("choices", [button("Hide for 2 weeks"), button("Don't ask again"), button(X)]);
    await button("Hide for 2 weeks").click();
    const undo = see(page.getByRole("button", { name: /^Undo\b.*Hidden for 2 weeks/ })); await undo.waitFor({ timeout: 10_000 });
    if (await root.getByText(`${n} tasks: still needed?`, { exact: true }).filter({ visible: true }).count()) failures.push(`still-needed-hide: ${view}-${theme} still shows the row`);
    if (!(await call("follow.still-needed", {})).hiddenUntil) failures.push(`still-needed-hide: ${view}-${theme} saved no hide`);
    await frame("hidden", [see(page.getByText("Hidden for 2 weeks. The tasks stay open.", { exact: true })), undo]);
    await undo.click();
    await see(root.getByText(`${n} tasks: still needed?`, { exact: true })).waitFor({ timeout: 10_000 });
    for (let i = 0; i < 20 && (await call("follow.still-needed", {})).hiddenUntil; i++) await page.waitForTimeout(250);
    const after = await call("follow.still-needed", {});
    if (after.hiddenUntil || after.tasks.length !== n) failures.push(`still-needed-hide: ${view}-${theme} after Undo: ${after.hiddenUntil}, ${after.tasks.length} tasks`);
    // Each frame hides the one row on the server, so a wide copy at the same time would hide it under this one.
  }, { noWide: true, setup: () => call("follow.hide-still-needed", { hide: "show" }) });
  // Settings while it is hidden: until when, and Show now.
  await call("follow.hide-still-needed", { hide: "2w" });
  for (const theme of ["light", "dark"]) await shoot(`still-needed-hide-settings-1440-${theme}`, DESKTOP, theme, async page => {
    await page.setViewportSize(DESKTOP); await openSettingsAt(page, "agents", DESKTOP); await kit.openSettingsFold(page, /^Fixes pause after/);
    const line = page.getByText(/^Hidden until /).filter({ visible: true }).first();
    await line.waitFor({ timeout: 30_000 }); await line.scrollIntoViewIfNeeded(); await page.mouse.wheel(0, 200); await page.waitForTimeout(500);
    const dpr = await page.evaluate(() => devicePixelRatio), b = await line.boundingBox(), s = await page.getByRole("button", { name: "Show now" }).filter({ visible: true }).first().boundingBox();
    frames[`settings-1440-${theme}`] = [b, s].filter(Boolean).map(r => [r.x - 4, r.y - 4, r.width + 8, r.height + 8].map(v => Math.max(0, Math.round(v * dpr))).join(","));
    await fs.writeFile(join(out, `still-needed-hide-settings-1440-${theme}.png`), await page.screenshot());
  }, { noWide: true });
  await call("follow.hide-still-needed", { hide: "show" });
  await fs.writeFile(join(out, "still-needed-hide.json"), JSON.stringify(frames, null, 2));
}
