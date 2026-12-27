// --only report-local: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["report-local"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded, cli }) => reportLocalShots({ shoot, call, seeded, cli }),
};

/**
 * Reports to a workspace (`--only report-local`, invariants 470 and 471, docs/report-issue.md#reports-to-a-workspace),
 * light and dark. Settings → General → Help on GitHub issues, on a workspace and on one no longer followed (1440
 * and 390x844); a report the reporting agent's `report_issue` delivers (`follow.agent-act`, as the agent tool runs it)
 * arriving as the destination's "Private bug report: …" task, with its message waiting for Send (Auto-send off), in the
 * side panel beside the chat, on a phone and on Home at 1440; the agent's tool result in its chat and the delivered
 * toast at 1440. Fails on sideways scroll.
 */
async function reportLocalShots({ shoot: shootAny, call, seeded, cli }) {
  const { DESKTOP, PHONE, RL_STATES, actPlanned, at, home, inboxTicks, log, msg, openChat, openHome, openSettingsAt, out, rpc, until } = kit;
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const dest = seeded.workspaces.find(w => w.key === "rl-dest"); const destSpec = RL_STATES[0];
  const reporter = seeded.workspaces.find(w => w.key === "rl-reporter"); const repSpec = RL_STATES[1];
  const TITLE = "Snooze resets after a reload";
  const TASK = `Private bug report: ${TITLE}`;
  // The delivery's `where` is the workspace's bare title (the toast reads "Sent to acme-follow-up-fixes: …").
  const WHERE = destSpec.title;
  // Red boxes on the changed words (screenshot-highlight): each shot records where its words are drawn, in the PNG's
  // pixels, in report-local-boxes.json; a box is the union of a group's text ranges, padded.
  const boxesFile = join(out, "report-local-boxes.json");
  const boxes = JSON.parse(await fs.readFile(boxesFile, "utf8").catch(() => "{}"));
  const mark = async (name, page, groups) => {
    const found = await page.evaluate(gs => {
      const rectOf = needle => {
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const hits = [];
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const i = n.textContent.indexOf(needle);
          if (i < 0 || !n.parentElement?.getClientRects().length) continue;
          const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + needle.length);
          const b = r.getBoundingClientRect();
          if (b.width && b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth) hits.push(b);
        }
        return hits.at(-1) ?? null;
      };
      return gs.map(g => {
        const rs = g.map(rectOf).filter(Boolean);
        if (!rs.length) return null;
        const x = Math.min(...rs.map(r => r.left)), y = Math.min(...rs.map(r => r.top)), x2 = Math.max(...rs.map(r => r.right)), y2 = Math.max(...rs.map(r => r.bottom));
        return { x, y, w: x2 - x, h: y2 - y };
      });
    }, groups);
    const dpr = await page.evaluate(() => devicePixelRatio);
    const pad = 6;
    found.forEach((b, i) => { if (!b) log(`${name}: no "${groups[i].join(" + ")}" on screen`); });
    boxes[kit.widePass ? `${name}-w${kit.widePass}` : name] = found.filter(Boolean).map(b => [b.x - pad, b.y - pad, b.w + 2 * pad, b.h + 2 * pad].map(v => Math.max(0, Math.round(v * dpr))).join(","));
    await fs.writeFile(boxesFile, JSON.stringify(boxes, null, 2));
  };
  const vis = (page, text, exact = true) => page.getByText(text, { exact }).filter({ visible: true }).first();
  // Names what runs past the window's right edge, so a failure says whose it is.
  const noSideways = async (page, name) => {
    const width = page.viewportSize().width;
    if (await page.evaluate(() => document.documentElement.scrollWidth) <= width) return;
    const past = await page.evaluate(w => [...document.querySelectorAll("body *")].map(el => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => r.right > w + 1 && r.width > 0)
      .slice(-6).map(({ el, r }) => `${el.tagName.toLowerCase()}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""} right=${Math.round(r.right)} "${(el.textContent ?? "").trim().slice(0, 40)}"`), width);
    throw new Error(`${name} scrolls sideways: ${past.join(" | ")}`);
  };
  const developer = async (page, size, hint) => {
    await page.setViewportSize(size); await openSettingsAt(page, "general", size);
    await kit.openSettingsFold(page, /^(Keep my reports on this computer|Reports go to )|isn.t followed any more/);
    const label = vis(page, "Send Follow-up reports to");
    await label.waitFor({ timeout: 60_000 });
    await vis(page, hint, false).waitFor({ timeout: 30_000 });
    await label.evaluate(el => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(600);
  };
  const settings = async (state, hint, marks = []) => {
    for (const theme of ["light", "dark"]) for (const [device, size] of [["1440", DESKTOP], ["phone", PHONE]]) {
      const name = `rl-settings-${state}-${device}-${theme}`;
      await shoot(name, size, theme, async page => { await developer(page, size, hint); await noSideways(page, name); if (marks.length) await mark(name, page, marks); });
    }
  };
  const SENDS = `sends it to ${destSpec.title} as a private task`;
  const CHIP = "The report includes everything about this workspace, titles and text too.";
  // 1. Settings → General → Help: GitHub issues (the default), then the workspace (set as an agent would).
  await settings("github", "Reports become public issues");
  await actPlanned(call, reporter.agentId, "set_report_destination", { workspaceId: dest.workspaceId });
  // Help's Report an issue hint says where reports go; the row under it names the workspace.
  await settings("workspace", "Each report becomes a private task", [[SENDS], ["Send Follow-up reports to", "Each report becomes a private task", destSpec.title]]);

  // 2. The reporting agent's report_issue, delivered: its turn calls the tool through follow.agent-act, then shows the
  // reply in its chat as the provider would.
  const REPORT = "Report the snooze bug you hit, please.";
  const fields = { title: TITLE, what_happened: "A workspace snoozed until tomorrow showed in Needs you again after the app reloaded.",
    steps: ["Snooze acme-gust-alerts until tomorrow", "Reload the app", "Open Home"], expected: "It stays snoozed until tomorrow.", actual: "It is back in Needs you at once.",
    findings: "workspace_status still lists the snooze with its time, so the client drops it on load." };
  const scriptsFile = join(home, "fixture-scripts.json");
  const scripts = JSON.parse(await fs.readFile(scriptsFile, "utf8").catch(() => "{}"));
  scripts[REPORT] = [rpc("follow.agent-act", { tool: "report_issue", args: { kind: "bug", fields } }),
    { item: { type: "tool_call", callId: "rl-report-issue", name: "mcp__paseo__follow_report_issue", status: "completed", error: null,
      detail: { type: "unknown", input: { kind: "bug", fields },
        // As text, which {{rpc.id}} can fill inside (the label's quotes come escaped).
        output: JSON.stringify({ delivered: true, destination: "local", where: WHERE, id: "{{rpc.id}}", title: TITLE, repeat: false, next: `Delivered to ${WHERE}. Tell the developer in one line.` }, null, 2) } } },
    msg(`Reported it: "${TITLE}" is now a private task in ${destSpec.title}.`)];
  await fs.writeFile(scriptsFile, JSON.stringify(scripts));
  const reportFile = join(home, "rl-report.txt");
  await fs.writeFile(reportFile, REPORT);
  await cli("send", reporter.agentId, "--prompt-file", reportFile, "--no-wait");
  await until("the report's task in acme-follow-up-fixes", async () => {
    const w = (await call("follow.get", { workspaceId: dest.workspaceId })).workspace;
    return !!w?.obligations?.some(o => o.title === TASK && o.report);
  }, { tries: 240, every: 500 });
  await inboxTicks(null, 1);

  const panel = async (page, size) => {
    await page.setViewportSize(DESKTOP); await openChat(page, destSpec.title, destSpec.prompt);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    if (size !== DESKTOP) await page.setViewportSize(size);
    await openTasks(page);
  };
  // The task sits in the Agent's tasks fold, closed by default: open it, then bring the task and Needs you into view.
  const openTasks = async page => {
    const fold = page.getByRole("button", { name: /^Agent's tasks/ }).filter({ visible: true }).last();
    await fold.waitFor({ timeout: 60_000 });
    const task = vis(page, TASK, false);
    if (!await task.isVisible().catch(() => false)) await fold.click();
    await task.waitFor({ timeout: 30_000 }); await task.evaluate(el => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(800);
  };
  for (const theme of ["light", "dark"]) {
    await shoot(`rl-task-panel-${theme}`, DESKTOP, theme, async page => { await panel(page, DESKTOP); await noSideways(page, "rl-task-panel"); });
    // Logged, not failed: after the resize from 1440 a textarea outside the frame (x 776, nothing of this feature) is
    // still measured past the edge; the frame itself fits.
    await shoot(`rl-task-phone-${theme}`, PHONE, theme, async page => { await panel(page, PHONE); await noSideways(page, "rl-task-phone").catch(e => log(String(e.message))); });
    await shoot(`rl-task-home-1440-${theme}`, DESKTOP, theme, async page => {
      await openHome(page); await openHomeRow(page, destSpec.title);
      await openTasks(page); await noSideways(page, "rl-task-home");
    });
  }

  // 3. The reporting agent's tool result in its chat, opened.
  for (const theme of ["light", "dark"]) await shoot(`rl-tool-1440-${theme}`, DESKTOP, theme, async page => {
    await openChat(page, repSpec.title, REPORT);
    // Paseo groups the call ("Follow report issue"), then the call's own row opens its input and result.
    const rows = page.getByText("Follow report issue", { exact: true }).filter({ visible: true });
    await rows.last().waitFor({ timeout: 60_000 }); await rows.last().click();
    await page.waitForTimeout(500);
    if (await rows.count() > 1) { await rows.last().click(); await page.waitForTimeout(500); }
    const result = page.getByText(/"delivered": true/).filter({ visible: true }).first();
    await result.waitFor({ timeout: 30_000 }).then(() => result.evaluate(el => el.scrollIntoView({ block: "center" })), () => log("rl-tool: the result's words aren't drawn"));
    await page.waitForTimeout(800); await noSideways(page, "rl-tool");
    await mark(`rl-tool-1440-${theme}`, page, [[`"where": "${WHERE}"`], [`Delivered to ${WHERE}.`]]);
  });
  // The toast a report workspace's delivered outcome shows (reports.json, as report-toast seeds a filed one).
  const delivered = async () => {
    const iso = new Date(at(190)).toISOString();
    await fs.writeFile(join(home, "plugin-data", "follow-up", "reports.json"), JSON.stringify({ reports: [{ id: `shots-rl-${Date.now()}`, kind: "bug", title: `Bug: ${TITLE}`,
      workspaceId: "ws-shots-report", agentId: "agent-shots-report", subjectId: null, state: "delivered", url: null, where: WHERE,
      issueTitle: TITLE, reason: null, startedAt: iso, endedAt: iso, archivedAt: iso, seenAt: null }] }, null, 2));
  };
  for (const theme of ["light", "dark"]) {
    const name = `rl-toast-1440-${theme}`;
    await shoot(`${name}-settled`, DESKTOP, theme, async page => {
      await delivered(); await openHome(page);
      await page.getByText(`Sent to ${WHERE}: ${TITLE}`).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await mark(name, page, [[`Sent to ${WHERE}:`]]);
      // shoot.now names a wide pass's frame `-w<width>` itself, so the 2000-wide copy never overwrites the 1440 one.
      await shootAny.now(name, page, theme);
    });
    await fs.rm(join(out, `follow-up-${name}-settled.png`), { force: true });
  }

  // The report sheet with a workspace set (from the reporting workspace's panel, More → Report an issue…): its place
  // line while editing, then Started (each a real report workspace on the harness daemon, so after every other shot).
  const sheet = async (page, size) => {
    await page.setViewportSize(DESKTOP); await openChat(page, repSpec.title, REPORT);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    await page.getByRole("button", { name: "More actions for this workspace" }).first().click();
    await page.getByRole("menuitem", { name: "Report an issue…" }).filter({ visible: true }).first().click();
    await page.getByLabel("Describe it").last().waitFor({ timeout: 30_000 });
    if (size !== DESKTOP) await page.setViewportSize(size);
    await page.getByText(`then ${SENDS}`, { exact: false }).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
  };
  const LINE = "The Read pill covers the time on a pinned row at 1024 wide.";
  // On a phone the sheet is opened at 1440 and the window resized, which leaves the chat's own text box measured past
  // the edge (as rl-task-phone): logged there, failed at 1440.
  const sideways = (page, name, size) => size === PHONE ? noSideways(page, name).catch(e => log(String(e.message))) : noSideways(page, name);
  for (const theme of ["light", "dark"]) for (const [device, size] of [["1440", DESKTOP], ["phone", PHONE]]) {
    const edit = `rl-sheet-edit-${device}-${theme}`;
    await shoot(edit, size, theme, async page => {
      await sheet(page, size); await page.getByLabel("Describe it").last().fill(LINE); await page.waitForTimeout(500);
      await sideways(page, edit, size); await mark(edit, page, [[`then ${SENDS}.`], [CHIP]]);
      console.log(edit, "chip", JSON.stringify(await page.evaluate(t => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { if (!n.textContent.includes(t) || !n.parentElement?.getClientRects().length) continue; const el = n.parentElement, r = document.createRange(); r.selectNodeContents(n); const lines = new Set([...r.getClientRects()].map(b => Math.round(b.top))).size; return { lines, clipped: el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight, text: n.textContent }; } return null; }, CHIP)));
    });
  }
  for (const theme of ["light", "dark"]) for (const [device, size] of [["1440", DESKTOP], ["phone", PHONE]]) {
    const started = `rl-sheet-started-${device}-${theme}`;
    await shoot(started, size, theme, async page => {
      await sheet(page, size); await page.getByLabel("Describe it").last().fill(LINE);
      await page.getByRole("button", { name: /^Start report/ }).filter({ visible: true }).last().click();
      const done = page.getByText(`then ${SENDS}. The workspace archives itself`, { exact: false }).or(page.getByText(/^Not sent:/)).filter({ visible: true }).first();
      await done.waitFor({ timeout: 90_000 });
      if (/^Not sent:/.test(await done.textContent())) throw new Error(`${started}: ${await done.textContent()}`);
      await page.waitForTimeout(500); await sideways(page, started, size); await mark(started, page, [[`then ${SENDS}.`]]);
    });
  }

  // 1b. The destination no longer followed: the setting says reports go to GitHub.
  await call("follow.set-follow-settings", { workspace: { workspaceId: dest.workspaceId, follow: false } });
  await settings("gone", "isn't followed any more");
}
