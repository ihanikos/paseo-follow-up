// --only step-card: an agent's step on a pull request that nothing lets it take, pressed in the real app (a-card-is-sent-as-it-can-be-pressed).
// The gate refuses the call and makes the card in the agent's workspace. One is pressed on the workspace's own page, one in Home's
// list; each assigns its person on the fake GitHub once. Home's row says what the press does, at 2560 and on a phone. Then the row of a merge
// the Assistant asked for, which is Done by hand, and the Pull requests page's row of a merge an agent stopped, with why. All data invented.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cardOption, openQuestion } from "../ui-question-card.mjs";
import { openHomeRow } from "../ui-home.mjs";
import { waitUntil } from "../harness.mjs";

let kit;
const N = 2201, KEY = `example/app#${N}`, TITLE = "Audit log in batches", PROMPT = "Write the audit log in batches.";
const PEOPLE = { "rin-q": "Rin Quill", "dana-l": "Dana Lee", "kai-dev": "Kai Doe" };

export default {
  names: ["step-card"],
  review: true,
  traits: ["prs-api", "overseer-provider"],
  init: k => { kit = k; },
  pulls: () => ({ [N]: { title: "Write the audit log in batches", head: `7d1e${N}a`, state: "OPEN", author: "kai-dev", labels: ["billing"], assignees: [], checks: [] },
    327: { repo: "example/web", title: "Bump the date picker", head: "7d1e327a", state: "OPEN", author: "kai-dev", auto: true, approved: true, checks: [] } }),
  states: () => [{ key: "step-card", title: TITLE, minute: 202, prompt: PROMPT, steps: [{ rpc: "follow.enroll", input: { goal: "Audit log in batches" } }, { item: { type: "assistant_message", text: "The batches are in." } }] }],
  run: ctx => shots(ctx),
};

async function shots({ shoot, call, home, seeded }) {
  const { DESKTOP, PHONE, PRS_FIXTURE, log, openChat, openHome } = kit;
  const ws = seeded.workspaces.find(w => w.key === "step-card"), visible = l => l.filter({ visible: true }).first();
  const kept = () => JSON.parse(readFileSync(join(home, "gh-fixture.json"), "utf8"))[N];
  PRS_FIXTURE.assigned = n => n === N ? (kept().assignees ?? []).map(login => ({ login, name: PEOPLE[login] })) : null;
  PRS_FIXTURE.rest = path => /\/collaborators\?/.test(path) ? Object.keys(PEOPLE).map(login => ({ login, type: "User" })) : null;
  await call("follow.pr-inbox", { fresh: true, wait: true });
  /** What the worker kept of the press: nothing until it is over. */
  const outcome = id => { try { return JSON.parse(readFileSync(join(home, "plugin-data", "follow-up", "state.json"), "utf8")).workspaces.find(w => w.id === ws.workspaceId).questions.find(q => q.id === id).acts.map(a => a.outcome ?? "").join(""); } catch { return ""; } };
  const refused = async who => {
    const act = more => call("follow.agent-act", { agentId: ws.agentId, tool: "pr_batch", args: { action: "add_assignees", keys: [KEY], assignees: [who], ...more } });
    const dry = await act({}), said = await act({ confirm: true, planId: dry.planId });
    if (said.ran !== false || !said.card || kept().assignees.includes(who)) throw new Error(`step-card: no card, or it ran: ${JSON.stringify({ dry, said })}`);
    return said.card;
  };
  const press = async (page, id, who, writes) => {
    await openQuestion(page, id, page.getByRole("radio", { name: /^A\. Do it/ }));
    await cardOption(page, "A", "Do it").click();
    await visible(page.getByRole("button", { name: /^Do it/ })).click();
    await waitUntil(`step-card: ${id} ran`, async () => !!outcome(id), { baseMs: 60_000 });
    const now = kept();
    if (!now.assignees.includes(who) || now.writes !== writes) throw new Error(`step-card: ${now.writes} writes, not ${writes}: ${JSON.stringify(now.assignees)}`);
    log(`step-card: ${id} ran once, ${who} is assigned: ${outcome(id)}`);
    await page.waitForTimeout(1500);
  };
  const init = () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } };
  const first = await refused("rin-q");
  // The row beside the buttons says what the press does, also where a narrow one cuts its end.
  for (const [size, viewport] of [["2560", { width: 2560, height: 1440 }], ["phone", PHONE]]) await shoot(`step-card-row-${size}`, viewport, "light", async page => {
    await page.setViewportSize(viewport); await openHome(page); const says = visible(page.getByText(`Assign ${KEY} to rin-q?`)); await says.waitFor({ timeout: 30_000 }); await says.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(1500);
    log(`step-card: row ${size}: ${JSON.stringify(await says.boundingBox())}`);
  }, { noWide: true, init });
  await shoot("step-card-workspace", DESKTOP, "light", async page => {
    await openChat(page, TITLE, PROMPT);
    await page.getByRole("button", { name: "Follow-up", exact: true }).filter({ visible: true }).last().click(); await page.waitForTimeout(2500);
    await press(page, first, "rin-q", 1);
  }, { noWide: true, init });
  const second = await refused("dana-l");
  await shoot("step-card-home", DESKTOP, "light", async page => {
    await openHome(page); await openHomeRow(page, TITLE); await page.waitForTimeout(1500);
    await press(page, second, "dana-l", 2);
  }, { noWide: true, init });
  const both = [["2560", { width: 2560, height: 1440 }], ["phone", PHONE]], centre = l => l.evaluate(el => el.scrollIntoView({ block: "center" }));
  const asked = async (agentId, args) => { const act = more => call("follow.agent-act", { agentId, tool: "pr_batch", args: { ...args, ...more } }), dry = await act({}); return await act({ confirm: true, planId: dry.planId }); };
  const GREEN = "example/app#2205"; // approved and green, so only their word is missing
  const merge = await asked((await call("follow.overseer-start", {})).agentId, { action: "merge", keys: [GREEN] });
  if (merge.ran !== false || !merge.card) throw new Error(`step-card: the Assistant's merge made no card: ${JSON.stringify(merge)}`);
  for (const [size, viewport] of both) await shoot(`step-card-merge-${size}`, viewport, "light", async page => {
    await page.setViewportSize(viewport); await openHome(page); const says = visible(page.getByText(`Merge ${GREEN}`, { exact: false })); await says.waitFor({ timeout: 30_000 }); await centre(says); await page.waitForTimeout(1500);
    log(`step-card: merge ${size}: ${JSON.stringify(await says.boundingBox())}`);
  }, { noWide: true, init });
  // An agent may always stop a merge, and says why.
  const STOPPED = "example/web#327", WHY = "the base branch moved and the import tests fail there.";
  const stop = await asked(ws.agentId, { action: "auto_merge_off", keys: [STOPPED], reason: WHY });
  log(`step-card: stopped: ${JSON.stringify(stop).slice(0, 300)}`);
  if (stop.results?.[0]?.state !== "submitted") throw new Error("step-card: the agent's stop didn't go through");
  // GitHub's list says so too from then on, so the row leaves the folded "Merging and recently merged".
  PRS_FIXTURE.edit = open => { const p = open.find(x => x.number === 327); if (p) p.autoMergeRequest = null; };
  await call("follow.pr-inbox", { fresh: true, wait: true });
  for (const [size, viewport] of both) await shoot(`step-card-stopped-${size}`, viewport, "light", async page => {
    await page.setViewportSize(viewport); await openHome(page); await page.goto(`${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?param.n=${Date.now()}`);
    const says = visible(page.getByText(WHY, { exact: false })); await says.waitFor({ timeout: 60_000 }); await centre(says); await page.waitForTimeout(1500);
    log(`step-card: stopped ${size}: ${JSON.stringify(await says.boundingBox())}`);
  }, { noWide: true, init });
  PRS_FIXTURE.edit = null;
}
