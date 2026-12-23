// --only done-reply (invariant a-quiet-link-opens-its-field): a card answered by Done alone shows Done and one Reply on
// every surface: the chat card, the side panel, Home's pane and the phone; `open` is the field Reply opens, `turn-end-open`
// is the turn-end card of an action with no task behind it, words typed in its Reply: Done is off it until Cancel.
// `--done-reply-before` names the shots `before-done-reply-*` for a run on an older build. All data fictional.
import { openHomeRow } from "../ui-home.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const SPEC = { title: "Export bucket", prompt: "ACME-931: move the exports to the new bucket." };
const PLAIN = { title: "Key rotation", prompt: "ACME-934: rotate the staging key." };
const ASK = "Add the staging key to the export service";

export default {
  names: ["done-reply"],
  review: true,
  init: k => { kit = k; },
  states: () => [{ key: "done-reply", ...SPEC, minute: 203,
    steps: [rpc("follow.enroll", { goal: "ACME-931 Export bucket" }),
      { item: { type: "assistant_message", text: "The exports write to the new bucket. The staging run needs its key first." } },
      rpc("follow.obligation", { title: "Staging key for the export service", status: "blocked", need: "action", ask: `${ASK}, then say it's done: the staging run can't write without it.`, enable_follow_up: false }),
      rpc("follow.needs-you", { kind: "action", ask: ASK })] },
  { key: "done-reply-plain", ...PLAIN, minute: 202,
    steps: [rpc("follow.enroll", { goal: "ACME-934 Key rotation" }),
      { item: { type: "assistant_message", text: "The new key works on staging. The old one is still active." } },
      rpc("follow.needs-you", { kind: "action", ask: "Revoke the old staging key" })] }],
  run: ({ shoot }) => shots({ shoot }),
};

async function shots({ shoot }) {
  const { PHONE, argv, openChat, openHome } = kit;
  const name = n => `${argv.includes("--done-reply-before") ? "before-" : ""}done-reply-${n}`;
  const done = page => page.getByRole("button", { name: /^Done/ }).filter({ visible: true });
  const reply = page => page.getByRole("button", { name: /^(Reply to Q|Write a reply to Q)/ }).filter({ visible: true }).first();
  const settle = async (page, n) => {
    await page.waitForTimeout(1500);
    if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${n} scrolls sideways`);
  };
  const open = async page => { await reply(page).click(); await page.getByRole("textbox", { name: /answer/i }).filter({ visible: true }).first().waitFor({ timeout: 20_000 }); };
  for (const theme of ["light", "dark"]) {
    await shoot(name(`panel-${theme}`), { width: 1440, height: 900 }, theme, async page => {
      await openChat(page, SPEC.title, SPEC.prompt);
      await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
      await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
      await page.locator('[data-testid="follow-up-view-panel"]').filter({ visible: true }).first().waitFor({ timeout: 60_000 });
      await reply(page).waitFor({ timeout: 60_000 }); await page.mouse.move(700, 880); await settle(page, "panel");
    });
    for (const [place, at] of [["home", { width: 1440, height: 900 }], ["phone", { ...PHONE, height: 844 }]]) for (const state of ["", "-open"]) {
      await shoot(name(`${place}${state}-${theme}`), at, theme, async page => {
        await openHome(page); await page.setViewportSize(at); await openHomeRow(page, SPEC.title);
        await done(page).first().waitFor({ timeout: 60_000 }); await reply(page).waitFor({ timeout: 60_000 });
        if (state) await open(page);
        await settle(page, place);
      }, { noWide: "the same card as Home at 1440" });
    }
  }
  // Done with no words in the Reply would settle the card and lose them, so it is off the card while that Reply is open.
  for (const [place, at] of [["turn-end-open", { width: 1440, height: 900 }], ["turn-end-open-phone", { ...PHONE, height: 844 }]]) for (const theme of ["light", "dark"]) {
    await shoot(name(`${place}-${theme}`), at, theme, async page => {
      if (place.endsWith("phone")) { await openHome(page); await page.setViewportSize(at); await openHomeRow(page, PLAIN.title); }
      else await openChat(page, PLAIN.title, PLAIN.prompt);
      const link = page.getByRole("button", { name: "Reply to this card" }).filter({ visible: true }).first();
      await link.waitFor({ timeout: 60_000 }); await link.click();
      const field = page.getByRole("textbox", { name: "Your reply to this card" }).filter({ visible: true }).first();
      await field.waitFor({ timeout: 20_000 }); await field.fill("Which vault holds the old key?");
      await settle(page, place);
    }, { noWide: "the same card as at 1440" });
  }
}
