// --only still-needed-asks: old asks join the "still needed?" row (invariant 1165.4, docs/needs-you.md#old-tasks-still-needed):
// folded, opened with each ask whole, answered there, and the week's closes with Undo. Each frame's parts to look at go
// to still-needed-asks.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const STATES = [
  { key: "sna-web", title: "acme-web: checkout copy", minute: 8, prompt: "Rewrite the checkout copy for the new plans.",
    steps: [rpc("follow.enroll", { goal: "New checkout copy" }),
      rpc("follow.ask-question", { title: "Which name goes on the yearly plan?", question: "The pricing page and the receipt use different names for the yearly plan. Which one should both use?", options: [{ letter: "A", label: "Yearly", consequence: "Short, and what the receipt says." }, { letter: "B", label: "Annual", consequence: "Matches the pricing page; the receipt changes." }], recommend: "A" }), msg("Copy is ready. One name to settle.")] },
  { key: "sna-api", title: "acme-api: export endpoint", minute: 9, prompt: "Add a CSV export endpoint for invoices.",
    steps: [rpc("follow.enroll", { goal: "Invoice CSV export" }), rpc("follow.needs-you", { kind: "action", ask: "Send the sample export to Dana's team", context: "They check the column order before customers get it." }), msg("The export is ready. One file to send.")] },
  { key: "sna-docs", title: "acme-docs: API guide", minute: 10, prompt: "Update the API guide for the export endpoint.",
    steps: [rpc("follow.enroll", { goal: "Export docs" }), rpc("follow.obligation", { title: "Ask Ravi to link the guide from the dashboard", status: "waiting", evidence: "", enable_follow_up: false }), msg("Guide updated.")] },
];

export default {
  names: ["still-needed-asks"],
  review: true,
  paseo: 16,
  states: () => STATES,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded }) => asksShots({ shoot, call, seeded }),
};

async function asksShots({ shoot, call, seeded }) {
  const { DESKTOP, PHONE, SIDEBAR, ORIGIN, clockFile, failures, log, openHome, out, setDaemonClock, until } = kit;
  const DAY = 86_400_000, frames = {};
  const stepClock = async ms => { const c = JSON.parse(await fs.readFile(clockFile, "utf8")); await setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + ms); };
  const docs = seeded.workspaces.find(w => w.key === "sna-docs");
  await until("the seeded asks", async () => { const { workspaces } = await call("follow.list", {}); return workspaces.some(w => w.questions?.length) && workspaces.some(w => w.obligations?.length); }, { tries: 240, every: 500 });
  // A question whose task was then dropped: Follow-up closes it, so it is in the week's list.
  const task = await call("follow.obligation", { agentId: docs.agentId, title: "Translate the guide", status: "waiting", evidence: "", enable_follow_up: false });
  const id = (task.obligations ?? task.workspace?.obligations).find(o => o.title === "Translate the guide").id;
  await call("follow.ask-question", { agentId: docs.agentId, title: "Which languages first?", question: "Which languages should the guide get first?", options: [], task: id });
  // Nobody comes back for three weeks: the agents are unloaded (a daemon restart) and their asks go quiet.
  kit.daemon.kill("SIGTERM");
  await until("the daemon to stop", async () => kit.daemon.exitCode !== null, { tries: 40, every: 250 }).catch(() => undefined);
  if (kit.daemon.exitCode === null) kit.daemon.kill("SIGKILL");
  await kit.respawnDaemon();
  await until("the worker is back", () => call("follow.inbox-list", {}).then(() => true, () => false), { tries: 240, every: 250 });
  await stepClock(21 * DAY);
  await call("follow.waive-task", { workspaceId: docs.workspaceId, obligationId: id, expectedRevision: (await call("follow.get", { workspaceId: docs.workspaceId })).workspace.obligations.find(o => o.id === id).revision, reason: "English only for now." });
  await call("follow.set-agent-setting", { outdated_asks: { dry_run: false } });
  // Six old asks are seeded. An agent whose state isn't read yet after the restart counts as loaded, so its ask moves on a later pass.
  let listed = null, seen = "";
  await until("every old ask to move", async () => {
    await stepClock(DAY / 240); listed = await call("follow.still-needed", {});
    const left = (await call("follow.inbox-list", {})).rows.filter(r => r.brief?.state === "open" && !r.brief.quiet && r.needs).map(r => `${r.workspaceTitle}: ${r.status}`).join(", ");
    const now = `${listed.asks.length} asks moved; open cards left: ${left}`; if (now !== seen) log(`still-needed-asks: ${seen = now}`);
    return listed.asks.length >= 6 && listed.tasks.length >= 1 && listed.closed.length >= 1;
  }, { tries: 240, every: 250 }).catch(e => { throw new Error(`${e.message}: ${JSON.stringify(listed)}`); });
  log(`still-needed-asks: ${JSON.stringify(listed)}`);
  const said = `${listed.asks.length} asks and ${listed.tasks.length} task${listed.tasks.length === 1 ? "" : "s"}: still needed?`;
  const views = [["home-1440", DESKTOP], ["sidebar", SIDEBAR], ["phone-390", PHONE]];
  for (const [view, size] of views) for (const theme of ["light", "dark"]) await shoot(`still-needed-asks-${view}-${theme}`, size, theme, async page => {
    // The page reads ages on its own clock: three weeks on there too.
    page.keepPointer = true; await page.clock.setFixedTime(JSON.parse(await fs.readFile(clockFile, "utf8")).fake);
    if (view === "sidebar") {
      await page.goto(`${ORIGIN}/settings/sidebar`);
      await page.getByText("Default view", { exact: true }).first().click();
      await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
    }
    await openHome(page); await page.setViewportSize(size);
    const root = view === "sidebar" ? page.getByTestId("plugin-sidebar-view") : page;
    const see = l => l.filter({ visible: true }).first();
    const row = see(root.getByText(said, { exact: true })); await row.waitFor({ timeout: 60_000 });
    const frame = async (state, parts) => {
      await page.waitForTimeout(500);
      const dpr = await page.evaluate(() => devicePixelRatio), name = `${view}-${theme}-${state}`;
      if (await page.evaluate(() => document.documentElement.scrollWidth) > size.width) failures.push(`still-needed-asks: ${name} scrolls sideways`);
      frames[name] = []; for (const p of parts) { const b = await p.boundingBox(); if (!b) failures.push(`still-needed-asks: ${name} lacks ${p}`); else frames[name].push([b.x - 4, b.y - 4, b.width + 8, b.height + 8].map(v => Math.max(0, Math.round(v * dpr))).join(",")); }
      await fs.writeFile(join(out, `still-needed-asks-${name}.png`), await page.screenshot());
    };
    // Shown once: a workspace whose old ask moved asks nothing about it on its own row.
    if (await root.getByText("Which failed charges should retry?").filter({ visible: true }).count()) failures.push(`still-needed-asks: ${view}-${theme} shows an old ask on its workspace's row too`);
    await frame("folded", [row]);
    await see(root.getByRole("button", { name: said, exact: true })).click();
    const keep = see(root.getByRole("button", { name: "Keep", exact: true })); await keep.waitFor({ timeout: 10_000 });
    if (view !== "sidebar") await see(root.getByText("Matches the pricing page; the receipt changes.")).waitFor({ timeout: 15_000 });
    await page.mouse.move(6, 6);
    await frame("open", [see(root.getByText(/asked 3 weeks ago/)), keep]);
    const closed = see(root.getByRole("button", { name: /Closed by Follow-up this week/ })); await closed.click(); await closed.scrollIntoViewIfNeeded();
    const undo = see(root.getByRole("button", { name: "Undo", exact: true })); await undo.scrollIntoViewIfNeeded(); await page.mouse.move(6, 6);
    await frame("closed", [see(root.getByText("Its task was dropped as not needed.")), undo]);
  }, { noWide: true });
  // The same list in Settings, Agents, where it stands also with no row on Home.
  for (const [view, size] of [views[0], views[2]]) for (const theme of ["light", "dark"]) await shoot(`still-needed-asks-settings-${view}-${theme}`, size, theme, async page => {
    page.keepPointer = true; await page.clock.setFixedTime(JSON.parse(await fs.readFile(clockFile, "utf8")).fake);
    await page.setViewportSize(DESKTOP); await kit.openSettingsAt(page, "agents", DESKTOP); await page.setViewportSize(size);
    await kit.openSettingsFold(page, /^Fixes pause after/);
    const list = page.getByRole("button", { name: /Closed by Follow-up this week/ }).filter({ visible: true }).first(); await list.waitFor({ timeout: 30_000 }); await list.click();
    await page.getByRole("button", { name: "Undo", exact: true }).filter({ visible: true }).first().scrollIntoViewIfNeeded(); await page.mouse.move(6, 6); await page.waitForTimeout(500);
    const dpr = await page.evaluate(() => devicePixelRatio), b = await list.boundingBox(), name = `settings-${view}-${theme}`;
    if (await page.evaluate(() => document.documentElement.scrollWidth) > size.width) failures.push(`still-needed-asks: ${name} scrolls sideways`);
    frames[name] = [[b.x, b.y, b.width, b.height].map(v => Math.max(0, Math.round(v * dpr))).join(",")];
    await fs.writeFile(join(out, `still-needed-asks-${name}.png`), await page.screenshot());
  }, { noWide: true });
  await fs.writeFile(join(out, "still-needed-asks.json"), JSON.stringify(frames, null, 2));
}
