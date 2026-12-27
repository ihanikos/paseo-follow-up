// --only brief-design: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import { drawnHeadline } from "../ui-home.mjs";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["brief-design"],
  // Opens Paseo's sidebar view (Settings > Sidebar > Default view), which Paseo 0.15 doesn't draw.
  paseo: 16,
  review: true,
  traits: ["overseer-provider", "seed-audit-billing-email"],
  init: k => { kit = k; },
  run: ({ shoot, call, home }) => briefDesignShots({ shoot, call, home }),
};

/**
 * Invariant 472 (`--only brief-design`): the Assistant panel with its one-line sources row and
 * today's brief with its sources and evidence, in four states: healthy, one source failing, one needing a sign-in,
 * nothing connected. The fake mcpproxy's servers are renamed to product names so known products show their marks; a
 * fifth server (warehouse) has no recipe and shows a generic icon. Every string and number is invented.
 */

async function briefDesignShots({ shoot, call, home }) {
  const { DESKTOP, PHONE, openHome, scrollsSideways, until } = kit;
  const visible = l => l.filter({ visible: true }).first();
  const RENAME = { issues: "linear", "team-chat": "slack", calendar: "google-calendar", notes: "notion" };
  const setSources = v => fs.writeFile(join(home, "sources-fixture.json"), JSON.stringify({ docs: true, rename: RENAME, ...v }));
  await setSources({});
  await call("follow.overseer-start", {});
  const started = await call("follow.overseer-start", {});
  const scripts = JSON.parse(await fs.readFile(join(home, "fixture-scripts.json"), "utf8").catch(() => "{}"));
  scripts[`agent:${started.agentId}`] = [{ item: { type: "assistant_message", text: "Two workspaces wait on you. Billing retries needs your pick on the retry rule, and Onboarding email has a question about the copy." } }];
  await fs.writeFile(join(home, "fixture-scripts.json"), JSON.stringify(scripts));
  await call("follow.overseer-ask", { text: "What's blocked right now?" });
  const r = await call("follow.regenerate-day", {});
  if (!["started", "running"].includes(r.state)) throw new Error(`regenerate-day answered ${r.state}`);
  let first = null;
  await until("the day's first message", async () => { const d = await call("follow.daily-message", {}); first = d.message; return !d.running && !!first; }, { tries: 240, every: 250 });
  await kit.sourcesOn(call, home);
  const now = Date.parse(first.createdAt) + 60_000;
  const iso = ago => new Date(now - ago).toISOString();
  const { buildDailyMessage, validAsks } = await tsImport("../../shared/daily-message.ts", import.meta.url);
  const list = await call("follow.list", {});
  const ws = (list.workspaces ?? list).filter(w => w.id).slice(0, 3);
  const working = w => w.title === "Audit log export";
  // The worker builds reads from Settings → Connections' rows (briefReads); the harness's sources never read, so the scene
  // writes each state's reads itself, by the live rows' ids. Evidence comes from buildDailyMessage, as in the worker.
  const SRC = { linear: { id: "mcp:linear", label: "Linear", server: "linear", recipe: "linear" }, slack: { id: "mcp:slack", label: "Chat", server: "slack", recipe: "chat" },
    github: { id: "gh", label: "GitHub", server: null, recipe: null }, calendar: { id: "mcp:google-calendar", label: "Calendar", server: "google-calendar", recipe: "calendar" } };
  const build = (state) => {
    const cand = (id, who, text, ago) => ({ id, where: "DM", who, text, at: iso(ago), url: `https://slack.example/archives/D0${id}` });
    const cands = [cand("c1", "Dana", "can you take the retry bug before Thursday?", 50 * 60_000), cand("c2", "Omar", "need a yes on the onboarding copy today", 2.2 * 3600_000)];
    const slackOk = state !== "failing" && state !== "zero";
    const m = buildDailyMessage({
      now, timeZone: "UTC", trigger: "morning",
      linear: state === "zero" ? [] : [
        { id: "ACME-412", icon: "ArrowUp", warn: false, head: "ACME-412 raised Low → Medium", sub: "Checkout times out on retry", meta: "by Priya", source: "ACME-412", workspace: null, url: "https://linear.example/ACME-412" },
        { id: "ACME-388", icon: "UserPlus", warn: false, head: "ACME-388 assigned to you", sub: "Export CSV drops headers", meta: null, source: "ACME-388", workspace: null, url: "https://linear.example/ACME-388" },
      ],
      merged: [{ title: "Saved views", number: 205, repo: "example/app", url: "https://github.com/example/app/pull/205", at: iso(14 * 3600_000) }, { title: "Retry jitter", number: 211, repo: "example/app", url: "https://github.com/example/app/pull/211", at: iso(12 * 3600_000) }],
      reviews: [{ title: "Webhook signing", number: 219, repo: "example/api", author: "Lee", url: "https://github.com/example/api/pull/219" }],
      cleared: { line: "2 cleared on their own", titles: ["Invoice PDFs", "Push settings"] },
      needs: ws.filter(w => !working(w)).map(w => ({ key: `ws:${w.id}`, agentId: w.mainAgentId ?? w.id, workspaceId: w.id, title: w.title, group: "needs", line: "Waiting on your answer to Q1", word: "Question", pr: null, project: null })),
      others: ws.filter(working).map(w => ({ key: `ws:${w.id}`, agentId: w.mainAgentId ?? w.id, workspaceId: w.id, title: w.title, group: "running", line: "Fixing the flaky export test", word: null, pr: null, project: null })),
      nobody: state === "zero" ? [] : [{ key: "ACME-431", title: "Webhook retries drop events", url: "https://linear.example/ACME-431", due: null, raisedTo: 1, at: iso(3 * 3600_000), reasons: [] }],
      meetings: state === "zero" || state === "signin" ? null : [{ title: "Standup", start: new Date(now + 3600_000).toISOString(), end: new Date(now + 5400_000).toISOString(), url: null }, { title: "Design review", start: new Date(now + 5 * 3600_000).toISOString(), end: new Date(now + 6 * 3600_000).toISOString(), url: null }],
      asks: state === "zero" ? null : slackOk ? validAsks(cands, { asks: [{ id: "c1", title: "Take the retry bug before Thursday", quote: "take the retry bug" }, { id: "c2", title: "Approve the onboarding copy", quote: "need a yes" }] }) : [],
      chatLabel: slackOk ? "Slack" : null, sources: state === "zero" ? ["GitHub"] : ["Linear", "GitHub", ...(slackOk ? ["Slack"] : []), ...(state === "signin" ? [] : ["Calendar"])], readAt: state === "zero" ? null : iso(60_000),
    });
    const read = (src, st, detail) => ({ ...SRC[src], state: st, at: iso(60_000), detail });
    m.reads = state === "zero" ? [read("github", "read", "1 review asked of you")] : [
      read("linear", "read", "14 issues, 2 changed"),
      read("github", "read", "1 review, 2 merged"),
      state === "failing" ? read("slack", "failed", "didn't answer (HTTP 504)") : read("slack", "read", "31 messages, 2 asks"),
      state === "signin" ? read("calendar", "sign-in", "needs a sign-in") : read("calendar", "read", "2 meetings"),
    ];
    if (state === "failing") m.errors = ["Slack didn't answer (HTTP 504)"];
    return m;
  };
  const write = async m => {
    const file = join(home, "plugin-data", "follow-up", "daily-message.json");
    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(file, JSON.stringify({ ...saved, message: m, seenAt: new Date(now).toISOString() }, null, 2));
    await until("the seeded message", async () => (await call("follow.daily-message", {})).message?.headline === m.headline && JSON.stringify((await call("follow.daily-message", {})).message?.reads) === JSON.stringify(m.reads), { tries: 120, every: 250 });
  };
  const sidebarOn = async page => {
    await page.goto(`${kit.ORIGIN}/settings/sidebar`);
    const option = page.getByText("Default view", { exact: true }).first();
    if (!await option.waitFor({ timeout: 10_000 }).then(() => true, () => false)) return false;
    await option.click(); await page.getByText("Follow-up: Needs you", { exact: true }).last().click(); return true;
  };
  // Desktop sizes: the full-width Assistant page (the sidebar's Assistant row). 860 and the phone: Home's row opens it.
  const open = (m, extra, size = null) => async page => {
    const vp = size ?? { ...DESKTOP };
    if (vp.width >= 1900) {
      // The full-width Assistant page: Open full opens the Assistant's real chat with today's message in the panel
      // beside it (client/assistant-side.tsx, since bbd8b7aea). There is no chat card to open any more.
      await openHome(page); await page.setViewportSize(vp);
      await visible(page.getByRole("button", { name: "Open full" })).click();
    } else if (vp.width >= 1200) {
      if (await sidebarOn(page)) { await openHome(page); await page.getByTestId("plugin-sidebar-view").getByRole("button", { name: /^Assistant\. / }).first().click(); }
      else { await openHome(page); await visible(page.getByRole("button", { name: /^Assistant\. / })).click(); }
    } else { await openHome(page); await page.setViewportSize(vp); await visible(page.getByRole("button", { name: /^Assistant\. / })).click(); }
    // The headline as drawn (drawnHeadline): matching the stored one exactly timed out once workspaces needed you.
    await visible(page.getByText(drawnHeadline(m.headline))).waitFor({ timeout: 60_000 });
    await visible(page.getByTestId("follow-up-source-row")).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(900);
    await extra?.(page);
    await page.waitForTimeout(300);
    if (await scrollsSideways(page)) throw new Error("brief-design: the panel scrolls sideways");
  };
  const PANEL = { width: 860, height: 1000 };
  const states = [
    ["healthy", {}, null],
    ["failing", { upstreams: { slack: { connected: false, health: { level: "unhealthy", summary: "connection refused", action: null } } } }, "Slack"],
    ["signin", { upstreams: { "google-calendar": { connected: false, oauth: true, authenticated: false, health: { level: "unhealthy", summary: "Needs sign-in", action: "login" } } } }, "Google Calendar"],
    ["zero", { none: true }, null],
  ];
  for (const [state, over, chip] of states) {
    await setSources(over);
    await call("follow.brief-sources", { check: true });
    await until(`sources for ${state}`, async () => { const v = await call("follow.brief-sources", {}); return !v.checking; }, { tries: 120, every: 250 });
    const m = build(state);
    await write(m);
    const tapChip = chip ? async page => { await visible(page.getByRole("button", { name: new RegExp(`^${chip}: `) })).click(); await visible(page.getByTestId("follow-up-source-detail")).waitFor({ timeout: 10_000 }); } : null;
    for (const theme of ["light", "dark"]) {
      await shoot(`brief-${state}-desktop-${theme}`, DESKTOP, theme, open(m));
      await shoot(`brief-${state}-panel-${theme}`, PANEL, theme, open(m, null, PANEL));
      await shoot(`brief-${state}-phone-${theme}`, PHONE, theme, open(m, null, PHONE));
      if (tapChip) {
        await shoot(`brief-${state}-detail-desktop-${theme}`, DESKTOP, theme, open(m, tapChip), { noWide: true });
        await shoot(`brief-${state}-detail-phone-${theme}`, PHONE, theme, open(m, tapChip, PHONE));
      }
    }
  }
}
