// --only switches: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["switches"],
  review: true,
  traits: ["compass-claude", "linear-new-issues"],
  init: k => { kit = k; },
  run: ({ shoot, call, seeded, home }) => switchesShots({ shoot, call, seeded, home }),
};

/**
 * One switch per big feature (`--only switches`, invariant 242, docs/settings.md#feature-switches). Settings → Dispatch
 * and Settings → Connections with the switch on, then pressed off in the same page (the rest muted under it), and Settings →
 * Agents' job rows, desktop and 390×844, light and dark. Home with Dispatch on (a failed dispatch row, + Dispatch, the
 * sidebar row) and Compass on (Nobody's-on-it rows, a Compass reason line, the Since block, Why it matters), each then
 * turned off through `follow.set-feature` under the open page, desktop light and phone dark: the off frame is the same
 * page, so the shots also prove the switch is live. Each off frame fails on what the switch should have removed, and
 * every shot on sideways scroll. Then `--switches-measure` (on by default here; `--no-switches-measure` skips it) counts
 * mcpproxy runs, Linear reads, AI jobs and dispatch attempts over a few minutes of the worker's loop with both off, then
 * with both on, on a fresh workday past the sweep time with Home open, and writes switches-measure.json. Fictional only:
 * acme, example/app, Dana.
 */
async function switchesShots({ shoot, call, seeded, home }) {
  const { BASE, DESKTOP, PHONE, VIEW, WORKSPACES, actPlanned, argv, briefSinceQueue, openChat, openHome, openSettingsAt } = kit;
  const data = join(home, "plugin-data", "follow-up");
  const now = BASE + VIEW;
  const iso = t => new Date(t).toISOString();
  const day = t => new Intl.DateTimeFormat("en-CA", { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
  const billing = seeded.workspaces.find(w => w.key === "billing");
  const setFeature = (id, on) => call("follow.set-feature", { id, on });
  const vis = (page, text) => page.getByText(text, { exact: true }).filter({ visible: true }).first();
  const noSideways = async (page, name) => { if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width + 1) throw new Error(`${name} scrolls sideways`); };
  const gone = async (locator, what, timeout = 20_000) => {
    const end = Date.now() + timeout;
    while (await locator.filter({ visible: true }).count()) { if (Date.now() > end) throw new Error(`${what} is still drawn with the switch off`); await new Promise(r => setTimeout(r, 250)); }
  };
  // Compass: Dana's DM as a source, her notes (one on Billing retries for Why it matters), the Linear queue for
  // Nobody's-on-it rows (readDay today: no read replaces them), and a priorities write naming Compass.
  await fs.writeFile(join(home, "sources-fixture.json"), JSON.stringify({ compass: true }));
  await kit.sourcesOn(call, home);
  await call("follow.brief-sources", { check: true });
  const view = await call("follow.set-compass", { source: { label: "Dana · product", who: { kind: "person", person: { id: "UDANA00001", name: "Dana" } }, places: [{ kind: "conversation", sub: "dm", id: "UDANA00001", name: "Dana" }], roles: ["priorities"] } });
  const src = view.settings.sources[0].id;
  await new Promise(r => setTimeout(r, 1500));
  const at = iso(now - 3600_000);
  const n = (id, over) => ({ id, source: src, place: "conversation:UDANA00001", role: "priorities", by: { id: "UDANA00001", name: "Dana" }, at, link: "https://chat.example/archives/D1/p1", quote: null, what: "", keys: [], kind: "issue",
    strength: "normal", until: null, untilWords: null, state: "live", endedAt: null, supersededBy: null, match: { score: 0, how: "none" }, restatedAt: at, ...over });
  const notes = [
    n("n-renewal", { what: "acme renewal call", keys: ["ACME-177"], quote: "ACME-177 has to be fixed before the acme renewal call on Friday", strength: "high", until: day(now + 2 * 86_400_000), untilWords: "Friday", match: { issue: "ACME-177", score: 1, how: "key" } }),
    n("n-rotate", { what: "before the audit", keys: ["OPS-12"], quote: "OPS-12 should happen before the audit", match: { issue: "OPS-12", score: 1, how: "key" } }),
    n("n-billing", { kind: "workspace", what: "retries for the client call", quote: "the retry work is really important for the client call", strength: "high", until: day(now + 86_400_000), untilWords: "tomorrow", match: { workspace: billing.workspaceId, score: 0.7, how: "title" } }),
  ];
  const compassFile = { version: 1, cursors: {}, notes, day: null, readDay: day(now), lastRead: { at, trigger: "morning", ok: true, notes: 3, error: null }, refused: [], removed: [], dayReadAt: iso(now) };
  // Dispatch: one dispatch that didn't start ten minutes ago (Home shows it for an hour, with Try again).
  const record = (id, over) => ({ id, at: iso(now - 10 * 60_000), by: "developer", source: { kind: "linear", key: "ACME-151", title: "Export the audit log as CSV from the admin page", url: "https://linear.example/acme/issue/ACME-151" },
    actionId: "start", actionName: "Start", projectId: "proj-example-app", projectName: "app", workspace: "worktree", base: "main", branch: null, prNumber: null, title: "Export the audit log as CSV",
    agentLabel: "Agent", agent: null, promptHash: "0000000000000000", prompt: null, state: "failed", step: "Creating the worktree from main", workspaceId: null, agentId: null,
    error: "The base branch main wasn't found in example/app.", leftBehind: "Nothing was created.", attempts: 1, nextTryAt: null, undoUntil: null, ...over });
  const writeDispatch = async records => {
    let file = null; try { file = JSON.parse(await fs.readFile(join(data, "dispatch.json"), "utf8")); } catch { /* none yet */ }
    file ??= { version: 1, actions: null, rules: {}, bases: {}, noTeam: "last", lastProjectId: null, records: {} };
    file.records = { ...file.records, ...Object.fromEntries(records.map(r => [r.id, r])) };
    await fs.writeFile(join(data, "dispatch.json"), JSON.stringify(file));
  };
  const seed = async () => {
    await fs.writeFile(join(data, "linear-queue.json"), JSON.stringify(briefSinceQueue()));
    await fs.writeFile(join(data, "compass.json"), JSON.stringify(compassFile));
    await writeDispatch([record("d-switches-failed")]);
    // A seed is read on the next read of each store; poke the home feed's answer so the push carries it.
    await call("follow.priorities", {}).catch(() => undefined);
    await call("follow.dispatch-records", {}).catch(() => undefined);
  };
  await actPlanned(call, billing.agentId, "set_display", { values: { home_sort: "priority" } });
  await actPlanned(call, billing.agentId, "set_priorities", { priorities: [{ workspace: billing.workspaceId, score: 96, reason: "Dana: acme demo Thu, APP-142 first", sources: [{ kind: "compass", label: "Dana · product" }] }], replace: false });
  await seed();

  // ---- Settings: the switch on, pressed off in the same page, the rest muted under it.
  const FOUR = [["desktop", DESKTOP, "light"], ["desktop", DESKTOP, "dark"], ["phone", PHONE, "light"], ["phone", PHONE, "dark"]];
  const TWO = [["desktop", DESKTOP, "light"], ["phone", PHONE, "dark"]];
  for (const [id, category, label] of [["dispatch", "new", "Dispatch"], ["compass", "brief", "Compass"]]) {
    for (const [device, size, theme] of FOUR) {
      // Every drive below turns its switch off: its `setup` turns it back on, so a wide copy (invariant 301) starts on.
      await shoot(`sw-settings-${id}-off-${device}-${theme}`, size, theme, async page => {
        await page.setViewportSize(size); await openSettingsAt(page, category, size);
        const card = page.getByTestId(`feature-switch-${id}`).filter({ visible: true }).first();
        const sw = card.getByRole("switch").first();
        await sw.waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
        if (await sw.getAttribute("aria-checked") !== "true") throw new Error(`sw-settings-${id}: the switch isn't on`);
        if (await page.getByTestId(`feature-body-${id}`).first().evaluate(e => getComputedStyle(e).opacity) !== "1") throw new Error(`sw-settings-${id}: the body is muted while on`);
        await noSideways(page, `sw-settings-${id}-on`);
        await shoot.now(`sw-settings-${id}-on-${device}-${theme}`, page, theme);
        await sw.click();
        await page.waitForFunction(i => document.querySelector(`[data-testid="feature-switch-${i}"] [role="switch"]`)?.getAttribute("aria-checked") === "false", id, { timeout: 20_000 });
        await page.waitForFunction(i => getComputedStyle(document.querySelector(`[data-testid="feature-body-${i}"]`)).opacity === "0.5", id, { timeout: 20_000 });
        const state = (await call("follow.features", {})).features.find(f => f.id === id);
        if (state?.on !== false) throw new Error(`sw-settings-${id}: follow.features still reads ${label} on after the switch`);
        await page.waitForTimeout(600); await noSideways(page, `sw-settings-${id}-off`);
      }, { setup: () => setFeature(id, true) });
    }
    await setFeature(id, true);
  }
  for (const [device, size, theme] of FOUR) {
    await shoot(`sw-settings-agents-${device}-${theme}`, size, theme, async page => {
      await page.setViewportSize(size); await openSettingsAt(page, "agents", size);
      const row = vis(page, "Assistant");
      await row.waitFor({ timeout: 60_000 });
      await row.evaluate(el => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(800); await noSideways(page, "sw-settings-agents");
    });
  }

  // ---- Home: on, then the switch turned off under the open page (no reload).
  const dispatchButton = page => page.getByRole("button", { name: /^Dispatch( \(.+\))?$/ });
  const dispatchRow = page => page.getByText("Export the audit log as CSV", { exact: true });
  for (const [device, size, theme] of TWO) {
    await shoot(`sw-home-dispatch-off-${device}-${theme}`, size, theme, async page => {
      await openHome(page); await page.setViewportSize(size);
      await dispatchRow(page).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await dispatchButton(page).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      if (device === "desktop") await vis(page, "Dispatch").waitFor({ timeout: 30_000 });
      await page.waitForTimeout(600);
      await shoot.now(`sw-home-dispatch-on-${device}-${theme}`, page, theme);
      await setFeature("dispatch", false);
      await gone(dispatchRow(page), "Home's dispatch row");
      await gone(dispatchButton(page), "+ Dispatch");
      // The sidebar's Dispatch row (and any other "Dispatch" on the page).
      await gone(page.getByText("Dispatch", { exact: true }), "the sidebar's Dispatch row");
      await page.waitForTimeout(600); await noSideways(page, "sw-home-dispatch-off");
    }, { setup: async () => { await setFeature("dispatch", true); await seed(); } });
  }
  await setFeature("dispatch", true);
  const compassOn = { setup: async () => { await setFeature("compass", true); await seed(); } };
  const nobody = page => page.getByLabel(/^Needs you: ACME-177, nobody's on it/);
  const reason = page => page.getByText("Dana: acme demo Thu, APP-142 first");
  for (const [device, size, theme] of TWO) {
    await shoot(`sw-home-compass-off-${device}-${theme}`, size, theme, async page => {
      await openHome(page); await page.setViewportSize(size);
      await nobody(page).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await reason(page).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(600);
      await shoot.now(`sw-home-compass-on-${device}-${theme}`, page, theme);
      await setFeature("compass", false);
      await gone(nobody(page), "a Nobody's-on-it row");
      await gone(page.getByText(/nobody's on it/i), "Nobody's on it");
      // A saved priority's Compass reason goes too (shownPriorities, invariant 242). Home has had no brief pane (its Since
      // block) since 2.8.0 (f4ada8132).
      await gone(reason(page), "AI priority's Compass reason line");
      await page.waitForTimeout(600); await noSideways(page, "sw-home-compass-off");
    }, compassOn);
  }
  // Why it matters, in Home's detail pane on Billing retries (desktop and phone alike).
  const why = page => page.getByText("Why it matters", { exact: true });
  for (const [device, size, theme] of TWO) {
    await shoot(`sw-why-compass-off-${device}-${theme}`, size, theme, async page => {
      // Desktop: the panel beside Billing retries' chat (Home's rows move under a click); phone: Home's detail.
      if (device === "desktop") { await openChat(page, "Billing retries", WORKSPACES.find(w => w.key === "billing").prompt); await page.getByRole("button", { name: "Follow-up", exact: true }).last().click(); }
      else { await openHome(page); await page.setViewportSize(size); await openHomeRow(page, "Billing retries"); }
      await why(page).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await why(page).filter({ visible: true }).first().evaluate(e => { e.scrollIntoView({ block: "start" }); for (let n = e.parentElement; n; n = n.parentElement) if (n.scrollHeight > n.clientHeight && getComputedStyle(n).overflowY !== "visible") { n.scrollTop = Math.max(0, n.scrollTop - 24); break; } });
      await page.waitForTimeout(600);
      await shoot.now(`sw-why-compass-on-${device}-${theme}`, page, theme);
      await setFeature("compass", false);
      await gone(why(page), "Why it matters");
      await gone(page.getByText("retries for the client call"), "Dana's note on Billing retries");
      await page.waitForTimeout(600); await noSideways(page, "sw-why-compass-off");
    }, compassOn);
  }
  await setFeature("compass", true);
  if (!argv.includes("--no-switches-measure")) await switchesMeasure({ call, home, data, record, writeDispatch, setFeature });
}

/**
 * Off means off, counted: both switches off, then both on, each for a window of the worker's 15 s loop on a fresh
 * workday (the day after the shots, 09:30, past the 07:00 sweep; the clock at real speed) with Home open in a browser
 * (an open app is what the daytime reads wait for). Counts every mcpproxy run (the fake's call log; server/source-tools.ts
 * is the one call site), the Linear reads among them (the issue tracker's tools), AI jobs (usage.jsonl rows: every job
 * server/ai-jobs.ts runs lands there, refused ones too) and claude runs, and a queued dispatch's attempts. Writes
 * switches-measure.json. `--switches-window <s>` sets the window (default 180).
 */
async function switchesMeasure({ call, home, data, record, writeDispatch, setFeature }) {
  const { DESKTOP, INIT, SIZES, arg, log, openHome, out, setDaemonClock } = kit;
  const windowS = Number(arg("--switches-window", "180"));
  // One run per line that starts with its time (a claude prompt in the arguments spans lines).
  const lines = async file => (await fs.readFile(file, "utf8").catch(() => "")).split("\n").filter(l => /^\d{13} /.test(l));
  const snapshot = async () => ({ mcpproxy: await lines(join(home, "calls-mcpproxy.log")), claude: await lines(join(home, "calls-claude.log")), usage: (await lines(join(data, "usage.jsonl"))).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) });
  const queued = async () => { try { return JSON.parse(await fs.readFile(join(data, "dispatch.json"), "utf8")).records["d-switches-queued"] ?? null; } catch { return null; } };
  const count = (a, b) => {
    const mcp = b.mcpproxy.slice(a.mcpproxy.length);
    // By caller: the queue sweep reads an issue with its fields; Linked items (server/linked.ts) with the key alone.
    const caller = l => { const m = /--tool-name=(\S+)/.exec(l); if (!m) return l.split(" ").slice(1, 3).join(" "); return m[1] === "issues:get_issue" ? (/"fields"/.test(l) ? "issues:get_issue (queue sweep)" : "issues:get_issue (Linked items)") : m[1] === "issues:list_teams" ? "issues:list_teams (Linked items)" : m[1]; };
    const by = {}; for (const l of mcp) { const k = caller(l); by[k] = (by[k] ?? 0) + 1; }
    const jobs = b.usage.slice(a.usage.length).filter(r => r.kind === "job");
    const jobBy = {}; for (const j of jobs) jobBy[j.name] = (jobBy[j.name] ?? 0) + 1;
    // Each claude run by its arguments' start (an agent's turn, a model call), so a run is never counted unexplained.
    const claudeBy = {}; for (const l of b.claude.slice(a.claude.length)) { const k = l.split(" ").slice(1, 5).join(" ").slice(0, 80); claudeBy[k] = (claudeBy[k] ?? 0) + 1; }
    return { mcpproxy: mcp.length, linearReads: mcp.filter(l => /--tool-name=issues:/.test(l)).length, mcpproxyBy: by, aiJobs: jobs.length, aiJobsBy: jobBy, claudeRuns: b.claude.length - a.claude.length, claudeBy };
  };
  const nextDay = Date.parse("2026-03-05T09:30:00.000Z");
  // Compass reads only on a provider Follow-up keeps read-only (Summaries' pick): the fake claude, so a read is a model call.
  await call("follow.set-agent-setting", { role: "about", entry: { provider: "claude", model: "haiku" } });
  const results = {};
  const context = await kit.browser.newContext({ viewport: DESKTOP, reducedMotion: "reduce", timezoneId: "UTC", locale: "en-US" });
  try {
    await context.addInitScript(INIT, { seen: null, uiSize: SIZES });
    const page = await context.newPage();
    await page.goto(kit.ORIGIN);
    await page.getByText("Follow-up", { exact: true }).first().waitFor();
    await openHome(page);
    for (const state of ["off", "on"]) {
      const on = state === "on";
      if (!on) {
        // Off first: the off window can't use up the day's morning read the on window then skips.
        await setFeature("dispatch", false); await setFeature("compass", false);
        await setDaemonClock(nextDay, 1);
        // A dispatch waiting on Paseo, due now: off, it waits as it is.
        await writeDispatch([record("d-switches-queued", { at: new Date(nextDay - 60_000).toISOString(), state: "queued", step: "Waiting for Paseo", error: "Paseo didn't answer.", leftBehind: null, attempts: 1, nextTryAt: new Date(nextDay - 30_000).toISOString(), prompt: "Export the audit log as CSV." })]);
      }
      const before = await snapshot(); const q0 = await queued();
      const started = Date.now();
      if (on) { await setFeature("dispatch", true); await setFeature("compass", true); }
      else await call("follow.priorities", {}).catch(() => undefined);
      await new Promise(r => setTimeout(r, windowS * 1000 - (Date.now() - started)));
      const after = await snapshot(); const q1 = await queued();
      results[state] = { seconds: windowS, ...count(before, after), dispatch: { attemptsBefore: q0?.attempts ?? null, attemptsAfter: q1?.attempts ?? null, stateAfter: q1?.state ?? null } };
      log(`switches-measure ${state}: ${JSON.stringify(results[state])}`);
    }
  } finally { await context.close(); }
  await fs.writeFile(join(out, "switches-measure.json"), JSON.stringify(results, null, 2));
}
