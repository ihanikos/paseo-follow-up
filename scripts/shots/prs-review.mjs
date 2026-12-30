// --only prs-review: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-review"],
  review: true,
  traits: ["pr-stats", "prs-api"],
  init: k => { kit = k; },
  run: ({ shoot, call }) => prsReviewShots({ shoot, call }),
};

/**
 * prs-review (invariants 384, 385; docs/prs.md#reviews-on-the-description): #2210's description reviewed in the pane at
 * 1440 and on a 390x844 phone, light and dark. Desktop: text selected (the Comment button), the composer under its
 * paragraph, two waiting comments with their quotes highlighted, the split button's menu, the review box, the list row's
 * "Submit review · 2", and Submit's toast (the fake GitHub's one addPullRequestReview, its body checked). Phone: the
 * long-press offer, the docked composer, a waiting comment and the review sheet. `--prs-review-before` shoots only the pane
 * as main draws it and checks nothing. Writes prs-review.json.
 */
async function prsReviewShots({ shoot, call }) {
  const { BASE, PHONE, PRS_PUSHED, PRS_REVIEWS_SENT, VIEW, argv, clockFile, fail, openHome, out, prsImagePng, setDaemonClock } = kit;
  const before = argv.includes("--prs-review-before");
  const results = [];
  const key = "example/app#2210";
  const title = "Retry failed webhook deliveries with backoff";
  const url = (params = {}) => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  const visible = l => l.filter({ visible: true }).first();
  const view = await call("follow.pr-inbox", { fresh: true, wait: true });
  for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
  const reset = async () => {
    if (before) return;
    await call("follow.pr-review-act", { key, op: "discard" }).catch(() => {});
    // The last pass approved #2210, which took it out of Needs your review (invariant 384): a new push asks again.
    // The worker runs on the harness's clock, so the push is dated just after that review, as the worker saw it.
    if (PRS_REVIEWS_SENT.length) {
      const seen = await call("follow.pr-inbox", { wait: true }).catch(() => null);
      const at = seen?.prs?.find(p => p.number === 2210)?.yourReview?.at;
      PRS_PUSHED[2210] = (at ?? BASE + VIEW) + 1000;
      // The harness clock all but stands still (rate 0.001): step it past the push, so this pass's review is newer.
      const c = JSON.parse(await fs.readFile(clockFile, "utf8"));
      await setDaemonClock(Math.max(Math.round(c.fake + (Date.now() - c.real) * c.rate), PRS_PUSHED[2210]) + 2000);
      await call("follow.pr-inbox", { fresh: true, wait: true }).catch(() => {});
    }
  };
  const open = async (page, vp, phone) => {
    await page.setViewportSize(vp); await openHome(page);
    if (phone) await page.goto(url({ item: key }));
    else { await page.goto(url()); await visible(page.getByRole("button", { name: new RegExp(title) })).click(); }
    await visible(page.getByText(/every 30 min for a day/)).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(900);
  };
  const state = page => page.evaluate(() => {
    const pane = [...document.querySelectorAll('[data-testid="follow-up-pr-pane"]')].find(el => el.getBoundingClientRect().width > 0) ?? document.body;
    return { text: document.body.innerText, pane: pane.innerText, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
  });
  // Select a phrase the way a mouse would: a DOM range over the text node holding it (selectionchange follows).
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
  const add = async (page, phrase, words, viaKey) => {
    if (!await select(page, phrase)) throw new Error(`prs-review: no "${phrase}" on screen`);
    await page.waitForTimeout(400);
    if (viaKey) await page.keyboard.press("c"); else await visible(page.getByRole("button", { name: /^Comment(?![… ])/ })).click();
    const field = visible(page.getByRole("textbox", { name: "Your comment" }));
    await field.fill(words); return field;
  };
  const MID = { width: 1440, height: 900 };
  for (const theme of ["light", "dark"]) {
    if (before) {
      for (const [size, vp] of [["1440", MID], ["phone", PHONE]]) await shoot(`prs-review-before-${size}-${theme}`, vp, theme, async page => {
        await open(page, vp, size === "phone"); const s = await state(page);
        results.push({ shot: `prs-review-before-${size}-${theme}`, overflow: s.overflow, ok: true });
      }, { noWide: true });
      // Part 2's before: the description's image in the pane, then a click on it (no drawing before invariant 386).
      for (const [size, vp] of [["1440", MID], ["phone", PHONE]]) for (const step of ["image", "viewer"]) await shoot(`prs-review-before-${step}-${size}-${theme}`, vp, theme, async page => {
        await prsImagePng(page); await open(page, vp, size === "phone");
        const img = page.getByText(/Delivery log with retries/).or(page.getByRole("button", { name: /Delivery log with retries/ })).filter({ visible: true }).first();
        await img.waitFor({ timeout: 30_000 }).catch(() => {}); await img.evaluate(el => el.scrollIntoView({ block: "center" })).catch(() => {}); await page.waitForTimeout(800);
        if (step === "viewer") { await img.click().catch(() => {}); await page.waitForTimeout(800); }
        const s = await state(page);
        results.push({ shot: `prs-review-before-${step}-${size}-${theme}`, overflow: s.overflow, ok: true });
      }, { noWide: true });
      continue;
    }
    await reset();
    await shoot(`prs-review-select-1440-${theme}`, MID, theme, async page => {
      await prsImagePng(page); await open(page, MID, false);
      await select(page, "every 30 min for a day"); await page.waitForTimeout(500);
      const shown = await visible(page.getByRole("button", { name: /^Comment(?![… ])/ })).isVisible().catch(() => false);
      const s = await state(page);
      results.push({ shot: `prs-review-select-1440-${theme}`, overflow: s.overflow, button: shown, ok: shown && !s.overflow });
    }, { noWide: true });
    await shoot(`prs-review-composer-1440-${theme}`, MID, theme, async page => {
      await open(page, MID, false);
      await add(page, "every 30 min for a day", "Stop after 6 hours? A day of retries can hit a customer's endpoint long after they fixed it.", true);
      await page.waitForTimeout(400); const s = await state(page);
      results.push({ shot: `prs-review-composer-1440-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("Add to review") });
    }, { noWide: true });
    await shoot(`prs-review-pending-1440-${theme}`, MID, theme, async page => {
      await open(page, MID, false);
      await add(page, "every 30 min for a day", "Stop after 6 hours? A day of retries can hit a customer's endpoint long after they fixed it.");
      await visible(page.getByRole("button", { name: /Add to review/ })).click();
      await visible(page.getByLabel("Pending comment 1")).waitFor();
      await add(page, "shows each attempt and its status", "Does it show the response code too? That's what support asks for first.");
      await visible(page.getByRole("button", { name: /Add to review/ })).click();
      await visible(page.getByLabel("Pending comment 2")).waitFor();
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      await visible(page.getByLabel("Pending comment 1")).evaluate(el => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(500); const s = await state(page);
      const lit = await page.evaluate(() => { const h = globalThis.CSS?.highlights?.get?.("follow-up-review"); return h ? h.size : -1; });
      results.push({ shot: `prs-review-pending-1440-${theme}`, overflow: s.overflow, highlights: lit, ok: !s.overflow && s.text.includes("2 comments not sent yet") && s.text.includes("Send all") && lit !== 0 });
    }, { noWide: true });
    await shoot(`prs-review-menu-1440-${theme}`, MID, theme, async page => {
      await open(page, MID, false);
      await visible(page.getByRole("button", { name: "More ways to review" })).click(); await page.waitForTimeout(400);
      const s = await state(page);
      results.push({ shot: `prs-review-menu-1440-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("Request changes") });
    }, { noWide: true });
    await shoot(`prs-review-box-1440-${theme}`, MID, theme, async page => {
      await open(page, MID, false);
      await visible(page.getByRole("button", { name: "Approve…", exact: true })).click(); await page.waitForTimeout(400);
      const summary = visible(page.getByRole("textbox", { name: "Summary" }));
      // Each theme its own words: the same ones sent twice on one commit are asked about first.
      await summary.fill(`Looks right overall; two ${theme === "light" ? "questions" : "remarks"} on the retry window.`); await summary.blur(); await page.waitForTimeout(500);
      const s = await state(page);
      results.push({ shot: `prs-review-box-1440-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("Discard review") && s.text.includes("Approve") });
    }, { noWide: true });
    await shoot(`prs-review-row-1440-${theme}`, MID, theme, async page => {
      await page.setViewportSize(MID); await openHome(page); await page.goto(url());
      const row = visible(page.getByRole("button", { name: new RegExp(title) }));
      await row.waitFor({ timeout: 60_000 }); await row.hover(); await page.waitForTimeout(500);
      const s = await state(page);
      results.push({ shot: `prs-review-row-1440-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("Submit review · 2") });
    }, { noWide: true });
    await shoot(`prs-review-sent-1440-${theme}`, MID, theme, async page => {
      await open(page, MID, false);
      const sent = PRS_REVIEWS_SENT.length;
      await visible(page.getByRole("button", { name: "Approve…", exact: true })).click(); await page.waitForTimeout(400);
      await visible(page.getByRole("button", { name: /^Submit(?! review)/ }).last()).click();
      const sentIt = visible(page.getByText(/Approved #\d+ with 2 comments/)), again = visible(page.getByText(/These very words were sent already/));
      await sentIt.or(again).first().waitFor({ timeout: 30_000 });
      // The second theme sends what the first one did: the page asks once more before the same words go again.
      if (await again.isVisible()) { await visible(page.getByRole("button", { name: /^Submit(?! review)/ }).last()).click(); await sentIt.waitFor({ timeout: 30_000 }); }
      // The list stands still under the pointer (invariant 489), and Submit left it there.
      await page.mouse.move(MID.width - 20, 20);
      // The PR just reviewed leaves Needs your review at once, before the fake's search shows the review (invariant 384).
      await page.waitForFunction(() => /Needs your review\s*2\b/.test(document.body.innerText), null, { timeout: 15_000 }).catch(() => undefined);
      await page.waitForTimeout(300);
      const s = await state(page); const got = PRS_REVIEWS_SENT[sent];
      const body = String(got?.body ?? "");
      results.push({ shot: `prs-review-sent-1440-${theme}`, overflow: s.overflow, event: got?.event, body, ok: !s.overflow && PRS_REVIEWS_SENT.length === sent + 1 && got?.event === "APPROVE" && got?.commit === "7d1e2210a"
        && body.startsWith("Looks right overall") && body.includes("> every 30 min for a day") && body.indexOf("every 30 min") < body.indexOf("each attempt") && !s.text.includes("not sent yet") && /Needs your review\s*2\b/.test(s.text)
        // It moves to Waiting for author (invariant 326), and the developer is "You" on the reviewers line.
        // (3: #2217 already waits on its author, from #719's fixture.)
        && /Waiting for author\s*3\b/.test(s.text) && s.text.includes("You approved") && !s.text.includes("Kai approved") });
    }, { noWide: true });
    // Part 2 (invariant 386): a box on the description's image, drawn in the viewer, sent, and read back in Conversation.
    if (!before) {
      await reset();
      // The signed image must load through the fake (harnessImages): say why when it doesn't.
      const probe = await call("follow.pr-image", { url: "https://private-user-images.githubusercontent.com/1/5c1f0e2a-2210.png?jwt=fixture-signed" }).then(r => `ok ${r.dataUrl.length}`, e => `error: ${e?.message ?? e}`);
      console.log(`[prs-review] image probe: ${probe}`);
      if (!probe.startsWith("ok")) results.push({ shot: `prs-review-image-probe-${theme}`, probe, ok: false });
      const thumb = page => visible(page.getByRole("button", { name: /View image: Delivery log with retries/ }));
      const openViewer = async page => {
        const t = thumb(page); await t.waitFor({ timeout: 30_000 }); await t.scrollIntoViewIfNeeded(); await t.click();
        await visible(page.getByText("Drag to draw a box")).waitFor({ timeout: 10_000 }); await page.waitForTimeout(400);
      };
      // The "Attempts" and "Last try" columns of the invented delivery log: x 0.70-0.975, y 0.26-0.85.
      const drag = async page => {
        const b = await visible(page.getByLabel("Draw a box on the image")).boundingBox();
        await page.mouse.move(b.x + b.width * 0.70, b.y + b.height * 0.26); await page.mouse.down();
        await page.mouse.move(b.x + b.width * 0.85, b.y + b.height * 0.55, { steps: 6 }); await page.mouse.move(b.x + b.width * 0.975, b.y + b.height * 0.85, { steps: 6 }); await page.mouse.up();
        await page.waitForTimeout(300);
      };
      const IMG_WORDS = "These should show when the next retry is due, not only the count.";
      await shoot(`prs-review-image-viewer-1440-${theme}`, MID, theme, async page => {
        await open(page, MID, false); await openViewer(page); await drag(page);
        const field = visible(page.getByRole("textbox", { name: "Your comment" })); await field.fill(IMG_WORDS); await page.waitForTimeout(300);
        const s = await state(page);
        results.push({ shot: `prs-review-image-viewer-1440-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("box at the right side") && s.text.includes("Add to review") });
      }, { noWide: true });
      await shoot(`prs-review-image-keys-1440-${theme}`, MID, theme, async page => {
        await open(page, MID, false); await openViewer(page);
        await page.keyboard.press("b"); for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight"); for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowDown");
        await page.keyboard.press("Enter"); await page.waitForTimeout(300);
        const composer = await visible(page.getByRole("textbox", { name: "Your comment" })).isVisible().catch(() => false);
        await page.keyboard.press("Escape"); await page.waitForTimeout(300);
        const stillOpen = await visible(page.getByText("Drag to draw a box")).isVisible().catch(() => false);
        await page.keyboard.press("Escape"); await page.waitForTimeout(400);
        const closed = !(await page.getByText("Drag to draw a box").first().isVisible().catch(() => false));
        // The render: the viewer again with a box from B, moved right and made taller with the keys, before Enter.
        await openViewer(page);
        await page.keyboard.press("b"); for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight"); for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowDown");
        await page.waitForTimeout(300);
        const s = await state(page);
        const said = s.text.includes("Box at the right side") || s.text.includes("Box at");
        results.push({ shot: `prs-review-image-keys-1440-${theme}`, overflow: s.overflow, composer, stillOpen, closed, said, ok: composer && stillOpen && closed && s.text.includes("Comment on this box") });
      }, { noWide: true });
      await shoot(`prs-review-image-pending-1440-${theme}`, MID, theme, async page => {
        await open(page, MID, false); await openViewer(page); await drag(page);
        await visible(page.getByRole("textbox", { name: "Your comment" })).fill(IMG_WORDS);
        await visible(page.getByRole("button", { name: /Add to review/ })).click(); await page.waitForTimeout(500);
        const numbered = await page.getByText("1", { exact: true }).count();
        await page.keyboard.press("Escape"); await page.waitForTimeout(400);
        await visible(page.getByLabel("Pending comment 1")).evaluate(el => el.scrollIntoView({ block: "end" })); await page.waitForTimeout(400);
        const s = await state(page);
        results.push({ shot: `prs-review-image-pending-1440-${theme}`, overflow: s.overflow, ok: !s.overflow && numbered > 0 && s.pane.includes("Delivery log with retries · box at the right side") && s.text.includes("1 comment not sent yet") });
      }, { noWide: true });
      await shoot(`prs-review-image-sent-1440-${theme}`, MID, theme, async page => {
        await open(page, MID, false);
        const sent = PRS_REVIEWS_SENT.length;
        await visible(page.getByRole("button", { name: "Approve…", exact: true })).click(); await page.waitForTimeout(400);
        await visible(page.getByRole("radio", { name: /Comment/ })).click();
        await visible(page.getByRole("button", { name: /^Submit(?! review)/ }).last()).click();
        await visible(page.getByText(/Commented on #2210 with 1 comment/)).waitFor({ timeout: 30_000 });
        const body = String(PRS_REVIEWS_SENT[sent]?.body ?? "");
        await visible(page.getByLabel(/Review by You/)).waitFor({ timeout: 30_000 });
        await visible(page.getByLabel(/Review by You/)).evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(600);
        const s = await state(page);
        results.push({ shot: `prs-review-image-sent-1440-${theme}`, overflow: s.overflow, body, ok: !s.overflow && /<img src="https:\/\/github\.com\/user-attachments\/assets\/5c1f0e2a-2210" width="360" alt="Delivery log with retries">/.test(body)
          && /<!-- follow-up:box v1 image=1 x=0\.\d+ y=0\.\d+ w=0\.\d+ h=0\.\d+ -->/.test(body) && body.includes("**In the image above, right side, about a third of the width:**") && !/jwt=/.test(body)
          && s.pane.includes("Rin Quill") && s.pane.includes(IMG_WORDS) && !s.pane.includes("In the image above, right side") && s.pane.includes("You · ") });
      }, { noWide: true });
      await reset();
      await shoot(`prs-review-phone-viewer-${theme}`, PHONE, theme, async page => {
        await open(page, PHONE, true); await thumb(page).scrollIntoViewIfNeeded(); await thumb(page).click(); await page.waitForTimeout(600);
        const s = await state(page);
        results.push({ shot: `prs-review-phone-viewer-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("Comment") && !s.text.includes("Drag to draw a box") });
      });
      await shoot(`prs-review-phone-draw-${theme}`, PHONE, theme, async page => {
        await open(page, PHONE, true); await thumb(page).scrollIntoViewIfNeeded(); await thumb(page).click(); await page.waitForTimeout(500);
        await visible(page.getByRole("button", { name: "Comment", exact: true })).click(); await page.waitForTimeout(400);
        await drag(page);
        await visible(page.getByRole("textbox", { name: "Your comment" })).fill("These should show when the next retry is due"); await page.waitForTimeout(300);
        const s = await state(page);
        results.push({ shot: `prs-review-phone-draw-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("Cancel to zoom") && !s.text.includes("Whole image") && s.text.includes("Add to review") });
      });
    }
    // Phone: long-press a paragraph, Comment on this, the docked composer, then the review sheet from the dock.
    await reset();
    await shoot(`prs-review-phone-offer-${theme}`, PHONE, theme, async page => {
      await open(page, PHONE, true);
      const para = visible(page.getByText(/Ran the suite and replayed/));
      await para.scrollIntoViewIfNeeded(); const b = await para.boundingBox();
      await page.mouse.move(b.x + 20, b.y + 8); await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up(); await page.waitForTimeout(400);
      const s = await state(page);
      results.push({ shot: `prs-review-phone-offer-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("Comment on this") });
    });
    await shoot(`prs-review-phone-composer-${theme}`, PHONE, theme, async page => {
      await open(page, PHONE, true);
      const para = visible(page.getByText(/Ran the suite and replayed/));
      await para.scrollIntoViewIfNeeded(); const b = await para.boundingBox();
      await page.mouse.move(b.x + 20, b.y + 8); await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up(); await page.waitForTimeout(300);
      await visible(page.getByRole("button", { name: "Comment on this" })).click();
      await visible(page.getByRole("textbox", { name: "Your comment" })).fill("Which 40? A note on how they were picked would help the next person.");
      await page.waitForTimeout(400); const s = await state(page);
      results.push({ shot: `prs-review-phone-composer-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("Add to review") });
    });
    await shoot(`prs-review-phone-pending-${theme}`, PHONE, theme, async page => {
      await open(page, PHONE, true);
      const para = visible(page.getByText(/Ran the suite and replayed/));
      await para.scrollIntoViewIfNeeded(); const b = await para.boundingBox();
      await page.mouse.move(b.x + 20, b.y + 8); await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up(); await page.waitForTimeout(300);
      await visible(page.getByRole("button", { name: "Comment on this" })).click();
      await visible(page.getByRole("textbox", { name: "Your comment" })).fill("Which 40? A note on how they were picked would help the next person.");
      await visible(page.getByRole("button", { name: /Add to review/ })).click();
      await visible(page.getByLabel("Pending comment 1")).evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(400);
      const s = await state(page);
      results.push({ shot: `prs-review-phone-pending-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("1 comment not sent yet") && s.text.includes("Approve…") });
    });
    await shoot(`prs-review-phone-sheet-${theme}`, PHONE, theme, async page => {
      await open(page, PHONE, true);
      await visible(page.getByRole("button", { name: "Approve…", exact: true })).click(); await page.waitForTimeout(600);
      const s = await state(page);
      results.push({ shot: `prs-review-phone-sheet-${theme}`, overflow: s.overflow, ok: !s.overflow && s.text.includes("Discard review") });
    });
    await reset();
  }
  await fs.writeFile(join(out, "prs-review.json"), JSON.stringify(results, null, 2));
  const bad = results.filter(r => !r.ok);
  if (bad.length && !before) fail(`prs-review: ${JSON.stringify(bad)}`);
}
