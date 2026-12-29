// --only pr-steps: what agents may do on the developer's pull requests without asking (a-pr-step-needs-permission).
// Settings → Pull requests → one workflow: as it comes (closed, nothing chosen), then open with reviewers on, and with No
// review. The card of a step with its third, quieter answer. New on an own pull request with open comments: the switch
// that allows replies, off and on. The Codex line, and "Always" pressed on the workspace's page and from Home. 2560 and the phone; checks: no sideways scroll. All data invented. Writes pr-steps.json with where to look.
import * as fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homeUrl, openHomeRow, topmost } from "../ui-home.mjs";

let kit;
export default {
  names: ["pr-steps"],
  review: true,
  traits: ["prs-api", "git-projects"],
  init: k => { kit = k; },
  // The two that "Always" asks a review on, as the fake GitHub takes them.
  pulls: () => Object.fromEntries([[330, "example/web", "Empty state for the invoices list"], [2205, "example/app", "Cache the plan lookup per request"]]
    .map(([n, repo, title]) => [n, { repo, title, head: `7d1e${n}a`, state: "OPEN", author: "kai-dev", reviewers: [], checks: [] }])),
  run: ctx => shots(ctx),
};

async function shots({ shoot: shootAny, call, out, home }) {
  const { PHONE, fail, openHome, openSettingsAt, openSettingsRow, openSettingsFold, ORIGIN, SERVER_ID, until } = kit;
  const BIG = { width: 2560, height: 1440 }, SIZES = [["2560", BIG], ["phone", PHONE]], results = [];
  const init = () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } };
  const vis = l => l.filter({ visible: true }).first();
  /** Every shot: draws, waits for its words, and notes the box of each one a person should look at. */
  const each = async (name, look, drive, themes = ["dark"], more = {}) => {
    for (const [size, vp] of SIZES) for (const theme of size === "2560" ? themes : themes.slice(0, 1)) {
      const shot = `pr-steps-${name}-${size}-${theme}`;
      await shootAny(shot, vp, theme, async page => {
        await drive(page, vp);
        const boxes = [];
        for (const [i, words] of look.entries()) {
          const at = vis(typeof words !== "function" ? page.getByText(words, { exact: true }) : words(page));
          await at.waitFor({ timeout: 60_000 }); if (!i) { await at.scrollIntoViewIfNeeded(); await page.waitForTimeout(600); }
        }
        for (const words of look) boxes.push(await vis(typeof words !== "function" ? page.getByText(words, { exact: true }) : words(page)).boundingBox());
        results.push({ shot, boxes, ok: !await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1) });
      }, { noWide: true, init, ...more });
    }
  };
  const settings = (workflow, open) => async (page, vp) => {
    await openSettingsAt(page, "prs", vp);
    if (vp !== PHONE) await page.setViewportSize(vp);
    await openSettingsFold(page, /^Ways to ship/); await openSettingsRow(page, workflow);
    if (open) await openSettingsFold(page, /^Agents on their own/);
    await page.waitForTimeout(600);
    // As tall as the page's own scroller, so nothing is below the frame.
    const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter(el => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el => el.scrollHeight - el.clientHeight), 0));
    await page.setViewportSize({ width: vp.width, height: Math.min(vp.height + tall + 40, 5000) }); await page.waitForTimeout(600);
  };
  const ON = "Agents on their own", script = "Follow-up can't see a step inside a script that an agent runs.";
  await each("settings", ["Review comments", page => page.getByRole("button", { name: `${ON}: nothing` }), script], settings("Team review", false), ["dark", "light"]);

  // The card, before the setting is on: the agent of a followed workspace asks for a review on the developer's own pull request.
  await call("follow.save-reviewers", { repo: null, reviewers: [{ login: "dana-l", name: "Dana Lee" }] });
  const view = await call("follow.pr-inbox", { fresh: true, wait: true });
  for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
  const ws = (await call("follow.list", {})).workspaces.find(w => w.mainAgentId && w.enable_tracking !== false && !w.archived && !w.questions?.length);
  const act = args => call("follow.agent-act", { agentId: ws.mainAgentId, tool: "pr_batch", args });
  const batch = { action: "add_reviewers", keys: ["example/web#330"], reviewers: ["dana-l"] }, dry = await act(batch), asked = await act({ ...batch, confirm: true, planId: dry.planId });
  if (!asked.card) throw new Error(`no card: ${JSON.stringify(asked)}`);
  const always = page => page.getByRole("radio", { name: /^C\. Always in this repository/ });
  const card = async (page, vp) => {
    await openHome(page); await page.setViewportSize(vp);
    await page.goto(`${homeUrl(ORIGIN, SERVER_ID)}?${new URLSearchParams({ "param.item": `ws:${ws.id}`, "param.question": asked.card })}`);
    await vis(always(page)).waitFor({ timeout: 60_000 }); await page.waitForTimeout(1200);
  };
  await each("card", [always], card, ["dark", "light"]);
  const rowSays = page => page.getByText("Ask Dana Lee (dana-l) to review example/web#330?");
  // Home's row, on which the same card stands: beside its buttons, what a press does and on what.
  await each("row", [rowSays], async (page, vp) => {
    await openHome(page); await page.setViewportSize(vp); await page.waitForTimeout(1500);
    // In the middle of a phone, so its buttons are in the picture too.
    await vis(rowSays(page)).evaluate(el => el.scrollIntoView({ block: "center" }));
  }, ["dark", "light"]);

  await call("follow.set-pr-workflow", { edit: { workflow: "team-review", steps: { reviewers: "agent" } } });
  await each("settings-open", [page => page.getByRole("button", { name: `${ON}: reviewers` }), "Mark it ready for review", "Close or reopen it"], settings("Team review", true), ["dark", "light"]);
  await each("settings-no-review", [page => page.getByRole("button", { name: /^Agents on their own: ready for review/ }), "Labels come with No review. On: assignees too."], settings("Agent merges", true));

  // Codex with its hook not reviewed yet: no host sends that here, so this one reply says it.
  const unguarded = v => { if (!v || typeof v !== "object") return; if (Array.isArray(v.workflows) && v.gt && v.rule) v.codexUnguarded = true; for (const x of Object.values(v)) unguarded(x); };
  const codex = ws => { const server = ws.connectToServer(); ws.onMessage(m => server.send(m)); server.onMessage(m => {
    if (typeof m !== "string" || !m.includes('"workflows"')) return ws.send(m);
    const v = JSON.parse(m); unguarded(v); ws.send(JSON.stringify(v)); }); };
  await each("settings-codex", ["Codex agents aren't held to this yet. In Codex, type /hooks and approve Follow-up's hook."], settings("Team review", true), ["dark"], { ws: codex });

  const tick = page => page.getByRole("switch", { name: "Reply to them too" });
  const form = on => async (page, vp) => {
    await openHome(page); await page.setViewportSize(vp);
    await page.goto(`${ORIGIN.replace(/\/$/, "")}/h/${SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ "param.item": "example/app#2201", "param.n": String(Date.now()) })}`);
    const send = vis(page.getByRole("button", { name: "Send to an agent" })); await send.waitFor({ timeout: 60_000 }); await page.waitForTimeout(1000); await send.click();
    // On the phone what a start does is one tap further, on the row's own page.
    if (vp === PHONE) await vis(page.getByRole("button", { name: /^Pasted: / })).click();
    await vis(tick(page)).waitFor({ timeout: 60_000 }); if (on) await vis(tick(page)).click();
    // To the form's end, where its own space is, above the bar.
    if (vp === PHONE) await page.evaluate(() => { for (const el of document.querySelectorAll("*")) if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(1000);
  };
  await each("new", [/^The agent may answer and resolve the review comments/, tick], form(false), ["dark", "light"]);
  await each("new-on", [/^The agent may answer and resolve the review comments/, tick], form(true));

  // "Always" pressed as a person does: on the workspace's page, and from Home's list. Each does its step once and says so.
  await call("follow.set-pr-workflow", { edit: { workflow: "team-review", steps: { reviewers: "ask" } } });
  const asksFor = async () => (await call("follow.get", { workspaceId: ws.id })).workspace.questions;
  const reviewers = n => JSON.parse(readFileSync(join(home, "gh-fixture.json"), "utf8"))[n].reviewers;
  const isOpenCard = x => !x.answer && !x.closed;
  const press = async (name, vp, repo, n, id, open) => {
    let drawn = false;
    await shootAny(`pr-steps-${name}`, vp, "dark", async page => {
      drawn = true; await open(page, vp);
      await vis(page.getByTestId("follow-up-ask-send")).click();
      await vis(page.getByText(`From now on agents ask people you saved for reviews by themselves in ${repo}.`)).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(250); await shootAny.now(`pr-steps-${name}-says-so`, page, "dark"); // the toast closes before a settled frame
      await until(`${repo}#${n} is asked for a review`, async () => reviewers(n).includes("dana-l"), { tries: 120, every: 250 });
      await page.waitForTimeout(1500);
    }, { noWide: true, init });
    if (!drawn) return; // left out by --shot
    const q = (await asksFor()).find(x => x.id === id);
    if (q?.answer?.choice !== "C") throw new Error(`${name}: ${id} isn't answered: ${JSON.stringify(q?.answer)}`);
    if ((await asksFor()).some(x => isOpenCard(x))) throw new Error(`${name}: a card says it didn't happen: ${JSON.stringify((await asksFor()).filter(isOpenCard).map(x => [x.title, x.question]))}`);
    // Its own way to ship, or one that already said the same.
    const view = await call("follow.pr-workflow", {}), row = view.repos.find(r => r.repo === repo), ship = view.workflows.find(w => w.id === row?.workflow);
    if (row?.workflowFrom !== "repo" || ship?.steps?.reviewers !== "agent" || view.workflows.find(w => w.id === "team-review").steps.reviewers === "agent") throw new Error(`${name}: not saved for ${repo} alone: ${JSON.stringify({ row, ship })}`);
    kit.log(`pr-steps: ${name}: dana-l is asked on ${repo}#${n}; ${repo} uses "${ship.name}" (from the answer for ${ship.answered?.join(", ")})`);
  };
  await press("pressed-page", BIG, "example/web", 330, asked.card, async (page, vp) => { await card(page, vp); await vis(always(page)).click(); });
  const again = { action: "add_reviewers", keys: ["example/app#2205"], reviewers: ["dana-l"] }, plan = await act(again), second = await act({ ...again, confirm: true, planId: plan.planId });
  if (!second.card) throw new Error(`no second card: ${JSON.stringify(second)}`);
  await press("pressed-list", PHONE, "example/app", 2205, second.card, async (page, vp) => {
    // On a wide Home the row has the button. It only opens the card, with that answer picked: nothing is allowed until Do it there.
    await openHome(page); await page.setViewportSize(BIG); await page.waitForTimeout(1200);
    await vis(page.locator("[data-follow-chip]").filter({ hasText: "Always in this repository" })).click();
    await vis(page.getByRole("radio", { name: /^C\. Always in this repository/, checked: true })).waitFor({ timeout: 30_000 }); await page.waitForTimeout(1200);
    if (reviewers(2205).length) throw new Error("the row's button did the step by itself");
    // A phone's row has no room for it: the row opens the card.
    await openHome(page); await page.setViewportSize(vp); await page.waitForTimeout(1200);
    await openHomeRow(page, ws.title); await (await topmost(always(page))).click(); await page.waitForTimeout(800);
  });

  // Both answers say the same, so both repositories use one way to ship, and it names them.
  await each("settings-answered", [/From your answer for example\/web and example\/app/], async (page, vp) => {
    await openSettingsAt(page, "prs", vp); if (vp !== PHONE) await page.setViewportSize(vp);
    await openSettingsFold(page, /^Ways to ship/); await page.waitForTimeout(600);
  });

  await fs.writeFile(join(out, "pr-steps.json"), JSON.stringify(results, null, 2));
  if (results.some(r => !r.ok)) fail?.(`pr-steps: ${JSON.stringify(results.filter(r => !r.ok))}`);
}
