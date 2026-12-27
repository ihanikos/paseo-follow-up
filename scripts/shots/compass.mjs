// --only compass: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openCatchUp } from "../ui-home.mjs";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["compass"],
  review: true,
  traits: ["compass-claude"],
  init: k => { kit = k; },
  run: ({ shoot, call, home, seeded }) => compassShots({ shoot, call, home, seeded }),
};

/**
 * Settings, one tab per category (Paseo 0.16+, client/settings-screens.ts), or Follow-up's own tabs on 0.15: every
 * category on desktop and 390 px, light and dark, and the links into it (the version mark opens General; ⌘K's
 * "Follow-up: settings" reopens the category last shown). Run on each host: HARNESS_PASEO=0.15.4, 0.16, and 0.17 via
 * PATH. Writes settings-tabs.json; any failed check fails the run.
 */
/**
 * Settings → Connections (docs/morning-brief.md#settings), every state, desktop and phone, light and dark: the
 * Sources card (all read; one failed with Retry, one waiting for a sign-in, mail off until turned on), every plan state
 * (found, the channel picker open, not found, a failed search, a pasted link, off, nothing picked) and the Linear queue
 * section. The fake mcpproxy's servers are fictional and found by their tools (sources-fixture.json changes their state). Fictional only: alice, #planning, made-up artifact links. The chat search is the fake mcpproxy's
 * (chat-fixture.json); the plan's title and item count are seeded as the ranker's plan read (ranker.json), with its
 * last run in the future so no scheduled ranking calls a model.
 */
/**
 * Compass (docs/compass.md), desktop and phone, light and dark: the card with one source read (dana's DM, fictional),
 * its editor open, a new source's presets, the one line when the Summaries provider has no guard, and Home's AI-priority
 * reason line naming Compass. The fake mcpproxy's chat has a history read; the fake claude makes two notes quoting her.
 */
async function compassShots({ shoot, call, home, seeded }) {
  const { DESKTOP, PHONE, WORKSPACES, actPlanned, openChat, openHome, openSettingsAt, openSettingsRow } = kit;
  await fs.writeFile(join(home, "sources-fixture.json"), JSON.stringify({ compass: true }));
  await kit.sourcesOn(call, home);
  await call("follow.brief-sources", { check: true });
  const states = async (name, drive, { phoneOnly = false } = {}) => {
    for (const theme of ["light", "dark"]) for (const [device, viewport] of [["desktop", DESKTOP], ["phone", PHONE]]) {
      if (phoneOnly && device !== "phone") continue;
      await shoot(`compass-${name}-${device}-${theme}`, viewport, theme, async page => {
        await page.setViewportSize(viewport);
        await openSettingsAt(page, "brief", viewport);
        const head = page.getByText("Connected", { exact: true }).first();
        await head.waitFor();
        await head.evaluate(e => e.scrollIntoView({ block: "start" }));
        await drive?.(page);
        // The settings tab strip is wider than the column, so opening a tab can leave the page scrolled sideways.
        await head.evaluate(e => { for (let n = e.parentElement; n; n = n.parentElement) n.scrollLeft = 0; });
        await page.waitForTimeout(300);
        if (viewport.width < 768) return undefined;
        const back = await page.getByText(/Back to plugins/).first().boundingBox().catch(() => null);
        const x = back ? Math.max(0, Math.floor(back.x) - 32) : 400;
        return { x, y: 0, width: viewport.width - x, height: viewport.height };
      });
    }
  };
  await states("empty", page => page.getByText(/^Checked /).first().waitFor());
  await call("follow.set-compass", { source: { label: "Dana · product", who: { kind: "person", person: { id: "UDANA00001", name: "dana" } }, places: [{ kind: "conversation", sub: "dm", id: "UDANA00001", name: "dana" }],
    roles: ["priorities", "plan"], instructions: "P0 means today, P1 this week. A demo date is a deadline. Ignore hiring talk." } });
  await call("follow.set-compass", { instructions: "'The retry work' is APP-142. Customer asks wait for the plan unless they name a date.", glossary: [{ words: "the retry work", means: { issue: "APP-142" } }] });
  await call("follow.read-compass", {});
  await states("card", page => page.getByText(/2 notes live/).first().waitFor({ timeout: 30_000 }));
  // Held for room in the hour's AI budget (held-is-not-failed): when it goes on, in no warning colour.
  const file = join(home, "plugin-data", "follow-up", "compass.json");
  const read = await fs.readFile(file, "utf8"); const held = JSON.parse(read);
  for (const c of Object.values(held.cursors)) Object.assign(c, { status: "paused", error: "Waiting: Follow-up's hourly budget for background AI work is used.", heldUntil: new Date(Date.parse(c.readAt) + 40 * 60_000).toISOString() });
  await fs.writeFile(file, JSON.stringify(held));
  await states("held", page => page.getByText(/It continues at about/).first().waitFor({ timeout: 30_000 }));
  await fs.writeFile(file, read);
  await states("notes", async page => { await openSettingsRow(page, "Dana · product"); await page.getByText(/Until /).first().waitFor(); });
  await states("editor", async page => { await openSettingsRow(page, "Dana · product"); await page.getByRole("button", { name: "Edit Dana · product" }).first().click(); await page.getByText("How to read this", { exact: true }).first().waitFor(); });
  await states("add", async page => { await page.getByRole("button", { name: "Add it myself" }).first().click(); await page.getByText("Start from", { exact: true }).first().waitFor(); }, { phoneOnly: true });
  // One place for priority inputs: the built-in inputs follow the sources in the same list, each with its role; the
  // Linear queue's states open behind its chevron.
  await states("inputs", async page => {
    const row = page.getByText("Linear", { exact: true }).first();
    await row.waitFor({ timeout: 20_000 });
    await openSettingsRow(page, "Linear");
    await page.getByText("Issues that count", { exact: true }).first().waitFor();
    await row.evaluate(e => e.scrollIntoView({ block: "start" }));
  });
  await states("when", async page => { const h = page.getByText("What decides your order", { exact: true }).first(); await h.waitFor(); await h.evaluate(e => e.scrollIntoView({ block: "start" })); });
  await call("follow.set-agent-setting", { role: "about", entry: { provider: "gemini", model: null } });
  await states("blocked", page => page.getByText(/Reading your sources is paused on Gemini/).first().waitFor());
  await call("follow.set-agent-setting", { role: "about", entry: kit.SUMMARIES_ON_CLAUDE });
  // Home's AI-priority reason line naming Compass (the ranker is off in the shots; the priorities write is its store's).
  const billing = seeded.workspaces.find(w => w.key === "billing");
  await actPlanned(call, billing.agentId, "set_display", { values: { home_sort: "priority" } });
  await actPlanned(call, billing.agentId, "set_priorities", { priorities: [{ workspace: billing.workspaceId, score: 96, reason: "Dana: acme demo Thu, APP-142 first", sources: [{ kind: "compass", label: "Dana · product" }] }], replace: false });
  // Pinned context on screen: a note pinned by hand joins the read's, so Why it matters folds one ("+1 more").
  await call("follow.compass-note", { action: "pin", workspace: billing.workspaceId, what: "client call Tue: retries must be in", strength: "high" });
  for (const theme of ["light", "dark"]) for (const [device, viewport] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    await shoot(`compass-reason-${device}-${theme}`, viewport, theme, async page => { await page.setViewportSize(viewport); await openHome(page); await page.getByText("Dana: acme demo Thu, APP-142 first").first().waitFor({ timeout: 20_000 }); });
  }
  // The panel's Why it matters (desktop: the panel beside the chat; phone: Home's detail), then its notes and ⋯ open.
  const why = page => page.getByText("Why it matters", { exact: true }).filter({ visible: true }).first();
  const openWhy = async (page, viewport) => {
    if (viewport.width < 768) {
      await openHome(page); await page.setViewportSize(viewport);
      await openHomeRow(page, "Billing retries");
    } else {
      await openChat(page, "Billing retries", WORKSPACES.find(w => w.key === "billing").prompt);
      await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    }
    await why(page).waitFor({ timeout: 30_000 });
    // The panel's header is sticky: scroll the box's top just below it, never under it.
    await why(page).evaluate(e => { e.scrollIntoView({ block: "start" }); for (let n = e.parentElement; n; n = n.parentElement) if (n.scrollHeight > n.clientHeight && getComputedStyle(n).overflowY !== "visible") { n.scrollTop = Math.max(0, n.scrollTop - 24); break; } });
    await page.waitForTimeout(400);
  };
  for (const theme of ["light", "dark"]) for (const [device, viewport] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    await shoot(`compass-why-${device}-${theme}`, viewport, theme, page => openWhy(page, viewport));
    await shoot(`compass-why-open-${device}-${theme}`, viewport, theme, async page => {
      await openWhy(page, viewport);
      await page.getByRole("button", { name: /^\+\d+ more/ }).filter({ visible: true }).first().click();
      await page.getByRole("button", { name: "More actions for this note", exact: true }).filter({ visible: true }).first().click();
      await page.getByText("Tell the agent", { exact: true }).filter({ visible: true }).first().waitFor();
      await page.waitForTimeout(300);
    });
  }
  // Catch up: the billing card's head gains one muted Compass line.
  for (const [device, viewport, theme] of [["desktop", DESKTOP, "light"], ["phone", PHONE, "dark"]]) {
    await shoot(`compass-catchup-${device}-${theme}`, viewport, theme, async page => {
      await openHome(page); await page.setViewportSize(viewport);
      await openCatchUp(page);
      // The line is "<who>: <note>" (shared/compass.ts noteLine) or the ranker's Compass reason, with no "Compass · "
      // label since 880e38821 (no concept names on screen).
      const line = () => page.getByText(/^[^:\n]{1,40}: (APP-142 retries before the acme demo|client call Tue: retries must be in)|^Dana: acme demo Thu/).filter({ visible: true }).first();
      for (let i = 0; !(await line().isVisible()); i++) {
        if (i > 30) throw new Error("compass: no Catch up card shows a Compass line");
        await page.getByRole("button", { name: /^Skip this (?!workspace)/ }).filter({ visible: true }).first().click();
        await page.waitForTimeout(250);
      }
      await page.waitForTimeout(800);
    });
  }
}
