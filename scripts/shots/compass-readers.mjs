// --only compass-readers: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["compass-readers"],
  review: true,
  traits: ["compass-claude"],
  init: k => { kit = k; },
  run: ({ shoot, call, home }) => compassReadersShots({ shoot, call, home }),
};

/**
 * Compass PR 5 (`--only compass-readers`, docs/compass.md#readers): every reader in Settings → Connections, desktop and
 * phone, light and dark. Sources of every kind in one list (a person's DM, everyone in a team channel, a Linear
 * project, a notes file on this machine, the calendar), the eight presets, the doc and file pickers, the tracker picker
 * over the queue's own projects, and Connections with a failing input. Fictional names only: Dana, #platform-team,
 * acme, a file under the harness's own home.
 */
async function compassReadersShots({ shoot, call, home }) {
  const { DESKTOP, PHONE, briefSinceQueue, only, openSettingsAt, openSettingsRow } = kit;
  const data = join(home, "plugin-data", "follow-up");
  const queue = briefSinceQueue();
  for (const [key, project, milestone] of [["ACME-177", "Billing reliability", "Sprint 14"], ["ACME-142", "Billing reliability", "Sprint 14"], ["ACME-151", "Billing reliability", null], ["ACME-158", "Search", "Sprint 14"]]) Object.assign(queue.sweeps[0].issues[key], { project, milestone });
  await fs.writeFile(join(data, "linear-queue.json"), JSON.stringify(queue));
  const notesFile = join(home, "now.md");
  await fs.writeFile(notesFile, "# This week\n\n- ! renewal deck for acme\n\n# Later\n\nclean up the backlog\n");
  await fs.writeFile(join(home, "sources-fixture.json"), JSON.stringify({ compass: true, docs: true, calendar: true }));
  await kit.sourcesOn(call, home);
  await call("follow.brief-sources", { check: true });
  const states = async (name, drive, { phoneOnly = false, at = "Connected" } = {}) => {
    for (const theme of ["light", "dark"]) for (const [device, viewport] of [["desktop", DESKTOP], ["phone", PHONE]]) {
      if (phoneOnly && device !== "phone") continue;
      await shoot(`compass-readers-${name}-${device}-${theme}`, viewport, theme, async page => {
        await page.setViewportSize(viewport);
        await openSettingsAt(page, "brief", viewport);
        const head = page.getByText("Connected", { exact: true }).first();
        await head.waitFor();
        await head.evaluate(e => e.scrollIntoView({ block: "start" }));
        await drive?.(page);
        if (at !== "Connected") await page.getByText(at).last().evaluate(e => e.scrollIntoView({ block: "center" }));
        await head.evaluate(e => { for (let n = e.parentElement; n; n = n.parentElement) n.scrollLeft = 0; });
        await page.waitForTimeout(300);
        if (viewport.width < 768) return undefined;
        const back = await page.getByText(/Back to plugins/).first().boundingBox().catch(() => null);
        const x = back ? Math.max(0, Math.floor(back.x) - 32) : 400;
        return { x, y: 0, width: viewport.width - x, height: viewport.height };
      });
    }
  };
  // The presets, all offered: a chat, a docs tool, the queue and a calendar are here.
  await states("add", async page => { await page.getByRole("button", { name: "Add it myself" }).first().click(); await page.getByText("Start from", { exact: true }).first().waitFor(); });
  // A doc: the docs tool's search, and a file on this machine checked first.
  await states("doc", async page => {
    await page.getByRole("button", { name: "Add it myself" }).first().click();
    await page.getByRole("radio", { name: "A doc or notes" }).first().click();
    await page.getByRole("button", { name: "A file on this machine" }).first().click();
    const field = page.getByLabel("File path").first();
    await field.fill(notesFile); await field.press("Enter");
    await page.getByText("A file on this machine", { exact: true }).nth(1).waitFor({ timeout: 20_000 });
  });
  await states("tracker", async page => {
    await page.getByRole("button", { name: "Add it myself" }).first().click();
    await page.getByRole("radio", { name: "A tracker project" }).first().click();
    await page.getByRole("button", { name: "Pick a project or label" }).first().click();
    await page.getByLabel("Search trackers").first().fill("Bill");
    await page.getByText(/Linear project · 3 of your issues/).first().waitFor({ timeout: 20_000 });
  });
  const set = source => call("follow.set-compass", { source });
  // The compass shots, when they ran first in this harness, already added Dana.
  if (!only.includes("compass")) await set({ label: "Dana · product", who: { kind: "person", person: { id: "UDANA00001", name: "Dana" } }, places: [{ kind: "conversation", sub: "dm", id: "UDANA00001", name: "Dana" }], roles: ["priorities", "plan"] });
  await set({ label: "Platform team", who: { kind: "anyone" }, places: [{ kind: "conversation", sub: "channel", id: "CPLAT00001", name: "platform-team" }], roles: ["priorities"], instructions: "Only the two leads, or messages with 'priority:'." });
  await set({ label: "Billing reliability", who: { kind: "anyone" }, places: [{ kind: "tracker", scope: "project", id: "linear:project:Billing reliability", name: "Billing reliability" }], roles: ["priorities"] });
  const file = (await call("follow.compass-find", { kind: "file", query: notesFile })).results[0].place;
  await set({ label: "Now", who: { kind: "me" }, places: [file], roles: ["self", "plan"], instructions: "A line starting with ! is urgent." });
  await set({ label: "Calendar deadlines", who: { kind: "me" }, places: [{ kind: "calendar", id: "primary", name: "Your calendar", filter: "with-guests" }], roles: ["deadlines"] });
  await call("follow.read-compass", {});
  await states("card", page => page.getByText(/Billing reliability · 3 notes live|3 notes live/).first().waitFor({ timeout: 30_000 }));
  await states("open", async page => { await openSettingsRow(page, "Billing reliability"); await page.getByText(/Webhook retries ignore/).first().waitFor(); });
  // Connections with a failing input: one count, the failure stays on its row above.
  await fs.writeFile(join(home, "sources-fixture.json"), JSON.stringify({ compass: true, docs: true, calendar: true, upstreams: { calendar: { connected: false, health: { level: "unhealthy", summary: "connection refused", action: null } } } }));
  await call("follow.brief-sources", { check: true });
  await new Promise(r => setTimeout(r, 1500));
  await states("connections", page => page.getByText("Needs you to sign in again").or(page.getByText(/failed/)).first().waitFor({ timeout: 20_000 }), { at: "Another source" });
}
