// --only step-setting: the card of an agent that asks to let agents do more on pull requests by themselves (a-pr-step-needs-permission).
// Its title names the steps in short, its text says each in full, and its press says that the setting stays. The card and Home's row,
// at 2560 and on a phone, dark and light; then pressed, and the setting is saved. All data invented.
import { cardOption } from "../ui-question-card.mjs";
import { homeUrl } from "../ui-home.mjs";

let kit;
const TITLE = "Tidy the review queue", PROMPT = "Tidy the review queue.", ASKS = "Let agents comment, close and answer reviews in example/app?", STAYS = "Stays until you change it in Settings.";

export default {
  names: ["step-setting"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  states: () => [{ key: "step-setting", title: TITLE, minute: 202, prompt: PROMPT, steps: [{ rpc: "follow.enroll", input: { goal: "Tidy the review queue" } }, { item: { type: "assistant_message", text: "Three pull requests wait for an answer." } }] }],
  run: ctx => shots(ctx),
};

async function shots({ shoot, call, seeded }) {
  const { PHONE, log, openHome, until, ORIGIN, SERVER_ID } = kit, ws = seeded.workspaces.find(w => w.key === "step-setting"), visible = l => l.filter({ visible: true }).first();
  const init = () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } };
  const act = args => call("follow.agent-act", { agentId: ws.agentId, tool: "set_pr_workflow", args });
  const dry = await act({ repo: "example/app", steps: { comment: "agent", close: "agent", reply: "agent" } }), asked = await act({ confirm: true, planId: dry.planId });
  if (asked.ran !== false || !asked.card) throw new Error(`step-setting: no card, or it ran: ${JSON.stringify({ dry, asked })}`);
  const yes = page => page.getByRole("radio", { name: /^A\. Do it/ });
  /** The card by its own link, as a message has it. */
  const card = async (page, viewport) => {
    await openHome(page); await page.setViewportSize(viewport);
    await page.goto(`${homeUrl(ORIGIN, SERVER_ID)}?${new URLSearchParams({ "param.item": `ws:${ws.workspaceId}`, "param.question": asked.card })}`);
    await visible(yes(page)).waitFor({ timeout: 60_000 }); await page.waitForTimeout(1200);
  };
  for (const [size, viewport] of [["2560", { width: 2560, height: 1440 }], ["phone", PHONE]]) for (const theme of ["dark", "light"]) {
    await shoot(`step-setting-card-${size}-${theme}`, viewport, theme, async page => {
      await card(page, viewport);
      await visible(page.getByText(ASKS, { exact: false })).waitFor({ timeout: 30_000 }); await visible(page.getByText(STAYS, { exact: false })).waitFor({ timeout: 30_000 });
      if (await page.getByText("Only this, once", { exact: false }).filter({ visible: true }).count()) throw new Error("step-setting: a setting isn't for once");
      await page.waitForTimeout(1200); log(`step-setting: card ${size}: ${JSON.stringify(await visible(page.getByText(ASKS, { exact: false })).boundingBox())}`);
    }, { noWide: true, init });
    await shoot(`step-setting-row-${size}-${theme}`, viewport, theme, async page => {
      await page.setViewportSize(viewport); await openHome(page); const says = visible(page.getByText(ASKS, { exact: false }));
      await says.waitFor({ timeout: 30_000 }); await says.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(1200);
    }, { noWide: true, init });
  }
  const steps = async () => { const v = await call("follow.pr-workflow", {}), row = v.repos.find(r => r.repo === "example/app"); return v.workflows.find(w => w.id === row?.workflow)?.steps ?? {}; };
  if ((await steps()).comment === "agent") throw new Error("step-setting: saved before the press");
  await shoot("step-setting-pressed", PHONE, "dark", async page => {
    await card(page, PHONE); await cardOption(page, "A", "Do it").click(); await visible(page.getByRole("button", { name: /^Do it/ })).click();
    await until("step-setting: the press saved it", async () => { const s = await steps(); return s.comment === "agent" && s.close === "agent" && s.reply === "agent"; }, { tries: 200, every: 300 });
    await page.waitForTimeout(1400);
  }, { noWide: true, init });
}
