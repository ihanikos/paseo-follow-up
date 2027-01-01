// --only pr-in-place-more: a PR open beside the view (invariant `a-pr-opens-beside-its-context`) with something that has
// the keyboard or lies over it: Esc in a card's running terminal is the command's, and the open PR pressed again in a
// dialog comes over that dialog. Its own scene, because Run needs Paseo 0.21 and its workspaces would stand in the gallery
// pictures of pr-in-place.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

const PR = 2201, URL = `https://github.com/example/app/pull/${PR}`;
const TITLE = "Replay failed deliveries", PROMPT = "Replay the deliveries that failed over the weekend.", ASK = "Run the replay and type the endpoints";
const OTHER = "Delivery retry window", OTHER_PROMPT = "Decide how long failed webhook deliveries retry.", QUESTION = "Retry for 24 or 72 hours?";

export default {
  names: ["pr-in-place-more"],
  review: true,
  paseo: 21,
  traits: ["prs-api"],
  init: k => { kit = k; },
  states: () => [
    { key: "ipt-run", title: TITLE, minute: 188, prompt: PROMPT, flag: false,
      steps: [kit.rpc("follow.enroll", { goal: "Replay the failed deliveries" }), kit.msg(`The replay for ${URL} reads the endpoints from you.`),
        kit.rpc("follow.needs-you", { kind: "action", ask: ASK, context: `${URL} adds the replay.`, command: "cat" })] },
    { key: "ipt-other", title: OTHER, minute: 189, prompt: OTHER_PROMPT, flag: false, steps: [kit.rpc("follow.enroll", { goal: "Retry failed deliveries with backoff" }),
      kit.rpc("follow.ask-question", { title: QUESTION, question: `Stop after 24 hours, or keep going for 72? ${URL} keeps either.`, recommend: "B",
        options: [{ letter: "A", label: "Stop after 24 hours", consequence: "The queue stays short" }, { letter: "B", label: "Keep going for 72 hours", consequence: "Covers a weekend outage" }] }),
      kit.msg("One question on the retry window.")] },
  ],
  run: ctx => shots(ctx),
};

const visible = l => l.filter({ visible: true }).first();
const check = (ok, what) => { if (!ok) throw new Error(what); };

async function shots({ shoot, call, seeded, out }) {
  const { actPlanned, openChat, openHome } = kit, results = [], size = { width: 1440, height: 900 };
  await actPlanned(call, seeded.workspaces.find(w => w.key === "ipt-run").agentId, "set_display", { values: { enable_pr_beside: true } });
  await shoot("pr-in-place-terminal", size, "light", async page => {
    page.keepFocus = true;
    const panel = visible(page.getByTestId("follow-up-pr-panel")), field = visible(page.locator('input[aria-label^="Terminal. Typing"]'));
    /** How many Escs the command got: the shell prints each as ^[. */
    const heard = n => page.waitForFunction(n => (document.body.innerText.match(/\^\[/g) ?? []).length === n, n, { timeout: 15_000 });
    await page.setViewportSize(size); await openHome(page); await openHomeRow(page, TITLE);
    await visible(page.getByRole("button", { name: "Run", exact: true })).click();
    await field.waitFor({ timeout: 45_000 }); await page.waitForTimeout(1500);
    await visible(page.getByRole("link", { name: URL })).click(); await panel.waitFor();
    await field.focus(); await page.keyboard.type("hooks "); await page.keyboard.press("Escape"); await heard(1);
    // Text selected: the focus is in the terminal's box, no longer in its field.
    const text = await visible(page.getByText(/^hooks/)).boundingBox();
    await page.mouse.move(text.x + 2, text.y + 8); await page.mouse.down(); await page.mouse.move(text.x + 40, text.y + 8, { steps: 5 }); await page.mouse.up();
    const on = await page.evaluate(() => ({ tag: document.activeElement.tagName, typing: !!document.activeElement.closest('[data-typing="1"]'), selected: String(getSelection()) }));
    check(on.tag === "DIV" && on.typing && on.selected, `the selection did not put the focus in the terminal's box: ${JSON.stringify(on)}`);
    await page.keyboard.press("Escape"); await heard(2);
    check(await panel.isVisible(), "Esc for the terminal closed the panel");
    // Out of the terminal (the row behind the panel holds the same words, so the card's own are the last): Esc closes the panel.
    await page.getByText(ASK, { exact: true }).filter({ visible: true }).last().click(); await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" }); await heard(2);
    results.push({ shot: "terminal", ok: true, on });
    // The shell's prompt names this computer: never in a picture.
    await openHomeRow(page, OTHER); await page.waitForFunction(() => !document.body.innerText.includes("^["), null, { timeout: 15_000 });
  }, { noWide: true });

  // The open PR pressed again in a dialog over the view: over the dialog, never docked under it. Esc closes the PR first.
  await shoot("pr-in-place-dialog", size, "light", async page => {
    page.keepFocus = true;
    const panel = visible(page.getByTestId("follow-up-pr-panel")), view = visible(page.locator('[data-testid^="follow-up-view-"]'));
    await page.setViewportSize(size); await openChat(page, OTHER, OTHER_PROMPT);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click(); await view.waitFor({ timeout: 60_000 });
    // Activity's Questions tab holds the row that opens the question's dialog. The card draws again as it loads, so the tab is found afresh on each try.
    const tab = () => visible(view.getByRole("tab", { name: /^Questions/ }));
    for (let i = 0; ; i++) {
      await tab().click({ timeout: 10_000 }).catch(e => { if (i >= 5) throw e; }); await page.waitForTimeout(600);
      if (await tab().getAttribute("aria-selected", { timeout: 10_000 }).catch(() => null) === "true") break;
      check(i < 5, "the Questions tab was never selected");
    }
    await visible(view.getByRole("link", { name: URL })).click(); await panel.waitFor(); await page.waitForTimeout(600);
    // Docked it ends at the window's edge; floating, over the page or inside the view, it leaves a gap there.
    check(await panel.evaluate(n => !n.closest('[aria-modal="true"], [data-follow-up-layer]') && Math.abs(n.getBoundingClientRect().right - innerWidth) < 2), "the PR is not docked in the view");
    // The panel stands over the view's other column, where Activity is, so the row is opened with the keyboard.
    await visible(view.getByRole("button", { name: /Retry for 24 or 72 hours\?.*Open$/ })).focus(); await page.keyboard.press("Enter");
    const dialog = page.locator('[role="dialog"], [aria-modal="true"]').filter({ hasNot: page.getByTestId("follow-up-pr-panel"), has: page.getByRole("link", { name: URL }), visible: true }).last();
    await dialog.waitFor(); await page.waitForTimeout(600); await visible(dialog.getByRole("link", { name: URL })).click(); await page.waitForTimeout(800);
    const on = await page.evaluate(() => { const n = [...document.querySelectorAll('[data-testid="follow-up-pr-panel"]')].filter(n => n.getClientRects().length), b = n[0]?.getBoundingClientRect();
      return { panels: n.length, onTop: !!b && [0.2, 0.5, 0.8].every(y => n[0].contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height * y))), focus: n[0]?.contains(document.activeElement) }; });
    check(on.panels === 1 && on.onTop && on.focus, `the PR is not over the dialog it was pressed in: ${JSON.stringify(on)}`);
    await shoot.now("pr-in-place-dialog-open", page, "light");
    // What is over the PR, or chosen in it, has Esc before the PR and the dialog, though Paseo hears the key first.
    const esc = async what => { await page.keyboard.press("Escape"); await page.waitForTimeout(500); check(await panel.isVisible() && await dialog.isVisible(), `Esc for ${what} closed the PR or the dialog`); };
    const chosen = () => panel.locator("[data-on]").count(), preview = page.locator("[data-follow-pr-preview]").filter({ visible: true });
    await panel.getByRole("tab", { name: /^Files/ }).click(); await visible(panel.getByRole("radio", { name: /^All/ })).click();
    const line = panel.locator("[data-write] [data-ln] [data-no]").first(); await line.waitFor({ timeout: 30_000 }); await page.waitForTimeout(600);
    const box = visible(panel.locator("textarea")), choose = async () => { await line.click(); await box.waitFor({ timeout: 10_000 }); await page.waitForTimeout(500); check(await chosen(), "no line is chosen"); };
    await choose(); await panel.evaluate(n => n.focus()); await esc("the chosen lines"); await box.waitFor({ state: "hidden" }); check(!await chosen(), "Esc left the lines chosen");
    await choose(); await box.click(); await page.keyboard.type("Why five?");
    check(await box.inputValue() === "Why five?", "a comment on a line can't be typed over the dialog"); await esc("the comment's box"); await box.waitFor({ state: "hidden" });
    await visible(dialog.getByRole("link", { name: URL })).hover(); await preview.first().waitFor(); await esc("the link's preview"); await preview.first().waitFor({ state: "hidden" });
    await page.keyboard.press("Escape"); await panel.waitFor({ state: "hidden" }); await page.waitForTimeout(400);
    check(await dialog.isVisible(), "Esc for the PR closed the dialog under it too");
    const back = await page.evaluate(() => document.activeElement?.textContent ?? ""); check(back.includes(String(PR)), `the focus did not return to the link in the dialog: ${back}`);
    await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });
    results.push({ shot: "dialog", ok: true, on });
  }, { noWide: true });
  await fs.writeFile(join(out, "pr-in-place-more.json"), JSON.stringify(results, null, 2));
}
