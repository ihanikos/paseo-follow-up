// --only pr-hover: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { homeRow } from "../ui-home.mjs";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["pr-hover"],
  review: true,
  traits: ["prs-api", "reviewer-ravi"],
  init: k => { kit = k; },
  run: ({ shoot, call, cli, out }) => prHoverShots({ shoot, call, cli, out }),
};

/**
 * pr-hover (invariants 461, 462): a PR link's preview on hover (a Needs-you card's Open pull request, Home's row chip,
 * a question's PR urls), its long description scrolled, text selected in it, flipped above a link near the bottom, the
 * phone's long-press sheet; then a press opening the PR beside it (listed and unlisted), timed from the click to the first
 * paint and to the loaded description, cold and warm. Sizes: panel, phone, 1440, 1920, 2560; light and dark. Writes
 * pr-hover.json (each shot's preview box, overflow, and the timings).
 */
async function prHoverShots({ shoot, call, out }) {
  const { PHONE, PH_STATES, REVIEW_MODE_STATES, openChat, openHome } = kit;
  const results = [];
  // The capture moves the pointer away and blurs focus before its picture; a preview needs both kept.
  const shot = (n, vp, t, d) => shoot(n, vp, t, async page => { page.keepPointer = true; page.keepFocus = true; await d(page); }, { noWide: true });
  const view = await call("follow.pr-inbox", { fresh: true, wait: true });
  for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
  const audit = REVIEW_MODE_STATES[0], imp = PH_STATES[0];
  const visible = l => l.filter({ visible: true }).first();
  const preview = page => visible(page.locator('[data-follow-pr-preview]'));
  const facts = async (page, shot) => {
    const box = await preview(page).boundingBox().catch(() => null);
    const vw = page.viewportSize();
    const r = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > window.innerWidth, err: /Couldn't read|Something went wrong/.test(document.body.innerText) }));
    const inside = !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vw.width + 1 && box.y + box.height <= vw.height + 1;
    results.push({ shot, box, inside, ...r, ok: !!box && inside && !r.overflow && !r.err });
  };
  // Off the link first, a beat for the pane to settle, then onto it (a second try if a re-render ate the first enter).
  const hover = async (page, link) => { await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur()); for (let i = 0; i < 4; i++) { await page.mouse.move(2, 2); await page.waitForTimeout(700); if (!await link.scrollIntoViewIfNeeded().then(() => link.hover()).then(() => true, () => false)) continue; if (await preview(page).waitFor({ timeout: 4000 }).then(() => true, () => false)) break; } await preview(page).waitFor({ timeout: 2000 }); await page.getByText(/^(A short change|Moves the|Webhook deliveries)/).filter({ visible: true }).first().waitFor({ timeout: 30_000 }).catch(() => {}); await page.waitForTimeout(500); };
  const cardLink = page => visible(page.getByRole("link", { name: "Open pull request #246" }));
  const homeAudit = async (page, vp) => { await page.setViewportSize(vp); await openHome(page); const row = await homeRow(page, `${audit.title}. Add reviewers`); await row.getByText(audit.title, { exact: true }).first().click(); await cardLink(page).waitFor({ timeout: 60_000 }); };
  const panelAudit = async (page, vp) => { await page.setViewportSize(vp); await openChat(page, audit.title, audit.prompt); await page.getByRole("button", { name: "Follow-up", exact: true }).last().click(); await cardLink(page).waitFor({ timeout: 60_000 }); };
  const SIZES = [["1440", { width: 1440, height: 900 }], ["1920", { width: 1920, height: 1080 }], ["2560", { width: 2560, height: 1440 }]];
  for (const theme of ["light", "dark"]) {
    // Needs you card's link: Home's detail pane at each desktop size, the workspace panel, and the phone's sheet.
    for (const [label, vp] of SIZES) await shot(`ph-card-${label}-${theme}`, vp, theme, async page => { await homeAudit(page, vp); await hover(page, cardLink(page)); await facts(page, `ph-card-${label}-${theme}`);
      results.at(-1).align = await preview(page).evaluate(root => { const el = [...root.querySelectorAll("*")].find(n => n.childElementCount === 0 && /^3 passed$/.test(n.textContent ?? "")); const out = []; for (let n = el; n; n = n.parentElement) out.push(`${n.tagName}${n.getAttribute("role") ? `[${n.getAttribute("role")}]` : ""}:${getComputedStyle(n).textAlign}:${n.style.textAlign || "-"}`); return out.slice(0, 30); }).catch(e => String(e));
      // A fact's value sits beside its label: the browser centres a <button>'s text outside the app root (pr-link.tsx resetButtons).
      results.at(-1).ok &&= Array.isArray(results.at(-1).align) && /^SPAN:start/.test(results.at(-1).align[0] ?? ""); });
    await shot(`ph-card-panel-${theme}`, { width: 1280, height: 900 }, theme, async page => { await panelAudit(page, { width: 1280, height: 900 }); await hover(page, cardLink(page)); await facts(page, `ph-card-panel-${theme}`); });
    // Home's row: the PR chip on the list row.
    await shot(`ph-row-1440-${theme}`, SIZES[0][1], theme, async page => {
      await page.setViewportSize(SIZES[0][1]); await openHome(page);
      // Webhook signing's review row carries its PR's link chip, "Open #170" (shared/row-chips.ts openpr).
      const chip = visible(page.getByText("Open #170", { exact: true }));
      await chip.waitFor({ timeout: 60_000 }); await hover(page, chip); await facts(page, `ph-row-1440-${theme}`);
    });
    // A question's PR urls: the unlisted one (so the long description, PRS_BODY_LONG) scrolled inside; the listed one
    // (short description) with a line selected. The scrolled shot fails when nothing in the preview scrolled.
    const qLink = (page, n) => visible(page.locator(`a[href="https://github.com/example/app/pull/${n}"]`));
    const homeImport = async (page, vp) => { await page.setViewportSize(vp); await openHome(page); await openHomeRow(page, imp.title); await qLink(page, 2210).waitFor({ timeout: 60_000 }); };
    await shot(`ph-scrolled-1440-${theme}`, SIZES[0][1], theme, async page => {
      await homeImport(page, SIZES[0][1]); await hover(page, qLink(page, 2299));
      const box = await preview(page).boundingBox(); await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.7); await page.mouse.wheel(0, 600); await page.waitForTimeout(600);
      await facts(page, `ph-scrolled-1440-${theme}`);
      results.at(-1).scrolled = await preview(page).evaluate(el => [...el.querySelectorAll("*")].some(n => n.scrollTop > 0)); results.at(-1).ok &&= results.at(-1).scrolled;
    });
    await shot(`ph-selected-1440-${theme}`, SIZES[0][1], theme, async page => {
      await homeImport(page, SIZES[0][1]); await hover(page, qLink(page, 2210));
      const line = visible(preview(page).getByText(/^Webhook deliveries that fail/));
      const b = await line.boundingBox(); await page.mouse.move(b.x + 2, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + Math.min(b.width, 360), b.y + b.height / 2, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(400);
      await facts(page, `ph-selected-1440-${theme}`);
      results.at(-1).selection = await page.evaluate(() => String(window.getSelection())); results.at(-1).ok &&= results.at(-1).selection.length > 10;
    });
    // Beside (previewPlace): a link in the chat's Follow-up card opens to the side of the chat column when the whole
    // preview fits there, never over the text being read; a narrow window keeps it below.
    const side = async (page, link, shot) => {
      const lb = await link.boundingBox(), pb = await preview(page).boundingBox();
      results.at(-1).side = !pb || !lb ? null : pb.x >= lb.x + lb.width ? "right" : pb.x + pb.width <= lb.x ? "left" : pb.y >= lb.y + lb.height ? "below" : "above";
      results.at(-1).shotSide = shot;
    };
    const chatLink = page => page.locator('a[href="https://github.com/example/app/pull/246"], [role="link"][aria-label="Open pull request #246"]').filter({ visible: true });
    for (const [label, vp] of [SIZES[0], SIZES[2]]) await shot(`ph-side-chat-${label}-${theme}`, vp, theme, async page => {
      await panelAudit(page, vp);
      // The chat column's link: the leftmost visible one (the panel's sits at the right edge).
      const links = await chatLink(page).all(); let best = null, bx = Infinity;
      for (const l of links) { const b = await l.boundingBox(); if (b && b.x < bx) { bx = b.x; best = l; } }
      await hover(page, best ?? cardLink(page)); await facts(page, `ph-side-chat-${label}-${theme}`); await side(page, best ?? cardLink(page), "chat");
    });
    // Below still wins: at 1024 wide the chat column's link has under a preview's width on either side, and the tall window leaves room under it.
    await shot(`ph-side-narrow-${theme}`, { width: 1024, height: 1400 }, theme, async page => {
      await panelAudit(page, { width: 1024, height: 1400 });
      const links = await chatLink(page).all(); let best = null, bx = Infinity;
      for (const l of links) { const b = await l.boundingBox(); if (b && b.x < bx) { bx = b.x; best = l; } }
      await hover(page, best ?? cardLink(page)); await facts(page, `ph-side-narrow-${theme}`); await side(page, best ?? cardLink(page), "narrow");
    });
    // Flipped: the link near the window's bottom edge, so the preview opens above it.
    await shot(`ph-flipped-1440-${theme}`, { width: 1440, height: 640 }, theme, async page => {
      await homeImport(page, { width: 1440, height: 640 });
      const link = qLink(page, 2299);
      // No scroll: at 640 high the question's second link sits ~170 px above the edge, less than the preview needs below.
      await page.waitForTimeout(300); await hover(page, link); await page.waitForTimeout(700);
      await facts(page, `ph-flipped-1440-${theme}`);
      const lb = await link.boundingBox(), pb = await preview(page).boundingBox(); results.at(-1).above = !!pb && !!lb && pb.y + pb.height <= lb.y + 1;
    });
    // Phone: a long press opens the preview as a sheet.
    await shoot(`ph-sheet-phone-${theme}`, PHONE, theme, async page => {
      page.keepPointer = true; page.keepFocus = true;
      await homeImport(page, PHONE); await page.waitForTimeout(600);
      const link = qLink(page, 2299); await link.scrollIntoViewIfNeeded(); const b = await link.boundingBox();
      // A held touch (the phone browser has no hover): touchstart, 800 ms, touchend.
      const cdp = await page.context().newCDPSession(page);
      const at = [{ x: Math.round(b.x + Math.min(40, b.width / 2)), y: Math.round(b.y + b.height / 2) }];
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at }); await page.waitForTimeout(800);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.getByText("Drop the legacy CSV importer").filter({ visible: true }).first().waitFor({ timeout: 15_000 }); await page.waitForTimeout(1500);
      results.push({ shot: `ph-sheet-phone-${theme}`, ok: await page.getByText("Pull request #2299", { exact: true }).filter({ visible: true }).count() > 0 });
    }, { noWide: true, mobile: true });
  }
  // The PR's workspace waits on a question: the pane's line beside Open workspace, and a press opens it on Home.
  const retries = PH_STATES[1];
  const prsAt = key => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?param.item=${encodeURIComponent(key)}&param.n=${Date.now()}`;
  // One Needs-you item per ask (2c927dbee): the line reads that ask, its word and the question's title.
  const waitingLine = page => visible(page.getByRole("link", { name: /^Waiting on you\. Decision: Retry for 24 or 72 hours\?/ }));
  const openWaiting = async (page, vp) => {
    await page.setViewportSize(vp); await openHome(page); await homeRow(page, retries.title);
    await page.goto(prsAt("example/app#2210")); await waitingLine(page).waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
  };
  for (const theme of ["light", "dark"]) for (const [label, vp] of [["1440", SIZES[0][1]], ["2560", SIZES[2][1]], ["phone", PHONE]]) {
    await shot(`ph-waiting-${label}-${theme}`, vp, theme, async page => {
      await openWaiting(page, vp);
      const line = await waitingLine(page).boundingBox(), ws = await visible(page.getByRole("button", { name: "Open workspace" })).boundingBox().catch(() => null);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      results.push({ shot: `ph-waiting-${label}-${theme}`, line, ws, ok: !!line && !overflow });
    });
  }
  await shot("ph-waiting-opened-1440-light", SIZES[0][1], "light", async page => {
    await openWaiting(page, SIZES[0][1]); await waitingLine(page).click();
    const ok = await visible(page.getByText("Failed deliveries retry with backoff.", { exact: false })).waitFor({ timeout: 20_000 }).then(() => true, () => false);
    await page.waitForTimeout(600);
    results.push({ shot: "ph-waiting-opened-1440-light", ok });
  });
  // Click timings (invariant 462): a press on a question's PR url opens it beside the question; first paint is the
  // panel, loaded is its description. Cold: a fresh page and a PR whose detail nobody read yet; warm: the same press
  // again after Esc. Open full page then opens the PR's page, whose Back returns.
  const timings = [];
  const panel = page => visible(page.getByTestId("follow-up-pr-panel"));
  const time = async (page, n, kind) => {
    const t0 = Date.now();
    await qLink(page, n).click();
    const first = await panel(page).waitFor({ timeout: 20_000 }).then(() => Date.now() - t0, () => null);
    const loaded = await visible(panel(page).getByText(/^(Moves the CSV importer|Webhook deliveries that fail)/)).waitFor({ timeout: 30_000 }).then(() => Date.now() - t0, () => null);
    timings.push({ pr: n, kind, firstPaintMs: first, loadedMs: loaded });
  };
  const close = async page => { await page.keyboard.press("Escape"); await panel(page).waitFor({ state: "hidden" }); };
  const qLink = (page, n) => visible(page.locator(`a[href="https://github.com/example/app/pull/${n}"]`));
  await shot("ph-click-page-1440-light", { width: 1440, height: 900 }, "light", async page => {
    await page.setViewportSize({ width: 1440, height: 900 }); await openHome(page); await openHomeRow(page, imp.title); await qLink(page, 2299).waitFor({ timeout: 60_000 });
    await time(page, 2299, "cold, unlisted"); await close(page);
    await time(page, 2299, "warm, unlisted"); await close(page);
    await time(page, 2210, "cold, listed"); await close(page);
    await time(page, 2210, "warm, listed"); await close(page);
    await qLink(page, 2299).click(); await visible(panel(page).getByRole("button", { name: "Open full page" })).click();
    await visible(page.getByRole("button", { name: /^Back/ })).click(); await qLink(page, 2299).waitFor({ timeout: 20_000 });
    results.push({ shot: "ph-back", ok: await page.getByText(imp.title).filter({ visible: true }).count() > 0 });
    await qLink(page, 2210).click(); await visible(panel(page).getByRole("button", { name: "Open full page" })).click(); await visible(page.getByText(/^Webhook deliveries that fail/)).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(800);
  });
  await shot("ph-click-page-phone-dark", PHONE, "dark", async page => {
    await page.setViewportSize(PHONE); await openHome(page); await openHomeRow(page, imp.title); await qLink(page, 2299).waitFor({ timeout: 60_000 });
    await qLink(page, 2299).click(); await visible(page.getByText(/^Moves the CSV importer/)).waitFor({ timeout: 30_000 }); await page.waitForTimeout(600);
  });
  await fs.writeFile(join(out, "pr-hover.json"), JSON.stringify({ results, timings }, null, 2));
  const bad = results.filter(r => !r.ok);
  if (bad.length) console.error(`pr-hover: ${JSON.stringify(bad)}`);
}
