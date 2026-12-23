// --only assistant-frame: the README's Assistant picture (`frame-overseer-<theme>`, 1600×900, light and dark): its chat
// beside Today, on a morning with news and one ask to answer there. Its own scene, not `frames`: the ask and the day's
// message are seeded into the Assistant, and `frames`' Home and cover shots show neither.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";
import { drawnHeadline } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["assistant-frame"],
  review: true,
  paseo: 21,
  traits: ["overseer-provider", "claude-labels"],
  init: k => { kit = k; },
  run: ({ shoot, call, home }) => assistantFrameShots({ shoot, call, home }),
};

const FRAME = { width: 1600, height: 900 };
const ASK = {
  title: "Release billing today or tomorrow?",
  context: "Both PRs can merge once you pick the retry rule in Billing retries.",
  options: [
    { label: "Today, retries off", consequence: "Out now behind the flag; turn retries on tomorrow." },
    { label: "Tomorrow morning", consequence: "Out with retries on, and a whole day to watch it." },
  ],
};
// The seeded workspaces' own facts (scripts/screenshots.mjs seed()): #181 shipped, #142 failed its tests and #143 is
// approved behind it, Contact import and Billing retries each ask for a decision.
const TURNS = [
  { prompt: "What happened since yesterday?", minutesBefore: 12, wait: null, steps: [
    { item: { type: "assistant_message", text: "Dark mode tokens shipped in #181, and the export rate limit merged in #176. Contact import and Billing retries each need a decision from you." } },
  ] },
  { prompt: "Can billing go out today?", minutesBefore: 4, wait: ASK.title, steps: [
    { item: { type: "assistant_message", text: "Yes, once you pick the retry rule: #142's test waits on it, and #143 is approved behind it. When it goes out is your call too." } },
    { rpc: "follow.needs-you", input: { kind: "decision", ask: ASK.title, context: ASK.context, decisions: [{ question: ASK.title, options: ASK.options, recommend: 0 }] } },
  ] },
];

/** The morning: built by the worker's own function over invented inputs that match the seeded workspaces. `finish-flow` shows it too. */
export async function seedMorning({ kit, call, home, now }) {
  const { buildDailyMessage } = await tsImport("../../shared/daily-message.ts", import.meta.url);
  const hours = n => new Date(now - n * 3_600_000).toISOString();
  const message = buildDailyMessage({
    now, timeZone: "UTC", trigger: "developer",
    linear: [
      { id: "APP-158", icon: "ArrowUp", warn: true, head: "APP-158 raised to High", sub: "Invoices show the wrong time zone", meta: "by Priya", source: "APP-158", workspace: null, url: "https://linear.example/APP-158" },
      { id: "APP-161", icon: "UserPlus", warn: false, head: "APP-161 assigned to you", sub: "Export CSV drops its headers", meta: null, source: "APP-161", workspace: null, url: "https://linear.example/APP-161" },
    ],
    merged: [{ title: "Dark mode tokens", number: 181, repo: "example/web", url: "https://github.com/example/web/pull/181", at: hours(2) }, { title: "Limit exports per minute", number: 176, repo: "example/web", url: "https://github.com/example/web/pull/176", at: hours(15) }],
    reviews: [], cleared: { line: null, titles: [] }, needs: [], others: [], nobody: [], meetings: null, asks: [], chatLabel: null,
    sources: ["Linear", "GitHub"], readAt: new Date(now).toISOString(),
  });
  const file = join(home, "plugin-data", "follow-up", "daily-message.json");
  await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, "utf8")), message, seenAt: message.createdAt }, null, 2));
  await kit.until("the morning's message", async () => (await call("follow.daily-message", {})).message?.title === message.title, { tries: 120, every: 250 });
  return message;
}

async function assistantFrameShots({ shoot, call, home }) {
  const { BASE, VIEW, BASE_DESKTOP, clockFile, setDaemonClock, until } = kit;
  const daemonNow = async () => { const c = JSON.parse(await fs.readFile(clockFile, "utf8")); return c.fake + (Date.now() - c.real) * c.rate; };
  const started = await call("follow.overseer-start", {});
  // The day's first message comes from GitHub and the workspaces alone (no source reads, no model); the morning replaces it.
  await call("follow.set-feature", { id: "compass", on: false });
  const r = await call("follow.regenerate-day", {});
  if (!["started", "running"].includes(r.state)) throw new Error(`regenerate-day answered ${r.state}`);
  await until("the day's first message", async () => { const d = await call("follow.daily-message", {}); return !d.running && !!d.message; }, { tries: 240, every: 250 });
  // The harness clock only moves forward (seed-clock-only-moves-forward): the pages' now follows the last ask.
  const view = Math.max(await daemonNow() + TURNS[0].minutesBefore * 60_000, BASE + VIEW);
  const stateFile = join(home, "plugin-data", "follow-up", "state.json"), scriptsFile = join(home, "fixture-scripts.json");
  for (const turn of TURNS) {
    const scripts = JSON.parse(await fs.readFile(scriptsFile, "utf8").catch(() => "{}"));
    scripts[turn.prompt] = turn.steps; scripts[`agent:${started.agentId}`] = turn.steps;
    await fs.writeFile(scriptsFile, JSON.stringify(scripts));
    const at = view - turn.minutesBefore * 60_000;
    if (await daemonNow() < at) await setDaemonClock(at);
    await call("follow.overseer-ask", { text: turn.prompt });
    const history = join(home, `fixture-history-${started.agentId}.jsonl`);
    await until(`the reply to "${turn.prompt}"`, async () => (await fs.readFile(history, "utf8").catch(() => "")).includes(turn.steps[0].item.text), { tries: 240, every: 250 });
    if (turn.wait) await until("the Assistant's ask", async () => (await fs.readFile(stateFile, "utf8").catch(() => "")).includes(turn.wait), { tries: 240, every: 250 });
    await new Promise(res => setTimeout(res, 2000));
  }
  if (await daemonNow() < view) await setDaemonClock(view);
  const morning = await seedMorning({ kit, call, home, now: view - 60_000 });
  const visible = l => l.filter({ visible: true }).first();
  const init = `try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch {}`;
  for (const theme of ["light", "dark"]) await shoot(`frame-overseer-${theme}`, FRAME, theme, async page => {
    await page.clock.setFixedTime(view);
    await page.setViewportSize(BASE_DESKTOP);
    await page.goto(`${kit.ORIGIN}/settings/sidebar`);
    await page.getByText("Default view", { exact: true }).first().click();
    await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
    await kit.openHome(page);
    await page.setViewportSize(FRAME);
    // The sidebar's Assistant row opens its chat with Today beside it.
    await visible(page.getByTestId("plugin-sidebar-view").getByRole("button", { name: /^Assistant\. / })).click();
    await visible(page.getByTestId("follow-up-assistant-asks")).waitFor({ timeout: 60_000 });
    await visible(page.getByText(drawnHeadline(morning.headline))).waitFor({ timeout: 60_000 });
    await visible(page.getByText(TURNS[1].prompt)).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(2500);
    // A public picture never names the harness's provider.
    const shown = await page.evaluate(() => document.body.innerText);
    if (/test agent|followup-fixture/i.test(shown)) throw new Error("the picture shows the fixture provider's name");
  }, { init, noWide: true });
}
