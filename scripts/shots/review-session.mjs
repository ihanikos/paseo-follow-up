// --only review-session: twelve PRs to review (scripts/review-session-fixture.mjs) gone through one after
// another: the pictures, then a whole session by keyboard and one by mouse with presses and waits counted.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { MET, PUSH, PUSHED, STARTED } from "../review-session-fixture.mjs";
let kit;
export default { names: ["review-session"], review: true, traits: ["prs-api"], init: k => { kit = k; }, run: ({ shoot, call }) => shots({ shoot, call }) };

const vis = l => l.filter({ visible: true }).first();
async function shots({ shoot, call }) {
  const { PHONE, openHome, out } = kit;
  const W1440 = { width: 1440, height: 9e2 }, W2560 = { width: 2560, height: 1440 };
  const url = () => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ "param.n": String(Date.now()) })}`;
  const list = async (page, vp) => {
    await page.setViewportSize(vp); await openHome(page); await page.goto(url());
    await vis(page.getByRole("button", { name: /^Review \d+$/ })).waitFor({ timeout: 60_000 });
  };
  // A review sent in one shot is gone from the next one's list: render those that send (undo, sent, returned, end, walk) one per run.
  // The daemon's clock runs for real (it crawls in other renders): Undo's 8 seconds are the worker's. Forward only.
  let runs = 0;
  const start = async (page, vp) => { await kit.setDaemonClock(kit.BASE + kit.VIEW + ++runs * 60_000, 1); await list(page, vp); await vis(page.getByRole("button", { name: /^Review \d+$/ })).click(); await ready(page); await page.waitForTimeout(700); };
  /** The PR on screen has its first diff drawn. */
  const ready = page => page.waitForFunction(() => { const p = document.querySelector('[data-testid="follow-up-review-now"]'); return !!p && [...p.querySelectorAll('[data-testid="follow-up-pr-file"]')].some(f => f.getBoundingClientRect().height > 80); }, null, { timeout: 30_000, polling: "raf" });
  const key = async (page, k) => { await page.keyboard.press(k); await page.waitForTimeout(620); };
  const title = page => page.evaluate(() => document.querySelector('[data-testid="follow-up-review-session"] [aria-current="true"]')?.getAttribute("aria-label") ?? "END");
  const goTo = async (page, name) => { await vis(page.getByRole("button", { name: new RegExp(`^${name}`) })).click(); await ready(page); await page.waitForTimeout(700); };
  const graphite = async drive => { const to = async setting => { await call("follow.set-pr-workflow", { repo: "example/app", setting }); await call("follow.pr-inbox", { fresh: true, wait: true }); }; await to("graphite"); try { await drive(); } finally { await to("github"); } };
  const page1 = async (page, vp) => { await list(page, vp); await page.goto(`${url()}&param.item=${encodeURIComponent("example/app#6110")}`); await vis(page.getByRole("link", { name: /^Open on Graphite/ })).waitFor({ timeout: 60_000 }); await page.waitForTimeout(1500); };
  // The worker remembers what it sent and the fake GitHub has it: a second picture that sends would start from the first one's end.
  /** Words typed on a file and in a thread that a push took out of the pull request since, found again after a reload. */
  const strays = async (page, vp) => {
    await page.evaluate(() => {
      const on = "follow-up:written:", k = "example/app#6131";
      const line = { path: "src/login/old-limit.ts", side: "new", line: 12, from: 11, code: ["const tries = new Map<string, number>();", "export const LIMIT = 5;"], head: "0".repeat(40) };
      localStorage.setItem(`${on}pr-review:${k}:line:${line.path}|new|12|${line.head}`, JSON.stringify({ words: "Can the limit come from the settings? Support raises it by hand now.", code: "const tries = new Map<string, number>();\nexport const LIMIT = settings.loginTries;", line }));
      localStorage.setItem(`${on}prs:${k}:PRRT_gone:line-reply`, JSON.stringify("Yes, one test for each address is enough."));
    });
    await page.reload(); await vis(page.getByRole("button", { name: /^Review \d+$/ })).click(); await ready(page);
    if (vp === PHONE) { await vis(page.getByRole("button", { name: /\d+ of \d+ done$/ })).click(); await page.waitForTimeout(700); }
    await goTo(page, "Limit login"); await page.waitForTimeout(1500); await page.locator("#follow-up-line-strays").filter({ visible: true }).scrollIntoViewIfNeeded(); await page.waitForTimeout(500);
  };
  /** Sent, no answer, and Follow-up closed for more than a day: nobody can tell any more. One of them left the list since. */
  const maybe = async (page, vp, end) => {
    await page.evaluate(([mine, gone]) => {
      const at = Date.now() - 30 * 3600_000, put = (k, words) => localStorage.setItem(`follow-up:written:pr-review:words:earlier:${k}`, JSON.stringify({ way: { id: `hold-${k}`, verdict: "request_changes", words, at }, at }));
      put("example/app#6131", mine); put("example/app#6017", gone);
    }, [words, "The old importer still reads this column. Can it stay until that is gone?"]);
    await page.reload(); await vis(page.getByRole("button", { name: /^Review \d+$/ })).click(); await ready(page);
    if (end) { for (let i = 0; i < 24 && !await page.getByTestId("follow-up-review-end").isVisible().catch(() => false); i++) { await vis(page.getByRole("button", { name: /^(Skip|Next)/ })).click(); await page.waitForTimeout(620); } await page.waitForTimeout(500); return; }
    if (vp === PHONE) { await vis(page.getByRole("button", { name: /\d+ of \d+ done$/ })).click(); await page.waitForTimeout(700); }
    await goTo(page, "Limit login"); await vis(page.getByText(/^Maybe sent already/)).waitFor({ timeout: 20_000 }); await page.waitForTimeout(500);
  };
  let sent = null; const SENDS = /^(stack|undo|marks|returned|sent|end|walk|now|phone-undo|phone-list|phone-now)-/;
  const add = (name, vp, theme, drive, o = {}) => shoot(`review-session-${name}`, vp, theme, !SENDS.test(name) ? drive : page => { if (sent) throw new Error(`${sent} sent reviews in this run already: render ${name} in one of its own`); sent = name; return drive(page); }, { noWide: true, ...o });
  /** One word of the frames changed on the way, as long as before: what an older worker leaves out, or a save it refuses. */
  const swap = (side, from, to) => ws => {
    const server = ws.connectToServer(), other = m => typeof m === "string" ? m.replaceAll(from, to) : Buffer.from(m.toString("latin1").replaceAll(from, to), "latin1");
    // The app's offer to take answers compressed is taken out, so they pass here as text. The page's own code passes here too: swap a whole `"field":value`, never a bare name.
    const plain = m => typeof m === "string" ? m.replaceAll('"deflate-raw"', '"deflate-off"') : m;
    ws.onMessage(m => server.send(plain(side === "out" ? other(m) : m))); server.onMessage(m => ws.send(side === "in" ? other(m) : m));
  };
  const tap = async (page, name) => { await vis(page.getByRole("button", { name })).click(); await page.waitForTimeout(700); };
  const pushedOnScreen = async (page, vp, did) => {
    await start(page, vp); if (vp.width < 600) await tap(page, /\d+ of \d+ done$/); await goTo(page, "Limit login");
    await ready(page); await page.waitForTimeout(1500);
    const says = page.getByText(/New commits came in/).filter({ visible: true }), approve = page.getByRole("button", { name: /^Approve/ }).filter({ visible: true }); let seen = 0;
    try {
      PUSH.did = did; PUSHED.add(6131); const until = Date.now() + 150_000;
      while (Date.now() < until && !seen) { seen = await says.count(); await page.waitForTimeout(25); }
      console.log(`[pushed] ${vp.width} ${did}: it says so: ${seen ? "ok" : "NOT OK"}`);
      if (did !== "same") { if (did === "changed") await vis(page.getByText(/1 file changed since you looked/)).waitFor({ timeout: 20_000 }); else await page.waitForTimeout(2500); console.log(`[pushed] ${vp.width} ${did}, no verdict beside it: ${await approve.count() ? "NOT OK" : "ok"}`); }
      else { await approve.first().waitFor({ timeout: 20_000 }); await page.waitForTimeout(800); console.log(`[pushed] ${vp.width} same: the verdicts are back, nothing to press: ${await approve.first().isEnabled() && !await says.count() ? "ok" : "NOT OK"}`); }
      await page.waitForTimeout(400);
    } finally { PUSHED.delete(6131); PUSH.did = "same"; }
  };
  const words = "The counts live in memory, so each server keeps its own and a restart clears them. Can they go in the shared cache?";

  // The plus beside a line, in the default themes and in Paseo's Zinc, whose accent is white: each state is a picture, and what mustn't happen is printed.
  for (const look of ["zinc", "dark", "light"]) {
    const theme = look === "light" ? "light" : "dark", o = look === "zinc" ? { init: () => { const k = "@paseo:app-settings"; localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) ?? "{}"), theme: "zinc" })); } } : {};
    const states = (page, size) => ({ box: page.getByTestId("follow-up-line-box"), step: async name => { await page.waitForTimeout(400); await page.screenshot({ path: join(out, `plus-${size}-${look}-${name}.png`), animations: "disabled" }); }, is: (what, ok) => console.log(`[plus] ${size} ${look} ${what}: ${ok ? "ok" : "NOT OK"}`) });
    for (const [size, vp] of [["2560", W2560], ["1440", W1440]]) await add(`plus-${size}-${look}`, vp, theme, async page => {
      await start(page, vp); await goTo(page, "One invoice"); await vis(page.getByRole("button", { name: /^Go to src\/billing\/types\.ts/ })).click(); await page.waitForTimeout(1500);
      const { box, step, is } = states(page, size), row = text => vis(page.locator('[data-path="src/billing/types.ts"] [data-ln^="new"], [data-path="src/billing/types.ts"] [data-ln^="both"]').filter({ hasText: text })), first = row("private readonly max"), last = row("BillingTypes7");
      const code = first.locator(":scope > :last-child"), marked = () => page.locator("[data-ln][data-on]").count(), button = page.locator("#follow-up-comment-here").filter({ visible: true }), away = async () => { if (await box.count()) await page.keyboard.press("Escape"); await page.waitForTimeout(200); };
      await code.hover({ position: { x: 90, y: 9 } }); await step("1-hover");
      await code.click({ position: { x: 90, y: 9 } }); await page.waitForTimeout(700); is("a press on the code opens nothing", !await box.count() && !await marked()); await away();
      await code.dblclick({ position: { x: 60, y: 9 } }); await page.waitForTimeout(700); is("a double press selects a word and offers Comment, nothing else", !await box.count() && await button.count() === 1); await step("5-selected"); await away(); await page.evaluate(() => getSelection().removeAllRanges());
      const a = await first.locator("[data-no]").boundingBox(), b = await last.locator("[data-no]").boundingBox(); await page.mouse.move(a.x + a.width - 11, a.y + 9); await page.mouse.down(); await page.mouse.move(b.x + b.width - 11, b.y + 9, { steps: 8 }); is("no box while dragging", !await box.count() && await marked() > 1); await step("2-drag"); await page.mouse.up(); await box.waitFor(); is("one box after it", await box.count() === 1); await away(); is("Esc closes an empty box", !await box.count());
      await first.locator("[data-no]").click(); await box.waitFor(); await step("3-box"); await page.keyboard.type("Can this limit come from the settings? A customer with many invoices reaches it in a day, and then nobody hears about the ones after it until the next morning."); await step("4-words");
      await last.locator(":scope > :last-child").dblclick({ position: { x: 60, y: 9 } }); is("code selected beside an open box leaves it", await box.count() === 1 && (await box.locator("textarea").inputValue()).startsWith("Can this limit")); await page.evaluate(() => getSelection().removeAllRanges());
    }, o);
    await add(`phone-plus-${look}`, PHONE, theme, async page => {
      await start(page, PHONE); await tap(page, /\d+ of \d+ done$/); await goTo(page, "Limit login"); await page.mouse.move(195, 500); const { box, step, is } = states(page, "phone");
      const line = page.locator('[data-ln]:has-text("+")').filter({ visible: true }); for (let i = 0; i < 20 && !await line.count(); i++) { await page.mouse.wheel(0, 300); await page.waitForTimeout(150); }
      await line.nth(3).evaluate(n => n.scrollIntoView({ block: "center" })); await page.waitForTimeout(400); const at = await line.nth(3).boundingBox(), ask = page.getByTestId("follow-up-pr-files-all").getByRole("button", { name: "Comment", exact: true }).filter({ visible: true }); await page.mouse.click(at.x + 140, at.y + 8); await page.waitForTimeout(500); is("a tap does nothing", !await box.count() && !await ask.count());
      await page.mouse.move(at.x + 140, at.y + 8); await page.mouse.down(); await page.waitForTimeout(600); await page.mouse.up(); await page.waitForTimeout(400); await step("1-held"); if (await ask.count()) await ask.click(); await box.waitFor(); await page.waitForTimeout(500); await step("2-box"); await page.keyboard.type("Who clears this map?"); await step("3-words"); page.keepFocus = true;
    }, o);
  }
  for (const theme of ["dark", "light"]) for (const [size, vp] of [["2560", W2560], ["1920", { width: 1920, height: 1920 / 16 * 9 }], ["1440", W1440]]) {
    await add(`entry-${size}-${theme}`, vp, theme, page => list(page, vp));
    await add(`start-${size}-${theme}`, vp, theme, page => start(page, vp));
    await add(`stack-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await key(page, "a"); await key(page, "a"); await ready(page); await page.waitForTimeout(500); });
    await add(`writing-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "Limit login"); await key(page, "r"); await page.keyboard.type(words); await page.waitForTimeout(300); });
    await add(`undo-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "Limit login"); await key(page, "r"); await page.keyboard.type(words); await page.keyboard.press("Control+Enter"); await page.waitForTimeout(1800); });
    // The base of a review that is on its way got a push: it isn't sent, and the PR is back with its words.
    await add(`returned-${size}-${theme}`, vp, theme, async page => {
      await start(page, vp); await goTo(page, "Limit login"); await key(page, "r"); await page.keyboard.type(words); await page.waitForTimeout(200);
      try {
        PUSHED.add(6131); await page.keyboard.press("Control+Enter");
        await vis(page.getByText("Not sent", { exact: true })).waitFor({ timeout: 30_000 }); await goTo(page, "Limit login"); await page.waitForTimeout(500);
      } finally { PUSHED.delete(6131); }
    });
    // A push while the PR is on screen. It changed one of its files: one button stands where the verdicts were. It only moved to a newer base: nothing to press.
    for (const did of ["changed", "same", "unsaid"]) await add(`pushed-${did}-${size}-${theme}`, vp, theme, page => pushedOnScreen(page, vp, did));
    // Every mark in one list: two on their way, one skipped, one that came back, one on screen, the rest to do.
    await add(`marks-${size}-${theme}`, vp, theme, async page => {
      await start(page, vp); await goTo(page, "Limit login"); await key(page, "r"); await page.keyboard.type(words); await page.waitForTimeout(200);
      try {
        PUSHED.add(6131); await page.keyboard.press("Control+Enter"); await vis(page.getByText("Not sent", { exact: true })).waitFor({ timeout: 30_000 });
      } finally { PUSHED.delete(6131); }
      await goTo(page, "One invoice");
      await key(page, "j"); await key(page, "a"); await ready(page); await key(page, "a"); await ready(page); await page.waitForTimeout(900);
    });
    // A teammate approves the PR on screen meanwhile: its row and head say who, the facts beside the code are of now, and it still takes a review.
    await add(`met-${size}-${theme}`, vp, theme, async page => {
      await start(page, vp);
      try { MET.add(6110); await call("follow.pr-inbox", { fresh: true, wait: true }); await vis(page.getByText(/^Approved by Rin/)).waitFor({ timeout: 90_000 }); await page.waitForTimeout(800); } finally { MET.delete(6110); }
    });
    // A stack's line beside the row on screen, a hovered one and plain ones.
    await add(`line-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "Write exports"); await vis(page.getByRole("button", { name: /^Email a link/ })).hover(); await page.waitForTimeout(400); });
    // The names of the sites a PR opens on, its repository on Graphite: in the session's head, and on its own page.
    for (const own of [false, true]) await add(`links${own ? "-page" : ""}-${size}-${theme}`, vp, theme, page => graphite(async () => { if (own) await page1(page, vp); else await start(page, vp); }));
    // How many comments are resolved: in the list and the head, then after the head's press; on the page's rows and head, beside its Close.
    await add(`counts-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "One invoice"); await page.waitForTimeout(700); });
    await add(`counts-jump-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "One invoice"); await vis(page.getByRole("button", { name: "1 of 6 comments resolved", exact: true })).click(); await page.waitForTimeout(2500); page.keepFocus = true;
      console.log(`[jump] ${size} ${theme} the keys are on ${JSON.stringify(await page.evaluate(() => { const b = document.activeElement?.closest('[id^="follow-up-line-"]'); return b && { top: Math.round(b.getBoundingClientRect().top), says: b.innerText.slice(0, 60) }; }))}`); });
    await add(`counts-page-${size}-${theme}`, vp, theme, async page => { await list(page, vp); await page.goto(`${url()}&param.item=${encodeURIComponent("example/app#6126")}`); await vis(page.getByRole("button", { name: "1 of 6 comments resolved", exact: true })).waitFor({ timeout: 60_000 }); await page.waitForTimeout(1500); });
    // The list dragged wider beside a big diff: what a frame of the drag takes, and that nothing of it moves once it rests.
    await add(`wide-${size}-${theme}`, vp, theme, async page => {
      const cdp = await page.context().newCDPSession(page); await cdp.send("Performance.enable");
      const spent = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
      /** 60 moves of 4 px from a divider (`held`), or beside it: a frame's time, and what the page's own thread did in them. */
      const drag = async (what, h, by, held) => {
        const x = h.x + h.width / 2 + (held ? 0 : 60), y = h.y + h.height * 0.6; await page.mouse.move(x, y); if (held) await page.mouse.down();
        await page.evaluate(() => { const t = window.__t = []; let was = performance.now(); const f = n => { t.push(n - was); was = n; if (window.__t === t) requestAnimationFrame(f); }; requestAnimationFrame(f); });
        const a = await spent(); for (let i = 1; i <= 60; i++) { await page.mouse.move(x + i * by, y); await page.waitForTimeout(16); } const b = await spent();
        const took = await page.evaluate(() => { const t = window.__t.slice(1).sort((a, b) => a - b); window.__t = null; return { frames: t.length, middle: Math.round(t[t.length >> 1]), slow: Math.round(t[Math.floor(t.length * 0.95)]), worst: Math.round(t[t.length - 1]) }; });
        const each = k => Math.round((b[k] - a[k]) / took.frames * 1e3);
        console.log(`[wide] ${size} ${theme} ${what} ${JSON.stringify({ ...took, script: each("ScriptDuration"), layout: each("LayoutDuration"), style: each("RecalcStyleDuration"), task: each("TaskDuration") })}`);
        if (held) await page.mouse.up(); await page.waitForTimeout(1200); return [x, y];
      };
      const box = id => vis(page.getByTestId(id)).boundingBox();
      await list(page, vp); await page.goto(`${url()}&param.item=${encodeURIComponent("example/app#6133")}`); await vis(page.getByRole("radio", { name: "All", exact: true })).click({ timeout: 60_000 }); await page.waitForTimeout(2500);
      await drag("the page's divider", await box("follow-up-prs-split-handle"), 4, true);
      await start(page, vp); await goTo(page, "Rebuild the search"); await page.waitForTimeout(1500);
      await drag("no drag", await box("follow-up-review-split-handle"), 4, false);
      const [x, y] = await drag("the session's divider", await box("follow-up-review-split-handle"), 4, true);
      await page.mouse.move(x + 600, y); await page.waitForTimeout(400);
    });
    // A conversation: at 2560 it stands beside the description, and the facts at the right edge.
    await add(`talk-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "One invoice"); await page.waitForTimeout(900); });
    await add(`older-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "One invoice"); await vis(page.getByText(/is an older version/)).waitFor({ timeout: 20_000 }); }, { ws: swap("in", '"undoById":true', '"undoXxId":true') });
    await add(`unsaved-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "Limit login"); await key(page, "r"); await page.keyboard.type(words); await vis(page.getByText("Not saved yet")).waitFor({ timeout: 20_000 }); }, { ws: swap("out", '"op":"summary"', '"op":"summarx"') });
    await add(`unread-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "Limit login"); await key(page, "r"); await page.keyboard.type(words); await vis(page.getByText(/couldn't be read/)).waitFor({ timeout: 30_000 }); }, { ws: swap("out", '"method":"follow.pr-review","', '"method":"follow.pr-reviex","') });
    // Threads on the code: where they stand, then further down.
    const threads = async page => { await start(page, vp); await goTo(page, "One invoice"); await vis(page.getByRole("button", { name: /^Go to src\/billing\/totals\.ts/ })).click(); await vis(page.getByText(/Adding floats/)).waitFor({ timeout: 20_000 }); await page.waitForTimeout(1500); };
    await add(`threads-${size}-${theme}`, vp, theme, threads);
    await add(`thread-keys-${size}-${theme}`, vp, theme, async page => {
      await start(page, vp); await goTo(page, "One invoice"); await vis(page.getByText(/^One invoice total/)).first().waitFor();
      const on = () => page.evaluate(() => { const b = document.activeElement?.closest?.('[id^="follow-up-line-"]'); const r = b?.getBoundingClientRect(); return b && { id: b.id, own: b === document.activeElement, text: b.innerText.replace(/\s+/g, " ").slice(0, 60), seen: r.top > 0 && r.bottom < innerHeight }; });
      const say = [], press = async key => { await page.keyboard.press(key); await page.waitForTimeout(900); say.push(`${key}: ${JSON.stringify(await on())}`); };
      for (const k of ["n", "n", "n", "n", "Shift+N", "Enter"]) await press(k);
      await page.keyboard.type("Yes, n and e are only letters here."); await press("Escape"); await press("e"); await press("n"); await press("n"); await press("Shift+N"); await press("Shift+N");
      page.keepFocus = true;
      console.log(`[thread-keys] ${size} ${theme}\n${say.join("\n")}`);
    });
    // Writing on the code, by hand and by keyboard, with a picture at every step; what became of it is printed.
    await add(`code-${size}-${theme}`, vp, theme, async page => {
      await start(page, vp); await goTo(page, "One invoice");
      const step = async name => { await page.waitForTimeout(500); await page.screenshot({ path: join(out, `code-${size}-${theme}-${name}.png`) }); };
      await page.getByTestId("follow-up-pr-last-time").filter({ visible: true }).first().scrollIntoViewIfNeeded(); await step("0-last-time");
      await vis(page.getByRole("button", { name: /^Go to src\/billing\/types\.ts/ })).click(); await page.waitForTimeout(1500);
      const line = text => vis(page.locator('[data-path="src/billing/types.ts"] [data-ln^="new"]').filter({ hasText: text })), plus = text => line(text).locator("[data-no]"), box = page.getByTestId("follow-up-line-box");
      const say = async what => console.log(`[code] ${what}: ${JSON.stringify(await page.evaluate(() => ({ boxes: document.querySelectorAll('[data-testid="follow-up-line-box"]').length, on: document.querySelectorAll("[data-ln][data-on]").length, notes: document.querySelectorAll('[id^="follow-up-line-note:"]').length, typing: document.activeElement?.tagName, session: document.querySelector('[data-testid="follow-up-review-session"] [aria-current="true"]')?.getAttribute("aria-label") })))}`);
      const from = await line("private readonly max").locator("[data-no]").boundingBox(), to = await line("BillingTypes7").locator("[data-no]").boundingBox();
      await page.mouse.move(from.x + 20, from.y + 9); await page.mouse.down(); await page.mouse.move(to.x + 20, to.y + 9, { steps: 6 }); await say("dragging"); await page.mouse.up();
      await box.waitFor(); await page.keyboard.type("Can this limit come from the settings, a and r are letters here."); await say("typing"); await step("1-write");
      await page.keyboard.press("Control+g"); await page.waitForTimeout(300); await say("suggesting"); await step("2-suggest"); await page.keyboard.press("Control+g"); await page.waitForTimeout(200);
      await page.keyboard.press("Control+Enter"); await box.waitFor({ state: "detached" }); await say("added");
      await plus("return false; // the caller").click(); await box.waitFor(); await page.keyboard.type("half a thought"); await line("this.pending.set").click(); await say("a press on the code"); await page.keyboard.press("Escape"); await page.waitForTimeout(300); await say("Esc");
      await plus("return false; // the caller").click(); await page.waitForTimeout(400); console.log(`[code] again there: ${await box.locator("textarea").inputValue()}`); await page.keyboard.press("Control+Enter"); await box.waitFor({ state: "detached" });
      for (const k of ["ArrowDown", "ArrowDown", "Shift+ArrowDown", "Shift+ArrowDown"]) await page.keyboard.press(k); await say("arrows"); await step("3-keyboard");
      await page.keyboard.press("Escape"); await say("Esc"); for (const k of ["n", "Enter"]) { await page.keyboard.press(k); await page.waitForTimeout(700); } await say("n, Enter"); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
      await vis(page.getByRole("button", { name: /^Go to src\/billing\/totals\.ts/ })).click(); await page.waitForTimeout(1200); await page.keyboard.press("n"); await page.waitForTimeout(700); await page.keyboard.press("n"); await page.waitForTimeout(700); await page.keyboard.press("Enter"); await page.waitForTimeout(400); await page.keyboard.type("Then a test with two currencies too?"); await page.keyboard.press("Control+Enter"); await page.waitForTimeout(1200); await say("replied"); await step("4-waits");
      await key(page, "r"); await page.getByTestId("follow-up-review-together").waitFor(); await page.keyboard.type("Two things about the limits."); page.keepFocus = true;
    });
    // One comment sent by itself, one that GitHub refuses beside an open review, and what isn't sent, in a session and on the PR's own page.
    await add(`now-${size}-${theme}`, vp, theme, async page => {
      await start(page, vp); await goTo(page, "One invoice"); const step = async name => { await page.mouse.move(5, 5); await page.waitForTimeout(700); await page.screenshot({ path: join(out, `now-${size}-${theme}-${name}.png`) }); };
      await vis(page.getByRole("button", { name: /^Go to src\/billing\/types\.ts/ })).click(); await page.waitForTimeout(1500);
      const line = text => vis(page.locator('[data-path="src/billing/types.ts"] [data-ln^="new"]').filter({ hasText: text })), box = page.getByTestId("follow-up-line-box");
      const write = async (on, words) => { await line(on).locator("[data-no]").click(); await box.waitFor(); await page.keyboard.type(words); }, gone = () => box.waitFor({ state: "detached" });
      await write("private readonly max", "Can this limit come from the settings?"); await page.keyboard.press("Control+Enter"); await gone();
      await write("return false; // the caller", "What does the caller show here?"); await step("1-box"); await page.keyboard.press("Control+Shift+Enter"); await gone(); await vis(page.getByText("Sending", { exact: true })).waitFor(); await step("2-sending");
      await vis(page.getByText("Sending", { exact: true })).waitFor({ state: "detached", timeout: 30_000 }); await page.waitForTimeout(2500); await step("2-sent");
      const there = await page.evaluate(() => [...document.querySelectorAll("*")].filter(e => !e.children.length && e.textContent.includes("What does the caller show here?") && e.getBoundingClientRect().height > 0).map(e => { const q = [], b = e.getBoundingClientRect(); for (let x = e; x; x = x.parentElement) if (x.dataset.testid) q.push(x.dataset.testid); return `${e.tagName} ${Math.round(b.x)},${Math.round(b.y)} in ${q.join(" < ")}`; }));
      console.log(`[now] sent, and on screen once: ${there.length === 1 ? "ok" : `NOT OK: ${there.join(" | ")}`}`);
      try {
        STARTED.add(6126); await write("this.pending.set", "Does anything clear this map?"); await box.getByRole("button", { name: "Send now" }).click(); await gone();
        await vis(page.getByText(/^Not sent\. You have a review open on GitHub/)).waitFor({ timeout: 30_000 }); await page.waitForTimeout(1500); await step("3-refused");
        const turn = async (n, name) => { await page.mouse.move(vp.width * 0.6, 600); await page.mouse.wheel(0, n); await page.waitForTimeout(900); await step(name); };
        /** Scrolled to its end, nothing of the page stands under the bar. */
        const end = async (name, file) => { for (let i = 0; i < 12; i++) { await page.mouse.move(vp.width * 0.6, 600); await page.mouse.wheel(0, 1e5); await page.waitForTimeout(400); } await step(name);
          console.log(`[now] ${name}: room over the bar: ${await page.evaluate(() => { const seen = q => [...document.querySelectorAll(q)].filter(e => e.getBoundingClientRect().height > 0).at(-1)?.getBoundingClientRect(); const bar = seen('[data-testid="follow-up-unsent"]'), last = seen('[data-testid="follow-up-review-now"] [data-testid="follow-up-pr-file"]') ?? seen('[data-testid="follow-up-pr-file"]') ?? seen('[data-testid="follow-up-pr-files-list"]'); return bar && last ? `${Math.round(bar.top - last.bottom)} px ${bar.top - last.bottom >= 8 ? "ok" : "NOT OK"}` : "NOT OK"; })}`); };
        await turn(-700, "6-green"); await end("7-end");
        await page.getByTestId("follow-up-unsent").getByRole("button", { name: "Send all" }).click(); await page.getByTestId("follow-up-review-together").waitFor(); await step("8-both"); await page.keyboard.press("Escape"); await page.waitForTimeout(500);
        await vis(page.getByRole("button", { name: /^Go to src\/billing\/totals\.ts/ })).click(); await vis(page.getByText(/Adding floats/)).waitFor({ timeout: 20_000 }); await page.waitForTimeout(1200);
        await vis(page.getByRole("button", { name: "Reply", exact: true })).click(); await page.waitForTimeout(400); await page.keyboard.type("Yes, the guide is the better place for it."); await step("4-reply");
        await list(page, vp); await page.goto(`${url()}&param.item=${encodeURIComponent("example/app#6126")}`); await page.getByTestId("follow-up-unsent").filter({ visible: true }).first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(1500); await step("5-page"); await end("9-page-end");
      } finally { STARTED.delete(6126); }
    });
    // Code selected with the mouse, in a session and on the PR's own page: a Comment button at its end. Each step says when it isn't as it should be.
    for (const where of ["session", "page"]) await add(`select-${where}-${size}-${theme}`, vp, theme, async page => {
      if (where === "session") { await start(page, vp); await goTo(page, "One invoice"); }
      else { await list(page, vp); await vis(page.getByText(/^Show all \d+$/)).click(); await vis(page.getByText(/^One invoice total/)).click(); const words = vis(page.locator("[data-review-block]")); await words.waitFor({ timeout: 30_000 }); await page.waitForTimeout(1500);
        // The description's own selection is the same button.
        let b = await words.boundingBox(); for (let still = 0; still < 4;) { await page.waitForTimeout(500); const now = await words.boundingBox(); still = now.y === b.y ? still + 1 : 0; b = now; } await page.mouse.move(b.x + 4, b.y + 10); await page.mouse.down(); await page.mouse.move(b.x + 170, b.y + 10, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(300); await page.screenshot({ path: join(out, `select-${where}-${size}-${theme}-0-description.png`) });
        console.log(`[select] ${where} ${size} description: ${await page.locator("[data-review-block]").first().locator("xpath=..").getByRole("button", { name: /^Comment/ }).filter({ visible: true }).count() ? "ok" : "NOT OK"}`);
        const here = vis(page.locator("#follow-up-comment-here")).getByRole("button"); await here.click(); await page.getByLabel("Your comment").filter({ visible: true }).first().waitFor({ timeout: 5000 }); console.log(`[select] ${where} ${size} description, pressed with the mouse: ok`); await page.keyboard.press("Escape"); await page.waitForTimeout(300); await vis(page.getByText("All", { exact: true })).click(); await page.locator('[data-testid="follow-up-pr-file"]').first().waitFor({ state: "attached", timeout: 30_000 }); await page.waitForTimeout(1000); }
      const file = '[data-path="src/billing/types.ts"]', box = page.getByTestId("follow-up-line-box"), button = page.locator('[data-testid="follow-up-pr-files-all"]').getByRole("button", { name: /^Comment/ }).filter({ visible: true });
      // The PR's own page has no file tree beside the diffs at 1440, and a file far from the screen isn't drawn: scroll until it is.
      const there = page.getByRole("button", { name: /^Go to src\/billing\/types\.ts/ }).filter({ visible: true });
      if (await there.count()) await there.first().click();
      else { await page.mouse.move(vp.width - 200, vp.height / 2); for (let i = 0; i < 60 && !await page.locator(file).count(); i++) { await page.mouse.wheel(0, 300); await page.waitForTimeout(150); } await page.locator(file).first().evaluate(n => n.scrollIntoView()); }
      await page.waitForTimeout(1500);
      const cell = (text, side) => vis(page.locator(`${file} [data-ln^="${side}"]`).filter({ hasText: text })).locator(":scope > :last-child");
      const is = async (what, ok) => { console.log(`[select] ${where} ${size} ${what}: ${ok ? "ok" : "NOT OK"}`); if (!ok) { await page.screenshot({ path: join(out, `select-${where}-${size}-${theme}-FAILED.png`) }); throw new Error(what); } };
      const drag = async (a, b, x = [70, 190]) => { const p = await a.boundingBox(), q = await b.boundingBox(); await page.mouse.move(p.x + x[0], p.y + 9); await page.mouse.down(); await page.mouse.move(q.x + x[1], q.y + 9, { steps: 8 }); const early = await button.count(); await page.mouse.up(); await page.waitForTimeout(250); return early; };
      const step = name => page.screenshot({ path: join(out, `select-${where}-${size}-${theme}-${name}.png`) }), said = () => page.evaluate(() => document.querySelectorAll("[data-ln][data-on]").length);
      const split = await page.locator(`${file} [data-ln^="new"]`).count() > 0, side = split ? "new" : "both", first = cell("private readonly max", side), last = cell("BillingTypes7", side);
      await is("no button while the mouse is down", await drag(first, last) === 0); await is("a button, no box, the text still selected", await button.count() === 1 && await box.count() === 0 && await page.evaluate(() => getSelection().toString().length > 20)); await step("1-button");
      await page.keyboard.press("c"); await box.waitFor(); const lines = await said(); await is(`C writes on the ${lines} lines`, lines > 1 && await button.count() === 0); await page.keyboard.type("Kept while another is written."); await step("2-box");
      await drag(last, cell("return false; // the caller", side), [190, 40]); await button.click(); await page.waitForTimeout(400); await is("words in an open box stay kept, the new box is empty", await box.count() === 1 && await box.locator("textarea").inputValue() === "" && await page.evaluate(() => Object.keys(localStorage).some(k => localStorage[k].includes("Kept while another"))));
      await page.keyboard.press("Escape"); await page.waitForTimeout(300); await drag(last, first, [190, 70]); await is("dragged upwards", await button.count() === 1);
      await page.evaluate(() => getSelection().removeAllRanges()); await page.waitForTimeout(200); await is("cleared", await button.count() === 0);
      await first.click({ clickCount: 3, position: { x: 80, y: 9 } }); await page.waitForTimeout(250); await is("three presses take one line", await button.count() === 1); await button.click(); await box.waitFor(); await is("one line", await said() === 1); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
      // A finger on a wide screen: its own events, in the order a browser sends them.
      await drag(first, last); const touch = await page.context().newCDPSession(page), b = await button.boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2;
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await page.waitForTimeout(700); await is("a tap writes too", await box.count() === 1); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
      if (split) { await drag(cell("private readonly limit", "old"), last); await is("no button over both sides", await button.count() === 0); }
      await drag(first, last); page.keepFocus = true;
    });
    // A push while a comment waits: the review comes back, the comment goes along with its line, and then it can be sent.
    await add(`code-pushed-${size}-${theme}`, vp, theme, async page => {
      await start(page, vp); await goTo(page, "Limit login"); const line = page.locator('[data-testid="follow-up-review-now"] [data-ln^="new"]').filter({ hasText: /\w{4}/ });
      await line.nth(2).locator("[data-no]").click(); await page.getByTestId("follow-up-line-box").waitFor(); await page.keyboard.type("Who clears this map?"); await page.keyboard.press("Control+Enter"); await vis(page.locator('[id^="follow-up-line-note:"]')).waitFor();
      await key(page, "r"); await page.keyboard.type(words); await page.waitForTimeout(200); PUSHED.add(6131);
      try {
        await page.keyboard.press("Control+Enter");
        await vis(page.getByText("Not sent", { exact: true })).waitFor({ timeout: 30_000 }); await goTo(page, "Limit login"); const show = page.getByRole("button", { name: "Show the new commits" }).filter({ visible: true }); if (await show.count()) await show.first().click();
        await ready(page); await vis(page.locator('[id^="follow-up-line-note:"]')).waitFor({ timeout: 20_000 }); await page.waitForTimeout(1500); await key(page, "r"); await page.waitForTimeout(800);
      } finally { PUSHED.delete(6131); }
      page.keepFocus = true;
      console.log(`[code] pushed: ${JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[id^="follow-up-line-note:"],[data-testid="follow-up-review-together"]')].map(x => x.innerText.replace(/\s+/g, " "))))}`);
    });
    await add(`strays-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "Limit login"); await strays(page, vp); });
    await add(`maybe-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await maybe(page, vp); });
    await add(`maybe-over-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await maybe(page, vp, true); });
    await add(`threads-more-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "One invoice"); await vis(page.getByRole("button", { name: /^Go to web\/invoices\/list/ })).click(); await page.waitForTimeout(1500); });
    await add(`checks-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await goTo(page, "Email a link"); });
    await add(`keys-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await key(page, "s"); });
    await add(`sent-${size}-${theme}`, vp, theme, async page => { await start(page, vp); await key(page, "a"); await page.waitForTimeout(500); await key(page, "a"); await page.getByTestId("follow-up-review-undo").waitFor({ state: "detached", timeout: 30_000 }); await page.waitForTimeout(3000); });
    await add(`end-${size}-${theme}`, vp, theme, async page => {
      await start(page, vp);
      for (let i = 0; i < 12; i++) {
        const at = await title(page);
        if (/^(Limit login|One invoice)/.test(at)) { await key(page, "r"); await page.keyboard.type(/^Limit/.test(at) ? words : "Can the list page keep its old sort?"); await page.keyboard.press("Control+Enter"); await page.waitForTimeout(620); }
        else if (/^(Rebuild the search|Region step)/.test(at)) await key(page, "j"); else await key(page, "a");
      }
      await page.getByTestId("follow-up-review-end").waitFor({ timeout: 10_000 });
    });
  }
  for (const theme of ["dark", "light"]) {
    await add(`phone-start-${theme}`, PHONE, theme, page => start(page, PHONE));
    for (const did of ["changed", "same", "unsaid"]) await add(`phone-pushed-${did}-${theme}`, PHONE, theme, page => pushedOnScreen(page, PHONE, did));
    await add(`phone-undo-${theme}`, PHONE, theme, async page => { await start(page, PHONE); await tap(page, "Approve"); await ready(page); });
    await add(`phone-threads-${theme}`, PHONE, theme, async page => { await start(page, PHONE); await tap(page, /\d+ of \d+ done$/); await goTo(page, "One invoice"); await page.mouse.move(195, 500);
      // A file is drawn once it is near: scrolled down until its thread is there.
      for (let i = 0; i < 40 && !await page.getByText(/Adding floats/).filter({ visible: true }).count(); i++) { await page.mouse.wheel(0, 300); await page.waitForTimeout(150); }
      await vis(page.getByText(/Adding floats/)).scrollIntoViewIfNeeded(); await page.waitForTimeout(1500); });
    await add(`phone-code-${theme}`, PHONE, theme, async page => { await start(page, PHONE); await tap(page, /\d+ of \d+ done$/); await goTo(page, "Limit login"); await page.mouse.move(195, 500);
      const line = page.locator('[data-ln]:has-text("+")').filter({ visible: true }); for (let i = 0; i < 20 && !await line.count(); i++) { await page.mouse.wheel(0, 300); await page.waitForTimeout(150); }
      await line.nth(3).evaluate(n => n.scrollIntoView({ block: "center" })); await page.waitForTimeout(400); const at = await line.nth(3).boundingBox(); await page.mouse.move(at.x + 140, at.y + 8); await page.mouse.down(); await page.waitForTimeout(600); await page.mouse.up(); await page.waitForTimeout(500); await page.getByTestId("follow-up-pr-files-all").getByRole("button", { name: "Comment", exact: true }).click(); await page.waitForTimeout(900);
      await vis(page.getByRole("button", { name: "One line more" })).click(); await page.waitForTimeout(500); await page.keyboard.type("Who clears this map?"); await page.waitForTimeout(600);
      // A small phone with its keyboard up: the box gives way, the code and both buttons stay.
      const low = join(out, `phone-code-low-${theme}.png`); await page.setViewportSize({ width: PHONE.width, height: 400 }); await vis(page.getByRole("button", { name: /^Suggest a change/ })).click(); await page.waitForTimeout(500); await page.screenshot({ path: low });
      console.log("[code] low", await page.evaluate(() => { const b = document.querySelector('[data-testid="follow-up-line-box"]').getBoundingClientRect(); return JSON.stringify({ top: b.top, bottom: b.bottom, high: innerHeight }); }));
      await vis(page.getByRole("button", { name: /^Just a comment/ })).click(); await page.setViewportSize(PHONE); await page.waitForTimeout(500); page.keepFocus = true; });
    await add(`phone-now-${theme}`, PHONE, theme, async page => { await start(page, PHONE); await tap(page, /\d+ of \d+ done$/); await goTo(page, "Limit login"); await page.mouse.move(195, 500);
      const step = async name => { await page.waitForTimeout(700); await page.screenshot({ path: join(out, `phone-now-${theme}-${name}.png`) }); }, line = page.locator('[data-ln]:has-text("+")').filter({ visible: true }); for (let i = 0; i < 20 && !await line.count(); i++) { await page.mouse.wheel(0, 300); await page.waitForTimeout(150); }
      const press = async n => { await line.nth(n).evaluate(e => e.scrollIntoView({ block: "center" })); await page.waitForTimeout(500); const at = await line.nth(n).boundingBox(); await page.mouse.move(at.x + 90, at.y + 8); await page.mouse.down(); await page.waitForTimeout(600); await page.mouse.up(); await page.waitForTimeout(500); await page.getByTestId("follow-up-pr-files-all").getByRole("button", { name: "Comment", exact: true }).click(); await page.waitForTimeout(900); };
      await press(3); await page.keyboard.type("Who clears this map?"); await step("1-box"); await vis(page.getByRole("button", { name: "Add to review" })).click(); await page.waitForTimeout(1200); await step("2-bar");
      await press(5); await page.keyboard.type("Is ten enough here?"); await page.getByTestId("follow-up-line-box").getByRole("button", { name: "Send now" }).click(); await page.waitForTimeout(1200); await step("3-sending");
      await vis(page.getByText("Sending", { exact: true })).waitFor({ state: "detached", timeout: 30_000 }); await page.waitForTimeout(2500); await step("3-sent"); console.log(`[now] phone: sent, and on screen once: ${await page.getByText("Is ten enough here?").filter({ visible: true }).count() === 1 ? "ok" : "NOT OK"}`);
      try { STARTED.add(6131); await press(7); await page.keyboard.type("Should this be a setting?"); await page.getByTestId("follow-up-line-box").getByRole("button", { name: "Send now" }).click(); await vis(page.getByText(/^Not sent\. You have a review open on GitHub/)).waitFor({ timeout: 30_000 }); await page.waitForTimeout(1500); await step("5-refused");
        console.log(`[now] phone: the reason is whole: ${await vis(page.getByText(/^Not sent\. You have a review open/)).evaluate(e => { const b = e.getBoundingClientRect(); return b.right <= innerWidth && b.height > 20 ? "ok" : `NOT OK ${Math.round(b.right)} of ${innerWidth}`; })}`);
      } finally { STARTED.delete(6131); }
      await list(page, PHONE); await page.goto(`${url()}&param.item=${encodeURIComponent("example/app#6131")}`); await page.getByTestId("follow-up-unsent").filter({ visible: true }).first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(1500); await step("4-page"); });
    await add(`phone-strays-${theme}`, PHONE, theme, async page => { await start(page, PHONE); await strays(page, PHONE); });
    await add(`phone-maybe-${theme}`, PHONE, theme, async page => { await start(page, PHONE); await maybe(page, PHONE); });
    await add(`phone-maybe-over-${theme}`, PHONE, theme, async page => { await start(page, PHONE); await maybe(page, PHONE, true); });
    await add(`phone-list-${theme}`, PHONE, theme, async page => { await start(page, PHONE); await tap(page, "Approve"); await tap(page, "Skip"); await tap(page, /\d+ of \d+ done$/); });
    await add(`phone-line-${theme}`, PHONE, theme, async page => { await start(page, PHONE); await tap(page, /\d+ of \d+ done$/); await goTo(page, "Write exports"); await tap(page, /\d+ of \d+ done$/); });
    for (const own of [false, true]) await add(`phone-links${own ? "-page" : ""}-${theme}`, PHONE, theme, page => graphite(async () => { if (own) await page1(page, PHONE); else await start(page, PHONE); }));
    for (const own of [false, true]) await add(`phone-counts${own ? "-page" : ""}-${theme}`, PHONE, theme, async page => {
      if (own) { await list(page, PHONE); await page.goto(`${url()}&param.item=${encodeURIComponent("example/app#6126")}`); await vis(page.getByRole("button", { name: "1 of 6 comments resolved", exact: true })).waitFor({ timeout: 60_000 }); await page.waitForTimeout(1500); }
      else { await start(page, PHONE); await tap(page, /\d+ of \d+ done$/); }
    });
    // A long name gets shorter, never the size, the age or the links; also in a narrow window.
    for (const [name, vp] of [["phone-long", PHONE], ["long-1152", { width: 1152, height: 760 }]]) await add(`${name}-${theme}`, vp, theme, page => graphite(() => start(page, vp)), { ws: swap("in", '"name":"Dana Lee"', '"name":"Danielle-Alexandra Leeuwenhoek-Vandenberg"') });
    await add(`phone-writing-${theme}`, PHONE, theme, async page => { await start(page, PHONE); await tap(page, "Request changes"); await page.keyboard.type(words); });
  }

  // Whole sessions. Every PR is read to its end; presses and the wait from the verdict to the next PR's first diff.
  const session = by => async page => {
    await start(page, W1440);
    await page.evaluate(() => { for (const e of ["keydown", "pointerup"]) addEventListener(e, () => { window.__pressed = performance.now(); }, true); });
    const log = []; let presses = 1; const box = page.viewportSize();
    const atEnd = () => page.evaluate(() => { const sc = document.querySelector('[data-testid="follow-up-review-now"] [data-testid="follow-up-pr-pane"]')?.firstElementChild; return !sc || sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 8; });
    for (let i = 0; i < 20; i++) {
      const at = await title(page); if (at === "END") break;
      let read = 0, mouse = 0;
      while (by !== "hurry" && !(await atEnd()) && read < 90) { if (by !== "mouse") { await page.keyboard.press("Space"); presses++; } else { await page.mouse.move(box.width / 2, 600); await page.mouse.wheel(0, 700); } read++; await page.waitForTimeout(130); }
      const left = await page.evaluate(() => { const sc = document.querySelector('[data-testid="follow-up-review-now"] [data-testid="follow-up-pr-pane"]')?.firstElementChild; return sc ? [Math.round(sc.scrollTop), sc.scrollHeight - sc.clientHeight] : null; });
      const change = /^(Limit login|One invoice)/.test(at), skip = /^Rebuild the search/.test(at) && !log.some(x => x.at === at);
      const name = skip ? "Skip" : change ? "Request changes" : "Approve";
      if (by !== "mouse") { await page.keyboard.press(skip ? "j" : change ? "r" : "a"); presses++; } else { await vis(page.getByRole("button", { name, exact: true })).click(); presses++; mouse++; }
      if (change) { await page.waitForTimeout(80); await page.keyboard.type("Please add a test."); if (by !== "mouse") await page.keyboard.press("Control+Enter"); else { await vis(page.locator('[data-testid="follow-up-review-session"]').getByRole("button", { name: "Request changes" }).last()).click(); } presses++; }
      const t0 = null;
      const wait = await page.evaluate(([was, t]) => new Promise((done, no) => { t = window.__pressed; const look = () => {
        const now = document.querySelector('[data-testid="follow-up-review-session"] [aria-current="true"]')?.getAttribute("aria-label");
        const p = document.querySelector('[data-testid="follow-up-review-now"]');
        const ok = document.querySelector('[data-testid="follow-up-review-end"]') || now && now !== was && p && [...p.querySelectorAll('[data-testid="follow-up-pr-file"]')].some(f => f.getBoundingClientRect().height > 80);
        if (ok) done(Math.round(performance.now() - t)); else if (performance.now() - t > 8000) no(new Error(`8 seconds after the verdict on "${was}" the next PR isn't there`)); else requestAnimationFrame(look); }; look(); }), [at, t0]);
      log.push({ at, did: name, read, wait, left });
      await page.waitForTimeout(560);
      if (await page.getByTestId("follow-up-review-end").isVisible().catch(() => false)) {
        const again = page.getByRole("button", { name: /^Go through/ });
        if (await again.isVisible().catch(() => false)) { if (by !== "mouse") await page.keyboard.press("Enter"); else await again.click(); presses++; await ready(page); await page.waitForTimeout(560); }
      }
    }
    if (await title(page) !== "END") throw new Error(`the session didn't reach its end: it is on "${await title(page)}"`);
    await fs.writeFile(join(out, `session-${by}.json`), JSON.stringify({ by, presses, prs: log.length, log }, null, 1));
    console.log(`[session ${by}] presses ${presses}; waits ${log.map(x => x.wait).join(" ")}; reads ${log.map(x => x.read).join(" ")}`);
  };
  // Verdicts as fast as the double-press guard lets them: the wait preloading can't hide.
  await add("walk-hurry", W1440, "dark", session("hurry"));
  await add("walk-mouse", W1440, "dark", session("mouse"));
  await add("walk-keys", W1440, "dark", session("keys"));
}
