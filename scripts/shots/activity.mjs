// --only activity: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["activity"],
  review: true,
  traits: ["fake-cgroup"],
  init: k => { kit = k; },
  run: ({ shoot, home, call, seeded, cli, out }) => activityShots({ shoot, home, call, seeded, cli, out }),
};

/**
 * activity only (docs/usage.md#activity): Follow-up activity in the whole Paseo window, on invented data driven through
 * the real stores: the job register (job-runs.json) and the GitHub counters (github-usage.json) are written while the
 * plugin is disabled and read back when it starts, usage.jsonl and Smart Session's files as in usage-stats, and the
 * governor's memory hold from the fake cgroup. States: healthy, failing (a GitHub hold, a failing job, Paseo short on
 * memory), waiting (background AI work held for days) and empty (nothing tracked, nothing used). Sizes: 1440 (with --wide 1920 and 2560 copies), a panel-width
 * window, phone; light and dark. Then each entry point once, desktop light and phone dark. Writes activity-boxes.json
 * (what to box on each shot, CSS pixels) for the highlight pass.
 */
async function activityShots({ shoot: shootAny, home, call, seeded, cli, out }) {
  const { BASE, BASE_DESKTOP, VIEW, log, openHome, setDaemonClock } = kit;
  const TRUST = () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } };
  const shoot = (name, vp, theme, drive, extra = {}) => shootAny(name, vp, theme, drive, { init: TRUST, ...extra });
  const dir = join(home, "plugin-data", "follow-up"), smart = join(home, "plugin-data", "smart-session");
  await fs.mkdir(smart, { recursive: true });
  const NOW = BASE + VIEW, MIN = 60_000, H = 60 * MIN, D = 24 * H;
  const ACCOUNT = "acme-dev";
  const boxes = {};
  const cgroup = async current => { await fs.writeFile(process.env.FOLLOW_SHOTS_CGROUP, JSON.stringify({ high: 1000, current })); };
  const level = async want => { for (let i = 0; i < 120; i++) { const r = (await call("follow.usage", {}).catch(() => null))?.resources; if (r?.level === want) return; await new Promise(res => setTimeout(res, 500)); } throw new Error(`activity: the governor never reached ${want}`); };
  // usage.jsonl rows (shared/usage-record.ts), the window's own model calls.
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const rec = (at, name, model, input, output, cost, o = {}) => ({ v: 1, at: new Date(at).toISOString(), kind: o.kind ?? "job", name, trigger: o.trigger ?? "background", provider: "claude", model, workspaceId: o.workspaceId ?? null, ok: true, reason: null,
    inputTokens: Math.round(input), cachedInputTokens: 0, outputTokens: Math.round(output), costUsd: cost, durationMs: 4000 });
  const records = () => {
    const outRows = [];
    for (let k = 0; k < 34; k++) outRows.push(rec(NOW - 4.6 * H + k * 8 * MIN + rnd() * MIN, "about", "claude-haiku-4", 6000 + rnd() * 3000, 300, 0.008));
    for (let k = 0; k < 4; k++) outRows.push(rec(NOW - 4 * H + k * H + 7 * MIN, "rank", "claude-sonnet-4", 22_000 + rnd() * 5000, 900, 0.08));
    for (let k = 0; k < 2; k++) outRows.push(rec(NOW - 3.5 * H + k * 2 * H, "compass-extract", "claude-haiku-4", 13_000, 600, 0.014));
    // Auto-send's repairs land on tracked workspaces, so its list reads like real repairs (two in one, one in another).
    const repairWs = ["billing", "billing", "audit"].map(k => seeded.workspaces.find(w => w.key === k)?.workspaceId ?? null);
    for (let k = 0; k < 3; k++) outRows.push(rec(NOW - 2.2 * H + k * 40 * MIN, "auto-send", "claude-opus-4", 60_000 + rnd() * 20_000, 3000, 1.6, { kind: "agent-turn", workspaceId: repairWs[k] }));
    return outRows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  };
  const meter = async (week = 33) => {
    const month = new Date(NOW).toISOString().slice(0, 7);
    await fs.writeFile(join(smart, `accounts-${month}.jsonl`), JSON.stringify({ accountId: "claude-main", family: "claude", fetchedAt: new Date(NOW - MIN).toISOString(),
      windows: { five_hour: { pct: 46, resetsAt: new Date(NOW + 2 * H + 10 * MIN).toISOString() }, seven_day: { pct: week, resetsAt: new Date(NOW + 3 * D).toISOString() } } }) + "\n");
    await fs.writeFile(join(smart, "window-usage.json"), JSON.stringify({ costUsd: 41, since: new Date(NOW - 4.5 * H).toISOString() }));
  };
  // github-usage.json (server/github-usage.ts savedSchema): 24 hours of per-minute rows, budgets, holds, path times.
  const githubFile = failing => {
    const rows = []; const m0 = Math.floor(NOW / MIN);
    const add = (minsAgo, path, bucket, calls, units, o = {}) => rows.push({ m: m0 - minsAgo, path, bucket, account: ACCOUNT, calls, units, failed: o.failed ?? 0, notModified: o.notModified ?? 0, held: o.held ?? 0 });
    for (let h = 0; h < 24; h++) {
      const busy = h >= 2 && h <= 9 ? 1.6 : 1;
      add(h * 60 + 5, "pr-check", "graphql", Math.round(110 * busy), Math.round(110 * busy));
      add(h * 60 + 6, "pr-read", "graphql", Math.round(14 * busy), Math.round(42 * busy));
      add(h * 60 + 8, "pr-page", "graphql", 6, 30);
      add(h * 60 + 9, "branch-rules", "core", Math.round(18 * busy), Math.round(18 * busy), { notModified: 11 });
      add(h * 60 + 11, "deploy-check", "core", 24, 24, { failed: failing && h < 1 ? 19 : 0 });
      add(h * 60 + 14, "pr-stats", "graphql", h % 3 ? 0 : 5, h % 3 ? 0 : 60);
      add(h * 60 + 15, "reviewers", "core", 3, 3, { notModified: 2 });
      add(h * 60 + 17, "linked", "core", 4, 4);
    }
    if (failing) { add(20, "branch-rules", "core", 1240, 1240, { notModified: 310 }); add(3, "pr-read", "core", 0, 0, { held: 46 }); add(2, "branch-rules", "core", 0, 0, { held: 31 }); }
    const budgets = [
      { account: ACCOUNT, bucket: "core", limit: 5000, remaining: failing ? 0 : 4120, resetAt: NOW + (failing ? 20 : 38) * MIN, at: NOW - MIN },
      { account: ACCOUNT, bucket: "graphql", limit: 5000, remaining: failing ? 2310 : 3900, resetAt: NOW + 44 * MIN, at: NOW - MIN },
      { account: ACCOUNT, bucket: "search", limit: 30, remaining: 30, resetAt: NOW + MIN, at: NOW - 30 * MIN },
    ];
    const holds = failing ? [{ account: ACCOUNT, bucket: "core", since: NOW - 18 * MIN, until: NOW + 20 * MIN, reason: "spent" }] : [];
    const times = [{ path: "deploy-check", bucket: "core", lastOkAt: NOW - (failing ? 52 : 4) * MIN, lastFailedAt: failing ? NOW - 2 * MIN : NOW - 9 * H }];
    const commands = [["gh pr view", 18], ["gh api", 11], ["gh pr checks", 7], ["gh run view", 6]].flatMap(([command, count], i) => Array.from({ length: count }, (_, k) => ({ m: m0 - 5 - i - k, command, count: 1 })));
    return { v: 1, rows, budgets, commands, holds, times };
  };
  // job-runs.json (server/job-runs.ts): every job's last and next run, and runs per hour.
  const jobsFile = failing => {
    const hours = (every, back = 30, fails = 0) => Array.from({ length: back }, (_, i) => ({ h: Math.floor((NOW - (back - 1 - i) * H) / H) * H, runs: every, failures: i >= back - fails ? 2 : 0 }));
    const j = (id, o) => ({ id, lastStartedAt: o.lastOkAt ?? null, lastOkAt: null, lastFailedAt: null, failure: null, nextAt: null, running: false, runs: 0, failures: 0, heldBy: null, hours: [], ...o });
    return { v: 1, jobs: [
      j("pr-check", { lastOkAt: NOW - 20_000, nextAt: NOW + 10_000, runs: 5840, hours: hours(240, 26) }),
      j("summaries", { lastOkAt: NOW - 4 * MIN, nextAt: NOW + 6 * MIN, runs: 182, hours: hours(6) }),
      j("ranker", { lastOkAt: NOW - 22 * MIN, nextAt: NOW + 38 * MIN, runs: 41, hours: hours(1) }),
      j("compass", { lastOkAt: NOW - 95 * MIN, nextAt: NOW + 25 * MIN, runs: 12 }),
      j("morning", { lastOkAt: NOW - 3.5 * H, nextAt: NOW + 20.5 * H, runs: 6 }),
      j("open-prs", { lastOkAt: NOW - 6 * MIN, nextAt: NOW + 4 * MIN, runs: 140, hours: hours(6) }),
      j("pr-stats", { lastOkAt: NOW - 35 * MIN, nextAt: NOW + 25 * MIN, runs: 30 }),
      failing ? j("updates", { lastOkAt: NOW - 3.3 * H, lastFailedAt: NOW - 4 * MIN, failure: "The npm registry didn't answer in 15 s", nextAt: NOW + 11 * MIN, runs: 24, failures: 5, hours: [{ h: Math.floor((NOW - 3 * H) / H) * H, runs: 2, failures: 1 }, { h: Math.floor((NOW - 2 * H) / H) * H, runs: 2, failures: 2 }, { h: Math.floor(NOW / H) * H - H, runs: 2, failures: 2 }] })
        : j("updates", { lastOkAt: NOW - 2 * H, nextAt: NOW + 4 * H, runs: 24 }),
      j("scheduled-tasks", { lastOkAt: NOW - 12 * MIN, nextAt: NOW + 48 * MIN, runs: 9 }),
      j("waits", { lastOkAt: NOW - 40 * MIN, runs: 5 }),
    ] };
  };
  // The worker reads both files when it starts: write them while it's stopped (its own stop flush can't overwrite them).
  const restart = async (write) => {
    await cli("plugin", "disable", "follow-up");
    await new Promise(r => setTimeout(r, 1500));
    await write();
    // Enable rebuilds the plugin, which can outlast the CLI's fixed 60 s request timeout on a busy machine: a timeout
    // there isn't a failure, so wait for the worker to answer instead (up to 10 minutes).
    await cli("plugin", "enable", "follow-up").catch(e => { if (!/DAEMON_REQUEST_TIMEOUT/.test(`${e?.message} ${e?.stdout} ${e?.stderr}`)) throw e; });
    for (let i = 0; i < 1200; i++) { try { await call("follow.pr-sections", {}); break; } catch { await new Promise(r => setTimeout(r, 500)); } }
    await new Promise(r => setTimeout(r, 3000));
  };
  const writeAll = async ({ github, jobs, usage }) => {
    await fs.rm(join(dir, "usage.jsonl.1"), { force: true });
    if (usage) await fs.writeFile(join(dir, "usage.jsonl"), usage.map(r => JSON.stringify(r)).join("\n") + "\n"); else await fs.rm(join(dir, "usage.jsonl"), { force: true });
    if (github) await fs.writeFile(join(dir, "github-usage.json"), JSON.stringify(github)); else await fs.rm(join(dir, "github-usage.json"), { force: true });
    if (jobs) await fs.writeFile(join(dir, "job-runs.json"), JSON.stringify(jobs)); else await fs.rm(join(dir, "job-runs.json"), { force: true });
  };
  const healthy = async (page, label) => {
    const body = await page.evaluate(() => document.body.innerText);
    const bad = body.match(/Something went wrong|Invalid input|Couldn't read Follow-up's activity|undefined|NaN/);
    if (bad) throw new Error(`activity ${label}: the page shows "${bad[0]}"`);
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error(`activity ${label}: the page scrolls sideways`);
  };
  const box = async (page, key, locators) => {
    const list = [];
    for (const l of locators) { const b = await l.first().boundingBox().catch(() => null); if (b && b.width > 2 && b.height > 2) list.push([Math.round(b.x - 4), Math.round(b.y - 4), Math.round(b.width + 8), Math.round(b.height + 8)]); }
    boxes[`${key}@${page.viewportSize().width}`] = { viewport: page.viewportSize(), boxes: list };
  };
  const tid = (page, id) => page.locator(`[data-testid="${id}"]`).filter({ visible: true });
  // Opens the page the way a person does: Home's Activity button.
  const openPage = async (page, vp, phone) => {
    await setDaemonClock(NOW); await page.setViewportSize(phone ? { width: vp.width, height: 844 } : { width: vp.width, height: 900 });
    await openHome(page);
    await tid(page, "follow-up-activity-button").first().click({ timeout: 60_000 });
    await tid(page, "activity-headline").first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1200);
    // The whole page in the window: as tall as its content (the page scrolls; a window this tall shows all of it).
    const tall = await page.evaluate(() => { const el = document.querySelector('[data-testid="follow-up-activity"]'); const r = el?.getBoundingClientRect(); return r ? Math.ceil(r.top + r.height + 80) : 0; });
    await page.setViewportSize({ width: vp.width, height: Math.min(6000, Math.max(vp.height, tall)) });
    await page.waitForTimeout(800);
  };
  // A failed install that rolled back (updates.jsonl, the installer's log): Home's Updates notice with Details →. Only the
  // failing state has it; the others put the log back as it was.
  const updatesLog = join(dir, "updates.jsonl");
  const updatesBefore = await fs.readFile(updatesLog, "utf8").catch(() => null);
  const running = JSON.parse(await fs.readFile(new URL("../../package.json", import.meta.url), "utf8")).version;
  const [maj, min] = running.split(".").map(Number);
  const rolledBack = async on => {
    if (!on) { if (updatesBefore == null) await fs.rm(updatesLog, { force: true }); else await fs.writeFile(updatesLog, updatesBefore); return; }
    const at = NOW - 4 * MIN, to = `${maj}.${min + 1}.0`;
    const ev = e => JSON.stringify({ at: at + e[1], from: running, to, event: e[0], ...(e[0] === "rolled-back" ? { reason: "It didn't start cleanly." } : {}) });
    await fs.writeFile(updatesLog, (updatesBefore ?? "") + [["installing", -60_000], ["applied", -40_000], ["rolling-back", -20_000], ["rolled-back", 0]].map(ev).join("\n") + "\n");
  };
  const states = {
    healthy: { write: () => writeAll({ github: githubFile(false), jobs: jobsFile(false), usage: records() }), memory: 610, level: "ok",
      marks: page => [tid(page, "activity-headline"), tid(page, "activity-tiles"), tid(page, "activity-jobs")] },
    failing: { write: async () => { await writeAll({ github: githubFile(true), jobs: jobsFile(true), usage: records() }); await rolledBack(true); }, memory: 780, level: "constrained",
      marks: page => [tid(page, "activity-headline"), tid(page, "activity-now"), tid(page, "activity-github").getByText(/GitHub's limit is used up/), tid(page, "activity-machine").getByText(/Paseo's memory/)] },
    // An account's weekly limit has held background AI work for three days (server/day-hold.ts); its first check is a minute in.
    waiting: { write: async () => { await writeAll({ github: githubFile(false), jobs: jobsFile(false), usage: records() }); await meter(91);
        await fs.writeFile(join(dir, "ai-holds.json"), JSON.stringify({ v: 1, holds: [{ provider: "claude", models: [null], since: NOW - 3 * D, why: "Waiting.", until: new Date(NOW + 3 * D).toISOString(), retry: false, told: true }] })); }, memory: 610, level: "ok",
      // Left on its default, the role would run on the harness's fixture provider, which no limit holds.
      ready: async () => { await call("follow.set-agent-setting", { role: "about", entry: kit.SUMMARIES_ON_CLAUDE }); for (let i = 0; i < 240; i++) { if ((await call("follow.plugin-activity", { period: "window" }).catch(() => null))?.attention?.some(a => a.key.startsWith("ai:"))) return; await new Promise(res => setTimeout(res, 500)); } throw new Error("activity: the day-long hold never showed"); },
      marks: page => [tid(page, "activity-headline"), tid(page, "activity-now")] },
    empty: { write: async () => { await fs.rm(join(dir, "ai-holds.json"), { force: true }); await writeAll({}); await rolledBack(false); }, memory: 220, level: "ok", marks: page => [tid(page, "activity-headline"), tid(page, "activity-jobs")] },
  };
  const DESK = { width: 1440, height: 1300 }, PANEL = { width: 860, height: 1600 }, PHONE_ = { width: 390, height: 2400 };
  for (const [name, st] of Object.entries(states)) {
    // A fresh install follows nothing yet: every seeded workspace untracked (and Follow every off, so none comes back).
    // A true fresh install: the last state, so the seeded workspaces are archived (the isolated daemon only), and
    // the sidebar, Home and Needs you are empty with them.
    if (name === "empty") { await call("follow.set-follow-settings", { enable_follow_every: false }); for (const w of seeded.workspaces) { await call("follow.set-follow-settings", { workspace: { workspaceId: w.workspaceId, follow: false } }).catch(e => log(`activity: untrack ${w.title}: ${e.message}`)); await cli("workspace", "archive", w.workspaceId).catch(e => log(`activity: archive ${w.title}: ${e.message}`)); } for (const w of await cli("workspace", "ls").catch(() => [])) await cli("workspace", "archive", w.id ?? w.workspaceId).catch(() => {}); }
    await setDaemonClock(NOW);
    await cgroup(st.memory);
    if (name !== "empty") await meter(); else { await fs.rm(join(smart, "window-usage.json"), { force: true }); }
    await restart(st.write);
    await level(st.level);
    await st.ready?.();
    // Follow-up's CPU needs two governor samples (5 s apart): wait for a number, so no render reads "measuring".
    for (let i = 0; i < 40; i++) { const m = (await call("follow.plugin-activity", { period: "window" }).catch(() => null))?.cost?.machine; if (m?.cpuPct != null) break; await new Promise(res => setTimeout(res, 500)); }
    for (const theme of ["light", "dark"]) {
      for (const [size, vp] of [["desktop", DESK], ["panel", PANEL], ["phone", PHONE_]])
        await shoot(`act-${name}-${size}-${theme}`, vp, theme, async page => {
          await openPage(page, vp, size === "phone");
          await healthy(page, `${name} ${size}`);
          await box(page, `act-${name}-${size}-${theme}`, st.marks(page));
        }, size === "desktop" ? {} : { noWide: true });
    }
    if (name === "failing") await entryShots(page => page);
  }
  async function entryShots() {
    const PH = { width: 390, height: 844 };
    // Home's header: the Activity button with its dot (red: a job is failing).
    await shoot("act-entry-home-button-desktop-light", BASE_DESKTOP, "light", async page => {
      await setDaemonClock(NOW); await page.setViewportSize(BASE_DESKTOP); await openHome(page);
      await tid(page, "follow-up-activity-button").first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(1500);
      await box(page, "act-entry-home-button-desktop-light", [tid(page, "follow-up-activity-button")]);
    }, { noWide: true });
    await shoot("act-entry-home-button-phone-dark", PH, "dark", async page => {
      await setDaemonClock(NOW); await openHome(page); await page.setViewportSize(PH);
      await tid(page, "follow-up-activity-button").first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(1500);
      await box(page, "act-entry-home-button-phone-dark", [tid(page, "follow-up-activity-button")]);
    });
    // A wider phone (480) has room for the word: icon, Activity, dot.
    const PH480 = { width: 480, height: 844 };
    await shoot("act-entry-home-button-phone480-dark", PH480, "dark", async page => {
      await setDaemonClock(NOW); await openHome(page); await page.setViewportSize(PH480);
      await tid(page, "follow-up-activity-button").first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(1500);
      await box(page, "act-entry-home-button-phone480-dark", [tid(page, "follow-up-activity-button")]);
    });
    // Home's memory meter: a link to Machine.
    await shoot("act-entry-meter-desktop-light", BASE_DESKTOP, "light", async page => {
      await setDaemonClock(NOW); await page.setViewportSize(BASE_DESKTOP); await openHome(page);
      const link = page.getByRole("link", { name: /Open Follow-up activity/ }).filter({ visible: true });
      await link.first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
      await box(page, "act-entry-meter-desktop-light", [link]);
    }, { noWide: true });
    await shoot("act-entry-meter-phone-dark", PH, "dark", async page => {
      await setDaemonClock(NOW); await openHome(page); await page.setViewportSize(PH);
      const link = page.getByRole("link", { name: /Open Follow-up activity/ }).filter({ visible: true });
      await link.first().waitFor({ state: "attached", timeout: 60_000 }); await link.first().scrollIntoViewIfNeeded(); await page.waitForTimeout(800);
      await box(page, "act-entry-meter-phone-dark", [link]);
    });
    // ⌘K: one item, Follow-up: Activity (a phone has no command palette).
    await shoot("act-entry-cmdk-desktop-light", BASE_DESKTOP, "light", async page => {
      await setDaemonClock(NOW); await page.setViewportSize(BASE_DESKTOP); await openHome(page); await page.waitForTimeout(800);
      await page.keyboard.press("Control+k"); await page.waitForTimeout(400); await page.keyboard.type("rate limit");
      const item = page.getByText("Follow-up: Activity").filter({ visible: true });
      await item.first().waitFor({ timeout: 30_000 }); await page.waitForTimeout(500);
      await box(page, "act-entry-cmdk-desktop-light", [item]);
    }, { noWide: true });
    // The workspace view's Activity card: its footer link.
    const ws = seeded.workspaces.find(w => w.key === "billing").title;
    const panelLink = async (page, key) => {
      await openHomeRow(page, ws);
      const head = page.getByRole("button", { name: /^Activity(,|$)/ }).filter({ visible: true }).first();
      await head.waitFor({ timeout: 60_000 });
      const link = page.getByText("All of Follow-up's activity →").filter({ visible: true });
      if (!await link.count()) await head.click();
      await link.first().waitFor({ timeout: 30_000 }); await link.first().scrollIntoViewIfNeeded(); await page.waitForTimeout(800);
      await box(page, key, [link]);
    };
    await shoot("act-entry-panel-desktop-light", BASE_DESKTOP, "light", async page => { await setDaemonClock(NOW); await page.setViewportSize(BASE_DESKTOP); await openHome(page); await panelLink(page, "act-entry-panel-desktop-light"); }, { noWide: true });
    await shoot("act-entry-panel-phone-dark", PH, "dark", async page => { await setDaemonClock(NOW); await openHome(page); await page.setViewportSize(PH); await panelLink(page, "act-entry-panel-phone-dark"); });
  }
  await fs.writeFile(join(out, "activity-boxes.json"), JSON.stringify(boxes, null, 2));
}
