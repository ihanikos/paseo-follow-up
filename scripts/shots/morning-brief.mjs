// --only morning-brief: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { homeUrl } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["morning-brief"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, home }) => morningBriefShots({ shoot, call, home }),
};

async function morningBriefShots({ shoot, call, home }) {
  const { ACT_TRUST, BASE, DESKTOP, PHONE, VIEW, activityLinkBox, openSettingsAt, openSettingsRow } = kit;
  // A fresh install starts with Sources off (its setup turns it on); this scene draws Sources, so it turns it on first.
  await kit.sourcesOn(call, home);
  const A1 = "https://claude.ai/artifact/0a1b2c3d-week-plan", A2 = "https://claude.ai/artifact/7e6f5a4b-week-plan";
  const setChat = v => fs.writeFile(join(home, "chat-fixture.json"), JSON.stringify(v));
  const setSources = v => fs.writeFile(join(home, "sources-fixture.json"), JSON.stringify(v));
  let ranHealth = { health: {}, errors: {} };
  const seedRead = (url, title, items, ago = 2 * 3600_000) => fs.writeFile(join(home, "plugin-data", "follow-up", "ranker.json"), JSON.stringify({ version: 1, lastHash: null, lastRunAt: "2099-01-01T00:00:00.000Z", lastModelAt: null, day: null, runsToday: 0, ...ranHealth, notStarted: [], last: null, slackSince: null,
    planning: { url, at: new Date(BASE + VIEW - ago).toISOString(), value: { title, url, items: Array.from({ length: items }, (_, i) => ({ level: "milestone", title: `Milestone ${i + 1}`, keys: i < items - 3 ? [`ACME-${200 + i}`] : [] })) } }, prev: {}, model: null }));
  // Sources sit above the plan: the plan's states scroll to it; the Sources states stay at the top.
  const states = async (name, drive, { top = false } = {}) => {
    for (const theme of ["light", "dark"]) for (const [device, viewport] of [["desktop", DESKTOP], ["phone", PHONE]]) {
      await shoot(`mb-${name}-${device}-${theme}`, viewport, theme, async page => {
        await page.setViewportSize(viewport);
        await openSettingsAt(page, "brief", viewport);
        const plan = page.getByText("This week's plan", { exact: true }).first();
        await plan.waitFor();
        if (!top) await plan.evaluate(e => e.scrollIntoView({ block: "start" }));
        await drive?.(page);
        await page.waitForTimeout(300);
        // Desktop: only Follow-up's pane, from "Back to plugins" (the host's settings sidebar beside it isn't ours).
        if (viewport.width < 768) return undefined;
        const back = await page.getByText(/Back to plugins/).first().boundingBox().catch(() => null);
        const x = back ? Math.max(0, Math.floor(back.x) - 32) : 400;
        return { x, y: 0, width: viewport.width - x, height: viewport.height };
      });
    }
  };
  // This week's plan comes from Compass: none until a source posts it; dana's DM (the fake history read) shares A1.
  await setSources({ compass: true });
  await states("plan-no-source", page => page.getByText("No source posts the plan", { exact: false }).first().waitFor());
  await seedRead(A1, "Week of Mar 2", 18);
  await call("follow.set-compass", { source: { label: "Dana · product", who: { kind: "person", person: { id: "UDANA00001", name: "dana" } }, places: [{ kind: "conversation", sub: "dm", id: "UDANA00001", name: "dana" }], roles: ["priorities", "plan"] } });
  await call("follow.read-compass", {});
  await states("plan-found", page => page.getByText("Week of Mar 2", { exact: false }).first().waitFor({ timeout: 30_000 }));
  // The plan's line under the source that posted it, at the top of the list.
  // The line sits in the source's open body (client/compass-settings.tsx PlanLine): open Dana's row first.
  await states("plan-source", async page => {
    await openSettingsRow(page, "Dana · product");
    await page.getByText(/Shared this week.s plan/).first().waitFor({ timeout: 30_000 });
  }, { top: true });
  // The built-in inputs, in the same list: every source read (opening Settings asks the fake mcpproxy again).
  const sourcesReady = page => page.getByText(/^Checked /).first().waitFor({ timeout: 15_000 });
  const inputs = page => page.getByText("Linear", { exact: true }).first().evaluate(e => e.scrollIntoView({ block: "start" }));
  ranHealth = { health: { linear: "ok", slack: "ok", github: "ok", calendar: "ok", planning: "ok" }, errors: {} };
  await seedRead(A1, "Week of Mar 2", 18);
  await setSources({ compass: true, linear: true });
  await call("follow.sweep-queue", {});
  await states("sources", async page => { await sourcesReady(page); await inputs(page); }, { top: true });
  // One read failed (Retry), one server waiting for a sign-in, and mail there but off until turned on.
  ranHealth = { health: { linear: "ok", slack: "failed", github: "ok", planning: "ok" }, errors: { slack: "mcpproxy couldn't run the chat search." } };
  await seedRead(A1, "Week of Mar 2", 18);
  await setSources({ compass: true, linear: true, mail: true, upstreams: { calendar: { connected: false, authenticated: false, oauth: {} } } });
  await states("sources-failing", async page => { await sourcesReady(page); await page.getByText("mcpproxy couldn't run the chat search.").first().waitFor(); await inputs(page); }, { top: true });
  // The MCP endpoint fold, open, with an endpoint that doesn't answer: its plain-words error over the fields (the
  // usual host still serves the rows). The key file is a throwaway 0600 file holding an invented key.
  const endpointKey = join(home, "endpoint-key");
  await fs.writeFile(endpointKey, "acme-shots-key\n", { mode: 0o600 });
  await call("follow.set-brief-sources", { endpoint: { url: "http://127.0.0.1:9/mcp", keyFile: endpointKey, header: "X-API-Key" } });
  await states("sources-endpoint", async page => {
    await sourcesReady(page);
    await openSettingsRow(page, "Another source");
    await page.getByText(/Couldn.t read through the MCP endpoint/).first().waitFor({ timeout: 30_000 });
    await page.getByText("MCP endpoint", { exact: true }).first().click();
    await page.getByText("Key file", { exact: true }).or(page.getByText("Use a key file or another header", { exact: true })).first().evaluate(e => e.scrollIntoView({ block: "center" }));
  }, { top: true });
  await call("follow.set-brief-sources", { endpoint: null });
  // A source in error links to its history on Follow-up activity (History →).
  for (const [theme, vp] of [["light", DESKTOP], ["dark", PHONE]]) {
    const key = `act-link-source-history-${vp.width < 768 ? "phone" : "desktop"}-${theme}`;
    await shoot(key, vp, theme, async page => { await page.setViewportSize(vp); await openSettingsAt(page, "brief", vp); await sourcesReady(page); await openSettingsRow(page, "Slack"); await activityLinkBox(page, key, "follow-up-source-history"); }, { init: ACT_TRUST });
  }
  // Ask: a server no recipe fits (the tracker) shows Preview; the preview (the fake claude plans one read and sums it up)
  // shows what it would add, with Turn on.
  ranHealth = { health: { linear: "ok", slack: "ok", github: "ok", calendar: "ok", planning: "ok" }, errors: {} };
  await seedRead(A1, "Week of Mar 2", 18);
  await setSources({ compass: true, linear: true, ask: true });
  const trackerRow = page => page.getByText("tracker", { exact: true }).first().evaluate(e => e.scrollIntoView({ block: "center" }));
  await states("ask-off", async page => { await sourcesReady(page); await page.getByRole("button", { name: /Preview what Ask would read from tracker/ }).first().waitFor(); await trackerRow(page); }, { top: true });
  await call("follow.brief-sources", { check: true });
  await new Promise(r => setTimeout(r, 1500));
  await call("follow.set-brief-sources", { preview: "mcp:tracker" });
  await states("ask-preview", async page => { await sourcesReady(page); await openSettingsRow(page, "tracker"); await page.getByText(/would add these 2 to today.s brief/).first().waitFor({ timeout: 30_000 }); await trackerRow(page); }, { top: true });
  await setSources({ compass: true });
  ranHealth = { health: {}, errors: {} };
  await call("follow.set-brief-plan", { link: A2, mode: "link" });
  // Read a minute after it was pasted (the daemon's clock is BASE + VIEW).
  await seedRead(A2, "Week 10 plan", 14, -60_000);
  await states("plan-pasted", page => page.getByText("Week 10 plan").first().waitFor());
  await call("follow.set-brief-plan", { mode: "off" });
  await states("plan-off", page => page.getByText("Off", { exact: true }).first().waitFor());
  await states("when", async page => { await page.getByRole("button", { name: /^How to read them/ }).filter({ visible: true }).first().click(); const h = page.getByText("Workdays", { exact: true }).first(); await h.waitFor(); await h.scrollIntoViewIfNeeded(); await page.mouse.wheel(0, 600); });
  await briefSinceShots({ shoot, call, home });
}

async function briefSinceShots({ shoot, call, home }) {
  const { DESKTOP, PHONE, briefSinceQueue, log, openHome } = kit;
  const file = join(home, "plugin-data", "follow-up", "linear-queue.json");
  // Two issues already have a workspace (a linked Linear key; keys the fake Linear knows), so the queue shows its workspace chip, the filters'
  // counts differ, and the brief says "<workspace> has it".
  const { workspaces } = await call("follow.list", {});
  for (const [key, title] of [["APP-139", "Webhook signing"], ["APP-151", "Invoice PDFs"]]) {
    const w = workspaces.find(x => x.title === title);
    if (w) await call("follow.set-linked-items", { workspaceId: w.id, action: "add", ref: key }).catch(e => log(`brief-since: couldn't link ${key}: ${e.message}`));
  }
  const seed = () => fs.writeFile(file, JSON.stringify(briefSinceQueue()));
  const each = async (name, drive) => {
    for (const theme of ["light", "dark"]) for (const [device, viewport] of [["desktop", DESKTOP], ["phone", PHONE]]) {
      await seed();
      await shoot(`mb-${name}-${device}-${theme}`, viewport, theme, async page => {
        await page.setViewportSize(viewport);
        await openHome(page);
        await drive(page, viewport.width < 768);
        await page.waitForTimeout(400);
      });
    }
  };
  // Since 2.8.0 (f4ada8132) Home has no brief pane or Since block: the queue's changes are today's message's Since
  // yesterday lines (brief-design and overseer-panel draw those), and the queue screen opens from that message's "Your
  // Linear queue" button, a link to Home's `view=queue` (docs/morning-brief.md, "In the brief"). The screen by its link.
  await each("queue-screen", async page => {
    await page.goto(`${homeUrl(kit.ORIGIN, kit.SERVER_ID)}?param.view=queue&param.n=${Date.now()}`);
    await page.getByText("Linear", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    await page.getByText(/^Urgent · 1$/).filter({ visible: true }).first().waitFor();
  });
  // The raised issue is the first row of Needs you; hovering it reveals its x (invariant 59).
  await each("raised", async (page, phone) => {
    const row = page.getByLabel(/^Needs you: ACME-142, nobody's on it/).filter({ visible: true }).first();
    await row.waitFor({ timeout: 20_000 });
    if (!phone) await row.hover();
  });
}
