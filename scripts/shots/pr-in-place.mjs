// --only pr-in-place: a specific PR opens beside what the developer was reading, and closing it changes nothing there
// (invariant `a-pr-opens-beside-its-context`), once Display `enable_pr_beside` is on. Off, the default, is shot first: the
// same press goes to the Pull requests page.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { homeRow, openHomeRow, prRowName } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

const PR = 2210, READY = 2243, URL_OF = n => `https://github.com/example/app/pull/${n}`;
const NOTE = ["The delivery worker retries a failed webhook with backoff, and the settings page has to say for how long.",
  "Support asked for three days, because a customer's endpoint can stay down over a weekend.",
  "The queue keeps a delivery for a week, so either choice fits.",
  "Dana's review asks the same question in its second thread, and the pull request changes the queue's dead-letter rule too."].join("\n\n");
const TITLE = "Delivery retry window", PROMPT = "Decide how long failed webhook deliveries retry.";
const CARD = { id: "retry-prs", title: "The retry pull requests", blocks: [{ type: "prs", id: "retry", keys: ["example/app#2215", "example/app#2207"], action: "add_reviewers" }] };
const LONG_TITLE = "Delivery retry checks", LONG_PROMPT = "Check every webhook endpoint against the new retry window.";
const RUN_TITLE = "Replay failed deliveries", RUN_PROMPT = "Replay the deliveries that failed over the weekend.";
const shownCard = callId => ({ item: { type: "tool_call", callId, name: "mcp__paseo__follow_show_card", status: "completed", error: null, detail: { type: "unknown", input: CARD, output: { output: { workspaceId: null, id: CARD.id, shown: true, blocks: 1, bytes: 300, notes: [] } } } } });
/** An endpoint checked: what the agent said, and what it ran, so that no two of the chat's rows are one. */
const step = i => [kit.msg(`Endpoint ${i + 1} answers within its window.`), { item: { type: "tool_call", callId: `ip-long-${i}`, name: "Bash", status: "completed", error: null, detail: { type: "shell", command: `curl -I https://hooks.example/${i + 1}`, output: "HTTP/2 200", exitCode: 0 } } }];

export default {
  names: ["pr-in-place"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  states: () => [
    { key: "ip-window", title: TITLE, minute: 188, prompt: PROMPT, flag: false,
      steps: [kit.rpc("follow.enroll", { goal: "Retry failed deliveries with backoff" }), kit.rpc("follow.register-pr", { repo: "example/app", number: PR, stack: "Webhook retries" }),
        kit.rpc("follow.ask-question", { title: "Retry for 24 or 72 hours?", question: `Failed deliveries retry with backoff. Stop after 24 hours, or keep going for 72? ${URL_OF(2201)} moves other writes to the same queue.`, background: NOTE, pr: `example/app#${PR}`, recommend: "B",
          options: [{ letter: "A", label: "Stop after 24 hours", consequence: "The queue stays short" }, { letter: "B", label: "Keep going for 72 hours", consequence: "Covers a weekend outage" }] }),
        shownCard("ip-card"),
        kit.msg("Opened example/app#2210; one question on the retry window.")] },
    { key: "ip-run", title: RUN_TITLE, minute: 190, prompt: RUN_PROMPT, flag: false,
      steps: [kit.rpc("follow.enroll", { goal: "Replay the failed deliveries" }), kit.msg(`The replay for ${URL_OF(PR)} reads the endpoints from you.`),
        kit.rpc("follow.needs-you", { kind: "action", ask: "Run the replay and type the endpoints", context: `${URL_OF(PR)} adds the replay.`, command: "cat" })] },
    // Longer than what Paseo draws at once (over 100 items, all but its newest 20 to 60), and in two turns, because 0.15
    // always draws the newest turn whole: the card's row, in the first, is one it drops.
    { key: "ip-long", title: LONG_TITLE, minute: 189, prompt: LONG_PROMPT, flag: false,
      earlier: [{ prompt: "Check the oldest webhook endpoints first.", steps: [...Array.from({ length: 60 }, (_, i) => step(i)).flat(), shownCard("ip-long-card"), ...Array.from({ length: 10 }, (_, i) => step(60 + i)).flat(), kit.msg("The oldest endpoints answer in time.")] }],
      steps: [...Array.from({ length: 70 }, (_, i) => step(70 + i)).flat(), kit.msg("The retry pull requests are ready for review.")] },
  ],
  pulls: () => ({
    [READY]: { repo: "example/app", title: "Show the retry limit in the delivery log", state: "OPEN", author: "dana-l", approved: true, reviewed: ["ravi-k"],
      checks: ["test", "lint"].map(name => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion: "SUCCESS" })) },
    [PR]: { repo: "example/app", title: "Retry failed webhook deliveries with backoff", state: "OPEN", author: "dana-l", reviewers: ["ravi-k"],
    checks: ["test", "lint"].map(name => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion: "SUCCESS" })) } }),
  run: ctx => prInPlaceShots(ctx),
};

const visible = l => l.filter({ visible: true }).first();
const panelOf = page => visible(page.getByTestId("follow-up-pr-panel"));
const check = (ok, what) => { if (!ok) throw new Error(what); };

/** What must be the same after the panel closes: where every list is scrolled, the picked row and filter, the note, the draft. */
const place = page => page.evaluate(() => {
  const shown = n => n.getClientRects().length > 0;
  return {
    path: location.pathname,
    scrolls: [...document.querySelectorAll("*")].filter(n => n.scrollTop > 0 && shown(n) && !n.closest('[data-testid="follow-up-pr-panel"]')).map(n => [n.getAttribute("data-testid") ?? n.tagName, Math.round(n.scrollTop)]),
    picked: [...document.querySelectorAll('[aria-selected="true"], [aria-pressed="true"], [aria-current]')].filter(n => shown(n) && !n.closest('[data-testid="follow-up-pr-panel"]')).map(n => n.getAttribute("aria-label") ?? n.innerText),
    drafts: [...document.querySelectorAll("textarea, input")].filter(n => shown(n) && n.value).map(n => n.value),
  };
});

async function prInPlaceShots({ shoot, call, seeded, out }) {
  const { PHONE, actPlanned, openChat, openHome } = kit;
  const results = [];
  const { workspaceId: wid, agentId } = seeded.workspaces.find(w => w.key === "ip-window");
  const questionOpen = async () => (await call("follow.get", { workspaceId: wid })).workspace.questions.some(q => q.title === "Retry for 24 or 72 hours?" && !q.answer && !q.closed);
  const about = page => visible(page.getByRole("link", { name: /#2210/ }).filter({ hasText: "#2210" }));
  const reach = async (page, vp) => {
    await page.setViewportSize(vp); await openHome(page);
    if (vp.width >= 768) {
      // A filtered, scrolled list with the row picked, its note unfolded and a reply half written.
      await visible(page.getByRole("toolbar", { name: "Status", exact: true }).getByRole("button", { name: /need/i })).click();
      await homeRow(page, TITLE);
    }
    await openHomeRow(page, TITLE);
    // The row's own question card, open while the pointer rests on it, covers the pane beside it until the pointer leaves.
    if (vp.width >= 768) { await page.mouse.move(560, 60, { steps: 10 }); await page.waitForTimeout(600); }
    await about(page).waitFor({ timeout: 60_000 });
    const more = visible(page.getByRole("button", { name: /^Show all of Q\d+'s note/ }));
    if (await more.count()) await more.click();
    await page.getByText("dead-letter rule too").filter({ visible: true }).first().waitFor();
    await visible(page.getByText("Something else", { exact: true })).click();
    await visible(page.locator('textarea[aria-label*="nswer"]')).fill("72 hours, but only if");
  };
  const SHORT = { width: 1440, height: 620 };
  const turn = on => actPlanned(call, agentId, "set_display", { values: { enable_pr_beside: on } });

  // As installed: the About link goes to the Pull requests page, whose Back returns.
  await shoot("pr-in-place-default", { width: 1440, height: 900 }, "light", async page => {
    await reach(page, { width: 1440, height: 900 });
    const from = (await place(page)).path;
    await about(page).click(); await visible(page.getByTestId("follow-up-pr-pane")).waitFor({ timeout: 60_000 });
    check((await place(page)).path !== from && !await page.getByTestId("follow-up-pr-panel").count(), "the default opened a panel instead of the Pull requests page");
    await page.goBack(); await about(page).waitFor({ timeout: 30_000 });
    check((await place(page)).path === from, "Back from the page did not return to Home");
    results.push({ shot: "default", ok: true });
  }, { noWide: true });
  await turn(true);

  await shoot("pr-in-place-about", SHORT, "light", async page => {
    page.keepFocus = true;
    await reach(page, SHORT);
    // The list scrolls under the row it opened.
    await page.evaluate(() => { for (const n of document.querySelectorAll("*")) if (n.scrollHeight > n.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(n).overflowY) && n.getClientRects().length) n.scrollTop = 30; });
    await about(page).scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
    const before = await place(page);
    check(before.scrolls.length > 0 && before.drafts.length > 0, `the fixture is not scrolled with a draft: ${JSON.stringify(before)}`);
    await about(page).click(); await page.waitForTimeout(1500);
    const at = await page.evaluate(() => location.pathname);
    check(at === before.path, `About #${PR} left Follow-up Home for ${at}`);
    const panel = panelOf(page);
    await panel.waitFor({ timeout: 10_000 });
    await panel.getByText(`example/app #${PR}`).first().waitFor();
    const [pb, ask] = [await panel.boundingBox(), await visible(page.getByText("Keep going for 72 hours")).boundingBox()];
    check(ask && ask.x + ask.width <= pb.x + 1, `the panel covers the question: ${JSON.stringify({ pb, ask })}`);
    await panel.getByRole("tab", { name: /^Files/ }).click();
    await page.waitForTimeout(600);
    await shoot.now("pr-in-place-open", page, "light");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" }); await page.waitForTimeout(500);
    const after = await place(page);
    check(JSON.stringify(after) === JSON.stringify(before), `closing changed the view:\n${JSON.stringify(before)}\n${JSON.stringify(after)}`);
    check(await page.evaluate(() => /#2210/.test(document.activeElement?.textContent ?? "")), "focus did not return to the About link");
    check(await questionOpen(), "opening the PR answered or dismissed the question");
    results.push({ shot: "about", ok: true, before, after });
  }, { noWide: true });

  // Esc in a card's running terminal is the command's (the shell prints it as ^[), also with its text selected.
  await shoot("pr-in-place-terminal", { width: 1440, height: 900 }, "light", async page => {
    page.keepFocus = true;
    await page.setViewportSize({ width: 1440, height: 900 }); await openHome(page); await openHomeRow(page, RUN_TITLE);
    await visible(page.getByRole("button", { name: "Run", exact: true })).click();
    const field = visible(page.locator('input[aria-label^="Terminal. Typing"]')), heard = async n => { await page.waitForFunction(n => (document.body.innerText.match(/\^\[/g) ?? []).length === n, n, { timeout: 15_000 }); };
    await field.waitFor({ timeout: 45_000 }); await page.waitForTimeout(1500);
    await visible(page.getByRole("link", { name: URL_OF(PR) })).click(); await panelOf(page).waitFor();
    await field.focus(); await page.keyboard.type("hooks "); await page.keyboard.press("Escape"); await heard(1);
    const text = await visible(page.getByText(/^hooks/)).boundingBox();
    await page.mouse.move(text.x + 2, text.y + 8); await page.mouse.down(); await page.mouse.move(text.x + 40, text.y + 8, { steps: 5 }); await page.mouse.up();
    const on = await page.evaluate(() => ({ tag: document.activeElement.tagName, typing: !!document.activeElement.closest('[data-typing="1"]'), selected: String(getSelection()) }));
    check(on.tag === "DIV" && on.typing && on.selected, `the selection did not put the focus in the terminal's box: ${JSON.stringify(on)}`);
    await page.keyboard.press("Escape"); await heard(2);
    check(await panelOf(page).isVisible(), "Esc for the terminal closed the panel");
    await page.getByText("Run the replay and type the endpoints", { exact: true }).filter({ visible: true }).last().click(); await page.keyboard.press("Escape"); await panelOf(page).waitFor({ state: "hidden" });
    await heard(2); results.push({ shot: "terminal", ok: true, on });
    await openHomeRow(page, TITLE); // the shell's prompt names this computer: never in a picture
    await page.waitForFunction(() => !document.body.innerText.includes("^["), null, { timeout: 15_000 });
  }, { noWide: true });

  const box = async l => { const b = await l.boundingBox(); if (!b) throw new Error("not on screen"); return b; };
  const beside = async (page, what, within) => {
    const panel = panelOf(page); await panel.waitFor({ timeout: 15_000 }); await page.waitForTimeout(500);
    check(await page.getByTestId("follow-up-pr-panel").filter({ visible: true }).count() === 1, `${what}: one panel`);
    const p = await box(panel), v = await box(within), vp = page.viewportSize();
    check(p.x + p.width <= v.x + 1 || v.x + v.width <= p.x + 1, `${what}: the panel covers what it was opened from: ${JSON.stringify({ p, v })}`);
    check(p.x >= 0 && p.x + p.width <= vp.width + 1, `${what}: the panel leaves the window: ${JSON.stringify(p)}`);
    return panel;
  };
  const focused = page => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "");
  /** Keys pressed in the panel stay in it: a listener on the document (the view's own keys) hears none of them. */
  const keepsKeys = async (page, what) => {
    check(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="follow-up-pr-panel"]')), `${what}: the focus is not in the panel`);
    await page.evaluate(() => { window.__heard = []; window.__hear = e => window.__heard.push(e.key); document.addEventListener("keydown", window.__hear); });
    for (const key of ["a", "j", "/", "ArrowDown"]) await page.keyboard.press(key);
    const heard = await page.evaluate(() => { document.removeEventListener("keydown", window.__hear); return window.__heard; });
    check(!heard.length, `${what}: the page behind the panel heard ${heard.join(" ")}`);
  };
  const other = page => visible(page.locator(`a[href="${URL_OF(2201)}"]`));
  const WIDE = { width: 1440, height: 900 };

  // Another PR takes the panel's place; Close and the browser's Back both return; the full page is its own action.
  await shoot("pr-in-place-replace", WIDE, "dark", async page => {
    page.keepFocus = true;
    await reach(page, WIDE);
    await about(page).scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
    const before = await place(page);
    await about(page).click(); await panelOf(page).getByText(`example/app #${PR}`).first().waitFor();
    await other(page).click(); await panelOf(page).getByText("example/app #2201").first().waitFor();
    await beside(page, "replaced", other(page));
    await panelOf(page).getByRole("tab", { name: /^Conversation/ }).click(); await page.waitForTimeout(600);
    await shoot.now("pr-in-place-conversation", page, "dark");
    check(!await panelOf(page).getByText(`example/app #${PR}`).count(), "the first PR is still in the panel");
    await panelOf(page).getByRole("button", { name: "Close pull request #2201" }).click();
    await panelOf(page).waitFor({ state: "hidden" }); await page.waitForTimeout(500);
    check(JSON.stringify(await place(page)) === JSON.stringify(before), `Close changed the view:\n${JSON.stringify(before)}\n${JSON.stringify(await place(page))}`);
    await about(page).focus(); await page.keyboard.press("Enter"); await panelOf(page).waitFor();
    await page.goBack(); await panelOf(page).waitFor({ state: "hidden" }); await page.waitForTimeout(500);
    check(JSON.stringify(await place(page)) === JSON.stringify(before), `Back changed the view:\n${JSON.stringify(before)}\n${JSON.stringify(await place(page))}`);
    check(/#2210/.test(await focused(page)), "Back did not return focus to the About link");
    await about(page).click(); await panelOf(page).getByRole("button", { name: "Open full page" }).click();
    await page.waitForFunction(from => location.pathname !== from, before.path, { timeout: 20_000 });
    await visible(page.getByTestId("follow-up-pr-pane")).waitFor({ timeout: 60_000 });
    await page.goBack(); await about(page).waitFor({ timeout: 30_000 });
    check((await place(page)).path === before.path && !await panelOf(page).isVisible(), "Back from the full page did not return to Home");
    await about(page).click(); await panelOf(page).waitFor(); await page.waitForTimeout(1200);
    results.push({ shot: "replace", ok: true });
  }, { noWide: true });

  // Its keys are its own: none reaches the view behind it, and C comments on the text selected in its description.
  await shoot("pr-in-place-keys", WIDE, "light", async page => {
    page.keepFocus = true;
    await reach(page, WIDE);
    await about(page).click(); await panelOf(page).getByText(`example/app #${PR}`).first().waitFor();
    const words = panelOf(page).locator("[data-review-block]").first(); await words.waitFor({ timeout: 30_000 }); await page.waitForTimeout(400);
    await keepsKeys(page, "docked");
    await words.evaluate(n => { const t = document.createTreeWalker(n, NodeFilter.SHOW_TEXT).nextNode(), r = document.createRange(); r.selectNodeContents(t); const at = getSelection(); at.removeAllRanges(); at.addRange(r); });
    await visible(panelOf(page).getByRole("button", { name: /^Comment(?![… ])/ })).waitFor({ timeout: 10_000 });
    await page.keyboard.press("c");
    await visible(panelOf(page).getByRole("textbox", { name: "Your comment" })).waitFor({ timeout: 10_000 });
    check(await questionOpen(), "a key in the panel answered the question behind it");
    // Esc in the comment's field is the field's: the panel stays, and the page behind hears neither its press nor its release.
    await page.evaluate(() => { window.__heard = []; for (const t of ["keydown", "keyup"]) document.addEventListener(t, e => { if (e.key === "Escape") window.__heard.push(t); }); });
    await page.keyboard.press("Escape");
    await panelOf(page).getByRole("textbox", { name: "Your comment" }).waitFor({ state: "hidden" });
    check(await panelOf(page).isVisible(), "Esc in the panel's field closed the panel");
    const heard = await page.evaluate(() => window.__heard); check(!heard.length, `the page behind the panel heard Esc's ${heard.join(" and ")}`);
    results.push({ shot: "keys", ok: true });
  }, { noWide: true });

  // The files' keys work in it as on the Pull requests page: N goes to a thread in the code, and Esc puts away the comment box open on a line before it closes the panel.
  await shoot("pr-in-place-file-keys", WIDE, "light", async page => {
    page.keepFocus = true;
    await reach(page, WIDE);
    await other(page).click(); const panel = panelOf(page); await panel.getByText("example/app #2201").first().waitFor();
    await panel.getByRole("tab", { name: /^Files/ }).click(); await visible(panel.getByRole("radio", { name: /^All/ })).click();
    const line = panel.locator("[data-write] [data-ln] [data-no]").first(); await line.waitFor({ timeout: 30_000 }); await page.waitForTimeout(600);
    const thread = () => page.evaluate(() => document.activeElement?.closest('[data-testid="follow-up-pr-panel"]') ? document.activeElement.closest('[id^="follow-up-line-"]')?.id ?? null : null);
    const threads = await panel.locator('[id^="follow-up-line-"]').count(); check(threads > 0, "the fixture has no thread in the code");
    await panel.evaluate(n => n.focus()); await page.keyboard.press("n"); await page.waitForTimeout(900);
    const on = await thread(); check(on, "N did not go to a thread in the panel's code");
    await line.scrollIntoViewIfNeeded(); await line.click();
    const box = visible(panel.locator("#follow-up-line-code, textarea")); await box.waitFor({ timeout: 10_000 });
    await box.focus(); await page.keyboard.press("Shift+Tab");
    check(await page.evaluate(() => document.activeElement?.tagName !== "TEXTAREA" && !!document.activeElement?.closest('[data-testid="follow-up-pr-panel"]')), "the focus is not on a button of the box");
    await shoot.now("pr-in-place-file-keys-open", page, "light");
    await page.keyboard.press("Escape"); await box.waitFor({ state: "hidden", timeout: 5000 });
    check(await panel.isVisible(), "Esc with a comment's box open closed the panel");
    await panel.evaluate(n => n.focus()); await page.keyboard.press("Escape"); await panel.waitFor({ state: "hidden" });
    results.push({ shot: "file-keys", ok: true, threads, on });
  }, { noWide: true });

  // Reading on beside the PR: a scroll made with the wheel while it is open is the developer's, and every way out keeps it.
  await shoot("pr-in-place-scrolled", SHORT, "light", async page => {
    page.keepFocus = true;
    await reach(page, SHORT);
    const ways = { Esc: () => page.keyboard.press("Escape"), Close: () => panelOf(page).getByRole("button", { name: `Close pull request #${PR}` }).click(), Back: () => page.goBack() };
    for (const [how, leave] of Object.entries(ways)) {
      await about(page).scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
      await about(page).click(); await panelOf(page).getByText(`example/app #${PR}`).first().waitFor(); await page.waitForTimeout(600);
      const start = (await place(page)).scrolls, b = await about(page).boundingBox();
      await page.mouse.move(b.x + 5, b.y + 5);
      await page.mouse.wheel(0, 90); await page.waitForTimeout(500);
      let read = (await place(page)).scrolls;
      if (JSON.stringify(read) === JSON.stringify(start)) { await page.mouse.wheel(0, -90); await page.waitForTimeout(500); read = (await place(page)).scrolls; }
      check(JSON.stringify(read) !== JSON.stringify(start), `${how}: the wheel moved nothing beside the panel`);
      await leave(); await panelOf(page).waitFor({ state: "hidden" }); await page.waitForTimeout(500);
      const after = (await place(page)).scrolls;
      check(JSON.stringify(after) === JSON.stringify(read), `${how} undid the scroll: ${JSON.stringify({ start, read, after })}`);
    }
    results.push({ shot: "scrolled", ok: true });
  }, { noWide: true });

  // A window resized with the PR open: the PR keeps its tab, its scroll and the focus, and still stands beside the question.
  await shoot("pr-in-place-resized", SHORT, "light", async page => {
    page.keepFocus = true;
    await reach(page, SHORT);
    await about(page).click(); await panelOf(page).getByText(`example/app #${PR}`).first().waitFor();
    await panelOf(page).getByRole("tab", { name: /^Files/ }).click(); await page.waitForTimeout(600);
    const state = () => page.evaluate(() => {
      const panel = [...document.querySelectorAll('[data-testid="follow-up-pr-panel"]')].find(n => n.getClientRects().length);
      const same = globalThis.__panel === panel; globalThis.__panel = panel;
      return { same, tab: panel.querySelector('[role="tab"][aria-selected="true"]')?.textContent, scrolled: [...panel.querySelectorAll("*")].some(n => n.scrollTop > 0), focus: panel.contains(document.activeElement) && document.activeElement.textContent };
    });
    const before = { ...await state(), same: true };
    check(/Files/.test(before.tab) && before.scrolled && before.focus, `the fixture has no tab, scroll or focus in the panel: ${JSON.stringify(before)}`);
    for (const width of [1360, 1500, 1440]) {
      await page.setViewportSize({ ...SHORT, width }); await page.waitForTimeout(500);
      const now = await state();
      check(JSON.stringify(now) === JSON.stringify(before), `${width} px reset the panel: ${JSON.stringify({ before, now })}`);
      await beside(page, `resized to ${width}`, about(page));
    }
    // Too narrow to dock (Home is one column of about 580 px), it floats over the view, still the same panel; and docks again with the room back.
    const docked = () => page.evaluate(() => { const b = globalThis.__panel.getBoundingClientRect(); return b.right > innerWidth - 2; });
    check(await docked(), "1440 px did not dock the panel");
    for (const [width, dock] of [[900, false], [1440, true]]) {
      await page.setViewportSize({ ...SHORT, width }); await page.waitForTimeout(500);
      const now = await state();
      check(await docked() === dock, `${width} px: the panel is ${dock ? "not docked" : "docked"}`);
      check(JSON.stringify(now) === JSON.stringify(before), `${width} px reset the panel: ${JSON.stringify({ before, now })}`);
      if (!dock) await shoot.now("pr-in-place-narrow", page, "light");
    }
    // In a window as narrow as a phone Paseo builds the view anew, and again with the room back (not yet at 700 px): the
    // workspace's PR it had open is closed there, and one press opens it.
    await page.keyboard.press("Escape"); await panelOf(page).waitFor({ state: "hidden" });
    const opened = visible(page.getByRole("button", { name: `Open example/app #${PR} in Pull requests` })), row = visible(page.getByRole("button", { name: prRowName(PR) }));
    const press = async at => {
      if (!await row.isVisible()) await visible(page.getByText("Pull requests", { exact: true })).click();
      await row.click(); await opened.waitFor({ timeout: 15_000 }).catch(() => { throw new Error(`${at}: a press did not open the PR`); });
    };
    await press("1440 px"); await state();
    await page.setViewportSize({ ...SHORT, width: 700 }); await page.waitForTimeout(1500);
    check((await state()).same, "700 px reset the panel");
    for (const width of [480, 1440]) {
      await page.setViewportSize({ ...SHORT, width }); await page.waitForTimeout(1500);
      check(!await opened.isVisible(), `${width} px: the view was built anew with a PR nobody pressed`);
      await press(`${width} px`);
    }
    results.push({ shot: "resized", ok: true });
  }, { noWide: true });

  // The other way: opened floating in a narrow window, then given the room to dock.
  await shoot("pr-in-place-widened", { ...SHORT, width: 900 }, "light", async page => {
    page.keepFocus = true;
    await reach(page, { ...SHORT, width: 900 });
    await about(page).click(); await panelOf(page).getByText(`example/app #${PR}`).first().waitFor();
    await panelOf(page).getByRole("tab", { name: /^Files/ }).click(); await page.waitForTimeout(600);
    const state = () => page.evaluate(() => {
      const panel = [...document.querySelectorAll('[data-testid="follow-up-pr-panel"]')].find(n => n.getClientRects().length);
      const same = !globalThis.__panel || globalThis.__panel === panel; globalThis.__panel = panel;
      return { same, tab: panel.querySelector('[role="tab"][aria-selected="true"]')?.textContent, scrolled: [...panel.querySelectorAll("*")].some(n => n.scrollTop > 0), docked: panel.getBoundingClientRect().right > innerWidth - 2 };
    });
    const before = await state();
    check(/Files/.test(before.tab) && before.scrolled && !before.docked, `the fixture is not floating on its Files tab, scrolled: ${JSON.stringify(before)}`);
    await page.setViewportSize({ ...SHORT, width: 1440 }); await page.waitForTimeout(500);
    const now = await state();
    check(JSON.stringify(now) === JSON.stringify({ ...before, docked: true }), `1440 px reset the panel: ${JSON.stringify({ before, now })}`);
    await beside(page, "widened", about(page));
    await page.keyboard.press("Escape"); await panelOf(page).waitFor({ state: "hidden" });
    results.push({ shot: "widened", ok: true });
  }, { noWide: true });

  // Leaving Home with the PR open: the screen the router opens stays, and its Back is Home again.
  await shoot("pr-in-place-leave", WIDE, "light", async page => {
    page.keepFocus = true;
    await reach(page, WIDE);
    const from = (await place(page)).path;
    await about(page).click(); await panelOf(page).waitFor(); await page.waitForTimeout(1200);
    // The gallery's pr-beside-desktop-light.png (scripts/gallery-index.mjs); the phone's is pr-in-place-phone.
    await shoot.now("pr-in-place-docked", page, "light");
    await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: pull requests");
    await page.getByText(/^Follow-up: pull requests/i).filter({ visible: true }).first().waitFor(); await page.keyboard.press("Enter");
    await page.waitForFunction(at => location.pathname !== at, from, { timeout: 30_000 });
    const to = (await place(page)).path; await page.waitForTimeout(1500);
    check((await place(page)).path === to, `leaving was undone: ${to} went back to ${(await place(page)).path}`);
    check(!await panelOf(page).isVisible(), "the panel came along to the next screen");
    await page.goBack(); await about(page).waitFor({ timeout: 30_000 });
    check((await place(page)).path === from, "Back after leaving did not return to Home");
    // The panel's history entry is there only with its panel: no Back to press twice.
    await page.waitForTimeout(900);
    const back = { path: (await place(page)).path, entry: await page.evaluate(() => !!history.state?.followUpPrPanel), panel: await panelOf(page).isVisible() };
    check(back.path === from && back.entry === back.panel, `Back to the screen left with its panel open: ${JSON.stringify(back)}`);
    results.push({ shot: "leave", ok: true, back });
  }, { noWide: true });

  await shoot("pr-in-place-2000", { width: 2000, height: 1100 }, "light", async page => {
    page.keepFocus = true;
    await reach(page, { width: 2000, height: 1100 });
    await about(page).click(); await beside(page, "2000 px", about(page)); await page.waitForTimeout(1200);
    results.push({ shot: "2000", ok: true });
  }, { noWide: true });

  await shoot("pr-in-place-phone", PHONE, "dark", async page => {
    await reach(page, PHONE);
    const before = await place(page);
    await about(page).click(); await panelOf(page).getByText(`example/app #${PR}`).first().waitFor({ timeout: 15_000 });
    check(await page.evaluate(() => location.pathname) === before.path, "a phone's tap left Home");
    await page.goBack(); await panelOf(page).waitFor({ state: "hidden" }); await page.waitForTimeout(600);
    const after = await place(page);
    check(after.path === before.path && JSON.stringify(after.drafts) === JSON.stringify(before.drafts), `Back changed the phone's view: ${JSON.stringify({ before, after })}`);
    await about(page).click(); await panelOf(page).waitFor(); await page.waitForTimeout(1500);
    results.push({ shot: "phone", ok: true });
  }, { noWide: true });

  // The side panel beside a chat: too narrow to dock in, so the panel floats beside it.
  await shoot("pr-in-place-side-panel", WIDE, "light", async page => {
    page.keepFocus = true;
    await page.setViewportSize(WIDE); await openHome(page); await openChat(page, TITLE, PROMPT);
    await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
    await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
    const side = visible(page.locator('[data-testid="follow-up-view-panel"], [data-testid="follow-up-view-panel-in-tab"]')); await side.waitFor({ timeout: 60_000 });
    const link = visible(side.getByRole("link", { name: /2210/ }).or(side.getByRole("button", { name: /2210/ }))); await link.waitFor({ timeout: 30_000 });
    const path = (await place(page)).path;
    await link.click(); await beside(page, "side panel", side); await page.waitForTimeout(1000); await keepsKeys(page, "beside the side panel");
    await shoot.now("pr-in-place-side-panel-open", page, "light");
    await page.keyboard.press("Escape"); await panelOf(page).waitFor({ state: "hidden" });
    check((await place(page)).path === path && await side.isVisible(), "closing left the side panel");
    // Hidden but kept mounted, as Paseo does behind another tab, the side panel takes the PR beside it along.
    await link.click(); await panelOf(page).waitFor();
    const room = await side.elementHandle();
    await room.evaluate(n => { const w = n.offsetWidth; while (n.parentElement && Math.abs(n.parentElement.offsetWidth - w) < 4) n = n.parentElement; n.style.display = "none"; });
    await page.waitForTimeout(700);
    check(!await room.isVisible(), "the side panel was not hidden");
    check(!await page.getByTestId("follow-up-pr-panel").filter({ visible: true }).count(), "the panel stayed over the page without the view it was opened from");
    results.push({ shot: "side-panel", ok: true });
  }, { noWide: true });

  // Paseo folds a finished turn into one row (from 0.22 one with only a shown card too): a press on it draws what it did.
  const folded = page => page.getByText(/^Ran \d+ commands|follow show card$/i).filter({ visible: true });
  const unfold = async page => { await page.waitForTimeout(1500); if (await folded(page).count()) { await folded(page).last().click(); await page.waitForTimeout(900); } };
  // A card in the chat, whose rows had their own way to the Pull requests page.
  await shoot("pr-in-place-chat-card", WIDE, "light", async page => {
    page.keepFocus = true;
    await page.setViewportSize(WIDE); await openHome(page); await openChat(page, TITLE, PROMPT); await unfold(page);
    const card = visible(page.getByTestId("follow-up-prs-card")); await card.waitFor({ timeout: 60_000 });
    const path = (await place(page)).path;
    const row = visible(card.getByRole("link", { name: /2215/ })); await row.click();
    const panel = await beside(page, "chat card", row); await panel.getByText("example/app #2215").first().waitFor(); await page.waitForTimeout(1000);
    await shoot.now("pr-in-place-chat-card-open", page, "light");
    await page.keyboard.press("Escape"); await panel.waitFor({ state: "hidden" });
    check((await place(page)).path === path && await card.isVisible() && /2215/.test(await focused(page)), "closing did not return to the card's row");
    // The question's own card in the chat: its About link stays in the chat too.
    await about(page).click(); const asked = await beside(page, "chat question", about(page)); await asked.getByText(`example/app #${PR}`).first().waitFor();
    check((await place(page)).path === path, "the chat's About link left the chat");
    await page.keyboard.press("Escape"); await asked.waitFor({ state: "hidden" });
    results.push({ shot: "chat-card", ok: true });
  }, { noWide: true });

  // A long chat: Paseo drops the rows that are scrolled away, and the PR stays as it is while its chat is on screen.
  await shoot("pr-in-place-chat-long", WIDE, "light", async page => {
    page.keepFocus = true;
    await page.setViewportSize(WIDE); await openHome(page); await openChat(page, LONG_TITLE, "The retry pull requests are ready for review.");
    const card = page.getByTestId("follow-up-prs-card");
    // The wheel, as the developer turns it over the chat: Paseo follows the newest row again after a scroll of a script.
    const scroll = async by => { await page.mouse.move(640, 600); await page.mouse.wheel(0, by); await page.waitForTimeout(120); };
    // The newest turn, then the first one with the card, from its top down to the card.
    await unfold(page); await scroll(-60_000); await page.waitForTimeout(800); await folded(page).first().click(); await page.waitForTimeout(900); await scroll(-60_000); await page.waitForTimeout(400);
    for (let i = 0; i < 80 && !await card.count(); i++) await scroll(500);
    await visible(card).waitFor({ timeout: 10_000 }); await visible(card).scrollIntoViewIfNeeded(); await page.waitForTimeout(600);
    const path = (await place(page)).path, row = visible(visible(card).getByRole("link", { name: /2215/ })); await row.click();
    const panel = await beside(page, "long chat", row); await panel.getByText("example/app #2215").first().waitFor();
    await page.evaluate(() => { document.querySelector('[data-testid="follow-up-pr-panel"]').__opened = true; });
    for (let i = 0; i < 40 && await card.count(); i++) await scroll(700);
    await page.waitForTimeout(900);
    check(!await card.count(), "Paseo still draws the row: this proves nothing");
    check(await panel.isVisible() && await panel.evaluate(n => n.__opened === true), "the PR closed or started over as Paseo dropped the row it was opened from");
    await panel.getByText("example/app #2215").first().click(); await page.waitForTimeout(400);
    check((await place(page)).path === path && await panel.isVisible(), "a click in the panel reached what draws it");
    await shoot.now("pr-in-place-chat-long-open", page, "light");
    // Leaving the chat closes it, though what draws it may stay.
    // The panel is over the sidebar here, so the next chat is opened without the pointer.
    await visible(page.getByText(TITLE, { exact: true })).dispatchEvent("click"); await visible(page.getByText(PROMPT)).waitFor({ timeout: 20_000 }); await page.waitForTimeout(700);
    check(!await page.getByTestId("follow-up-pr-panel").filter({ visible: true }).count(), "the PR stayed over the next chat");
    results.push({ shot: "chat-long", ok: true });
  }, { noWide: true });

  // A PR docked in a workspace's own view: leaving the workspace hides it, and coming back shows the same panel.
  await shoot("pr-in-place-tab", WIDE, "light", async page => {
    page.keepFocus = true;
    await page.setViewportSize(WIDE); await openHome(page); await openChat(page, TITLE, PROMPT);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    const view = visible(page.locator('[data-testid="follow-up-view-tab"], [data-testid="follow-up-view-r"]')); await view.waitFor({ timeout: 60_000 }); await page.waitForTimeout(2000);
    const link = visible(view.getByRole("link", { name: /2210/ }).or(view.getByRole("button", { name: /2210/ }))); await link.click();
    const panel = panelOf(page); await panel.getByText(`Pull request #${PR}`).first().waitFor(); await page.waitForTimeout(600);
    check(await panel.evaluate(n => { n.__opened = true; return n.getBoundingClientRect().right > innerWidth - 20; }), "the PR is not docked in the workspace's view");
    await shoot.now("pr-in-place-tab-open", page, "light");
    await visible(page.getByText(LONG_TITLE, { exact: true })).dispatchEvent("click"); await visible(page.getByText("The retry pull requests are ready for review.")).waitFor({ timeout: 20_000 }); await page.waitForTimeout(700);
    check(!await page.getByTestId("follow-up-pr-panel").filter({ visible: true }).count(), "the PR stayed over the next workspace");
    await visible(page.getByText(TITLE, { exact: true })).dispatchEvent("click"); await page.waitForTimeout(1500);
    check(await panel.isVisible() && await panel.evaluate(n => n.__opened === true), "the PR in the workspace's view closed or started over as the workspace was left");
    await page.keyboard.press("Escape"); await panelOf(page).waitFor({ state: "hidden" });
    results.push({ shot: "tab", ok: true });
  }, { noWide: true });

  // A sheet over a chat, left for another screen: Paseo 0.22 closes the sheet itself, and the new screen stays.
  await shoot("pr-in-place-sheet-leave", { width: 700, height: 900 }, "light", async page => {
    page.keepFocus = true;
    await page.setViewportSize(WIDE); await openHome(page); await openChat(page, TITLE, PROMPT); await unfold(page);
    await page.setViewportSize({ width: 700, height: 900 }); await page.waitForTimeout(1500);
    const link = about(page); await link.scrollIntoViewIfNeeded(); const from = (await place(page)).path; await link.click();
    await panelOf(page).getByText(`example/app #${PR}`).first().waitFor({ timeout: 15_000 }); await page.waitForTimeout(700);
    await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: pull requests");
    await page.getByText(/^Follow-up: pull requests/i).filter({ visible: true }).first().waitFor({ timeout: 10_000 }); await page.keyboard.press("Enter");
    await page.waitForFunction(at => location.pathname !== at, from, { timeout: 20_000 }).catch(() => { throw new Error("leaving a sheet's chat was undone"); });
    const to = (await place(page)).path; await page.waitForTimeout(1500);
    check((await place(page)).path === to && to !== from, `leaving a sheet's chat was undone: ${to} went back to ${(await place(page)).path}`);
    check(!await page.getByTestId("follow-up-pr-panel").filter({ visible: true }).count(), "the sheet came along to the next screen");
    results.push({ shot: "sheet-leave", ok: true });
  }, { noWide: true });

  // With a second question open the pill draws the first whole, its links included.
  await call("follow.ask-question", { agentId, title: "Name the limit on the usage page?", question: `Should the retry limit show beside the plan limit? It sits on the same page.`, options: [{ letter: "A", label: "Show it" }, { letter: "B", label: "Leave it out" }], recommend: "A" });
  // The composer's pill: its popover stays while the PR is read, clicks in the panel included.
  await shoot("pr-in-place-pill", WIDE, "light", async page => {
    page.keepFocus = true;
    await page.setViewportSize(WIDE); await openHome(page); await openChat(page, TITLE, PROMPT);
    await page.getByRole("button", { name: /^Follow-up · / }).last().click();
    // Paseo 0.15's popover drops the canvas's testID: its own button says it is up, and its link is the page's last (a portal).
    const pop = visible(page.getByRole("button", { name: /^Read & next/ })); await pop.waitFor({ timeout: 30_000 });
    const row = page.locator(`a[href="${URL_OF(2201)}"]`).filter({ visible: true }).last(); await row.click();
    const panel = await beside(page, "pill", row); await panel.getByText("example/app #2201").first().click(); await page.waitForTimeout(800);
    check(await pop.isVisible() && await panel.isVisible(), "a click in the panel closed the pill's popover");
    await shoot.now("pr-in-place-pill-open", page, "light");
    // Close and Back return to the popover. Esc is Paseo's here: its app takes the key first and closes its own popover.
    const returned = async how => {
      await panel.waitFor({ state: "hidden" }); await page.waitForTimeout(400);
      check(await pop.isVisible(), `${how} closed the popover with the panel`);
      check(/2201/.test(await focused(page)), `${how}: focus did not return to the pill's link: ${await focused(page)}`);
    };
    await panel.getByRole("button", { name: "Close pull request #2201" }).click(); await returned("Close");
    await row.click(); await panel.waitFor(); await page.waitForTimeout(400);
    await page.goBack(); await returned("Back");
    results.push({ shot: "pill", ok: true });
  }, { noWide: true });

  // Merge pressed in the popover opens the PR on its confirmation, one time; it stays while the popover does, whose section moves as the chat's row is read.
  // The shots before this one read PRs all along on a clock that crawls, so their reads are all in Follow-up's last five
  // minutes and use up its share for a PR it never read (a-full-read-never-bursts). This one starts six minutes later.
  { const c = JSON.parse(await fs.readFile(kit.clockFile, "utf8")); await kit.setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + 6 * 60_000); }
  await call("follow.register-pr", { agentId, repo: "example/app", number: READY, stack: "Delivery log" });
  await kit.until(`#${READY}'s first read`, async () => !!(await call("follow.get", { workspaceId: wid })).workspace.prs.find(p => p.number === READY)?.snapshot);
  await shoot("pr-in-place-pill-merge", WIDE, "light", async page => {
    page.keepFocus = true;
    // Merge asks in the PR first only when what it takes can't be known: a PR under it that isn't tracked. The worker
    // refuses to store such a stack, so the page reads one.
    await page.addInitScript(([key, parent]) => {
      const parse = JSON.parse, at = new RegExp(`("key":"${key}"[^{}]*?"parent":)null`, "g");
      JSON.parse = (text, revive) => parse(typeof text === "string" && text.includes(key) ? text.replace(at, `$1"${parent}"`) : text, revive);
    }, [`example/app#${READY}`, `example/app#${READY - 1}`]);
    // An earlier shot can have read the chat's row; this one starts with it unread.
    await call("follow.inbox-act", { action: "unsorted_flag", agentIds: [agentId] });
    await page.setViewportSize(WIDE); await openHome(page); await openChat(page, TITLE, PROMPT);
    await page.getByRole("button", { name: /^Follow-up · / }).last().click();
    const next = page.getByRole("button", { name: /^Read & next/ }); await visible(next).waitFor({ timeout: 30_000 });
    const merge = visible(page.getByRole("button", { name: `Review and merge pull request ${READY}` })); await merge.waitFor({ timeout: 30_000 });
    const copies = await next.count(); await merge.click();
    const panel = panelOf(page); await panel.getByText(`Pull request #${READY}`).first().waitFor({ timeout: 15_000 }); await page.waitForTimeout(1500);
    const one = async what => check(await page.getByTestId("follow-up-pr-panel").filter({ visible: true }).count() === 1, `${what}: not one panel`);
    await one("Merge"); await shoot.now("pr-in-place-pill-merge-open", page, "light");
    await call("follow.inbox-act", { action: "sign_off", agentIds: [agentId] });
    await visible(next).waitFor({ state: "hidden", timeout: 15_000 }); await page.waitForTimeout(1000);
    // Paseo 0.15 closes its own popover as the pill's label changes, and the PR closes with it.
    const stays = await page.getByRole("button", { name: "Open Follow-up", exact: true }).filter({ visible: true }).count() > 0;
    if (stays) {
      await one("the popover changed"); await panel.getByText(`Pull request #${READY}`).first().waitFor();
      await panel.getByRole("button", { name: `Close pull request #${READY}` }).click();
    }
    await panel.waitFor({ state: "hidden", timeout: 5_000 });
    results.push({ shot: "pill-merge", ok: true, copies, stays });
  }, { noWide: true });

  await fs.writeFile(join(out, "pr-in-place.json"), JSON.stringify(results, null, 2));
}
