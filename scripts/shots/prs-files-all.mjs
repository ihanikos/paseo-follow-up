// --only prs-files-all (invariant `all-files-read-in-one-scroll`): #2201 with 100 files and about 10,000 changed lines
// (scripts/files-all-fixture.mjs), every diff under the last, at 390, 1440 and 2560, light and dark: beside the list, over
// the whole page, and far down with the tree and the file's header still in place. It also times opening the view and
// scrolling through all of it, and checks that a jump lands on its file and nothing on screen moves when diffs above
// land. Writes prs-files-all.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-files-all"],
  review: true,
  // Its 1440 shot with Paseo's sidebar hidden reads the sidebar button's state, which 0.15 doesn't draw.
  paseo: 21,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ({ shoot }) => filesAllShots({ shoot }),
};

const TITLE = "Move the audit log writes off the request path";
const FAR = "src/inbox/writer.ts";

async function filesAllShots({ shoot }) {
  const { PHONE, openHome, out } = kit;
  const url = (params = {}) => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  const visible = l => l.filter({ visible: true }).first();
  const results = [];
  const open = async (page, vp) => {
    await page.setViewportSize(vp);
    await openHome(page);
    if (vp === PHONE) await page.goto(url({ item: "example/app#2201" }));
    else {
      await page.goto(url());
      await visible(page.getByRole("button", { name: new RegExp(TITLE) })).waitFor({ timeout: 60_000 });
      await visible(page.getByRole("button", { name: new RegExp(TITLE) })).click();
    }
    await visible(page.getByTestId("follow-up-pr-files")).waitFor({ timeout: 60_000 });
    // The script freezes the page's clock; the tabs' highlight reads it, so here it runs on from there.
    await page.evaluate(() => { const at = Date.now(), t = performance.now(); Date.now = () => at + Math.round(performance.now() - t); });
    const all = visible(page.getByRole("radio", { name: "All", exact: true }));
    await all.evaluate(el => el.scrollIntoView({ block: "start" }));
    const t0 = Date.now();
    if (await all.getAttribute("aria-checked") !== "true") await all.click();
    await visible(page.getByTestId("follow-up-pr-file")).waitFor({ timeout: 60_000 });
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="follow-up-pr-file"]')].some(e => e.innerText.includes("dropped") || e.querySelector('[aria-checked="true"]')), null, { timeout: 60_000 });
    const openMs = Date.now() - t0;
    if (vp !== PHONE) await wide(page, false);
    return openMs;
  };
  const GIVE = "Give the files the whole width", BACK = "Show the list again";
  /** The whole width, on or off: kept per person, so an earlier shot's choice is still there. */
  const wide = async (page, on) => {
    const press = visible(page.getByRole("button", { name: on ? GIVE : BACK }));
    if (await press.count()) { await press.click(); await visible(page.getByRole("button", { name: on ? BACK : GIVE })).waitFor(); await page.waitForTimeout(300); }
  };
  /** The tab the section line marks, once it says `want` (or what it says after 3 s). */
  const tabAt = async (page, want) => {
    let got; const until = Date.now() + 3000;
    do { got = await page.evaluate(() => [...document.querySelectorAll('[data-testid="follow-up-pr-sections"] [role="tab"][aria-selected="true"]')].filter(e => e.getClientRects().length).map(e => e.innerText.split("\n")[0]).join()); if (got === want) break; await page.waitForTimeout(100); } while (Date.now() < until);
    return got;
  };
  const filesTop = async page => {
    // The page's clock is frozen here, which the tabs' scroll spy reads, so where the page stands is the check.
    await visible(page.getByTestId("follow-up-pr-sections").getByRole("tab", { name: /^Files/ })).click();
    await page.waitForFunction(() => {
      const box = id => [...document.querySelectorAll(`[data-testid="${id}"]`)].find(e => e.getBoundingClientRect().width > 0)?.getBoundingClientRect();
      const tabs = box("follow-up-pr-sections"), files = box("follow-up-pr-files");
      return tabs && files && files.top - tabs.bottom > 0 && files.top - tabs.bottom < 30;
    }, null, { timeout: 15_000 });
    await page.waitForTimeout(300);
  };
  /** What a reader would see at the held line, and that nothing hangs past the side. */
  const facts = page => page.evaluate(() => {
    const tabs = [...document.querySelectorAll('[data-testid="follow-up-pr-sections"]')].find(e => e.getBoundingClientRect().width > 0)?.getBoundingClientRect();
    const heads = [...document.querySelectorAll('[data-testid="follow-up-pr-file"] > div > [role="button"][aria-expanded]')].filter(e => e.getBoundingClientRect().width > 0);
    const y = (tabs?.bottom ?? 0) + 24;
    const held = heads.find(h => { const r = h.getBoundingClientRect(); return r.top <= y && r.bottom > y - 16; });
    const tree = [...document.querySelectorAll('[data-testid="follow-up-pr-files-pinned"]')].find(e => e.getBoundingClientRect().width > 0)?.getBoundingClientRect();
    const mark = document.querySelector('[data-testid="follow-up-pr-files-pinned"] [aria-current="true"]')?.getBoundingClientRect();
    return { held: held?.getAttribute("aria-label") ?? null, treeTop: tree ? Math.round(tree.top) : null, marked: mark && tree ? mark.top >= tree.top - 1 && mark.bottom <= tree.bottom + 1 : null,
      sideways: document.documentElement.scrollWidth > window.innerWidth + 1, nodes: document.querySelectorAll('[data-testid="follow-up-pr-files-all"] *').length };
  });
  /** Wheels through the whole view, a frame at a time: frame gaps, and rows missing from the screen after a paint. */
  const scrollAll = (page, part) => page.evaluate(async part => {
    const root = [...document.querySelectorAll(part === "list" ? '[data-testid="follow-up-pr-files-list"]' : '[data-testid="follow-up-pr-files-all"]')].find(e => e.getBoundingClientRect().width > 0);
    let sc = root.parentElement; while (sc && !/auto|scroll/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
    const frame = () => new Promise(r => requestAnimationFrame(r));
    const run = async step => {
      const gaps = []; let blank = 0, frames = 0, last = await frame();
      const end = Math.min(sc.scrollHeight - sc.clientHeight, sc.scrollTop + 60_000);
      while (sc.scrollTop < end - 2 && frames < 1500) {
        sc.scrollTop += step; const now = await frame(); gaps.push(now - last); last = now; frames++;
        if (frames % 5 === 0) {
          const b = sc.getBoundingClientRect(), el = document.elementFromPoint(b.right - 200, b.top + b.height * 0.6);
          const box = el?.closest('[data-testid="follow-up-pr-files-all"] > *');
          if (box && el.textContent === "" && el.getBoundingClientRect().height > 200) blank++;
        }
      }
      gaps.sort((a, b) => a - b);
      const at = q => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * q))] * 10) / 10;
      return { step, frames, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1), over50: gaps.filter(g => g > 50).length, blankChecks: blank, height: sc.scrollHeight };
    };
    if (part === "reading" || part === "list") return run(120);
    if (part === "fast") return run(900);
    // The same steps over rows already drawn: what this machine's painting costs with none of the view's own work.
    const still = []; let last = await frame(); const y = sc.scrollTop;
    for (let i = 0; i < 200; i++) { sc.scrollTop = y - (i % 4) * 60; const now = await frame(); still.push(now - last); last = now; }
    still.sort((a, b) => a - b);
    return { frames: 200, p50: Math.round(still[100]), p95: Math.round(still[190]) };
  }, part);
  /** Back to the start of Files, as a press on its tab goes. */
  const scrollerTop = page => filesTop(page);
  /** Jumps to a file nobody has read, then watches its first code line while the files above land. */
  const jump = async (page, path) => {
    await visible(page.getByRole("button", { name: `Go to ${path}` })).evaluate(el => el.click());
    const tops = [];
    for (let i = 0; i < 16; i++) {
      tops.push(await page.evaluate(p => { const h = [...document.querySelectorAll('[data-testid="follow-up-pr-file"]')].find(e => e.querySelector('[role="button"][aria-expanded]')?.getAttribute("aria-label")?.startsWith(p) && e.getBoundingClientRect().width > 0); return h ? Math.round(h.getBoundingClientRect().top * 10) / 10 : null; }, path));
      await page.waitForTimeout(60);
    }
    return { path, tops, drift: Math.max(...tops.filter(t => t !== null)) - Math.min(...tops.filter(t => t !== null)) };
  };
  const W1440 = { width: 1440, height: 900 }, W2560 = { width: 2560, height: 1440 };
  for (const theme of ["light", "dark"]) {
    for (const [size, vp] of [["1440", W1440], ["2560", W2560]]) {
      await shoot(`prs-files-all-list-${size}-${theme}`, vp, theme, async page => {
        const openMs = await open(page, vp); await filesTop(page);
        results.push({ shot: `list-${size}-${theme}`, openMs, ...await facts(page) });
      }, { noWide: true });
      await shoot(`prs-files-all-full-${size}-${theme}`, vp, theme, async page => {
        await open(page, vp);
        await wide(page, true); await filesTop(page);
        results.push({ shot: `full-${size}-${theme}`, ...await facts(page) });
      }, { noWide: true });
      await shoot(`prs-files-all-far-${size}-${theme}`, vp, theme, async page => {
        await open(page, vp);
        await wide(page, true); await filesTop(page);
        // A near file under a long one, then a far one: each lands and stays, whatever loads above it.
        const near = await jump(page, "src/billing/reader.ts"), landed = await jump(page, FAR);
        for (const j of [near, landed]) if (j.drift > 1) throw new Error(`${j.path} moved ${j.drift} px after the jump: ${j.tops}`);
        await page.mouse.move(vp.width - 400, 600); await page.mouse.wheel(0, 420); await page.waitForTimeout(500);
        results.push({ shot: `far-${size}-${theme}`, near, landed, ...await facts(page) });
      }, { noWide: true });
    }
    await shoot(`prs-files-all-phone-${theme}`, PHONE, theme, async page => {
      const openMs = await open(page, PHONE); await filesTop(page);
      results.push({ shot: `phone-${theme}`, openMs, ...await facts(page) });
    }, { noWide: true });
  }
  // What a person does, on a running clock: the tabs follow the screen, a reload keeps the choices, Esc gives the list
  // back before it closes the PR, and the room beside the list with Paseo's own sidebar hidden.
  await shoot("prs-files-all-live", W1440, "light", async page => {
    const seen = {};
    await open(page, W1440);
    // Every change of the picked tab and of the scroll, from just before the press.
    await page.evaluate(() => {
      const log = window.__tabs = [], t0 = performance.now(), files = () => [...document.querySelectorAll('[data-testid="follow-up-pr-files"]')].find(e => e.getClientRects().length);
      const look = () => { const on = [...document.querySelectorAll('[data-testid="follow-up-pr-sections"] [role="tab"][aria-selected="true"]')].filter(e => e.getClientRects().length).map(e => e.innerText.split("\n")[0]).join(), top = Math.round(files()?.getBoundingClientRect().top ?? -1), last = log.at(-1);
        if (!last || last.on !== on || last.top !== top) log.push({ ms: Math.round(performance.now() - t0), on, top }); if (performance.now() - t0 < 6000) requestAnimationFrame(look); };
      look();
    });
    await filesTop(page); seen.pressed = await tabAt(page, "Files"); seen.tabs = await page.evaluate(() => window.__tabs.slice(0, 40));
    // Again and again, from wherever a scroll still under way has got to: the tab and the place after it settles.
    seen.presses = [];
    for (const [i, name] of ["Description", "Files", "Conversation", "Files", "Description", "Files"].entries()) {
      await page.mouse.move(1200, 600); await page.mouse.wheel(0, i % 2 ? 5000 : 700); await page.waitForTimeout(i * 25);
      await visible(page.getByTestId("follow-up-pr-sections").getByRole("tab", { name: new RegExp(`^${name}`) })).click();
      await page.waitForTimeout(1500);
      const at = await tabAt(page, name), top = await page.evaluate(() => Math.round([...document.querySelectorAll('[data-testid="follow-up-pr-files"]')].find(e => e.getClientRects().length).getBoundingClientRect().top));
      seen.presses.push(`${name} -> ${at}, files at ${top}`);
    }
    await page.mouse.wheel(0, 3000); await page.waitForTimeout(300); seen.deep = await tabAt(page, "Files");
    await page.mouse.wheel(0, -20_000); await page.waitForTimeout(300); seen.top = await tabAt(page, "Description");
    await wide(page, true); await filesTop(page); await page.waitForTimeout(1200);
    await jump(page, FAR); seen.jumped = await tabAt(page, "Files");
    const list = () => page.locator("[data-pr-key]").filter({ visible: true }).count();
    seen.listWhenWide = await list();
    await page.reload(); await visible(page.getByTestId("follow-up-surface")).or(page.locator("[data-pr-key]").first()).first().waitFor({ timeout: 60_000 }).catch(() => {});
    if (!await visible(page.getByTestId("follow-up-pr-files")).count()) await visible(page.getByRole("button", { name: new RegExp(TITLE) })).click();
    await visible(page.getByTestId("follow-up-pr-file")).waitFor({ timeout: 60_000 });
    seen.afterReload = { all: await visible(page.getByRole("radio", { name: "All", exact: true })).getAttribute("aria-checked"), list: await list() };
    await page.keyboard.press("Escape"); await page.waitForTimeout(400);
    seen.escOnce = { list: await list(), files: await page.getByTestId("follow-up-pr-files").filter({ visible: true }).count() };
    await page.keyboard.press("Escape"); await page.waitForTimeout(400);
    seen.escTwice = { list: await list(), files: await page.getByTestId("follow-up-pr-files").filter({ visible: true }).count() };
    results.push({ shot: "live", ...seen });
  }, { noWide: true });
  await shoot("prs-files-all-nosidebar-1440-light", W1440, "light", async page => {
    // The list first, as prs-hide-sidebar does it: the choice made, the sidebar gone, then the PR opened.
    await page.setViewportSize(W1440); await openHome(page); await page.goto(url());
    await page.locator("[data-pr-key]").filter({ visible: true }).first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(300);
    const sidebar = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="menu-button"]')].filter(b => b.getClientRects().length > 0).map(b => b.getAttribute("aria-expanded")).join());
    const row = page.getByRole("menuitem", { name: "Hide Paseo's sidebar on this page" }), said = [await sidebar()];
    await visible(page.getByRole("button", { name: "Display", exact: true })).click(); await row.waitFor();
    said.push(await row.getAttribute("aria-selected")); if (said[0] === "false") await page.keyboard.press("Escape"); else await row.click(); // hidden by default since 2.12
    await row.waitFor({ state: "hidden" });
    for (let i = 0; i < 40 && await sidebar() !== "false"; i++) await page.waitForTimeout(100);
    said.push(await sidebar()); console.log(`[prs-files-all] sidebar ${JSON.stringify(said)}`);
    if (said[2] !== "false") throw new Error("Paseo's sidebar stayed open");
    await visible(page.getByRole("button", { name: new RegExp(TITLE) })).click();
    await visible(page.getByTestId("follow-up-pr-files")).waitFor({ timeout: 60_000 });
    const all = visible(page.getByRole("radio", { name: "All", exact: true })); if (await all.getAttribute("aria-checked") !== "true") await all.click();
    await visible(page.getByTestId("follow-up-pr-file")).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(500); await filesTop(page);
    results.push({ shot: "nosidebar-1440", filesWidth: await visible(page.getByTestId("follow-up-pr-files")).evaluate(e => Math.round(e.getBoundingClientRect().width)), ...await facts(page) });
  }, { noWide: true });
  await shoot("prs-files-all-new-file-1440-dark", W1440, "dark", async page => {
    await open(page, W1440); await wide(page, true); await filesTop(page); await jump(page, "src/audit/queue.ts"); await page.waitForTimeout(400);
    results.push({ shot: "new-file", ...await facts(page) });
  }, { noWide: true });
  // The unchanged lines between hunks: the bars at rest, twenty from an arrow, the rest, and the file's end; the line under
  // the held header stays where it is while lines open below it (invariant `unfolding-reads-one-file-once`).
  const SMALL = "src/audit/audit-writer.ts", BIG = "src/audit/index.ts", UNREAD = "src/billing/reader.ts"; // the fake GitHub has no contents for the last
  const file = (page, path) => page.getByTestId("follow-up-pr-file").filter({ visible: true }).filter({ has: page.locator(`[role="button"][aria-label^="${path},"]`) });
  const bars = (page, path) => file(page, path).getByRole("button", { name: /unchanged line|More lines below|Couldn't read/ });
  const said = async (page, path) => (await bars(page, path).allInnerTexts()).map(t => t.split("\n")[0]);
  const headTop = (page, path) => file(page, path).evaluate(e => Math.round(e.getBoundingClientRect().top));
  /** Presses `button`, waits for that file's bars to change, and says what they read then and how far its header moved. */
  const press = async (page, path, button) => {
    await button.scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
    const was = (await said(page, path)).join(), top = await headTop(page, path), t0 = Date.now();
    await button.click();
    for (let i = 0; i < 200 && (await said(page, path)).join() === was; i++) await page.waitForTimeout(25);
    const ms = Date.now() - t0, now = await said(page, path);
    if (now.join() === was) throw new Error(`the press changed nothing: ${was}`);
    await page.waitForTimeout(300);
    return { bars: now, ms, moved: await headTop(page, path) - top };
  };
  const at = async (page, path) => { await filesTop(page); if (await page.getByTestId("follow-up-pr-files-pinned").filter({ visible: true }).count()) await jump(page, path); await bars(page, path).first().waitFor(); await page.waitForTimeout(300); };
  await shoot("prs-files-all-unfold-1440-light", W1440, "light", async page => {
    await open(page, W1440); await wide(page, true); await at(page, SMALL);
    const seen = { rest: await said(page, SMALL) };
    seen.end = await press(page, SMALL, bars(page, SMALL).last());
    seen.all = await press(page, SMALL, bars(page, SMALL).first());
    await at(page, SMALL); results.push({ shot: "unfold-1440-light", ...seen, ...await facts(page) });
  }, { noWide: true });
  await shoot("prs-files-all-unfold-2560-dark", W2560, "dark", async page => {
    await open(page, W2560); await wide(page, true); await at(page, BIG);
    const seen = { rest: await said(page, BIG) };
    seen.up = await press(page, BIG, file(page, BIG).getByRole("button", { name: "Show the 20 lines above" }).first());
    seen.down = await press(page, BIG, file(page, BIG).getByRole("button", { name: "Show the next 20 lines" }).first());
    results.push({ shot: "unfold-2560-dark", ...seen, ...await facts(page) });
  }, { noWide: true });
  await shoot("prs-files-all-unfold-failed-1440-light", W1440, "light", async page => {
    await open(page, W1440); await wide(page, true); await at(page, UNREAD);
    results.push({ shot: "unfold-failed", ...await press(page, UNREAD, bars(page, UNREAD).first()), ...await facts(page) });
  }, { noWide: true });
  await shoot("prs-files-all-unfold-phone-dark", PHONE, "dark", async page => {
    await open(page, PHONE); await at(page, SMALL);
    results.push({ shot: "unfold-phone-dark", all: await press(page, SMALL, bars(page, SMALL).first()), ...await facts(page) });
  }, { noWide: true });
  // GitHub's Viewed marks: a tick folds its file and dims it in the tree, a file pushed to since says so, a refused tick goes
  // back, and a reload finds the marks as GitHub has them (invariant `viewed-is-githubs-mark`).
  const PUSHED = "src/audit/queue.ts", tick = (page, path) => file(page, path).getByRole("checkbox");
  const markOf = async (page, path) => ({ box: await tick(page, path).getAttribute("aria-checked"), open: await file(page, path).locator('[role="button"][aria-expanded]').first().getAttribute("aria-expanded"), top: await headTop(page, path) });
  /** Presses a file's box and says how long the page took to show it (from the press's own frame) and where the file stands. */
  const paints = (l, attr) => l.evaluate(async (e, attr) => { const v = e.getAttribute(attr), t = performance.now(); e.click(); await null; await null; if (e.getAttribute(attr) === v) return "not drawn by the press"; while (e.getAttribute(attr) === v && performance.now() - t < 5000) await new Promise(r => requestAnimationFrame(r)); return Math.round(performance.now() - t); }, attr);
  const tickIt = async (page, path) => {
    const was = await markOf(page, path);
    const ms = await paints(tick(page, path), "aria-checked");
    await page.waitForTimeout(400);
    return { was, ms, now: await markOf(page, path) };
  };
  const unticked = async (page, paths) => { for (const p of paths) if ((await markOf(page, p)).box === "true") await tickIt(page, p); };
  await shoot("prs-files-all-viewed-1440-light", W1440, "light", async page => {
    await open(page, W1440); await wide(page, true); await at(page, SMALL); await unticked(page, [SMALL]);
    const seen = { pushed: null, folds: [], ticks: [] };
    // The same file folded and opened by its header, then by its box: what a press costs, and what the box adds.
    const head = file(page, SMALL).locator('[role="button"][aria-expanded]').first();
    for (let i = 0; i < 6; i++) { seen.folds.push(await paints(head, "aria-expanded")); await page.waitForTimeout(300); }
    for (let i = 0; i < 6; i++) { seen.ticks.push(await paints(tick(page, SMALL), "aria-checked")); await page.waitForTimeout(300); }
    // Ticked from the middle of its diff: the header stays under the tabs and the next file follows.
    await page.mouse.move(900, 600); await page.mouse.wheel(0, 260); await page.waitForTimeout(400);
    seen.ticked = await tickIt(page, SMALL);
    await jump(page, PUSHED); seen.pushed = await markOf(page, PUSHED);
    await at(page, SMALL); seen.opened = await markOf(page, SMALL); // a press in the tree opens a viewed file
    await file(page, SMALL).locator('[role="button"][aria-expanded]').first().click(); await filesTop(page); await page.waitForTimeout(500);
    results.push({ shot: "viewed-1440-light", ...seen, ...await facts(page) });
  }, { noWide: true });
  await shoot("prs-files-all-viewed-2560-dark", W2560, "dark", async page => {
    await open(page, W2560); await wide(page, true); await filesTop(page);
    const seen = { kept: await page.getByRole("button", { name: `Go to ${SMALL}, Viewed` }).filter({ visible: true }).count() };
    await jump(page, PUSHED); await page.mouse.wheel(0, -120); await page.waitForTimeout(500);
    results.push({ shot: "viewed-2560-dark", ...seen, ...await facts(page) });
  }, { noWide: true });
  await shoot("prs-files-all-viewed-refused-1440-light", W1440, "light", async page => {
    await open(page, W1440); await wide(page, true); await filesTop(page); const landed = await jump(page, UNREAD); await bars(page, UNREAD).first().waitFor(); await page.waitForTimeout(300);
    // Every change on the way: the tick, GitHub's no, the box and the file back where they were, the toast.
    const log = await file(page, UNREAD).evaluate(async (el, path) => {
      const box = el.querySelector('[role="checkbox"]'), log = [], t0 = performance.now(); let last = "";
      const look = () => { const now = { box: box.getAttribute("aria-checked"), top: Math.round(el.getBoundingClientRect().top), toast: document.body.innerText.includes("Couldn't save it on GitHub") }, k = JSON.stringify(now); if (k !== last) { log.push({ ms: Math.round(performance.now() - t0), ...now }); last = k; } };
      look(); box.click(); await null; await null; look();
      while (performance.now() - t0 < 4000) { await new Promise(r => requestAnimationFrame(r)); look(); }
      return log;
    });
    console.log(`[prs-files-all] refused ${JSON.stringify({ landed, log })}`);
    if (log[1]?.box !== "true" || log[1].ms > 60 || landed.drift > 1 || log.at(-1).box !== "false" || !log.some(x => x.toast)) throw new Error(`a refused tick: ${JSON.stringify(log)}`);
    results.push({ shot: "viewed-refused", log, ...await facts(page) });
  }, { noWide: true });
  await shoot("prs-files-all-viewed-phone-dark", PHONE, "dark", async page => {
    await open(page, PHONE); await filesTop(page);
    if ((await markOf(page, SMALL)).box !== "true") await tickIt(page, SMALL);
    await filesTop(page); await page.waitForTimeout(300);
    results.push({ shot: "viewed-phone-dark", ...await facts(page) });
  }, { noWide: true });
  await shoot("prs-files-all-timing", W2560, "dark", async page => {
    await open(page, W2560); await unticked(page, [SMALL]);
    await wide(page, true); await filesTop(page);
    const cdp = await page.context().newCDPSession(page);
    const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
    // The main thread's own CPU time, so a busy machine doesn't count as the view's work.
    await cdp.send("Performance.enable", { timeDomain: "threadTicks" }); await cdp.send("Profiler.enable"); await cdp.send("Profiler.start");
    const scroll = {};
    for (const part of ["reading", "fast", "still"]) {
      await scrollerTop(page); await page.waitForTimeout(500);
      const was = await metrics(), r = await scrollAll(page, part), now = await metrics();
      const cpu = k => Math.round((now[k] - was[k]) * 100_000 / r.frames) / 100;
      scroll[part] = { ...r, cpuPerFrame: { task: cpu("TaskDuration"), script: cpu("ScriptDuration"), layout: cpu("LayoutDuration"), style: cpu("RecalcStyleDuration") } };
    }
    // The baseline: List on the same PR, its first dozen files open, scrolled in the same steps.
    await visible(page.getByRole("radio", { name: "List", exact: true })).click();
    const rows = page.getByTestId("follow-up-pr-files-list").filter({ visible: true }).getByRole("button", { name: /open the patch$/ });
    for (let i = 0; i < 12; i++) await rows.first().evaluate(e => e.click());
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="follow-up-pr-patch"]').length >= 12, null, { timeout: 60_000 });
    await scrollerTop(page); await page.waitForTimeout(500);
    const was = await metrics(), r = await scrollAll(page, "list"), now = await metrics();
    scroll.list = { ...r, cpuPerFrame: { task: Math.round((now.TaskDuration - was.TaskDuration) * 100_000 / r.frames) / 100 } };
    const { profile } = await cdp.send("Profiler.stop");
    const self = new Map(); const step = new Map(profile.nodes.map(n => [n.id, n]));
    profile.samples.forEach((id, i) => { const f = step.get(id).callFrame; const k = `${f.functionName || "(anon)"} ${f.url.split("/").pop()}:${f.lineNumber}`; self.set(k, (self.get(k) ?? 0) + profile.timeDeltas[i] / 1000); });
    results.push({ shot: "timing", ...scroll, top: [...self].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, ms]) => `${Math.round(ms)} ${k}`) });
  }, { noWide: true });
  await fs.writeFile(join(out, "prs-files-all.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results.map(r => r.shot === "timing" ? r : { ...r, landed: r.landed?.drift }), null, 1));
}
