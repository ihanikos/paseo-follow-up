// --only pr-add: the + beside Reviewers, Labels and Assignees on a PR's page (invariant 1468). At 2560 (dark and light) and
// 1440 the three blocks at rest, each picker open, what a press adds with its Undo, and Undo; on a phone the folded lines
// with the labels picker open. `--pr-add-before` shoots only the facts at rest (the base's renders) and checks nothing;
// `--pr-add-wide` shoots 2560 dark and the phone only.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { waitUntil } from "../harness.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
const N = 2201, KEY = `example/app#${N}`;
const LABELS = ["area/api", "area/webhooks", "bug", "docs", "good first issue", "needs design", "performance", "security"];

export default {
  names: ["pr-add"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  pulls: () => ({ [N]: { title: "Write the audit log in batches", head: `7d1e${N}a`, state: "OPEN", author: "kai-dev", labels: ["billing"], assignees: ["rin-q"], checks: [] } }),
  run: ctx => addShots(ctx),
};

async function addShots({ shoot: shootAny, call, home }) {
  const { DESKTOP, PHONE, PRS_FIXTURE, argv, fail, openHome, out, scrollsSideways } = kit;
  const before = argv.includes("--pr-add-before"), wideOnly = argv.includes("--pr-add-wide"); const file = join(home, "gh-fixture.json");
  const { readFileSync, writeFileSync } = await import("node:fs");
  const kept = () => JSON.parse(readFileSync(file, "utf8"))[N]; const names = { "rin-q": "Rin Quill", "kai-dev": "Kai Doe", "dana-l": "Dana Lee" };
  const reset = async () => { const all = JSON.parse(readFileSync(file, "utf8")); Object.assign(all[N], { labels: ["billing"], assignees: ["rin-q"] }); writeFileSync(file, JSON.stringify(all)); await call("follow.pr-inbox", { fresh: true, wait: true }); };
  // The page's search and the pane's read show what the writes left, as GitHub's do.
  // Two review bots asked before three people: the Reviewers column draws the people first.
  const bots = ["tidy-bot", "lint-bot"].map(login => ({ requestedReviewer: { __typename: "Bot", login } }));
  PRS_FIXTURE.edit = open => { const p = open.find(x => x.number === N); const asked = open.find(x => x.title === "Rename the billing contact field"); if (asked) asked.reviewRequests.nodes = [...bots, ...asked.reviewRequests.nodes.filter(r => r.requestedReviewer.__typename !== "Bot")]; if (p) p.labels.nodes = (kept().labels ?? []).map(name => ({ name })); };
  PRS_FIXTURE.assigned = n => n === N ? (kept().assignees ?? []).map(login => ({ login, name: names[login] })) : null;
  PRS_FIXTURE.rest = path => /\/labels\?/.test(path) ? LABELS.map(name => ({ name })) : /\/labels\//.test(path) ? { name: "found" } : /\/collaborators\?/.test(path) ? ["kai-dev", "rin-q", "dana-l", "omar-s"].map(login => ({ login, type: "User" })) : null;
  await call("follow.pr-inbox", { fresh: true, wait: true });
  await call("follow.pr-seen", { key: KEY, updatedAt: Date.now() });
  const results = [], errors = [];
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, async page => { page.keepPointer = true; page.keepFocus = true; await drive(page); }, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const url = () => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ "param.item": KEY, "param.n": String(Date.now()) })}`;
  const vis = l => l.filter({ visible: true }).first();
  const open = async (page, vp) => { await page.setViewportSize(vp); await openHome(page); await page.goto(url()); await vis(page.getByText("Reviewers", { exact: true })).waitFor({ timeout: 60_000 }); await page.waitForTimeout(1500); };
  const button = (page, name) => vis(page.getByRole("button", { name, exact: true }));
  const picker = (page, name) => vis(page.getByLabel(name, { exact: true }).filter({ has: page.getByRole("textbox") }));
  // Beside the text each block has its +; folded into lines (1440 and a phone), the line opens first and holds an Add.
  const pick = async (page, name, line) => {
    const plus = button(page, name); if (await plus.isVisible().catch(() => false)) return plus.click();
    await vis(page.getByRole("button", { name: line })).click(); await button(page, "Add").click();
  };
  const labels = page => pick(page, "Add labels", /^Labels: /), assign = page => pick(page, "Assign", /^Assignees: /);
  const count = (page, words) => page.getByText(words).filter({ visible: true }).count();
  /** Where the parts of the page under the blocks sit: an open picker moves none of them at 2560. */
  const places = page => page.evaluate(() => JSON.stringify([...document.querySelectorAll('[role="heading"]')].filter(h => /^(Reviewers|Assignees|Labels|Files|Conversation)/i.test(h.textContent ?? "") && h.getBoundingClientRect().height).map(h => [h.textContent, Math.round(h.getBoundingClientRect().top)])));
  const WIDE = { width: 2560, height: 1300 };
  const rest = [["2560", WIDE, "dark"], ...wideOnly ? [] : [["2560", WIDE, "light"], ["1440", DESKTOP, "light"]]];
  const note = (shot, page, ok, more) => scrollsSideways(page).then(overflow => { results.push({ shot, overflow, ok: before || ok, ...more }); });
  for (const [size, vp, theme] of rest) {
    const shot = `pr-add-${size}-${theme}`;
    await shoot(shot, vp, theme, async page => {
      await open(page, vp); await page.mouse.move(2, 2);
      const all = async l => (await Promise.all(l.map(x => x.isVisible().catch(() => false)))).every(Boolean);
      await note(shot, page, await all(["Add reviewers", "Add labels", "Assign"].map(n => button(page, n))) || await all([/^Reviewers: /, /^Labels: /, /^Assignees: /].map(name => vis(page.getByRole("button", { name })))));
    });
  }
  if (!before) for (const [size, vp, theme] of [["2560", WIDE, "dark"], ...wideOnly ? [] : [["1440", DESKTOP, "light"]]]) {
    await shoot(`pr-add-labels-${size}-${theme}`, vp, theme, async page => {
      await open(page, vp); const at = await places(page); await labels(page);
      await vis(page.getByText("needs design", { exact: true })).waitFor({ timeout: 20_000 }).catch(() => errors.push("no labels listed")); await page.waitForTimeout(500);
      // The + was pressed and the pointer still rests on it: its label is gone, not over the picker (invariant 1009).
      const tip = await page.evaluate(() => { const el = document.getElementById("follow-up-label-tip"); return !!el && el.style.opacity !== "0"; });
      await note(`pr-add-labels-${size}-${theme}`, page, !tip && await vis(page.getByText("security", { exact: true })).isVisible() && (size !== "2560" || await places(page) === at), { tip, at, after: await places(page) });
    });
    await shoot(`pr-add-assign-${size}-${theme}`, vp, theme, async page => {
      await open(page, vp); const at = await places(page); await assign(page); await vis(page.getByText("dana-l", { exact: true })).waitFor({ timeout: 20_000 }).catch(() => errors.push("no people listed")); await page.waitForTimeout(500);
      // Yourself first and checked, on your own PR; who is assigned already isn't offered.
      await note(`pr-add-assign-${size}-${theme}`, page, await vis(page.getByRole("checkbox", { name: "kai-dev", checked: true })).isVisible() && !await vis(page.getByText("rin-q", { exact: true })).isVisible().catch(() => false) && (size !== "2560" || await places(page) === at), { at, after: await places(page) });
    });
    // Enter picks the marked row, the best match; what is typed is no row here, the whole list being read.
    if (size === "2560") for (const [name, words] of [["typed", "de"], ["none", "zz"]]) await shoot(`pr-add-${name}-${size}-${theme}`, vp, theme, async page => {
      await open(page, vp); await labels(page); await vis(page.getByText("needs design", { exact: true })).waitFor({ timeout: 20_000 }).catch(() => errors.push("no labels to type for"));
      await page.keyboard.type(words, { delay: 60 }); await page.waitForTimeout(400);
      const marked = await page.locator('[aria-selected="true"][aria-label^="Add "]').filter({ visible: true }).evaluateAll(els => els.map(e => e.getAttribute("aria-label"))), said = await count(page, "No label with that name");
      await note(`pr-add-${name}-${size}-${theme}`, page, name === "typed" ? marked.join() === "Add needs design" && !said && !await button(page, "Add de").isVisible().catch(() => false) : !marked.length && said === 1, { marked, said });
    });
    if (size === "2560") await shoot(`pr-add-person-${size}-${theme}`, vp, theme, async page => {
      await open(page, vp); await assign(page); await vis(page.getByText("dana-l", { exact: true })).waitFor({ timeout: 20_000 }).catch(() => errors.push("no people to type for"));
      await page.keyboard.type("da", { delay: 60 }); await page.waitForTimeout(400);
      const best = await button(page, "Add dana-l").boundingBox(), typed = await button(page, "Add da").boundingBox();
      await note(`pr-add-person-${size}-${theme}`, page, !!best && !!typed && best.y < typed.y);
    });
    // The keyboard alone: Enter takes the match, and the field stays ready for the next.
    if (size === "2560") await shoot(`pr-add-enter-${size}-${theme}`, vp, theme, async page => {
      await open(page, vp); await labels(page); await vis(page.getByText("needs design", { exact: true })).waitFor({ timeout: 20_000 }).catch(() => errors.push("no labels for Enter"));
      await page.keyboard.type("de", { delay: 60 }); await page.keyboard.press("Enter"); await page.keyboard.type("a", { delay: 60 }); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter"); await page.waitForTimeout(400);
      const picked = await page.getByRole("checkbox", { checked: true }).filter({ visible: true }).evaluateAll(els => els.map(e => e.getAttribute("aria-label")));
      await note(`pr-add-enter-${size}-${theme}`, page, picked.join() === "needs design,area/webhooks", { picked });
    });
    const done = `pr-add-done-${size}-${theme}`;
    await shoot(done, vp, theme, async page => {
      await reset(); await open(page, vp); await labels(page);
      for (const l of ["bug", "needs design"]) { await picker(page, "Add labels").getByRole("textbox").click(); await vis(page.getByRole("button", { name: `Add ${l}`, exact: true })).click(); }
      await page.waitForTimeout(300); await vis(page.getByRole("button", { name: "Add labels bug, needs design" })).click();
      const toast = await vis(page.getByText(`Labels added to #${N}`)).waitFor({ timeout: 5000 }).then(() => true, () => false);
      const chip = await vis(page.getByText("needs design", { exact: true })).waitFor({ timeout: 20_000 }).then(() => true, () => false); await page.waitForTimeout(600);
      await note(done, page, toast && chip && kept().labels.join() === "billing,bug,needs design", { toast, chip, labels: kept().labels });
    });
    const undone = `pr-add-undo-${size}-${theme}`;
    await shoot(undone, vp, theme, async page => {
      await reset(); await open(page, vp); await assign(page); await page.waitForTimeout(500); const was = await count(page, /Kai Doe/);
      await vis(page.getByRole("button", { name: "Assign kai-dev", exact: true })).click();
      await waitUntil("Kai Doe is assigned", async () => await count(page, /Kai Doe/) > was, { baseMs: 10_000 });
      // By name, as the pane's read has it, never the login the picker sent.
      const shown = await count(page, /Kai Doe/) > was, during = kept().assignees.join(); await vis(page.getByRole("button", { name: /^Undo/ })).click({ timeout: 5000 });
      await waitUntil("Undo takes Kai Doe off", async () => kept().assignees.length === 1 && await count(page, /Kai Doe/) === was, { baseMs: 10_000 });
      const back = await count(page, /Kai Doe/) === was;
      await note(undone, page, shown && back && during === "rin-q,kai-dev" && kept().assignees.join() === "rin-q", { shown, back, during, after: kept().assignees });
    });
  }
  for (const theme of wideOnly ? ["dark"] : ["light", "dark"]) {
    const shot = `pr-add-phone-${theme}`; await reset();
    await shoot(shot, PHONE, theme, async page => {
      await open(page, PHONE); const line = vis(page.getByRole("button", { name: /^Labels: / }));
      if (before) { await vis(page.getByText("Reviewers", { exact: true })).evaluate(el => el.scrollIntoView({ block: "center" })); return note(shot, page, true); }
      await line.click(); await button(page, "Add").click(); await page.waitForTimeout(400); await picker(page, "Add labels").getByRole("textbox").click();
      await vis(page.getByText("needs design", { exact: true })).waitFor({ timeout: 20_000 }).catch(() => errors.push("no labels on the phone")); await page.waitForTimeout(400);
      await line.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(300);
      await note(shot, page, await vis(page.getByRole("button", { name: /^Assignees: / })).isVisible().catch(() => false));
    });
  }
  PRS_FIXTURE.edit = PRS_FIXTURE.assigned = PRS_FIXTURE.rest = null;
  await fs.writeFile(join(out, "pr-add.json"), JSON.stringify({ results, errors }, null, 2));
  const bad = results.filter(r => !r.ok || r.overflow);
  if (bad.length || errors.length) fail(`pr-add: ${JSON.stringify([...bad, ...errors])}`);
}
