// --only their-words: what the developer types in a box Follow-up draws lets the agent take that step, in the real app
// (only-their-message-counts). One reply each from Home's open row, a question on the workspace's own page (phone) and the
// Assistant's page. Before it the agent's step is refused; after it the same step runs, once. All data invented.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openQuestion } from "../ui-question-card.mjs";
import { openHomeRow } from "../ui-home.mjs";

let kit;
// The one the fake Pull requests page lists (scripts/screenshots.mjs).
const N = 2201, KEY = `example/app#${N}`, TITLE = "Menu export in batches", PROMPT = "Write the menu export in batches.";
const PEOPLE = { "rin-q": "Rin Quill", "dana-l": "Dana Lee", "lee-m": "Lee Moss", "kai-dev": "Kai Doe" };

export default {
  names: ["their-words"],
  review: true,
  traits: ["prs-api", "overseer-provider"],
  init: k => { kit = k; },
  pulls: () => ({ [N]: { title: "Write the menu export in batches", head: `7d1e${N}b`, state: "OPEN", author: "kai-dev", labels: ["billing"], assignees: [], checks: [] } }),
  states: () => [{ key: "their-words", title: TITLE, minute: 204, prompt: PROMPT, steps: [{ rpc: "follow.enroll", input: { goal: "Menu export in batches" } }, { item: { type: "assistant_message", text: "The batches are in." } },
    { rpc: "follow.ask-question", input: { title: "Batch size", question: "How many rows should one batch hold?", options: [{ letter: "A", label: "One hundred" }, { letter: "B", label: "Five hundred" }], recommend: "A" } }] }],
  run: ctx => shots(ctx),
};

async function shots({ shoot, call, home, seeded }) {
  const { DESKTOP, PHONE, PRS_FIXTURE, log, openChat, openHome, until } = kit;
  const ws = seeded.workspaces.find(w => w.key === "their-words"), visible = l => l.filter({ visible: true }).first();
  const kept = () => JSON.parse(readFileSync(join(home, "gh-fixture.json"), "utf8"))[N];
  PRS_FIXTURE.assigned = n => n === N ? (kept().assignees ?? []).map(login => ({ login, name: PEOPLE[login] })) : null;
  PRS_FIXTURE.rest = path => /\/collaborators\?/.test(path) ? Object.keys(PEOPLE).map(login => ({ login, type: "User" })) : null;
  await call("follow.pr-inbox", { fresh: true, wait: true });
  const assistant = (await call("follow.overseer-start", {})).agentId;
  const step = async (agentId, who) => {
    const act = more => call("follow.agent-act", { agentId, tool: "pr_batch", args: { action: "add_assignees", keys: [KEY], assignees: [who], ...more } });
    const dry = await act({});
    return await act({ confirm: true, planId: dry.planId });
  };
  /** Refused, then the same words typed in the box, then it runs once. */
  const typed = async (page, box, where, agentId, who, words) => {
    const before = await step(agentId, who);
    if (before.ran !== false || kept().assignees.includes(who)) throw new Error(`their-words: ${where} ran before they said it: ${JSON.stringify(before)}`);
    await box.click(); await box.fill(words); await page.waitForTimeout(400);
    await page.screenshot({ path: join(kit.out ?? home, `${where}-typed.png`) }).catch(() => undefined);
    await visible(page.getByRole("button", { name: "Send", exact: true })).click();
    await until(`${where} sent`, async () => await box.inputValue().catch(() => "") === "", { tries: 80, every: 250 });
    let after;
    await until(`${where} counts`, async () => { after = await step(agentId, who); return after.ran !== false; }, { tries: 40, every: 500 }).catch(() => { throw new Error(`their-words: ${where} didn't count: ${JSON.stringify(after)}`); });
    if (!kept().assignees.includes(who)) throw new Error(`their-words: ${where}: ${JSON.stringify(after)}`);
    const again = await step(agentId, who).catch(e => ({ ran: false, why: String(e) }));
    log(`their-words: ${where}: refused, then typed, then ran; ${JSON.stringify(kept().assignees)}, ${kept().writes} writes; again: ${JSON.stringify(again).slice(0, 300)}`);
    await page.waitForTimeout(1200);
  };
  const init = () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } };
  await shoot("their-words-home", DESKTOP, "light", async page => {
    await openHome(page); await openHomeRow(page, TITLE); await page.waitForTimeout(1500);
    await typed(page, visible(page.getByLabel(/^Reply to /)), "home", ws.agentId, "rin-q", "Assign rin-q to it");
  }, { noWide: true, init });
  await shoot("their-words-workspace", PHONE, "light", async page => {
    await openChat(page, TITLE, PROMPT);
    await page.getByRole("button", { name: "Follow-up", exact: true }).filter({ visible: true }).last().click(); await page.waitForTimeout(1500);
    await page.setViewportSize(PHONE); await page.waitForTimeout(1500);
    const reply = page.getByRole("button", { name: "Reply to the agent that asked Q1" });
    await openQuestion(page, "Q1", reply);
    await visible(reply).click();
    await typed(page, visible(page.getByLabel(/^Reply to /).and(page.locator("textarea, input"))), "workspace", ws.agentId, "dana-l", "Assign dana-l to it");
  }, { noWide: true, init });
  await shoot("their-words-assistant", DESKTOP, "light", async page => {
    await openHome(page);
    await visible(page.getByRole("button", { name: /^Assistant\. / })).click(); await page.waitForTimeout(1500);
    await typed(page, visible(page.getByLabel("Reply to the Assistant")), "assistant", assistant, "lee-m", `Assign lee-m to ${KEY}`);
  }, { noWide: true, init });
}
