// --only archive-review: the weekly archive review (invariants 1223-1223.8, docs/needs-you.md#the-weekly-archive-review).
// Finished workspaces are seeded, the worker starts a real run (it notes what each verdict saw), and the scene then
// writes the verdicts a reviewer would have given, since no model runs here. Shots: the closed row, the row opened to its
// three groups, its open Reply, its confirm, a loose end's second question, dismissed, a run at work (no row), a failed one,
// the setting; last, a real press of Archive N: Paseo archives them, one that got
// a new task meanwhile stays, and one row is given a refusal in Paseo's place. All data fictional. The parts to look at
// go to archive-review.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const ok = name => ({ name, status: "COMPLETED", conclusion: "SUCCESS" });
const row = (key, title, verdict, line) => ({ key: `ar-${key}`, title, verdict, line });
const ROWS = [
  row("retries", "Export retries", "proven", "Goal met · #9501 merged · nothing promised"),
  row("signing", "Payload signatures", "proven", "Goal met · #9502 merged · worktree clean"),
  row("push", "Push reminders", "proven", "Goal met · #9503 merged · only .mcp.json changed"),
  row("coupons", "Coupon expiry", "proven", "Goal met · #9504 merged · nothing promised"),
  row("search", "Ledger search", "proven", "Goal met · #9505 merged · released"),
  row("dashboard", "Margin dashboard", "loose_ends", "Unsaved: the spec exists only in this worktree"),
  row("sso", "Passkey login", "loose_ends", "Promised to check staging after #9507 deploys; never done"),
  row("invites", "Guest invites", "cant_prove", "Chat of an earlier agent not found on disk"),
  row("tokens", "Contrast tokens", "cant_prove", "The last answer is cut short"),
].map((r, i) => ({ ...r, number: 9501 + i }));
const SKIPPED = "Coupon expiry", REFUSED = "Push reminders";

export default {
  names: ["archive-review"],
  review: true,
  paseo: 16,
  traits: ["overseer-provider"],
  init: k => { kit = k; },
  pulls: () => Object.fromEntries(ROWS.map(r => [r.number, { title: r.title, state: "MERGED", author: "dana", checks: [ok("lint"), ok("test")] }])),
  states: () => ROWS.map((r, i) => ({ key: r.key, title: r.title, minute: 190 + i, prompt: `${r.title}, please.`, flag: false,
    steps: [rpc("follow.enroll", { goal: r.title }), rpc("follow.register-pr", { repo: "example/app", number: r.number, stack: r.title }), msg(`Merged example/app#${r.number}.`)] })),
  run: ctx => shots(ctx),
};

async function shots({ shoot, call, seeded, home }) {
  const { DESKTOP, ORIGIN, PHONE, SIDEBAR, failures, log, openHome, openSettingsAt, out, until } = kit;
  const file = join(home, "plugin-data", "follow-up", "archive-review.json");
  const read = async () => JSON.parse(await fs.readFile(file, "utf8"));
  const agents = ROWS.map(r => seeded.workspaces.find(x => x.key === r.key)?.agentId).filter(Boolean);
  await until("the finished workspaces", async () => {
    await call("follow.inbox-act", { action: "sign_off", agentIds: agents }).catch(() => undefined);
    const r = await call("follow.finish-status", {}).catch(() => null);
    return !!r && ROWS.every(x => r.workspaces.some(w => w.title === x.title && w.finished));
  }, { tries: 600, every: 500 }).catch(async error => {
    const r = await call("follow.finish-status", {}).catch(e => ({ error: String(e) }));
    console.error("[archive-review]", JSON.stringify(r.workspaces?.map(w => [w.title, w.finished, w.line]) ?? r));
    throw error;
  });
  // Off until now: no file, no card.
  if (await fs.stat(file).then(() => true, () => false)) failures.push("archive-review: a file while Off");
  await call("follow.set-follow-settings", { archive_review: { day: "Mon", hour: 9 } });
  // The harness's own test provider can't be held to no tools, so the jobs go to Claude Code's stub, which fails them.
  await call("follow.set-agent-setting", { role: "dispatch", entry: { provider: "claude", same: false } });
  log(`archive-review: ${(await call("follow.archive-review-act", { action: "start" })).text}`);
  // What each verdict saw comes from the worker's own run; no model answers here, so every job fails and so does the run.
  // Twice: a weekly run then really has no calls left in its half of the hour, and stays as the waiting shot writes it.
  const ended = async id => until("the run to end", async () => { const { run } = await read(); return run?.state === "failed" && run.id !== id; }, { tries: 240, every: 500 });
  await ended(null); const first = (await read()).run.id;
  await call("follow.archive-review-act", { action: "start" }); await ended(first);
  const real = await read();
  log(`archive-review: the run without a model ended "${real.run.reason}"`);
  if (real.rows.length < ROWS.length) failures.push(`archive-review: ${real.rows.length} of ${ROWS.length} workspaces had a job`);
  const at = new Date(Date.parse(real.run.startedAt)).toISOString();
  const rows = real.rows.flatMap(g => { const r = ROWS.find(x => x.title === g.title); return r ? [{ ...g, verdict: r.verdict, line: r.line, evidence: [`#${r.number} merged`], judged: true }] : []; });
  rows.sort((a, b) => ROWS.findIndex(r => r.title === a.title) - ROWS.findIndex(r => r.title === b.title));
  // A new id each time, so a review one shot left open is closed in the next.
  let shot = 0;
  const put = async change => { const f = structuredClone(real); f.rows = rows; Object.assign(f.run, { id: `${real.run.id}-${++shot}`, state: "done", reason: null, endedAt: at, closed: false }); Object.assign(f.run, { by: "now", todo: [], held: null, later: 0 }); change?.(f); await fs.writeFile(file, JSON.stringify(f)); await call("follow.archive-review-act", { action: "open" }); };

  /** The same review under a new id: closed again. */
  const fresh = async () => { const f = await read(); f.run.id = `${real.run.id}-${++shot}`; await fs.writeFile(file, JSON.stringify(f)); await call("follow.archive-review-act", { action: "open" }); };

  // A weekly run that waits for its budget.
  const waiting = f => { f.rows = []; Object.assign(f.run, { by: "weekly", state: "running", startedAt: new Date().toISOString(), endedAt: null, total: 28, read: 9, failed: 0, held: "share", waited: "share", todo: rows.map(r => ({ workspaceId: r.workspaceId, title: r.title })) }); };

  // A running Assistant is who the card's Reply goes to; without one the card has none.
  await call("follow.overseer-start", {});
  const boxes = {};
  const see = l => l.filter({ visible: true }).first();
  const mark = async (page, name, size, parts) => {
    await page.waitForTimeout(500);
    if (await page.evaluate(() => document.documentElement.scrollWidth) > size.width) failures.push(`archive-review: ${name} scrolls sideways`);
    const dpr = await page.evaluate(() => devicePixelRatio);
    boxes[name] = [];
    for (const p of parts) { const b = await p.boundingBox(); if (b) boxes[name].push([Math.max(0, b.x - 4), Math.max(0, b.y - 4), Math.min(size.width, b.width + 8), b.height + 8].map(v => Math.round(v * dpr)).join(",")); }
    await fs.writeFile(join(out, `archive-review-${name}.png`), await page.screenshot());
  };
  const look = async (page, view, size, there = true) => {
    page.keepPointer = true;
    const panel = view.startsWith("panel");
    if (panel) {
      await page.goto(`${ORIGIN}/settings/sidebar`);
      await page.getByText("Default view", { exact: true }).first().click();
      await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
    }
    await openHome(page); await page.setViewportSize(size);
    const root = panel ? page.getByTestId("plugin-sidebar-view") : page;
    if (there) await see(root.getByTestId("archive-review")).waitFor({ timeout: 60_000 });
    // The rows above draw their buttons after their words, and push what is under them down: a press before that lands a row off.
    await see(root.getByText("Send 2 repairs", { exact: true })).waitFor({ timeout: 60_000 });
    let was = "";
    if (there) await until("the review's row to stay in place", async () => { const now = JSON.stringify(await see(root.getByTestId("archive-review")).boundingBox()), same = now === was; was = now; return same; }, { tries: 40, every: 500 });
    await page.mouse.move(Math.round(size.width / 2), 6);
    return root;
  };
  /** The row, pressed: its list is under it. */
  const open = async (page, view, size) => { const root = await look(page, view, size); const one = see(root.getByTestId("archive-review")); await one.click(); await until("the review to open", async () => await one.getAttribute("aria-expanded") === "true", { tries: 20, every: 250 }); await page.mouse.move(Math.round(size.width / 2), 6); return root; };
  const WIDE = { width: 2560 };
  const tall = s => ({ width: s.width, height: 1100 });
  // The seeded workspaces are plain folders, which an archive leaves in place. A finished workspace is nearly always a
  // worktree: the app gets the rows without `folderStays`, as the worker sends them for one.
  const asWorktrees = ws => { const server = ws.connectToServer(); ws.onMessage(m => server.send(m)); server.onMessage(m => ws.send(typeof m === "string" ? m.replace(/,(\\*)"folderStays\1":true/g, "") : m)); };
  const VIEWS = [["1440", tall(DESKTOP)], ["panel", tall(SIDEBAR)], ["panel-2560", tall(WIDE)], ["phone", tall(PHONE)]];
  for (const [view, size] of VIEWS) for (const theme of ["light", "dark"]) {
    // The whole list on a phone takes more than one screen: its shot is as tall as its three groups.
    const each = (state, setup, drive, { box = size, how = open, ws } = {}) => shoot(`archive-review-${state}-${view}-${theme}`, box, theme, async page => {
      const root = await how(page, view, box);
      await mark(page, `${state}-${view}-${theme}`, box, await drive(root, page));
    }, { noWide: true, setup, ws });
    const one = root => see(root.getByTestId("archive-review"));
    await each("closed", () => put(), async root => { if (await root.getByText("Proven safe").filter({ visible: true }).count()) failures.push(`archive-review: open by itself (${view})`); return [one(root)]; }, { how: look });
    await each("open", () => put(), async root => { await see(root.getByText("Can't prove")).waitFor(); return [one(root), see(root.getByTestId("archive-review-archive")), ...["Archive", "Keep"].map(name => see(root.getByRole("button", { name, exact: true })))]; }, { box: { ...size, height: view === "phone" ? 1700 : 1300 } });
    await each("dismissed", () => put(), async (root, page) => {
      await one(root).hover(); const x = see(root.getByRole("button", { name: "Remove the archive review" })); await x.click();
      // The x asks once more in place, as on every row.
      await see(root.getByRole("button", { name: /^Remove/ })).click();
      const toast = see(page.getByText(/^Dismissed\. The next review comes/)); await toast.waitFor();
      if (await root.getByTestId("archive-review").filter({ visible: true }).count()) failures.push(`archive-review: still there after the x (${view})`);
      return [toast];
    }, { how: look });
    await each("failed", () => put(f => { f.rows = []; Object.assign(f.run, { state: "failed", reason: "No workspace was read in 12 hours: the account background work uses stayed near its usage limit", later: 28 }); }), async root => { await see(root.getByText("Didn't finish")).waitFor(); return [one(root), see(root.getByRole("button", { name: "Try again" }))]; }, { how: look });
    // While it reads there is nothing to do, so nothing is there.
    await each("running", () => put(waiting), async (root, page) => { await page.waitForTimeout(1500); if (await root.getByTestId("archive-review").filter({ visible: true }).count()) failures.push(`archive-review: a run at work is in Needs you (${view})`); return []; }, { how: (page, v, b) => look(page, v, b, false) });
    if (view === "panel-2560") continue;
    await each("loose", () => put(), async root => {
      await see(root.getByText("Loose ends", { exact: true })).waitFor();
      // The loose ends' Archive buttons come after the Proven rows on screen.
      await root.getByRole("button", { name: "Archive", exact: true }).filter({ visible: true }).nth(3).click();
      await see(root.getByTestId("archive-review-loose-confirm")).waitFor(); return [see(root.getByTestId("archive-review-loose-confirm"))];
    }, { box: { ...size, height: view === "phone" ? 1700 : 1300 }, ws: asWorktrees });
    await each("reply", () => put(), async (root, page) => {
      await see(root.getByRole("button", { name: /^Reply about Archive review/ })).click();
      await see(page.getByLabel(/^Your reply about/)).fill("Keep Ledger search until Friday, Dana still reads it.");
      return [see(page.getByLabel(/^Your reply about/)), see(root.getByRole("button", { name: "Send reply" }))];
    }, { box: { ...size, height: view === "phone" ? 1700 : 1300 } });
    await each("confirm", () => put(), async root => {
      await see(root.getByTestId("archive-review-archive")).click(); await see(root.getByTestId("archive-review-confirm")).waitFor();
      for (const r of ROWS.filter(x => x.verdict === "proven")) await see(root.getByText(r.title, { exact: true })).waitFor();
      return [see(root.getByTestId("archive-review-confirm"))];
    });
  }
  const setting = async name => { for (const [view, size] of VIEWS.filter(v => !v[0].startsWith("panel"))) for (const theme of ["light", "dark"]) await shoot(`archive-review-${name}-${view}-${theme}`, size, theme, async page => {
    page.keepPointer = true;
    await page.setViewportSize(DESKTOP); await openSettingsAt(page, "agents", DESKTOP); await page.setViewportSize(size);
    await kit.openSettingsFold(page, /^Fixes pause after/);
    const label = see(page.getByText("Review finished workspaces", { exact: true })); await label.waitFor({ timeout: 30_000 });
    await label.scrollIntoViewIfNeeded(); await page.mouse.move(Math.round(size.width / 2), 300); await page.mouse.wheel(0, 200);
    await mark(page, `${name}-${view}-${theme}`, size, [label, see(page.getByText("Day", { exact: true })), see(page.getByText("Hour", { exact: true }))]);
  }, { noWide: true }); };
  await setting("setting");
  // On a provider Follow-up can't take the tools from (reviewer-has-no-tools): the worker's own refusal, on the card and the setting.
  await put(f => { f.rows = []; });
  await call("follow.set-agent-setting", { role: "dispatch", entry: { provider: "copilot", same: false } });
  log(`archive-review: ${(await call("follow.archive-review-act", { action: "start" })).text}`);
  // The reply can come before the workspaces are found; the refusal is then on the run.
  await until("the refusal", async () => /can't do the archive review/.test((await read()).run?.reason ?? ""), { tries: 60, every: 500 }).catch(() => undefined);
  if (!/can't do the archive review/.test((await read()).run.reason ?? "")) failures.push("archive-review: a review ran on a provider with tools");
  for (const [view, size] of VIEWS.filter(v => v[0] !== "panel-2560")) for (const theme of ["light", "dark"]) await shoot(`archive-review-blocked-${view}-${theme}`, size, theme, async page => {
    const root = await open(page, view, size); await see(root.getByText(/can't do the archive review/)).waitFor();
    await mark(page, `blocked-${view}-${theme}`, size, [see(root.getByTestId("archive-review"))]);
  }, { noWide: true, setup: fresh });
  await setting("setting-blocked");
  await call("follow.set-agent-setting", { role: "dispatch", entry: null });

  // The real thing, last: one press, the confirm, and each workspace read again before Paseo archives it.
  await put();
  const skipped = rows.find(r => r.title === SKIPPED), refused = rows.find(r => r.title === REFUSED);
  await call("follow.obligation", { agentId: seeded.workspaces.find(x => x.key === "ar-coupons").agentId, title: "Tell support the codes expire", status: "pending" });
  await shoot("archive-review-pressed-1440-light", VIEWS[0][1], "light", async page => {
    const root = await open(page, "1440", VIEWS[0][1]);
    await see(root.getByTestId("archive-review-archive")).click(); await see(root.getByTestId("archive-review-go")).click();
    await until("every pick settled", async () => (await read()).rows.filter(r => r.verdict === "proven").every(r => r.outcome), { tries: 240, every: 500 });
    await see(root.getByTestId("archive-review-archived")).waitFor({ timeout: 30_000 });
  }, { noWide: true });
  const after = await read();
  log(`archive-review: after the press: ${after.rows.filter(r => r.pick).map(r => `${r.title}: ${r.outcome?.kind}${r.outcome?.line ? ` (${r.outcome.line})` : ""}`).join(" | ")}`);
  const kind = id => after.rows.find(r => r.workspaceId === id)?.outcome?.kind;
  if (kind(skipped.workspaceId) !== "stayed") failures.push("archive-review: a workspace with a new task was archived");
  if (after.rows.filter(r => r.outcome?.kind === "archived").length !== 4) failures.push("archive-review: not every untouched Proven row was archived");
  if (after.rows.some(r => r.verdict !== "proven" && (r.pick || r.outcome))) failures.push("archive-review: a row nobody picked moved");
  // Paseo refused none of them here, so one row shows what its refusal looks like.
  const settled = structuredClone(after); settled.rows.find(r => r.workspaceId === refused.workspaceId).outcome = { kind: "stayed", line: "Paseo refused: the worktree has a running script", at };
  // Its workspace is archived in this home; a row that stayed needs a live one, so it stands on the skipped one's twin.
  const live = rows.find(r => r.title === "Margin dashboard");
  settled.rows = settled.rows.filter(r => r.title !== "Margin dashboard").map(r => r.workspaceId === refused.workspaceId ? { ...r, workspaceId: live.workspaceId } : r);
  await fs.writeFile(file, JSON.stringify(settled));
  for (const [view, size] of VIEWS.filter(v => v[0] !== "panel-2560")) for (const theme of ["light", "dark"]) await shoot(`archive-review-after-${view}-${theme}`, size, theme, async page => {
    const root = await open(page, view, size);
    const stayed = root.getByTestId("archive-review-stayed").filter({ visible: true }); await stayed.nth(1).waitFor({ timeout: 30_000 });
    await mark(page, `after-${view}-${theme}`, size, [stayed.nth(0), stayed.nth(1), see(root.getByTestId("archive-review-archived"))]);
  }, { noWide: true, setup: fresh });
  await fs.writeFile(join(out, "archive-review.json"), JSON.stringify(boxes, null, 2));
}
