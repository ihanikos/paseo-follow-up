// --only card-acts: an Assistant's card whose option does something besides starting work (a-press-runs-any-plan). The
// dry runs are the Assistant's own tools', its needs_you puts them on options, and the worker words them. A short and a
// long message to an agent, changed settings, and a send that a restart cut off: each picked, before the press, desktop and phone. All data invented.
import * as fs from "node:fs/promises";
import { join } from "node:path";

let kit;
export default {
  names: ["card-acts"],
  review: true,
  paseo: 21,
  traits: ["overseer-provider"],
  init: k => { kit = k; },
  run: ctx => shots(ctx),
};

const SHORT = "Please add a column for refunds to the weekly export, and keep the totals as they are.";
const LONG = [SHORT, "", "What people said about it:", ...["The refunds are counted as sales, so the week looks better than it was.", "Finance copies the refunds out by hand every Monday, which takes them an hour.", "The column should stand right after the sales, with the same number format.", "A refund of a sale from an earlier week belongs to the week it was paid back in.", "Old exports stay as they are; only new ones get the column."].map(t => `- ${t}`), "", "Tell me when the first export with it is ready, and show me one line of it.", "", "One more thing: the file name keeps its date, since the import reads it. If the column makes the file too wide for the preview on the export page, leave the preview as it is and say so. Don't change the other exports."].join("\n");

async function shots({ shoot: shootAny, call, home, cli }) {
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
  const target = (await call("follow.list", {})).workspaces.find(w => w.mainAgentId && w.mainAgentId !== assistant.agentId);
  const send = async text => (await call("follow.overseer-act", { agentId: assistant.agentId, tool: "send_to_agent", args: { agentId: target.mainAgentId, text, dry_run: true } })).planId;
  const display = async values => (await call("follow.agent-act", { agentId: assistant.agentId, tool: "set_display", args: { values } })).planId;
  const CARDS = [
    { name: "message-short", title: "Who adds the refunds column?", option: /^Send this to/, plan: () => send(SHORT), other: "Nobody for now" },
    { name: "message-long", title: "Pass on what people said about refunds?", option: /^Send this to/, plan: () => send(LONG), other: "Not now" },
    { name: "settings", title: "Show Home by project, newest first?", option: /^Change \d settings/, plan: () => display({ home_sort: "recent", home_view: { grouping: "project" }, enable_catch_up_sidebar_row: false }), other: "Leave it as it is" },
    // Pressed, and Follow-up stopped while it was being sent: the worker makes the card that says so.
    { name: "nobody-knows", title: "Ask for one line of the export?", option: /^Again: Send this to/, plan: () => send(SHORT), other: "Not now", cutOff: true },
  ];
  const state = join(home, "plugin-data", "follow-up", "state.json"), asked = async title => (JSON.parse(await read(state) || "{}").assistant?.questions ?? []).find(q => q.title === title);
  const cutOff = async title => {
    // What the Assistant is told next is only read, not answered with the same card.
    const scripts = JSON.parse(await read(file)); scripts[`agent:${assistant.agentId}`] = [{ item: { type: "assistant_message", text: "I see it." } }];
    await fs.writeFile(file, JSON.stringify(scripts));
    const shown = (await call("follow.overseer-status", {})).asks.find(q => q.title === title);
    await call("follow.answer-question", { workspaceId: "assistant", questionId: shown.id, choice: "A", action: "send", starts: shown.options[0].starts, whole: true });
    await until("the message is sent", async () => (await asked(title)).acts?.every(a => a.state === "spent"), { tries: 240, every: 250 });
    await cli("plugin", "disable", "follow-up");
    const all = JSON.parse(await read(state)), q = all.assistant.questions.find(q => q.title === title);
    q.acts = q.acts.map(a => ({ ...a, state: "begun", outcome: undefined })); q.answer.delivery = { ...q.answer.delivery, state: "queued", reason: null };
    await fs.writeFile(state, JSON.stringify(all));
    await cli("plugin", "enable", "follow-up").catch(e => { if (!/DAEMON_REQUEST_TIMEOUT/.test(`${e?.stdout ?? ""}${e?.message ?? ""}`)) throw e; });
    await until("the card that says nobody knows", async () => /Nobody knows whether this was done/.test(await read(state)), { tries: 240, every: 250 });
    // The harness clock crawls, and the message queue waits a few seconds before it sends. The turn that hears of the card draws it in the chat.
    const c = JSON.parse(await read(kit.clockFile));
    await kit.setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + 60_000);
    await until("the turn that hears of it", async () => (await read(join(home, `fixture-history-${assistant.agentId}.jsonl`))).includes("I see it."), { tries: 480, every: 250 });
  };
  const DEVICES = [["desktop", DESKTOP], ["phone", PHONE]];
  for (const card of CARDS) {
    const approves = [await card.plan()];
    await turn(`Next: ${card.name}`, [{ rpc: "follow.needs-you", input: { kind: "decision", ask: card.title, decisions: [{ question: card.title, recommend: 0, options: [{ label: "Yes", approves }, { label: card.other }] }] } }], card.title);
    if (card.cutOff) await cutOff(card.title);
    for (const [size, vp] of DEVICES) for (const theme of card.name === "message-short" ? ["light", "dark"] : ["light"]) {
      const name = `card-acts-${card.name}-${size}-${theme}`;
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
        const option = page.getByText(card.option).filter({ visible: true }).last();
        await option.waitFor({ timeout: 60_000 }); await option.click(); await page.waitForTimeout(800);
        const last = { "message-short": /keep the totals as they are/, "message-long": /Don't change the other exports/, "nobody-knows": /keep the totals as they are/, settings: /Home sort: recent/ }[card.name];
        const words = page.getByText(last).filter({ visible: true }).last();
        await words.waitFor({ timeout: 20_000 }); await words.scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
        if (card.name !== "settings" && await words.evaluate(e => getComputedStyle(e).webkitLineClamp !== "none" || e.scrollHeight > e.clientHeight + 1)) throw new Error(`${name}: the message is cut`);
        if (!await page.getByRole("button", { name: /^(Start it|Do it)/ }).filter({ visible: true }).count()) throw new Error(`${name}: no Do it`);
        if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
        log(`card-acts: ${name}`);
      }, { noWide: true, init });
    }
    // Its answer closes it, so the next card stands alone.
    const { asks } = await call("follow.overseer-status", {});
    for (const q of asks.filter(q => !q.answer && !q.closed)) await call("follow.answer-question", { workspaceId: "assistant", questionId: q.id, choice: "B", action: "send" });
  }
}
