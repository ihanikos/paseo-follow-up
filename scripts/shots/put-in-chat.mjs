// --only put-in-chat: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import { openTurnsFor } from "../ui-turns.mjs";
import { answerButton, cardNote, openQuestion } from "../ui-question-card.mjs";
import { openHomeRow } from "../ui-home.mjs";
import { composer, composerHolds } from "../composer.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["put-in-chat"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, seeded, call, billing }) => putInChatShots({ shoot, seeded, call, billing }),
};

/**
 * Put in chat (plan #9, Paseo 0.16 or later: run with HARNESS_PASEO=newest): the question's actions row (Send · Put in
 * chat, Copy as an icon with the hover title "Copy answer") on the question dialog (desktop), Home's detail pane (phone)
 * and the dialog the pill's Answer opens, light and dark; then the chat's card right after Put in chat (still open, a
 * quiet "not sent yet" line) and after the message is sent (settled as the pick), invariant 292.
 */
async function putInChatShots({ shoot, seeded, call, billing }) {
  const { DESKTOP, PHONE, openChat, openHome } = kit;
  const pickAnswer = async page => {
    await page.getByText("Retry card_declined once after 24 hours").last().click();
    // The pick opens its note field at once (one question block, invariant 206).
    await cardNote(page).fill("Only for soft declines. Hard declines still go straight to dunning.");
  };
  const dialog = async page => {
    await openChat(page, "Billing retries", billing.prompt);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    // The Follow-up tab shows Billing's Q1 in Needs you (expanded, or one press on its row away).
    await openQuestion(page, "Q1", page.getByText("Should charges that fail with card_declined retry"));
  };
  const phone = async page => {
    await openHome(page); await page.setViewportSize(PHONE);
    await openHomeRow(page, "Billing retries");
    await page.getByText("Retry card_declined once after 24 hours").first().waitFor();
  };
  // Put in chat and Copy sit behind the card's "More ways to answer" (…), quiet ways out beside Send.
  const PUT = /^Put your Q1 answer in the agent's chat/;
  const revealPut = async page => {
    const put = page.getByRole("button", { name: PUT }).locator("visible=true").last();
    if (!await put.isVisible().catch(() => false)) await page.getByRole("button", { name: "More ways to answer" }).locator("visible=true").last().click();
    await put.waitFor();
    return put;
  };
  const actionsRow = async page => {
    await revealPut(page);
    await page.getByRole("button", { name: "Copy your Q1 answer instead of sending it" }).locator("visible=true").last().waitFor();
  };
  for (const theme of ["light", "dark"]) {
    await shoot(`pic-dialog-${theme}`, DESKTOP, theme, async page => { await dialog(page); await pickAnswer(page); await actionsRow(page); });
    await shoot(`pic-phone-${theme}`, PHONE, theme, async page => { await phone(page); await pickAnswer(page);
      const put = await revealPut(page);
      await put.evaluate(el => el.scrollIntoView({ block: "center" }));
      if (await page.evaluate(() => document.documentElement.scrollWidth) > PHONE.width) throw new Error("scrolls sideways"); });
    await shoot(`pic-pill-${theme}`, DESKTOP, theme, async page => { await openChat(page, "Billing retries", billing.prompt);
      await page.getByRole("button", { name: /^Follow-up · / }).last().click();
      // The pill's row has one action, Answer ("Answer <title>, Q1"), which opens the same dialog: same buttons.
      await answerButton(page, "Q1").click();
      await page.getByText("Should charges that fail with card_declined retry").last().waitFor(); await pickAnswer(page); await actionsRow(page); });
  }
  // Invariant 292 (a-draft-is-not-an-answer): Put in chat and Copy record nothing. The chat's own card over Billing's Q1
  // stays open with a quiet "In <agent>'s message box, not sent yet" line while the answer sits in the composer, and
  // settles as the pick only once the developer sends that message.
  const box = composer;
  // Plain open: no recorded answer and no pick left on the card (the pick lives in the box once it is put there).
  const plainOpen = async page => {
    if (await page.getByText(/^Answered|In your message box · not sent yet|^Your answer$/).locator("visible=true").count()) throw new Error("a draft reads as an answer");
    if (await page.locator('[aria-checked="true"]').filter({ visible: true }).count()) throw new Error("the card still shows a pick");
  };
  const putInBox = size => async page => {
    await openChat(page, "Billing retries", billing.prompt);
    if (size) await page.setViewportSize(size);
    await pickAnswer(page);
    await (await revealPut(page)).click();
    await composerHolds(page, "Follow-up answer Q1 (");
    const hint = page.getByText(/^In .*'s message box, not sent yet$/).locator("visible=true").first();
    await hint.waitFor();
    await plainOpen(page);
    await hint.evaluate(el => el.scrollIntoView({ block: "center" }));
  };
  // The reported case, step by step: put in the box (the quiet line shows, no pick, nothing recorded), then the text
  // deleted from the composer (the card is back to plain open: no line, no pick).
  for (const theme of ["light", "dark"]) await shoot(`pic-card-put-in-box-${theme}`, DESKTOP, theme, putInBox(null));
  await shoot("pic-card-put-in-box-phone-light", DESKTOP, "light", putInBox(PHONE));
  const deleted = async page => { await putInBox(null)(page);
    await box(page).fill("");
    await page.getByText(/^In .*'s message box, not sent yet$/).locator("visible=true").first().waitFor({ state: "detached", timeout: 10000 }).catch(() => undefined);
    if (await page.getByText(/^In .*'s message box, not sent yet$/).locator("visible=true").count()) throw new Error("the line outlived the text");
    await plainOpen(page);
    await page.getByText("Retry card_declined once after 24 hours").locator("visible=true").last().evaluate(el => el.scrollIntoView({ block: "center" })); };
  for (const theme of ["light", "dark"]) await shoot(`pic-card-put-in-box-deleted-${theme}`, DESKTOP, theme, deleted);
  // Sent: the developer sends the message from the box. It carries the pick, so the card settles as B (the agent's
  // turn start and end both read it).
  await shoot("pic-card-sent-light", DESKTOP, "light", async page => { await putInBox(null)(page);
    await box(page).press("Enter");
    await openTurnsFor(page, page.getByText(/^Ran \d+ commands?$|^Answered/).locator("visible=true").first(), { timeout: 90000 });
    await page.getByText(/^Ran \d+ commands?$/).locator("visible=true").first().click({ timeout: 20000 }).catch(() => undefined);
    const answered = page.getByText(/^Answered/).locator("visible=true").first();
    await answered.waitFor({ timeout: 90000 });
    await answered.evaluate(el => el.scrollIntoView({ block: "center" })); });
  const settled = size => async page => { await openChat(page, "Billing retries", billing.prompt); if (size) await page.setViewportSize(size);
    await openTurnsFor(page, page.getByText(/^Ran \d+ commands?$|^Answered/).locator("visible=true").first(), { timeout: 60000 });
    await page.getByText(/^Ran \d+ commands?$/).locator("visible=true").first().click({ timeout: 10000 }).catch(() => undefined);
    const answered = page.getByText(/^Answered/).locator("visible=true").first();
    await answered.waitFor({ timeout: 60000 });
    await answered.evaluate(el => el.scrollIntoView({ block: "center" })); };
  await shoot("pic-card-sent-dark", DESKTOP, "dark", settled(null));
  await shoot("pic-card-sent-phone-light", DESKTOP, "light", settled(PHONE));
  const detail = (title, wait) => async page => { await openHome(page); await openHomeRow(page, title); await page.getByText(wait).first().waitFor(); };
  for (const theme of ["light", "dark"]) await shoot(`pic-sent-home-${theme}`, DESKTOP, theme, async page => { await detail("Billing retries", "Billing retries")(page); await page.waitForTimeout(1500);
    if (await page.getByText(/^Retry declined cards\?$/).locator("visible=true").count() && await page.getByRole("button", { name: /^Put your Q1 answer/ }).count()) throw new Error("Home still asks Q1 after the send"); });
}
