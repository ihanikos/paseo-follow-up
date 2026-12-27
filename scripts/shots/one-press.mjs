// --only one-press: a card whose option starts work (a-press-runs-its-plan). The Assistant's dry run is blocked only by
// the developer's go-ahead, its needs_you puts that plan on an option, and the worker words the option from the plan.
// Then one press: the card as it stands, and the chat after it. Desktop and phone; writes one-press.json (boxes in CSS
// px). On a build without plans on cards the same scene draws the card as the Assistant worded it. All data invented.
import * as fs from "node:fs/promises";
import { join } from "node:path";

let kit;
export default {
  names: ["one-press"],
  review: true,
  paseo: 21,
  traits: ["overseer-provider"],
  init: k => { kit = k; },
  run: ctx => shots(ctx),
};

const TASK = "The weekly export lists refunds as sales. Give refunds their own column, and keep the totals as they are.";
const START = { task: TASK, title: "Refunds column in the weekly export", project: "app" };
const FIRST = "What came in about the weekly export?";
const NEXT = "Anything that needs me there?";
const TITLE = "Fix refunds in the weekly export?";
const CONTEXT = "Two people asked this week why refunds count as sales in the export. Nobody works on it yet.";

async function shots({ shoot: shootAny, call, home, out }) {
  const { DESKTOP, PHONE, until, log } = kit;
  const init = () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } };
  const visible = l => l.filter({ visible: true }).first();
  const assistant = await call("follow.overseer-start", {});
  const file = join(home, "fixture-scripts.json"), history = join(home, `fixture-history-${assistant.agentId}.jsonl`);
  const read = path => fs.readFile(path, "utf8").catch(() => "");
  const turn = async (prompt, steps, done) => {
    const scripts = JSON.parse(await read(file) || "{}");
    scripts[prompt] = steps; scripts[`agent:${assistant.agentId}`] = steps;
    await fs.writeFile(file, JSON.stringify(scripts));
    await call("follow.overseer-ask", { text: prompt });
    await until(done, async () => (await read(history) + await read(join(home, "plugin-data", "follow-up", "state.json"))).includes(done), { tries: 240, every: 250 });
  };
  const say = text => ({ item: { type: "assistant_message", text } });
  await turn(FIRST, [say("Two people asked why refunds count as sales in it. Nobody works on that yet.")], "Nobody works on that yet.");
  const dry = await call("follow.overseer-act", { agentId: assistant.agentId, tool: "start_workspace", args: START });
  log(`one-press: dry run ${JSON.stringify({ planId: !!dry.planId, askPlanId: !!dry.askPlanId, blockers: dry.blockers })}`);
  const after = !!dry.askPlanId;
  await turn(NEXT, [
    say("One thing: I can start an agent on the refunds column."),
    { rpc: "follow.needs-you", input: { kind: "decision", ask: TITLE, context: CONTEXT, decisions: [{ question: TITLE, recommend: 0, options: [
      { label: "Yes, start it", consequence: "I start a workspace for it.", ...(after ? { approves: [dry.askPlanId] } : {}) },
      { label: "Not now", consequence: "It stays on my list." },
    ] }] } },
  ], TITLE);
  const boxes = {};
  // Every copy of the words on the option that starts it (the chat's card, the panel's), and the answer line later.
  const box = async (page, name, what) => {
    const found = await page.getByText(after ? /Start 1 workspace in/ : /Yes, start it/).filter({ visible: true }).all();
    boxes[name] = { what, words: await Promise.all(found.map(l => l.boundingBox())) };
    log(`one-press: ${name}: ${JSON.stringify(boxes[name])}`);
  };
  const open = async (page, vp) => {
    await page.setViewportSize(DESKTOP);
    await page.goto(`${kit.ORIGIN}/settings/sidebar`);
    await page.getByText("Default view", { exact: true }).first().click();
    await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
    await kit.openHome(page);
    const row = visible(page.getByTestId("plugin-sidebar-view").getByRole("button", { name: /^Assistant\. / }));
    await row.waitFor({ timeout: 60_000 });
    await row.click();
    await visible(page.getByTestId("follow-up-overseer-panel")).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    await page.setViewportSize(vp);
    await page.waitForTimeout(1500);
  };
  const SIZES = [["desktop", DESKTOP], ["phone", PHONE]];
  for (const [size, vp] of SIZES) for (const theme of ["light", "dark"]) {
    const name = `one-press-card-${size}-${theme}`;
    await shootAny(name, vp, theme, async page => {
      await open(page, vp);
      // Desktop: the panel beside the chat. A phone shows the chat alone, with the same card in it.
      await visible(size === "phone" ? page.getByText("Not now", { exact: true }) : page.getByTestId("follow-up-assistant-asks")).waitFor({ timeout: 60_000 });
      if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
      await box(page, name, "asks");
    }, { noWide: true, init });
  }
  // Picked, before Send: the option's line reads in full, with what the new agent is told.
  for (const [size, vp] of SIZES) {
    const name = `one-press-picked-${size}-light`;
    await shootAny(name, vp, "light", async page => {
      await open(page, vp);
      const option = visible(page.getByText(after ? /Start 1 workspace in/ : /Yes, start it/));
      await option.click();
      await page.waitForTimeout(800);
      const brief = page.getByText(/keep the totals as they are/).filter({ visible: true }).first();
      if (after && await brief.evaluate(e => e.scrollHeight > e.clientHeight + 1 || getComputedStyle(e).webkitLineClamp !== "none").catch(() => true)) throw new Error(`${name}: what the agent is told is cut on the picked option`);
      await box(page, name, "picked");
    }, { noWide: true, init });
  }
  // One press on the first option, as a person would, then the chat it leads to.
  for (const [i, [size, vp]] of SIZES.entries()) {
    const name = `one-press-pressed-${size}-light`;
    await shootAny(name, vp, "light", async page => {
      await open(page, vp);
      if (!i) {
        const asks = visible(page.getByTestId("follow-up-assistant-asks"));
        await asks.getByRole("radio").or(asks.getByRole("button", { name: after ? /Start/ : /Yes, start it/ })).filter({ visible: true }).first().click();
        const send = asks.getByRole("button", { name: /^(Send|Start it)/ }).filter({ visible: true }).first();
        if (await send.isVisible().catch(() => false)) await send.click();
        await until("the answer reaches the Assistant", async () => /"by": ?"developer"/.test(await read(join(home, "plugin-data", "follow-up", "state.json"))), { tries: 90, every: 600 });
        const starts = async () => (await read(join(home, "plugin-data", "follow-up", "dispatch.json"))).match(/"state": ?"(\w+)"/g) ?? [];
        if (after) await until("the start ends", async () => (await starts()).some(x => /created|failed/.test(x)), { tries: 90, every: 600 });
        await page.waitForTimeout(3000);
        log(`one-press: starts ${(await starts()).join(" ") || "none"}`);
      }
      await box(page, name, "pressed");
    }, { noWide: true, init });
  }
  await fs.writeFile(join(out, "one-press.json"), JSON.stringify(boxes, null, 1));
}
