// --only usage-stats: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["usage-stats"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, home, call, seeded }) => usageStatsShots({ shoot, home, call, seeded }),
};

/**
 * usage-stats only (docs/usage.md): Follow-up's usage page on invented records, in the whole
 * Paseo window. Nothing used yet (fresh install), a quiet install (two recorded days, 7 days), a normal window, a heavy
 * one (Auto-send on top), the heavy one without a share, after Turn off in all N, and with the Overseer switched off,
 * and Settings → Agents with its link to the page. Nothing used yet opens from that link: Home's meter line has no
 * Follow-up part before Follow-up used a model.
 * The daemon's clock is held at the browser's time.
 */
async function usageStatsShots({ shoot: shootAny, home, call, seeded }) {
  const { BASE, DESKTOP, PHONE, VIEW, actPlanned, openHome, openSettingsAt, setDaemonClock } = kit;
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const dir = join(home, "plugin-data", "follow-up"), smart = join(home, "plugin-data", "smart-session");
  await fs.mkdir(dir, { recursive: true }); await fs.mkdir(smart, { recursive: true });
  const NOW = BASE + VIEW, H = 3600_000, D = 24 * H;
  const state = JSON.parse(await fs.readFile(join(dir, "state.json"), "utf8").catch(() => "{}"));
  const tracked = (state.workspaces ?? []).filter(w => w.enable_tracking && !w.archived).slice(0, 9);
  if (!tracked.length) throw new Error("usage-stats: no tracked workspace in state.json to put Auto-send turns in");
  const actor = seeded.workspaces.find(w => w.agentId)?.agentId;
  const feature = (id, on) => actPlanned(call, actor, "set_feature", { id, on });
  // Auto-send was on where its repairs ran (all but the last two, which the developer has since turned off).
  const autoSendAsSeeded = async () => { for (const [i, w] of tracked.entries()) await call("follow.set-follow-settings", { workspace: { workspaceId: w.id, enable_auto_sends: i < tracked.length - 2 } }); };
  await autoSendAsSeeded();
  for (const id of ["overseer", "ranker", "summaries"]) await feature(id, true);
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const int = n => Math.round(n);
  // One usage.jsonl row (shared/usage-record.ts usageRowSchema). input includes cached input; null tokens: not reported.
  const rec = (at, name, model, input, output, cached = 0, cost = null, o = {}) => ({ v: 1, at: new Date(at).toISOString(), kind: o.kind ?? "job", name, trigger: o.trigger ?? "background",
    provider: o.provider ?? "claude", model, workspaceId: o.workspaceId ?? null, ok: o.ok ?? true, reason: o.reason ?? null,
    inputTokens: input === null ? null : int(input + (cached ?? 0)), cachedInputTokens: cached === null ? null : int(cached), outputTokens: output === null ? null : int(output), costUsd: cost, durationMs: 4000,
    ...(o.promptChars ? { promptChars: o.promptChars } : {}) });
  const day0 = d => { const x = new Date(NOW - d * D); x.setHours(0, 0, 0, 0); return x.getTime(); };
  const typicalDay = (d, until) => {
    const out = [], start = day0(d);
    const weekday = new Date(start).getDay() % 6 !== 0;
    for (let h = 9; h <= 18 && weekday; h++) { const at = start + h * H + 7 * 60_000; if (at < until) out.push(rec(at, "rank", "claude-sonnet-4", 21_000 + rnd() * 6000, 900, 0, 0.08)); }
    for (let k = 0; k < 22; k++) { const at = start + (8 + rnd() * 11) * H; if (at < until) out.push(rec(at, "about", "claude-haiku-4", 5200 + rnd() * 2400, 280, 0, 0.006)); }
    for (const h of [8, 10, 12, 14, 16, 18]) { const at = start + h * H + 20 * 60_000; if (at < until) out.push(rec(at, "compass-extract", "claude-haiku-4", 12_000 + rnd() * 4000, 600, 0, 0.014)); }
    if (weekday && start + 14 * H < until) out.push(rec(start + 14 * H, "auto-send", "claude-opus-4", 6_000, 2_400, 110_000, 0.24, { kind: "agent-turn", workspaceId: tracked[d % tracked.length].id }));
    for (let k = 0; k < 4; k++) { const at = start + (9.5 + k * 2) * H; if (at < until) out.push(rec(at, "stop-hook", "", null, null, null, null, { kind: "agent-turn", trigger: "agent", provider: "claude", promptChars: 900 + int(rnd() * 400) })); }
    if (start + 7.5 * H < until) out.push(rec(start + 7.5 * H, "ask-plan", "claude-haiku-4", 6400, 400, 0, 0.007, { trigger: "schedule" }));
    for (let k = 0; k < 3; k++) { const at = start + (10 + k * 3 + rnd()) * H; if (at < until) out.push(rec(at, "overseer", "claude-opus-4", 9_000, 1_400, 62_000, 0.21, { kind: "agent-turn", trigger: "developer" })); }
    return out;
  };
  const typical = Array.from({ length: 7 }, (_, d) => typicalDay(6 - d, NOW)).flat();
  const quiet = [...typicalDay(1, NOW).filter(r => Date.parse(r.at) >= day0(1) + 15 * H), ...typicalDay(0, NOW)];
  const heavyToday = (() => {
    const out = [], start = day0(0);
    for (let k = 0; k < 18; k++) out.push(rec(start + 9 * H + 5 * 60_000 + k * 9.5 * 60_000, "about", "claude-haiku-4", 11_000 + rnd() * 5000, 320, 0, 0.012));
    for (let k = 0; k < 8; k++) { const at = start + 10.2 * H + k * 12 * 60_000 + rnd() * 120_000; if (at < NOW) out.push(rec(at, "overseer", "claude-opus-4", 14_000, 2_200, 168_000 + rnd() * 30_000, 0.42, { kind: "agent-turn", trigger: "developer" })); }
    for (let h = 9; h <= 11; h++) out.push(rec(start + h * H + 7 * 60_000, "rank", "claude-sonnet-4", 26_000, 1000, 0, 0.09));
    for (const h of [8, 10]) out.push(rec(start + h * H + 20 * 60_000, "compass-extract", "claude-haiku-4", 14_000, 600, 0, 0.015));
    // Auto-send: at most 6 repairs start an hour (#474), each a full turn of the workspace's main agent on Opus.
    for (let k = 0; k < 12; k++) { const at = start + 9.67 * H + k * 10 * 60_000 + rnd() * 60_000; if (at < NOW) out.push(rec(at, "auto-send", "claude-opus-4", 70_000 + rnd() * 50_000, 4_000 + rnd() * 3000, 90_000 + rnd() * 60_000, 2.1, { kind: "agent-turn", workspaceId: tracked[k % tracked.length].id })); }
    out.push(rec(start + 10.8 * H, "auto-send", "", null, null, null, null, { kind: "agent-turn", provider: "acp-agent", workspaceId: tracked.at(-1)?.id ?? null }));
    for (let k = 0; k < 5; k++) out.push(rec(start + 10.6 * H + k * 60_000, "auto-send", "claude-opus-4", null, null, null, null, { kind: "agent-turn", ok: false, reason: "paced", workspaceId: tracked[(k + 3) % tracked.length].id }));
    for (let k = 0; k < 6; k++) out.push(rec(start + 9.75 * H + k * 30_000, "about", "claude-haiku-4", null, null, null, null, { ok: false, reason: "ceiling" }));
    for (let k = 0; k < 6; k++) out.push(rec(start + (9.8 + k * 0.3) * H, "stop-hook", "", null, null, null, null, { kind: "agent-turn", trigger: "agent", promptChars: 1100 }));
    out.push(rec(start + 10.4 * H, "rename", "claude-haiku-4", 1_800, 20, 0, 0.001, { trigger: "developer" }));
    return out;
  })();
  const heavy = [...Array.from({ length: 6 }, (_, d) => typicalDay(6 - d, NOW)).flat(), ...heavyToday];
  const meter = async (pct, machineUsd) => {
    const month = new Date(NOW).toISOString().slice(0, 7);
    await fs.writeFile(join(smart, `accounts-${month}.jsonl`), JSON.stringify({ accountId: "claude-main", family: "claude", fetchedAt: new Date(NOW - 60_000).toISOString(),
      windows: { five_hour: { pct, resetsAt: new Date(NOW + 2 * H + 10 * 60_000).toISOString() }, seven_day: { pct: 41, resetsAt: new Date(NOW + 3 * D).toISOString() } } }) + "\n");
    // Proposed Smart Session output: what every Claude call on the machine cost in the current window, at API prices, and
    // since when it counted (from before this window started, which resets at NOW + 2h10m, so the page reads it).
    if (machineUsd) await fs.writeFile(join(smart, "window-usage.json"), JSON.stringify({ costUsd: machineUsd, since: new Date(NOW - 4 * H).toISOString() })); else await fs.rm(join(smart, "window-usage.json"), { force: true });
    // The worker's usage meters re-read on a debounced file watch (USAGE_WATCH_DEBOUNCE_MS): let the new reading land.
    await new Promise(res => setTimeout(res, 9000));
  };
  const data = async records => { await fs.rm(join(dir, "usage.jsonl.1"), { force: true }); return records ? fs.writeFile(join(dir, "usage.jsonl"), records.map(r => JSON.stringify(r)).join("\n") + "\n") : fs.rm(join(dir, "usage.jsonl"), { force: true }); };
  const healthy = async (page, vp) => {
    const body = await page.evaluate(() => document.body.innerText);
    const bad = body.match(/Something went wrong|Invalid input|Couldn't read Follow-up's usage|expected|undefined|NaN/);
    if (bad) throw new Error(`usage-stats: the page shows "${bad[0]}"`);
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error("usage-stats: the page scrolls sideways");
    return body;
  };
  const open = async (page, vp, period, wait, check, via = "home") => {
    await setDaemonClock(NOW); await page.setViewportSize(vp);
    if (via === "settings") { await openSettingsAt(page, "agents", vp); await page.getByRole("button", { name: "See usage" }).filter({ visible: true }).first().click({ timeout: 60_000 }); }
    else { await openHome(page); await page.getByRole("link", { name: /Open Follow-up's usage/ }).filter({ visible: true }).first().click({ timeout: 60_000 }); }
    // The usage page is the Activity page's AI section since f1d6a9406 (client/activity.tsx, view=usage lands there).
    await page.getByTestId("activity-ai").filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    // Always pick the period: the page keeps the last one per developer (invariant 500), so a set without its own
    // period would read the previous set's.
    await page.getByRole("radio", { name: period ?? "This 5-hour window" }).filter({ visible: true }).first().click();
    await page.getByText(wait).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(400); const body = await healthy(page, vp);
    if (check) check(body);
  };
  // The whole Paseo window, sized to each state's content (the page scrolls; a window as tall as the content shows all of it).
  const TALL = { width: DESKTOP.width, height: 1300 }, PHONE_TALL = { width: PHONE.width, height: 1900 };
  const SIZES = { empty: [900, 1050], quiet: [900, 1300], "quiet-today": [1000, 1400], normal: [1150, 1300], heavy: [1300, 1850] };
  const sets = [
    ["empty", null, 34, null, null, /Nothing yet/, b => { if (!b.includes("Up to 6 short calls an hour and 60 a day")) throw new Error("usage-stats: the empty state doesn't use ROLE_COST's words"); }, "settings"],
    ["quiet", quiet, 30, 9, "7 days", /model calls since /, b => { if (/times an average day/.test(b)) throw new Error("usage-stats: a quiet install compares with an average day"); }],
    ["quiet-today", quiet, 30, 9, "Today", /model calls today/, b => { if (/average day/.test(b)) throw new Error("usage-stats: Today compares with fewer than 3 full days"); }],
    ["normal", typical, 48, 22, null, /meter is at 48%/, b => { if (/About under/.test(b)) throw new Error("usage-stats: \"About under 1%\""); }],
    ["heavy", heavy, 62, 105, null, /meter is at 62%/],
  ];
  for (const [name, records, pct, machine, period, wait, check, via] of sets) {
    await data(records); await meter(pct, machine);
    const [dh, ph] = SIZES[name];
    for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", { width: DESKTOP.width, height: dh }], ["phone", { width: PHONE.width, height: ph }]])
      await shoot(`usage-${name}-${size}-${theme}`, vp, theme, async page => { await open(page, vp, period, wait, check, via); });
  }
  // Without Smart Session's window cost: the tokens first and the meter beside them, unsplit (no share).
  await data(heavy); await meter(62, null);
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", { width: DESKTOP.width, height: 1850 }], ["phone", { width: PHONE.width, height: 2400 }]])
    await shoot(`usage-heavy-noshare-${size}-${theme}`, vp, theme, async page => { await open(page, vp, null, /5-hour meter 62%/, b => { if (/of your 5-hour limit/.test(b)) throw new Error("usage-stats: a share without the machine's window cost"); }); });
  // The main remedy, clicked: the tip says what off means and its button becomes Turn back on in N.
  await meter(62, 105);
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", { width: DESKTOP.width, height: 1850 }], ["phone", { width: PHONE.width, height: 2400 }]]) {
    // Reset inside the drive: shoot() runs a desktop shot's wide copies (w2000) right after it, and the 1440 click has
    // turned Auto-send off by then, so a reset after shoot() left the wide copy nothing to turn off.
    await shoot(`usage-turned-off-${size}-${theme}`, vp, theme, async page => {
      await autoSendAsSeeded();
      await open(page, vp, null, /meter is at 62%/);
      await page.getByRole("button", { name: /^Turn off in / }).filter({ visible: true }).first().click();
      await page.getByRole("button", { name: /^Turn back on in / }).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(600); await healthy(page, vp);
    });
  }
  // Auto-send already off on a fresh load (not right after the click): the tip offers Turn back on in N; the drive clicks
  // it and Turn off again, and shoots the off state it lands in.
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", { width: DESKTOP.width, height: 1850 }], ["phone", { width: PHONE.width, height: 2400 }]]) {
    await shoot(`usage-off-on-load-${size}-${theme}`, vp, theme, async page => {
      for (const w of tracked) await call("follow.set-follow-settings", { workspace: { workspaceId: w.id, enable_auto_sends: false } });
      await open(page, vp, null, /off in every workspace that sent repairs/);
      const back = page.getByRole("button", { name: /^Turn back on in / }).filter({ visible: true }).first();
      await back.waitFor({ timeout: 30_000 });
      await back.click();
      await page.getByRole("button", { name: /^Turn off in / }).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: /^Turn off in / }).filter({ visible: true }).first().click();
      await back.waitFor({ timeout: 30_000 });
      await page.waitForTimeout(600); await healthy(page, vp);
    });
  }
  await autoSendAsSeeded();
  // A feature turned off keeps its history row, with "Off · no background work since …" instead of its tip.
  await data(heavy); await meter(62, 105); await feature("overseer", false);
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", TALL], ["phone", PHONE_TALL]])
    await shoot(`usage-heavy-off-${size}-${theme}`, { width: vp.width, height: size === "phone" ? 1800 : 1300 }, theme, async page => { await open(page, { width: vp.width, height: size === "phone" ? 1800 : 1300 }, null, /Off · no background work since/, b => { if (/Use Sonnet/.test(b)) throw new Error("usage-stats: an off feature still shows its tip"); }); });
  await feature("overseer", true);
  // Settings → Agents: #492's cost lines unchanged, one quiet link under the jobs heading.
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", DESKTOP], ["phone", PHONE]])
    await shoot(`usage-settings-agents-${size}-${theme}`, vp, theme, async page => {
      await setDaemonClock(NOW); await page.setViewportSize(vp); await openSettingsAt(page, "agents", vp);
      await page.getByRole("button", { name: "See usage" }).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: "See usage" }).filter({ visible: true }).first().evaluate(el => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(800); await healthy(page, vp);
    });
  // The link opens the page.
  await shoot("usage-settings-link-opens-desktop-light", TALL, "light", async page => {
    await setDaemonClock(NOW); await page.setViewportSize(TALL); await openSettingsAt(page, "agents", TALL);
    await page.getByRole("button", { name: "See usage" }).filter({ visible: true }).first().click({ timeout: 60_000 });
    await page.getByRole("radio", { name: "This 5-hour window" }).filter({ visible: true }).first().click();
    await page.getByText(/of your 5-hour limit/).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
  });
}
