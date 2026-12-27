// --only restack-waiting: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { homeRow } from "../ui-home.mjs";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["restack-waiting"],
  review: true,
  traits: ["fixture-owners"],
  init: k => { kit = k; },
  run: ({ shoot, call, seeded, home }) => restackWaitingShots({ shoot, call, seeded, home }),
};

/**
 * A held send says since when (`--only restack-waiting`, invariant 463): #41 merges while acme-search-filters' main agent
 * works, so #42's restack waits for that turn; acme-gift-cards' conflict fix waits for a free turn (Fixes sent at once at
 * 1, held by acme-invoices' repair). The daemon's clock is put a few minutes before the browser's (BASE + VIEW), so both
 * sends are past their settle minute on screen. Then: the workspace view's stack ladder ("Restack waiting since …") as
 * a tab at 1440, the side panel and a phone; acme-gift-cards' conflict line the same way; and Paseo's own sidebar rows
 * with the Waiting badge (muted and amber) at 1440 and on a phone; light and dark. Fails when a line or badge is missing.
 * Needs Paseo 0.17.1+ for the row badge (HARNESS_PASEO=newest runs agent-pins.json's newestPaseo).
 */
async function restackWaitingShots({ shoot: shootAny, call, seeded, home }) {
  const { BASE, DESKTOP, PHONE, RESTACK_WAIT_STATES, VIEW, actPlanned, clockFile, inboxTicks, log, openChat, openHome, out, setDaemonClock, think, until } = kit;
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const ws = key => seeded.workspaces.find(w => w.key === key);
  const spec = key => RESTACK_WAIT_STATES.find(w => w.key === key);
  const stack = ws("rw-stack"), holder = ws("rw-holder"), queued = ws("rw-conflict");
  const record = async w => (await call("follow.list", {})).workspaces.find(x => x.id === w.workspaceId);
  const fixture = join(home, "gh-fixture.json");
  const patchPr = async (number, patch) => { const d = JSON.parse(await fs.readFile(fixture, "utf8")); d[number] = { ...d[number], ...patch }; await fs.writeFile(fixture, JSON.stringify(d)); };
  const stepClock = async ms => { const c = JSON.parse(await fs.readFile(clockFile, "utf8")); await setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + ms); };
  // Invariant 203: what is there when Auto-send turns on waits for the developer's Send. So each change comes after the
  // workspace's baseline has read its PR: a new condition Auto-send acts on.
  const afterBaseline = async (w, number, patch) => {
    let seen = null;
    await until(() => `${w.key}'s Auto-send baseline to read #${number} (${JSON.stringify(seen)})`, async () => {
      await call("follow.refresh", { workspaceId: w.workspaceId });
      const full = (await call("follow.get", { workspaceId: w.workspaceId })).workspace;
      seen = full?.autoSendsBaseline ?? null;
      return !!full?.enable_auto_sends && Array.isArray(seen?.keys) && (seen.prs ?? []).some(k => k.endsWith(`#${number}`));
    }, { tries: 240, every: 500 });
    await patchPr(number, patch);
    await call("follow.refresh", { workspaceId: w.workspaceId });
  };
  await setDaemonClock(BASE + VIEW - 12 * 60_000);
  await call("follow.set-follow-settings", { maxAutoSends: 1 });
  // acme-invoices' conflict fix goes out on its own and its agent keeps working on it: the one turn is taken.
  const scriptsFile = join(home, "fixture-scripts.json");
  const scripts = JSON.parse(await fs.readFile(scriptsFile, "utf8"));
  scripts[`agent:${holder.agentId}`] = [think("Rebase on main, then keep the invoice template's language switch."), { hold: true }];
  await fs.writeFile(scriptsFile, JSON.stringify(scripts));
  await call("follow.inbox-act", { action: "sign_off", agentIds: [holder.agentId, queued.agentId] });
  await call("follow.control", { workspaceId: holder.workspaceId, enable_auto_sends: true });
  await afterBaseline(holder, 44, { conflict: true });
  await until("acme-invoices' repair is queued", async () => { await call("follow.refresh", {}); return (await record(holder))?.batches.some(b => b.state === "pending"); }, { tries: 240, every: 500 });
  await stepClock(60_000);
  // Past its settle minute it joins the outbox (automatic), which waits for an idle agent on the crawling clock: step again.
  await until("acme-invoices' repair is handed to the outbox", async () => { await call("follow.refresh", {}); return (await record(holder))?.batches.some(b => b.automatic); }, { tries: 240, every: 500 });
  await stepClock(4 * 60_000);
  let nudges = 0;
  await until("acme-invoices' repair goes out", async () => { if (++nudges % 20 === 0 && nudges <= 80) await stepClock(30_000); await call("follow.refresh", {}); return (await record(holder))?.batches.some(b => b.state === "sent"); }, { tries: 240, every: 500 });
  // acme-gift-cards' conflict waits for a free turn (amber).
  await call("follow.control", { workspaceId: queued.workspaceId, enable_auto_sends: true });
  await afterBaseline(queued, 45, { conflict: true });
  await until("acme-gift-cards' conflict fix is queued", async () => { await call("follow.refresh", {}); return (await record(queued))?.batches.some(b => b.state === "pending"); }, { tries: 240, every: 500 });
  await stepClock(70_000);
  await until("acme-gift-cards waits for a free turn", async () => { await call("follow.refresh", {}); return (await record(queued))?.sendWait === "limit"; }, { tries: 240, every: 500 });
  // #41 merges while acme-search-filters' main agent works: #42's restack waits for that turn (muted).
  await call("follow.control", { workspaceId: stack.workspaceId, enable_auto_sends: true });
  await afterBaseline(stack, 41, { state: "MERGED", mergedAt: new Date(BASE + VIEW - 6 * 60_000).toISOString() });
  await until("acme-search-filters' restack queued behind its turn", async () => {
    await call("follow.refresh", {});
    const w = await record(stack);
    return !!w?.batches.some(b => b.state === "pending" && b.tasks.some(t => t.kind === "restack"));
  }, { tries: 240, every: 500 });
  // Past the settle minute on the daemon too, so its own Sending answer says since when.
  await stepClock(2 * 60_000);
  for (const w of [stack, queued]) {
    const r = await record(w); const b = r?.batches.find(x => x.state === "pending");
    log(`restack-waiting: ${w.key} sendWait=${r?.sendWait} batch=${b?.id} created=${b?.createdAt} tasks=${b?.tasks.map(t => t.kind).join(",")}`);
  }
  await inboxTicks(null, 1);
  for (const w of [stack, queued]) log(`restack-waiting: ${w.key} sending ${JSON.stringify((await call("follow.status", { workspaceId: w.workspaceId }).catch(e => ({ error: String(e?.message ?? e) })))?.sending ?? null)}`);

  const PANEL = { width: 1440, height: 1000 };
  const size = { ...DESKTOP, height: 1000 };
  const park = async (page, vp) => { page.keepPointer = true; await page.mouse.move(Math.round(vp.width / 2), 6); await page.waitForTimeout(500); };
  const index = page => page.locator('[data-testid="follow-up-index"]').filter({ visible: true }).first();
  // What changed, per shot, in CSS pixels of the viewport: rw-boxes.json, for the red boxes on the review copies.
  const boxes = {};
  const mark = async (name, el) => { const b = await el.boundingBox().catch(() => null); if (b) (boxes[name] ??= []).push([b.x, b.y, b.width, b.height].map(Math.round)); };
  const bring = async (page, words, name) => {
    // In the reader only: the sidebar's Waiting badge says the same words.
    const el = page.locator('[data-testid="follow-up-reader"]').filter({ visible: true }).first().getByText(words).filter({ visible: true }).first();
    await el.waitFor({ timeout: 90_000 });
    await el.evaluate(e => e.scrollIntoView({ block: "center" })).catch(() => {});
    await page.waitForTimeout(400);
    log(`restack-waiting: "${(await el.innerText()).replace(/\s+/g, " ").slice(0, 200)}"`);
    await mark(name, el);
  };
  const noSideways = async (page, name) => { if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`); };
  // The stack's (or PR's) ladder in the workspace view: its index entry opens it.
  // The stack's entry ("Stack Search filters, …") or All pull requests sits in the index's Pull requests fold.
  const openLadder = async (page, entry) => {
    await index(page).waitFor({ timeout: 60_000 });
    const btn = index(page).getByRole("button", { name: entry }).filter({ visible: true }).first();
    if (!await btn.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
      const fold = index(page).getByRole("button", { name: /^Pull requests\b/i }).filter({ visible: true }).first();
      if (await fold.count()) { await fold.click(); await page.waitForTimeout(800); }
    }
    if (await btn.waitFor({ timeout: 15_000 }).then(() => true, () => false)) await btn.click();
    else {
      const labels = await index(page).getByRole("button").evaluateAll(els => els.map(el => el.getAttribute("aria-label") ?? el.textContent ?? "").slice(0, 30)).catch(() => []);
      throw new Error(`no index entry ${entry}; index: ${labels.join(" | ")}`);
    }
    await page.waitForTimeout(1200);
  };
  const views = [
    ["stack", spec("rw-stack"), /^Stack Search filters,|^All pull requests, in the reader$/, /^Restack waiting since \d\d:\d\d/],
    ["conflict", spec("rw-conflict"), /^All .*, in the reader$|^See all /, /^Conflict fix waiting since \d\d:\d\d/],
  ];
  await actPlanned(call, stack.agentId, "set_display", { values: { enable_workspace_view_beta: true } });
  for (const theme of ["light", "dark"]) for (const [what, s, entry, words] of views) {
    await shoot(`rw-${what}-tab-1440-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openChat(page, s.title, s.prompt);
      await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
      await page.locator('[data-testid="follow-up-view-tab"]').filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await openLadder(page, entry); await park(page, size); await bring(page, words, `rw-${what}-tab-1440-${theme}`); await noSideways(page, `rw-${what}-tab-1440-${theme}`);
    });
    await shoot(`rw-${what}-panel-${theme}`, PANEL, theme, async page => {
      await page.setViewportSize(PANEL); await openChat(page, s.title, s.prompt);
      await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
      await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
      await page.locator('[data-testid="follow-up-view-panel"]').filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await openLadder(page, entry); await park(page, PANEL); await bring(page, words, `rw-${what}-panel-${theme}`);
    });
    await shoot(`rw-${what}-phone-${theme}`, PHONE, theme, async page => {
      await openHome(page); await page.setViewportSize(PHONE);
      await (await homeRow(page, s.title, { timeout: 60_000 })).click();
      await page.locator('[data-testid="follow-up-view-home"], [data-testid="follow-up-index"]').filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await openLadder(page, entry); await bring(page, words, `rw-${what}-phone-${theme}`); await noSideways(page, `rw-${what}-phone-${theme}`);
    });
  }
  // Paseo's own sidebar (its default view) with Follow-up's Waiting badge on both rows.
  const badges = async (page, name) => {
    const found = [];
    for (const [title, words] of [[spec("rw-stack").title, /Restack waiting since \d\d:\d\d/], [spec("rw-conflict").title, /Conflict fix waiting since \d\d:\d\d/]]) {
      const el = page.getByText(words).filter({ visible: true }).first();
      await el.waitFor({ timeout: 60_000 }).catch(() => { throw new Error(`${name}: no Waiting badge on ${title}`); });
      found.push(`${title}: ${await el.innerText()}`);
      await mark(name, el);
    }
    log(`restack-waiting: ${name} badges ${found.join(" | ")}`);
  };
  for (const theme of ["light", "dark"]) {
    await shoot(`rw-sidebar-1440-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openChat(page, spec("rw-holder").title, spec("rw-holder").prompt);
      await badges(page, `rw-sidebar-1440-${theme}`); await park(page, size);
    });
    await shoot(`rw-sidebar-phone-${theme}`, PHONE, theme, async page => {
      await openHome(page); await page.setViewportSize(PHONE);
      // Paseo's phone header: press the top-left button (Back, then the menu glyph) until the drawer shows the rows.
      // Home names the workspaces too; only the drawer's rows carry the badge.
      const row = page.getByText(/^Restack waiting since \d\d:\d\d$/).filter({ visible: true }).first();
      for (let i = 0; i < 3 && !await row.isVisible().catch(() => false); i++) {
        const lead = await page.evaluate(() => [...document.querySelectorAll('[role="button"], button')].map(b => ({ b, r: b.getBoundingClientRect() })).filter(({ r }) => r.width && r.top < 100 && r.left < 120)
          .map(({ r }) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }))[0] ?? null);
        if (!lead) break;
        await page.mouse.click(lead.x, lead.y); await page.waitForTimeout(1200);
      }
      await badges(page, `rw-sidebar-phone-${theme}`);
    });
  }
  await fs.writeFile(join(out, "rw-boxes.json"), JSON.stringify(boxes, null, 2));
}
