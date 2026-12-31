// --only prs-review-threads (invariant 1122, docs/prs.md#reviews-on-the-description): description comments as resolvable
// threads, and a quote's press landing on its text or image. Invented data: the fixture's webhook-retry PR by Dana, reviewed by Kai.
import * as fs from "node:fs/promises";
import { join } from "node:path";

let kit;

export default {
  names: ["prs-review-threads"],
  review: true,
  traits: ["pr-stats", "prs-api"],
  init: k => { kit = k; },
  run: ({ shoot, call }) => threadShots({ shoot, call }),
};

/**
 * The webhook-retry PR in the pane on a desktop and on a 390x844 phone, dark: the composer's labelled quote, the Pending cards, landing on a
 * quote from the review box and on an image comment (before and after), Submit (the fake GitHub takes a pending review,
 * one FILE thread per comment, then the submit; their bodies checked), the sent threads drawn back under their
 * paragraph and image, and landing on a sent thread. Writes prs-review-threads.json.
 */
async function threadShots({ shoot, call }) {
  const { PHONE, PRS_REVIEWS_SENT, openHome, out, prsImagePng } = kit;
  const results = [];
  const key = "example/app#2210";
  const title = "Retry failed webhook deliveries with backoff";
  const url = (params = {}) => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  const visible = l => l.filter({ visible: true }).first();
  const MID = kit.BASE_DESKTOP;
  const theme = "dark";
  const view = await call("follow.pr-inbox", { fresh: true, wait: true });
  for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
  await call("follow.pr-review-act", { key, op: "discard" }).catch(() => {});
  const open = async (page, vp, phone) => {
    await prsImagePng(page);
    await page.setViewportSize(vp); await openHome(page);
    if (phone) await page.goto(url({ item: key }));
    else { await page.goto(url()); await visible(page.getByRole("button", { name: new RegExp(title) })).click(); }
    await visible(page.getByText(/every 30 min for a day/)).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(900);
  };
  const state = page => page.evaluate(() => ({ text: document.body.innerText, overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    on: globalThis.CSS?.highlights?.get?.("follow-up-review-on")?.size ?? -1 }));
  const select = (page, phrase) => page.evaluate(p => {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const i = n.data.indexOf(p); if (i < 0 || !n.parentElement || n.parentElement.getBoundingClientRect().width === 0) continue;
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + p.length);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      n.parentElement.scrollIntoView({ block: "center" }); document.dispatchEvent(new Event("selectionchange")); return true;
    }
    return false;
  }, phrase);
  const toBottom = page => page.evaluate(() => { for (const el of document.querySelectorAll("*")) if (el.scrollHeight > el.clientHeight + 40 && getComputedStyle(el).overflowY !== "visible") el.scrollTop = el.scrollHeight; });
  const record = (shot, s, ok, extra = {}) => results.push({ shot, overflow: s.overflow, ok: ok && !s.overflow, ...extra });

  await shoot(`prs-review-threads-composer-1440-${theme}`, MID, theme, async page => {
    await open(page, MID, false);
    if (!await select(page, "every 30 min for a day")) throw new Error("no quote on screen");
    await page.waitForTimeout(400); await page.keyboard.press("c");
    await visible(page.getByRole("textbox", { name: "Your comment" })).fill("Stop after 6 hours? A day of retries can reach an endpoint long after it was fixed.");
    await page.waitForTimeout(400); const s = await state(page);
    record(`prs-review-threads-composer-1440-${theme}`, s, /From the description/i.test(s.text) && !/No changed files/.test(s.text));
    await visible(page.getByRole("button", { name: /Add to review/ })).click();
    await visible(page.getByLabel("Pending comment 1")).waitFor();
  }, { noWide: true });
  // The image comment, by the same act the viewer's composer sends: a box at the top right of the delivery log.
  await call("follow.pr-review-act", { key, op: "add", image: 1, box: { x: 0.58, y: 0.06, w: 0.36, h: 0.3 }, body: "The status column is cut off here. Can it wrap?" });

  await shoot(`prs-review-threads-pending-1440-${theme}`, MID, theme, async page => {
    await open(page, MID, false);
    await visible(page.getByLabel("Pending comment 1")).evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(500);
    const s = await state(page);
    record(`prs-review-threads-pending-1440-${theme}`, s, /From the description/i.test(s.text) && s.text.includes("2 comments not sent yet"));
  }, { noWide: true });

  // Landing from the review box: before (the box's list), after (the quote marked, the block pulsing).
  for (const step of ["before", "after"]) await shoot(`prs-review-threads-land-text-${step}-1440-${theme}`, MID, theme, async page => {
    await open(page, MID, false); await toBottom(page); await page.waitForTimeout(300);
    await visible(page.getByRole("button", { name: "Approve…", exact: true })).click(); await page.waitForTimeout(400);
    if (step === "after") { await visible(page.getByRole("button", { name: /^Comment 1:/ })).click(); await page.waitForTimeout(450); }
    const s = await state(page);
    record(`prs-review-threads-land-text-${step}-1440-${theme}`, s, step === "before" || s.on > 0, { marked: s.on });
  }, { noWide: true });
  for (const step of ["before", "after"]) await shoot(`prs-review-threads-land-image-${step}-1440-${theme}`, MID, theme, async page => {
    await open(page, MID, false);
    const card = visible(page.getByLabel("Pending comment 2"));
    await card.evaluate(el => el.scrollIntoView({ block: "end" })); await page.waitForTimeout(300);
    if (step === "after") { await card.getByRole("link").first().click(); await page.waitForTimeout(450); }
    const s = await state(page);
    record(`prs-review-threads-land-image-${step}-1440-${theme}`, s, true);
  }, { noWide: true });

  // Phone: a Pending card, then a press on its quote.
  for (const step of ["pending", "landed"]) await shoot(`prs-review-threads-phone-${step}-${theme}`, PHONE, theme, async page => {
    await open(page, PHONE, true);
    const card = visible(page.getByLabel("Pending comment 1"));
    await card.evaluate(el => el.scrollIntoView({ block: "end" })); await page.waitForTimeout(300);
    if (step === "landed") { await card.getByRole("link").first().click(); await page.waitForTimeout(450); }
    const s = await state(page);
    record(`prs-review-threads-phone-${step}-${theme}`, s, step === "pending" || s.on > 0, { marked: s.on });
  }, { noWide: true });

  // Submit: a pending review, one FILE thread per comment, then the submit with the verdict.
  const before = PRS_REVIEWS_SENT.length;
  await shoot(`prs-review-threads-sent-1440-${theme}`, MID, theme, async page => {
    await open(page, MID, false);
    await visible(page.getByRole("button", { name: "Approve…", exact: true })).click(); await page.waitForTimeout(400);
    await visible(page.getByRole("radio", { name: /^Comment/ })).click();
    await visible(page.getByRole("button", { name: /^Submit(?! review)/ }).last()).click();
    await visible(page.getByText(/Commented on #\d+ with 2 comments/)).waitFor({ timeout: 30_000 });
    await visible(page.getByText(/every 30 min for a day/)).waitFor();
    await visible(page.getByLabel(/^Thread on Description/)).waitFor({ timeout: 30_000 });
    await visible(page.getByLabel(/^Thread on Description/)).evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(600);
    const s = await state(page);
    const sent = PRS_REVIEWS_SENT.slice(before).at(-1);
    const threads = sent?.threads ?? [];
    record(`prs-review-threads-sent-1440-${theme}`, s, threads.length === 2 && threads.every(t => t.path === "src/webhooks/retry.ts" && t.body.includes("follow-up:description v1")) && !sent.body,
      { threads });
  }, { noWide: true });
  await shoot(`prs-review-threads-land-thread-1440-${theme}`, MID, theme, async page => {
    await open(page, MID, false);
    const th = visible(page.getByLabel(/^Thread on Description/));
    await toBottom(page); await page.waitForTimeout(300);
    await th.getByRole("link").first().click(); await page.waitForTimeout(450);
    const s = await state(page);
    record(`prs-review-threads-land-thread-1440-${theme}`, s, s.on > 0, { marked: s.on });
  }, { noWide: true });
  await shoot(`prs-review-threads-phone-sent-${theme}`, PHONE, theme, async page => {
    await open(page, PHONE, true);
    await visible(page.getByLabel(/^Thread on Description/)).evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(500);
    const s = await state(page);
    record(`prs-review-threads-phone-sent-${theme}`, s, /From the description/i.test(s.text));
  }, { noWide: true });
  await fs.writeFile(join(out, "prs-review-threads.json"), JSON.stringify(results, null, 2));
  const bad = results.filter(r => !r.ok);
  if (bad.length) throw new Error(`prs-review-threads: ${bad.map(r => r.shot).join(", ")}`);
}
