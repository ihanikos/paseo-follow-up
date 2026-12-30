// --only answers-card (answers-wait-on-one-card, docs/prs.md#answers-on-review-comments): an agent answered four review
// comments with pr_reply and pr_resolve, and its turn ended. The one card in the workspace, with every answer whole before
// the press, on a desktop at 2560 and on a phone; then the card after a press that couldn't send all of them. Data invented.
import { openQuestion, cardOption } from "../ui-question-card.mjs";

let kit;
export default {
  names: ["answers-card"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ctx => shots(ctx),
};

const KEY = "example/app#142", AT_2560 = { width: 2560, height: 1300 };
const THREADS = [
  ["PRRT_n1", "src/billing/retry.ts", 41, "ravi", "Should a card_declined retry at all? The bank already said no.", "Only soft declines retry now. A hard decline goes straight to dunning, and the two lists have names: `SOFT_DECLINES` and `HARD_DECLINES`.\n\nThere is a test for one code of each."],
  ["PRRT_n2", "src/billing/backoff.ts", 12, "ravi", "Cap the delay at a day?", "Capped at 24 hours, in `MAX_DELAY_MS`."],
  ["PRRT_n3", "src/billing/dunning.ts", 77, "kofi", "This sends the email twice if the job runs again.", "The email is recorded before it is sent now, so a second run finds it and stops."],
  ["PRRT_n4", "docs/billing.md", 9, "kofi", "The old number of retries is still in here.", "Fixed: five, as in the code."],
];

async function shots({ shoot: shootAny, call, seeded, cli }) {
  const { PHONE, WORKSPACES, PRS_THREADS, openChat, openHome, until, log } = kit;
  const init = () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } };
  const billing = seeded.workspaces.find(w => w.key === "billing"), spec = WORKSPACES.find(w => w.key === "billing");
  const now = Date.now();
  PRS_THREADS.set(142, THREADS.map(([id, path, line, login, body], i) => ({ id, path, line, isResolved: false, isOutdated: false, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true,
    comments: [{ id: `${id}_c`, body, createdAt: new Date(now - (i + 2) * 3_600_000).toISOString(), url: `https://github.com/example/app/pull/142#discussion_${id}`, author: { login } }] })));
  const act = async (tool, args) => {
    const dry = await call("follow.agent-act", { agentId: billing.agentId, tool, args });
    const out = await call("follow.agent-act", { agentId: billing.agentId, tool, args: { ...args, confirm: true, planId: dry.planId } });
    if (!out.prepared) throw new Error(`answers-card: ${tool} prepared nothing: ${JSON.stringify(out)}`);
  };
  for (const [id, , , , , answer] of THREADS) { await act("pr_reply", { key: KEY, thread: id, body: answer }); if (id !== "PRRT_n3") await act("pr_resolve", { key: KEY, thread: id }); }
  const cards = async () => ((await call("follow.list", {})).workspaces.find(w => w.id === billing.workspaceId)?.questions ?? []).filter(q => !q.answer && !q.closed && /example\/app#142/.test(q.title));
  if ((await cards()).length) throw new Error("answers-card: a card before the turn ended");
  await cli("send", billing.agentId, "The review comments are fixed and pushed.", "--no-wait");
  await until("the card at the end of the turn", async () => (await cards()).length === 1, { tries: 240, every: 500 });
  const open = async (page, vp, q, probe) => {
    await openChat(page, spec.title, spec.prompt);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    await page.setViewportSize(vp); await page.waitForTimeout(800);
    await openQuestion(page, q.id, probe(page));
  };
  const whole = async (page, name, words) => {
    for (const text of words) {
      const line = page.getByText(text, { exact: false }).filter({ visible: true }).last();
      await line.waitFor({ timeout: 20_000 });
      if (await line.evaluate(e => getComputedStyle(e).webkitLineClamp !== "none" || e.scrollHeight > e.clientHeight + 1)) throw new Error(`${name}: an answer is cut`);
    }
    if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
  };
  const shotsOf = async (state, label, pick, q, words) => {
    // By its own words: the workspace's other question has an option A too.
    const own = page => cardOption(page, "A", label);
    for (const [size, vp] of [["2560", AT_2560], ["phone", PHONE]]) await shootAny(`answers-card-${state}-${size}`, vp, "light", async page => {
      const name = `answers-card-${state}-${size}`;
      await open(page, vp, q, own);
      if (pick) { await own(page).click(); await page.waitForTimeout(800); }
      await whole(page, name, words);
      await (pick ? own(page) : page.getByText(words[0], { exact: false }).filter({ visible: true }).last()).evaluate((e, block) => e.scrollIntoView({ block }), pick ? "start" : "center"); await page.waitForTimeout(400);
      log(`${name}: ok`);
    }, { noWide: true, init });
  };
  // Its row on Home: beside the buttons it says for which pull request, and how many.
  const rowOf = async (state, q) => {
    for (const [size, vp] of [["2560", AT_2560], ["phone", PHONE]]) await shootAny(`answers-card-${state}-row-${size}`, vp, "light", async page => {
      const name = `answers-card-${state}-row-${size}`;
      await page.setViewportSize(vp); await openHome(page);
      const says = page.getByText(q.title).filter({ visible: true }).first();
      await says.waitFor({ timeout: 30_000 }); await page.waitForTimeout(1500);
      log(`${name}: ok ${JSON.stringify(await says.boundingBox())}`);
    }, { noWide: true, init });
  };
  const [q] = await cards();
  log(`answers-card: "${q.title}"`);
  await shotsOf("ready", "Send them", true, q, ["Only soft declines retry now.", "There is a test for one code of each.", "a second run finds it and stops.", "Fixed: five, as in the code."]);
  await call("follow.dismiss-question", { workspaceId: billing.workspaceId, questionId: "Q1" });
  await rowOf("ready", q);
  // Somebody writes in one thread and another is resolved before the press: the rest goes, and the next card says why.
  PRS_THREADS.get(142)[1].comments.push({ id: "PRRC_late", body: "A week is fine too.", createdAt: new Date().toISOString(), url: "https://github.com/example/app/pull/142#discussion_late", author: { login: "ravi" } });
  PRS_THREADS.get(142)[3].isResolved = true;
  await call("follow.answer-question", { workspaceId: billing.workspaceId, questionId: q.id, choice: "A", action: "send", starts: q.options[0].starts, whole: true });
  await until("the card that says what wasn't sent", async () => { const now = await cards(); return now.length === 1 && now[0].id !== q.id; }, { tries: 240, every: 500 });
  const sent = PRS_THREADS.get(142).map(t => t.comments.length);
  if (sent.join() !== "2,2,2,1") throw new Error(`answers-card: comments per thread ${sent.join()}; the next card says: ${(await cards())[0]?.background}`);
  const [after] = await cards();
  await shotsOf("not-all", "OK", false, after, ["Somebody wrote in the thread after it was prepared."]);
  await rowOf("not-all", after);
}
