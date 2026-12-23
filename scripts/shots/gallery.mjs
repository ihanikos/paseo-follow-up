// --only gallery, frames, i18n: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { homeRow, prRowName } from "../ui-home.mjs";
import { join } from "node:path";
import { openCatchUp } from "../ui-home.mjs";
import { openHomeRow } from "../ui-home.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["gallery", "frames", "i18n"],
  // Opens Paseo's sidebar view (Settings > Sidebar > Default view), which Paseo 0.15 doesn't draw.
  paseo: 16,
  review: true,
  traits: { gallery: ["linear-new-issues", "overseer-provider", "claude-labels"], frames: ["linear-new-issues", "overseer-provider", "claude-labels"] },
  init: k => { kit = k; },
  run: ({ shoot, call, home, billing, seeded }) => galleryShots({ shoot, call, home, billing, seeded }),
};

/**
 * gallery (docs/screenshots/gallery/, `npm run shots:gallery`): one current render of every main surface, desktop light
 * and 390×844 dark, under stable names (`gallery-<surface>-<device>-<theme>`; scripts/gallery-shots.sh drops the
 * prefixes and writes INDEX.md). Synthetic data only. The sidebar view needs Paseo 0.16+; on 0.15 it is skipped.
 *
 * frames (README images, `npm run shots:readme`): 16:9 frames of the app in context, Paseo's sidebar visible, as
 * light/dark pairs (`frame-<surface>-<theme>`: Home, the sidebar view, a task waiting on a deploy; the Assistant's is `assistant-frame`), the
 * the README's Catch up on a phone (`catch-up-phone-<theme>`), and the slide set's sources for scripts/cover.mjs
 * (`cover-home`, Home in dark, and the `slide-*` crops, all dark).
 */
const FRAME = { width: 1600, height: 900 };

async function galleryShots({ shoot, call, home, billing, seeded }) {
  const { DESKTOP, MOVES, NEW_NAME, PHONE, SIDEBAR, WORKSPACES, argv, clearDock, only, openChat, openHome, openSettingsAt, paseoAtLeast, paseoVersion } = kit;
  const G = only.includes("gallery"), F = only.includes("frames"), I = only.includes("i18n");
  // The new workspace view is an opt-in beta (Display enable_workspace_view_beta, off by default): the README's frames
  // and slides show the default view only.
  // `--only i18n` (invariant 199): the Language setting and the moves it translates, at 1440 and 390, light and dark.
  const quad = async (name, drive, options) => { if (I) for (const vp of [DESKTOP, PHONE]) for (const theme of ["light", "dark"]) await shoot(`i18n-${name}-${vp.width}-${theme}`, vp, theme, async page => {
    const clip = await drive(page, vp);
    if (await page.evaluate(() => document.documentElement.scrollWidth) > vp.width) throw new Error(`i18n-${name}-${vp.width} scrolls sideways`);
    return clip;
  }, options); };
  // Only English ships, so the Language row is hidden; a render-only pseudo-locale (shared/i18n.ts localesNow) shows
  // it. Bracketed, so nobody mistakes it for a translation. (tests/i18n.test.ts proves the moves switch.)
  const renderLocale = `globalThis.__FOLLOW_UP_RENDER_LOCALES__ = { eo: { moves: { signOff: "[Ŝign off]", signOffNext: "[Ŝign off & next]", later: "[Later]", laterOpen: "[Later…]", laterSheet: "[Remind me later]" }, laterChoices: { hour: "[In 1 hour]", hourShort: "[1 hour]", tonight: "[Tonight 18:00]", tomorrow: "[Tomorrow 09:00]", nextEvent: "[Next event]" } } };`;
  const pair = async (name, drive, vp = FRAME) => { if (F) for (const theme of ["light", "dark"]) await shoot(`frame-${name}-${theme}`, vp, theme, page => drive(page, vp)); };
  const both = async (surface, drive, { desktop = DESKTOP, phone = PHONE, phoneDrive = drive, desktopOnly = false, scale } = {}) => {
    if (!G) return;
    await shoot(`gallery-${surface}-desktop-light`, desktop, "light", page => drive(page, desktop), scale ? { scale } : undefined);
    if (!desktopOnly) await shoot(`gallery-${surface}-phone-dark`, phone, "dark", async page => {
      const clip = await phoneDrive(page, phone);
      if (await page.evaluate(() => document.documentElement.scrollWidth) > phone.width) throw new Error(`gallery-${surface}-phone scrolls sideways`);
      return clip;
    });
  };
  // Captures open at desktop size (Paseo's phone layout needs Home first); a drive narrows or resizes to its frame.
  const narrow = async (page, vp) => { if (vp.width !== DESKTOP.width || vp.height !== DESKTOP.height) await page.setViewportSize(vp); };
  /**
   * A slide's crop: from the element whose own text is `top` (exact match first) down to the first element after it whose
   * text holds `bottom`, as wide as `top`'s nearest ancestor at least `minWidth` wide, padded. Scrolls it into view.
   */
  // `lastBottom`: the last match of `bottom` (every row of a group, whatever order equal times sort in).
  // `last`: the last exact match of `top` (Home's "Sending" group header, not the "2 Sending" count above the list).
  const region = (page, top, bottom, { minWidth = 300, padTop = 16, padBottom = 16, padX = 12, last = false, lastBottom = false } = {}) => page.evaluate(([top, bottom, minWidth, padTop, padBottom, padX, last, lastBottom]) => {
    const own = e => [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim();
    const shown = e => e.checkVisibility() && e.getClientRects().length;
    const all = [...document.querySelectorAll("body *")].filter(shown);
    const a = (last ? all.findLast(e => own(e) === top) : all.find(e => own(e) === top)) ?? all.find(e => own(e).includes(top));
    if (!a) throw new Error(`region: no visible "${top}"`);
    const after = all.filter(e => (a.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING) && own(e).includes(bottom));
    const b = lastBottom ? after.at(-1) : after[0];
    if (!b) throw new Error(`region: no visible "${bottom}" after "${top}"`);
    a.scrollIntoView({ block: "center" });
    let w = a; while (w.parentElement && w.getBoundingClientRect().width < minWidth) w = w.parentElement;
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(), rw = w.getBoundingClientRect();
    const x = Math.max(0, rw.left - padX), y = Math.max(0, ra.top - padTop);
    return { x, y, width: Math.min(innerWidth - x, rw.width + 2 * padX), height: Math.min(innerHeight - y, rb.bottom + padBottom - y) };
  }, [top, bottom, minWidth, padTop, padBottom, padX, last, lastBottom]);
  // The bordered card around `text` (the nearest ancestor at least minWidth wide with side borders), with even padding:
  // a slide shows a whole card, not a slice of one with its border lines at the edges.
  const cardAround = (page, text, { pad = 16, minWidth = 280 } = {}) => page.evaluate(([text, pad, minWidth]) => {
    const own = e => [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim();
    const el = [...document.querySelectorAll("body *")].find(e => e.checkVisibility() && own(e) === text);
    if (!el) throw new Error(`cardAround: no visible "${text}"`);
    let c = el;
    const sided = e => { const st = getComputedStyle(e); return parseFloat(st.borderLeftWidth) > 0 && parseFloat(st.borderRightWidth) > 0; };
    while (c && !(c.getBoundingClientRect().width >= minWidth && sided(c))) c = c.parentElement;
    if (!c) throw new Error(`cardAround: no bordered card around "${text}"`);
    c.scrollIntoView({ block: "start" });
    const r = c.getBoundingClientRect();
    if (r.height + 2 * pad > innerHeight) throw new Error(`cardAround: "${text}"'s card is taller than the window`);
    const x = Math.max(0, r.left - pad), y = Math.max(0, r.top - pad);
    return { x, y, width: Math.min(innerWidth - x, r.width + 2 * pad), height: r.height + 2 * pad };
  }, [text, pad, minWidth]);
  const openPanel = async page => {
    await openChat(page, "Billing retries", billing.prompt);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    // The previous view's PR row, or the new view (slide 5 switches it on).
    await page.getByRole("button", { name: prRowName(142) }).or(page.locator('[data-testid="follow-up-view-r"]')).filter({ visible: true }).first().waitFor();
  };
  // Home: the list with Billing retries' question open beside it; on a phone, the list.
  const homeDrive = async (page, vp) => {
    await openHome(page); await narrow(page, vp);
    // By its title: Billing retries' options wrap at frame widths, so the row's centre is chip B (openHomeRow).
    if (vp.width >= 768) { await openHomeRow(page, "Billing retries"); await page.getByText("Only network failures").first().waitFor(); }
    else await homeRow(page, "Billing retries");
  };
  await both("home", homeDrive);
  await pair("home", homeDrive);
  // The cover's Home: the Follow-up pane alone (Paseo's sidebar cropped off) in a 1280×1100 window, Billing retries'
  // question open beside the list, including Sending and Running below Needs you. At 4×, so the cover can show it larger than
  // 1:1 without stretching it, and its text still reads when the whole cover is scaled to a README column (about 830 px).
  const COVER = { width: 1280, height: 1100 };
  if (F) await shoot("cover-home", COVER, "dark", async page => {
    await homeDrive(page, COVER);
    const pane = await page.getByRole("textbox", { name: /^Search,? or ask the Assistant$/ }).first().evaluate(el => {
      for (let up = el.parentElement; up; up = up.parentElement) {
        const r = up.getBoundingClientRect();
        if (r.height >= innerHeight * 0.95 && r.right >= innerWidth - 2) return { x: r.x, y: r.y, width: r.width, height: r.height };
      }
      return null;
    });
    if (!pane || pane.x < 100) throw new Error(`cover-home: no Follow-up pane: ${JSON.stringify(pane)}`);
    // Sending, Running and Waiting all show below Needs you; the decision pane stays whole.
    const waiting = await page.evaluate(() => {
      const own = e => [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim();
      // The group header ("Waiting on others"), never the strip's "4 Waiting" count above the list.
      const header = [...document.querySelectorAll("body *")].find(e => e.checkVisibility() && /^Waiting on others$/i.test(own(e)));
      return header?.getBoundingClientRect().top ?? null;
    });
    if (waiting === null || waiting - pane.y < 500) throw new Error(`cover-home: no Waiting header below Sending and Running (${waiting})`);
    // The whole pane: the slide cuts it at its bottom edge, so the list runs off the slide through Waiting.
    return pane;
  }, { scale: 4 });
  // Slide sources: one element each, cropped tight at 8× so a slide can zoom it about 4× (filling the slide's sheet, as
  // Home fills the cover) and it still reads in Paseo's 288×180 media tile. Phone width where the element has a narrow form.
  const SLIDE = { scale: 8 };
  // A tall phone window, so the whole element fits above the bottom dock.
  const TALL = { width: PHONE.width, height: 1600 };
  // The decision as Home's pane shows it: the Needs you box, its Q1 card's question and lettered options, A marked
  // Recommended. (The chat folds its copy once Follow-up's turn-end check starts a new turn, and a folded card reads
  // without Recommended.) The card's context lines (the hold note, background, links) are hidden so the options fit.
  const DECISION = { width: 1920, height: 1300 };
  if (F) await shoot("slide-decision", DECISION, "dark", async page => {
    await homeDrive(page, DECISION);
    const question = "Should charges that fail with card_declined retry, or only network failures?";
    await page.getByText(question, { exact: true }).filter({ visible: true }).first().waitFor();
    await page.getByText("Recommended", { exact: true }).filter({ visible: true }).first().waitFor();
    return page.evaluate(question => {
      const own = e => [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim();
      const all = [...document.querySelectorAll("body *")].filter(e => e.checkVisibility());
      const q = all.find(e => own(e) === question);
      if (!q) throw new Error("slide-decision: no question");
      let box = q; while (box && !/^Needs you/.test(box.innerText ?? "")) box = box.parentElement;
      if (!box) throw new Error("slide-decision: no Needs you box around the question");
      const keep = e => e.contains(q) || /Only network failures/.test(e.innerText);
      for (const start of [/^The agent holds/, /^card_declined is about/, /^Retry notes/, /^About/, /^More context/]) {
        const el = all.find(e => box.contains(e) && start.test(own(e)));
        if (!el) continue;
        let row = el; while (row.parentElement && !keep(row.parentElement)) row = row.parentElement;
        row.style.display = "none";
      }
      const c = [...box.querySelectorAll("*")].find(e => e.checkVisibility() && own(e).startsWith("Highest recovery"));
      if (!c) throw new Error("slide-decision: no option C");
      const rb = box.getBoundingClientRect();
      let opt = c; while (opt.parentElement && opt.getBoundingClientRect().width < rb.width * 0.9) opt = opt.parentElement;
      const pad = 10, x = Math.max(0, rb.left - pad), y = Math.max(0, rb.top - pad);
      return { x, y, width: Math.min(innerWidth - x, rb.width + 2 * pad), height: opt.getBoundingClientRect().bottom + 5 - y };
    }, question);
  }, { scale: 6 });
  // Automatic repairs: Home's Sending group, each workspace's main agent already working on the repairs sent to it.
  if (F) await shoot("slide-repairs", TALL, "dark", async page => {
    await openHome(page); await narrow(page, TALL); await homeRow(page, "Saved views");
    return region(page, "Sending", "Main agent is working on", { minWidth: 360, padBottom: 38, last: true, lastBottom: true });
  }, SLIDE);
  // Automatic follow-ups: Invoice PDFs, whose failed check went back to its agent (the chat shows the repair it got,
  // the panel what was sent) and whose next task waits on the deploy.
  const invoices = WORKSPACES.find(w => w.key === "invoices");
  // `task`: the task row to open; `billingPanel`: the slide's Billing retries panel instead of Invoice PDFs.
  const tasksDrive = async (page, vp, { task, billingPanel = false }) => {
    if (billingPanel) await openPanel(page);
    else {
      await openChat(page, "Invoice PDFs", invoices.prompt);
      await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
      await page.getByRole("button", { name: prRowName(188) }).first().waitFor();
    }
    await narrow(page, vp);
    // The Tasks card can start folded (invariant 89); open it if the task's own row (its "After #N deploys" line) is
    // not showing yet, so the row shows, not just the header's line.
    const rows = () => page.getByText(new RegExp(`^${task}`)).filter({ visible: true });
    const open = () => page.getByText(/^After #\d+ deploys/).filter({ visible: true }).count();
    if (!(await open())) await page.getByText("Agent's tasks", { exact: true }).last().click();
    for (let i = 0; !(await open()); i++) { if (i > 20) throw new Error("deploy: the Tasks card didn't open"); await page.waitForTimeout(250); }
    await rows().last().evaluate(el => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(400);
  };
  const deployDrive = async (page, vp) => {
    await tasksDrive(page, vp, { task: "Send a test receipt from staging after the deploy" });
    // The frame is about the repair: hide Follow-up's card for the first turn's end above it (signed off, no ask), so
    // the chat reads prompt, reply, repair sent, agent on it.
    await page.evaluate(() => {
      const sent = [...document.querySelectorAll('[data-plugin-row="true"]')].find(r => r.textContent.includes("Follow-up sent a message"));
      for (const r of document.querySelectorAll('[data-plugin-row="true"]')) if (r !== sent && /See its last message|It didn.t say what it needs/.test(r.textContent) && (r.compareDocumentPosition(sent) & Node.DOCUMENT_POSITION_FOLLOWING)) r.style.display = "none";
    });
    await page.waitForTimeout(300);
  };
  await pair("deploy", deployDrive);
  // Slide 5: a task waiting on a deploy, in the Billing retries panel (the default view).
  if (F) await shoot("slide-deploy", DESKTOP, "dark", async page => { await tasksDrive(page, DESKTOP, { task: "Check retries in staging after the deploy", billingPanel: true }); return region(page, "Agent's tasks", "After #143 deploys", { minWidth: 280, padX: 10, padBottom: 34, lastBottom: true }); }, SLIDE);
  // The question as a decision card: Home's detail pane (desktop) and the phone's full-height detail.
  await both("decision-card", async (page, vp) => {
    await openHome(page); await narrow(page, vp);
    await openHomeRow(page, "Billing retries");
    await page.getByText("Only network failures").first().waitFor();
    if (vp.width < 768) await clearDock(page, "Only network failures", MOVES.signOff);
  }, { phoneDrive: async (page, vp) => { await openHome(page); await narrow(page, vp); await openHomeRow(page, "Billing retries"); await page.getByText("Only network failures").first().waitFor(); await clearDock(page, "Only network failures", MOVES.signOff); } });
  // The workspace panel beside the chat; phones read a workspace in the larger view.
  await both("panel", async page => { await openPanel(page); }, { phoneDrive: async (page, vp) => {
    await openPanel(page);
    await page.getByRole("button", { name: prRowName(142) }).last().waitFor();
    await page.setViewportSize(vp); await page.waitForTimeout(500);
  } });
  // The composer pill opened: the question and the workspace's other asks.
  await both("pill", async (page, vp) => {
    await openChat(page, "Billing retries", billing.prompt); await narrow(page, vp);
    await page.getByRole("button", { name: /^Follow-up · / }).last().click();
    await page.getByText("Which failed charges should retry?").last().waitFor();
  });
  // The PR sheet for #142 (failed checks).
  // Narrow before opening the sheet, as a phone does: a sheet opened at desktop width doesn't survive the window
  // crossing the phone breakpoint, so opening it first and narrowing after shot the panel without it.
  await both("pr-sheet", async (page, vp) => {
    await openPanel(page); await narrow(page, vp); await page.waitForTimeout(400);
    await page.getByRole("button", { name: prRowName(142) }).filter({ visible: true }).first().click();
    await page.getByText("Pull request #142").filter({ visible: true }).first().waitFor();
    await page.getByText(/check.*failed.*test/i).filter({ visible: true }).first().waitFor();
  });
  // Catch up, on the question card.
  const catchUp = async (page, vp) => {
    await openHome(page); await narrow(page, vp);
    await openCatchUp(page);
    const card = () => page.locator("[data-catch-up-card]").getByText("Which failed charges should retry?").filter({ visible: true }).first();
    for (let i = 0; !(await card().isVisible()); i++) {
      if (i > 30) throw new Error("gallery catch-up: no card shows the billing question");
      await page.getByRole("button", { name: /^Skip this (?!workspace)/ }).filter({ visible: true }).first().click();
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(1200);
  };
  await both("catch-up", catchUp);
  // The README's Catch up phone image is a light/dark <picture> pair; slide 6 takes its own sharper render below.
  if (F) for (const theme of ["light", "dark"]) await shoot(`catch-up-phone-${theme}`, PHONE, theme, page => catchUp(page, PHONE));
  if (F) await shoot("slide-catch-up", PHONE, "dark", page => catchUp(page, PHONE), { scale: 5 });
  // Settings → General.
  await both("settings", async (page, vp) => { await narrow(page, vp); await openSettingsAt(page, "general", vp); await page.waitForTimeout(600); });
  await quad("language", async (page, vp) => {
    await narrow(page, vp); await openSettingsAt(page, "general", vp);
    const row = page.getByText("Show Follow-up in", { exact: true }).filter({ visible: true }).first();
    await row.waitFor({ timeout: 60_000 }); await row.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(600);
  }, { init: renderLocale });
  await quad("moves-home", async (page, vp) => {
    await openHome(page); await narrow(page, vp);
    await openHomeRow(page, "Billing retries");
    // Desktop: the pane head's Later… opens its times in place. Phone: the dock's Later opens the "Remind me later" sheet.
    const later = page.getByRole("button", { name: /^Later/ }).filter({ visible: true }).last();
    await later.waitFor(); await later.click();
    await page.getByText(vp.width < 768 ? "Remind me later" : "Tomorrow 09:00", { exact: true }).filter({ visible: true }).first().waitFor();
    await page.waitForTimeout(600);
  });
  await quad("moves-pill", async (page, vp) => {
    await openChat(page, "Billing retries", billing.prompt); await narrow(page, vp);
    await page.getByRole("button", { name: /^Follow-up · / }).last().click();
    const signOff = page.getByRole("button", { name: MOVES.signOffNext, exact: true }).filter({ visible: true }).last();
    await signOff.waitFor(); await signOff.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(500);
  });
  // Dispatch, from Home: the Linear list and the first issue's preview. The button and dialog take their name from
  // shared/new-name.ts, so a rename can't leave this drive clicking a button that's gone.
  await both("new", async (page, vp) => {
    await openHome(page); await narrow(page, vp);
    await page.getByRole("button", { name: new RegExp(`^${NEW_NAME}( \\(.+\\))?$`) }).filter({ visible: true }).last().click();
    const dialog = page.locator(`[role="dialog"][aria-label="${NEW_NAME}"]`).filter({ visible: true }).first();
    await dialog.waitFor();
    await dialog.getByRole("button", { name: /^WEB-31 Invoice/ }).filter({ visible: true }).first().waitFor();
    await page.waitForTimeout(600);
  });
  // Dispatch's review set (`--dispatch-review`, with `--shot '^dispatch-'`): 1440, 1280 and 390, light and dark, with no
  // project picked (OPS-12 asks) and with one picked from the ask's own chip (the dock's on a phone, the card's on desktop).
  if (G && argv.includes("--dispatch-review")) for (const [width, height] of [[1440, 900], [1280, 800], [390, 844]]) for (const theme of ["light", "dark"]) for (const picked of [false, true]) {
    await shoot(`dispatch-${width}-${theme}${picked ? "-picked" : ""}`, { width, height }, theme, async page => {
      await openHome(page); await narrow(page, { width, height });
      await page.getByRole("button", { name: new RegExp(`^${NEW_NAME}( \\(.+\\))?$`) }).filter({ visible: true }).last().click();
      const dialog = page.locator(`[role="dialog"][aria-label="${NEW_NAME}"]`).filter({ visible: true }).first();
      await dialog.waitFor();
      // OPS has no rule and no history, so OPS-12 asks. On a phone a tap opens its preview; back shows the list screen
      // with OPS-12 still selected, whose bottom bar asks.
      await dialog.getByRole("button", { name: /^OPS-12 Rotate/ }).filter({ visible: true }).first().click();
      if (width < 768) await dialog.getByRole("button", { name: "Back to the list" }).filter({ visible: true }).first().click();
      await dialog.getByRole("button", { name: "Start in web" }).filter({ visible: true }).first().waitFor();
      if (picked) { await dialog.getByRole("button", { name: "Start in web" }).filter({ visible: true }).first().click(); await dialog.getByText(/^OPS-12 · web/).or(dialog.getByText("Workspace", { exact: true })).filter({ visible: true }).first().waitFor(); }
      await page.waitForTimeout(600);
      // Picked, the bar is live (web isn't a Git repository, so its folder is the default, never a worktree it refuses);
      // unpicked keeps the disabled look covered.
      if (picked && await dialog.getByText(/isn't a Git repository|Pick a project first/).filter({ visible: true }).count()) throw new Error(`dispatch-${width}: the picked plan is still blocked`);
      if (await page.evaluate(() => document.documentElement.scrollWidth) > width) throw new Error(`dispatch-${width} scrolls sideways`);
    });
  }
  // The sidebar view (Paseo 0.16+): Follow-up's list as Paseo's sidebar, with a chat beside it.
  const sidebarDrive = async (page, vp) => {
    await page.goto(`${kit.ORIGIN}/settings/sidebar`);
    await page.getByText("Default view", { exact: true }).first().click();
    await page.getByText("Follow-up: Needs you", { exact: true }).last().click();
    await openHome(page);
    const view = page.getByTestId("plugin-sidebar-view");
    await view.getByText("Billing retries").first().waitFor();
    await narrow(page, vp);
    await view.getByText("Billing retries").first().click();
    await page.getByText("Only network failures").first().waitFor();
  };
  if (paseoAtLeast(paseoVersion, 0, 16)) {
    if (G) await shoot("gallery-sidebar-desktop-light", SIDEBAR, "light", page => sidebarDrive(page, SIDEBAR));
    await pair("sidebar", sidebarDrive);
  }
  // The Overseer, asked from Home's search: the ask, its answer and the pinned row.
  const started = await call("follow.overseer-start", {});
  const answer = "Two workspaces wait on review. Billing retries: #142 failed its tests, so it needs a fix first. Onboarding email: #160 has a merge conflict and two open threads from Dana. Nothing else is blocked.";
  const scripts = JSON.parse(await fs.readFile(join(home, "fixture-scripts.json"), "utf8").catch(() => "{}"));
  scripts[`agent:${started.agentId}`] = [{ item: { type: "assistant_message", text: answer } }];
  await fs.writeFile(join(home, "fixture-scripts.json"), JSON.stringify(scripts));
  const question = "What's blocked on review?";
  let asked = false;
  // The harness's Overseer adds its home ("overseer-home") to Paseo's sidebar: hide that one project, as
  // scripts/demo-video.mjs does. The model a developer would see comes from the claude-labels trait.
  const tidyOverseer = page => page.evaluate(() => {
    for (const row of document.querySelectorAll('[data-testid^="sidebar-project-row-"]')) {
      if (!(row.textContent ?? "").includes("overseer-home")) continue;
      const key = row.getAttribute("data-testid").slice("sidebar-project-row-".length);
      let block = row;
      for (let up = row.parentElement; up && up.querySelectorAll('[data-testid^="sidebar-project-row-"]').length === 1; up = up.parentElement) block = up;
      block.style.display = "none";
      for (const list of document.querySelectorAll(`[data-testid="sidebar-workspace-list-${key}"]`)) list.style.display = "none";
    }
  });
  const overseerDrive = async (page, vp) => {
    await openHome(page); await narrow(page, vp);
    if (!asked) {
      const search = page.getByPlaceholder(/^Search/).filter({ visible: true }).first();
      await search.click(); await search.fill(question);
      await page.getByRole("button", { name: `Ask the Assistant: ${question}` }).filter({ visible: true }).first().click();
      asked = true;
    } else await page.getByRole("button", { name: /^Assistant\. / }).filter({ visible: true }).first().click();
    await page.getByText(/^Two workspaces wait on review/).filter({ visible: true }).first().waitFor({ timeout: 60000 });
    await page.waitForTimeout(600);
    await tidyOverseer(page); await page.waitForTimeout(200);
  };
  await both("overseer", overseerDrive);
  if (F) await shoot("slide-overseer", PHONE, "dark", async page => { await overseerDrive(page, PHONE); return region(page, question, "Two workspaces wait on review", { minWidth: 340, padTop: 44, padBottom: 28 }); }, SLIDE);
}
