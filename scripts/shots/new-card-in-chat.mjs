// --only new-card-in-chat: a press whose start doesn't go through (a-new-card-is-in-the-chat). The worker makes a new card
// and tells the Assistant; the turn that message starts ends with that card in the chat. Desktop and phone; the chat
// alone, scrolled to its end. All data invented.
import * as fs from "node:fs/promises";
import { join } from "node:path";

let kit;
export default {
  names: ["new-card-in-chat"],
  review: true,
  paseo: 21,
  traits: ["overseer-provider"],
  init: k => { kit = k; },
  run: ctx => shots(ctx),
};

const START = { task: "The weekly export lists refunds as sales. Give refunds their own column.", title: "Refunds column in the weekly export", project: "app" };
const TITLE = "Fix refunds in the weekly export?", SAID = "That didn't start. There is a new card about it.";

async function shots({ shoot: shootAny, call, home }) {
  const { DESKTOP, PHONE, until, log, clockFile, setDaemonClock } = kit;
  const init = () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } };
  const visible = l => l.filter({ visible: true }).first();
  const assistant = await call("follow.overseer-start", {});
  const file = join(home, "fixture-scripts.json"), history = join(home, `fixture-history-${assistant.agentId}.jsonl`), state = join(home, "plugin-data", "follow-up", "state.json");
  const read = path => fs.readFile(path, "utf8").catch(() => "");
  const scripts = async change => fs.writeFile(file, JSON.stringify({ ...JSON.parse(await read(file) || "{}"), ...change }));
  const asked = async () => JSON.parse(await read(state) || "{}").assistant?.questions ?? [];
  const dry = await call("follow.overseer-act", { agentId: assistant.agentId, tool: "start_workspace", args: START });
  if (!dry.askPlanId) throw new Error(`new-card-in-chat: no plan (${JSON.stringify(dry.blockers)})`);
  await scripts({ "Anything that needs me?": [{ rpc: "follow.needs-you", input: { kind: "decision", ask: TITLE, decisions: [{ question: TITLE, recommend: 0, options: [{ label: "Yes", approves: [dry.askPlanId] }, { label: "Not now" }] }] } }],
    [`agent:${assistant.agentId}`]: [{ item: { type: "assistant_message", text: SAID } }] });
  await call("follow.overseer-ask", { text: "Anything that needs me?" });
  await until("the card", async () => (await asked()).some(q => q.title === TITLE), { tries: 240, every: 250 });
  // Another model is set for new workspaces before the press, so what the card says isn't what would start.
  await call("follow.set-agent-setting", { role: "dispatch", entry: { provider: "claude", model: "claude-sonnet-5-6", same: false } });
  const shown = (await call("follow.overseer-status", {})).asks.find(q => q.title === TITLE);
  await call("follow.answer-question", { workspaceId: "assistant", questionId: shown.id, choice: "A", action: "send", starts: shown.options[0].starts });
  try {
    await until("the new card", async () => (await asked()).length > 1, { tries: 480, every: 250 });
    // The harness clock crawls, and the message queue waits a few seconds before it sends.
    const c = JSON.parse(await read(clockFile));
    await setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + 60_000);
    await until("the turn that hears of it", async () => (await read(history)).includes(SAID), { tries: 480, every: 250 });
  } catch (error) {
    // What became of the press says why, without another run.
    throw new Error(`${error.message}: ${JSON.stringify((await asked()).map(q => [q.title, q.answer, q.plans?.map(p => [p.state, p.agent, p.outcome])]))} ${(await read(history)).slice(-1500)}`);
  }
  const card = (await asked()).at(-1);
  log(`new-card-in-chat: ${card.title}`);
  for (const [size, vp] of [["desktop", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
    const name = `new-card-in-chat-${size}-${theme}`;
    await shootAny(name, vp, theme, async page => {
      await page.setViewportSize(DESKTOP);
      await page.goto(`${kit.ORIGIN}/settings/sidebar`);
      await page.getByText("Default view", { exact: true }).first().click();
      await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
      await kit.openHome(page);
      const row = visible(page.getByTestId("plugin-sidebar-view").getByRole("button", { name: /^Assistant\. / }));
      await row.waitFor({ timeout: 60_000 }); await row.click();
      await visible(page.getByTestId("follow-up-overseer-panel")).waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1500);
      await page.setViewportSize(vp); await page.waitForTimeout(1500);
      const said = visible(page.getByText(SAID, { exact: true }));
      await said.waitFor({ timeout: 60_000 });
      // In the chat, not only in the panel beside it: under what the Assistant said.
      const top = (await said.boundingBox()).y, left = (await said.boundingBox()).x;
      const boxes = await Promise.all((await page.getByText(card.title).filter({ visible: true }).all()).map(l => l.boundingBox()));
      if (!boxes.some(b => b && b.y > top && Math.abs(b.x - left) < 200)) throw new Error(`${name}: the chat has no card`);
      if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
    }, { noWide: true, init });
  }
}
