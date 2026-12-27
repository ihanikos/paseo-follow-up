// --only prs-text-links: a pull request's words link what they name (invariant 1447): "#12", an issue's number, another
// repository's PR and an issue key, in the title, the description and a comment; never in code. Then a hover on a PR and
// on an issue. `--prs-text-links-before` shoots the same states and checks nothing (main's renders).
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-text-links"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ({ shoot, call }) => textLinkShots({ shoot, call }),
};

const OLD = "Retry failed webhook deliveries with backoff";
const TITLE = `APP-142: ${OLD}`;
const BODY = [
  "Webhook deliveries that fail now retry with backoff. Builds on #2205, which caches the plan lookup, and closes the gap #2188 describes.", "",
  "## What changes", "",
  "- A failed delivery goes to the retry queue (#2201) instead of the dead-letter table, as APP-142 asks.",
  "- The delivery log shows each attempt; example/web#334 draws it.",
  "- `WEBHOOK_RETRY_MAX` caps the attempts, and `#2205` in code stays code.", "",
  "## After this", "",
  "APP-163 limits retries per endpoint. ZED-9 is no team of ours, and the badge keeps its colour, #112233.",
].join("\n");
const ISSUE = { title: "Failed webhooks are never sent again", url: "https://github.com/example/app/issues/2188",
  body: "A delivery that fails once is lost: nothing sends it again, and the log doesn't say so.\n\n- Seen on three endpoints this week.\n- A second try a minute later would have worked each time." };

async function textLinkShots({ shoot: shootAny, call }) {
  const { DESKTOP, PHONE, PRS_FIXTURE, argv, fail, openHome, out, scrollsSideways } = kit;
  const before = argv.includes("--prs-text-links-before");
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, async page => { page.keepPointer = true; await drive(page); }, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const url = (params = {}) => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  let N = 0;
  PRS_FIXTURE.edit = open => { const p = open.find(x => x.title === OLD); if (p) { p.title = TITLE; N = p.number; } };
  await call("follow.pr-inbox", { fresh: true, wait: true });
  PRS_FIXTURE.words = { number: N, body: BODY, issue: { number: 2188, ...ISSUE },
    threads: [{ id: "PRRT_w1", path: "src/webhooks/retry.ts", line: 12, isResolved: false, isOutdated: false, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true,
      comments: [{ id: "cw1", body: "Same backoff as #2201? If so, APP-163 can share it.", createdAt: new Date(Date.now() - 3600_000).toISOString(), url: `https://github.com/example/app/pull/${N}#discussion_w1`, author: { login: "rin-q", name: "Rin Quill" } }] }] };
  const view = await call("follow.pr-inbox", { fresh: true, wait: true });
  for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
  const results = [];
  const pane = page => page.locator('[data-testid="follow-up-pr-detail"]').filter({ visible: true }).first().locator("xpath=ancestor::*[contains(., 'Retry failed webhook')][1]"); // the head and the body; a phone's page has no pane
  const open = async (page, vp) => {
    await page.setViewportSize(vp); await openHome(page); await page.goto(url({ item: `example/app#${N}` }));
    await pane(page).getByText(/^Webhook deliveries that fail/).first().waitFor({ timeout: 60_000 }); await page.waitForTimeout(900);
  };
  const links = page => pane(page).evaluate(el => [...el.querySelectorAll("a[href]")].map(a => [a.textContent, a.getAttribute("href"), getComputedStyle(a).color]));
  const gh = "https://github.com/example/app/pull/";
  const want = { ...Object.fromEntries(["#2205", "#2188", "#2201"].map(w => [w, gh + w.slice(1)])), "example/web#334": "https://github.com/example/web/pull/334" };
  const SIZES = [["1440", DESKTOP], ["2560", { width: 2560, height: 1300 }], ["phone", PHONE]];
  for (const [size, theme] of [["1440", "light"], ["1440", "dark"], ["2560", "light"], ["phone", "light"], ["phone", "dark"]]) {
    const vp = SIZES.find(s => s[0] === size)[1]; const shot = `prs-text-links-${size}-${theme}`;
    await shoot(shot, vp, theme, async page => {
      await open(page, vp); await page.mouse.move(2, 2);
      const got = await links(page), words = got.map(l => l[0]);
      const keys = got.filter(l => /^APP-\d+$/.test(l[0]));
      results.push({ shot, links: got, overflow: await scrollsSideways(page), ok: before || Object.entries(want).every(([w, u]) => got.some(l => l[0] === w && l[1] === u))
        && keys.length >= 4 && keys.every(l => /^https:\/\/linear\.app\/[^/]+\/issue\/APP-/.test(l[1])) && !words.includes("ZED-9") && !words.includes("#112233") && words.filter(w => w === "#2205").length === 1 });
    });
  }
  // Resting on a PR's number and on an issue's: the preview reads it then, and only then.
  if (!before) for (const [what, word, said] of [["pr", "#2205", "Cache the plan lookup per request"], ["issue", "#2188", ISSUE.title]]) {
    const shot = `prs-text-links-hover-${what}-1440-light`;
    await shoot(shot, SIZES[0][1], "light", async page => {
      await open(page, SIZES[0][1]);
      const link = pane(page).locator("a", { hasText: word }).first(); await link.hover();
      const preview = page.locator("[data-follow-pr-preview]").filter({ visible: true }).first();
      await preview.getByText(said).first().waitFor({ timeout: 20_000 }).catch(() => undefined); await page.waitForTimeout(700);
      const text = await preview.innerText().catch(() => "");
      results.push({ shot, text: text.slice(0, 200), ok: text.includes(said) && (what === "pr") === text.includes("Open full page") && !/Couldn't read/.test(text) });
    });
  }
  // An issue's number pressed before anything read it: our page shows the issue and a way to GitHub, and opens no window.
  if (!before) for (const [size, vp] of [SIZES[0], SIZES[2]]) {
    const shot = `prs-text-links-issue-${size}-light`;
    await shoot(shot, vp, "light", async page => {
      await open(page, vp);
      const windows = page.context().pages().length;
      await pane(page).locator("a", { hasText: "#2188" }).first().click();
      const linked = page.locator('[data-testid="follow-up-pr-linked"]').filter({ visible: true }).first();
      await linked.getByText(ISSUE.title).first().waitFor({ timeout: 20_000 }).catch(() => undefined); await page.mouse.move(2, 2); await page.waitForTimeout(900);
      const text = await linked.innerText().catch(() => "");
      results.push({ shot, text: text.slice(0, 300), overflow: await scrollsSideways(page), ok: text.includes(ISSUE.title) && text.includes("Open on GitHub") && text.includes("Seen on three endpoints") && !/Conversation/i.test(text) && page.context().pages().length === windows });
    });
  }
  PRS_FIXTURE.edit = null; PRS_FIXTURE.words = null;
  await fs.writeFile(join(out, "prs-text-links.json"), JSON.stringify(results, null, 2));
  const bad = results.filter(r => !r.ok || r.overflow);
  if (bad.length) fail(`prs-text-links: ${JSON.stringify(bad)}`);
}
