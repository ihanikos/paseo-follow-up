// --only prs-gitlab: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";
import { tsImport } from "tsx/esm/api";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["prs-gitlab"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ({ shoot, call }) => prsGitlabShots({ shoot, call }),
};

/**
 * --gl-rerun: Rerun failed checks on a tracked GitLab MR (invariant 834). !57's unit job failed; the Pull requests page
 * takes its failed jobs from the workspace's read (GitLab's list carries no pipeline) and shows Rerun on its pane, and
 * the workspace sheet shows it beside the failed checks. 1440 light and phone dark. Records Rerun's box for the red box.
 */
async function glRerunShots({ shoot, call }) {
  const { GL_REPO, PHONE, openHome, out } = kit;
  const results = [];
  const KEY = `${GL_REPO}#57`, TITLE = "Sign webhook payloads";
  const url = params => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  const visible = l => l.filter({ visible: true }).first();
  const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const rerunBox = async page => { const b = page.getByRole("button", { name: /Rerun failed checks/ }).filter({ visible: true }); return (await b.count()) ? await b.first().boundingBox() : null; };
  for (const [size, vp, theme] of [["1440", { width: 1440, height: 900 }, "light"], ["390", PHONE, "dark"]]) {
    await shoot(`gl-rerun-page-${size}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(vp); await openHome(page);
      // The page's read lands !57's failed jobs once the engine has read the workspace's MR: retry a few times.
      let box = null;
      for (let i = 0; i < 12 && !box; i++) {
        await page.goto(url(size === "390" ? { item: KEY } : {}));
        await visible(page.getByText(TITLE)).waitFor({ timeout: 60_000 });
        if (size !== "390") await visible(page.getByRole("button", { name: new RegExp(TITLE) })).click().catch(() => {});
        await page.waitForTimeout(1500);
        box = await rerunBox(page);
        if (!box) { await call("follow.pr-inbox", { fresh: true, wait: true }).catch(() => {}); await page.waitForTimeout(2500); }
      }
      results.push({ shot: `gl-rerun-page-${size}-${theme}`, box, ok: !!box && !(await overflow(page)) });
    });
    await shoot(`gl-rerun-sheet-${size}-${theme}`, vp, theme, async page => {
      await openHome(page); await page.setViewportSize(vp); await openHomeRow(page, "Payload signatures");
      await visible(page.getByRole("button", { name: /^(?:Pull|Merge) request !?57: / })).click({ timeout: 90_000 });
      await visible(page.getByText("Open on GitLab")).waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
      const box = await rerunBox(page);
      results.push({ shot: `gl-rerun-sheet-${size}-${theme}`, box, ok: !!box && !(await overflow(page)) });
    });
  }
  await fs.writeFile(join(out, "gl-rerun.json"), JSON.stringify(results, null, 2));
  if (results.some(r => !r.ok)) console.error(`screenshots: gl-rerun: ${JSON.stringify(results.filter(r => !r.ok))}`);
}

async function prsGitlabShots({ shoot, call }) {
  const { DESKTOP, GL_REPO, GL_RERUN, PHONE, PRS_GL, argv, openHome, out, prsImagePng } = kit;
  if (GL_RERUN) return glRerunShots({ shoot, call });
  const results = [];
  const tag = PRS_GL === "only" ? "only" : "mixed";
  const url = (params = {}) => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  const visible = l => l.filter({ visible: true }).first();
  const view = await call("follow.pr-inbox", { fresh: true, wait: true });
  for (const p of view.prs ?? []) await call("follow.pr-seen", { key: `${p.repo}#${p.number}`, updatedAt: p.updatedAt });
  const gl = (view.prs ?? []).filter(p => p.repo.startsWith("gitlab.")).length;
  results.push({ shot: `prs-gl-${tag}-read`, prs: view.prs?.length ?? 0, gitlab: gl, error: view.error, listable: view.listable ?? true });
  const want = tag === "only" ? "Merge requests" : "Pull requests";
  const check = async (page, name) => {
    const text = await page.evaluate(() => document.body.innerText);
    const bad = text.match(/Something went wrong|Invalid input|Plugin failed|\+0 −0/i);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    results.push({ shot: name, overflow, error: bad?.[0] ?? null, noun: text.includes(want), approveOnMr: false });
  };
  const open = async (page, vp, params, wait) => {
    await glImage(page);
    await page.setViewportSize(vp); await openHome(page); await page.goto(url(params));
    await visible(page.getByText(wait)).waitFor({ timeout: 60_000 }); await page.waitForTimeout(600);
  };
  // --prs-gitlab-before: the page as it was before Approve and reviews on GitLab (no review box to open).
  const before = argv.includes("--prs-gitlab-before");
  const MR_KEY = `${GL_REPO}#61`;
  if (!before) {
    await call("follow.pr-review-act", { key: MR_KEY, op: "discard" }).catch(() => {});
    await call("follow.pr-review-act", { key: MR_KEY, op: "add", quote: { exact: "keeps the order per endpoint" }, body: "Does a retry wait for the deliveries queued after it?" });
    // A box on the description's upload (invariant 411): the third row, "Gave up" after 12 of 12.
    await call("follow.pr-review-act", { key: MR_KEY, op: "add", image: 1, box: { x: 0.04, y: 0.5, w: 0.92, h: 0.1 }, body: "This one gave up after 12 tries; should the cap be five, like exports?" });
  }
  const glImage = async page => { if (kit.GL_IMAGE_FILE && !existsSync(kit.GL_IMAGE_FILE)) await fs.writeFile(kit.GL_IMAGE_FILE, await prsImagePng(page)); };
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    await shoot(`prs-gl-${tag}-list-${size}-${theme}`, vp, theme, async page => { await open(page, vp, {}, "Cap export retries at five attempts"); await check(page, `prs-gl-${tag}-list-${size}-${theme}`); });
    await shoot(`prs-gl-${tag}-mr-${size}-${theme}`, vp, theme, async page => {
      if (size === "phone") await open(page, vp, { item: `${GL_REPO}#61` }, "keeps the order per endpoint");
      else {
        await open(page, vp, {}, "Retry webhook deliveries on 5xx");
        await visible(page.getByRole("button", { name: /Retry webhook deliveries on 5xx/ })).click();
        await visible(page.getByText("keeps the order per endpoint")).waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
      }
      // Absent, not broken: a merge request's pane has no Conversation or Files; since invariant 410 its review button
      // is there ("Submit review · 1" with the comment the run added), before it no Approve at all.
      const absent = await page.evaluate(() => ({ approve: [...(document.querySelector('[data-testid="follow-up-pr-pane"]') ?? document).querySelectorAll('[role="button"]')].some(b => b.getBoundingClientRect().width > 0 && /^(Approve|Submit review)/.test(b.getAttribute("aria-label") ?? b.textContent ?? "")), conversation: !!document.querySelector('[data-testid="follow-up-pr-conversation"]') }));
      await check(page, `prs-gl-${tag}-mr-${size}-${theme}`);
      // Invariant 411: the description's upload loads through glab (after); before, GitLab images didn't load.
      const img = await page.evaluate(() => [...document.querySelectorAll("img")].some(i => i.getBoundingClientRect().width > 40 && i.naturalWidth > 0 && /^data:image\//.test(i.currentSrc || i.src)));
      results.push({ shot: `prs-gl-${tag}-mr-${size}-${theme}-image`, loaded: img, error: !before && !img ? "the description's GitLab upload didn't load" : null });
      // The phone's docked review button keeps its count ("Submit · 2"; it was cut to "Submit review…").
      if (size === "phone" && !before) {
        const dockBtn = await page.evaluate(() => {
          const b = [...document.querySelectorAll('[role="button"]')].find(el => el.getBoundingClientRect().width > 0 && /^Submit review · \d+$/.test(el.getAttribute("aria-label") ?? ""));
          if (!b) return null;
          const cut = [...b.querySelectorAll("*")].some(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== "visible");
          return { text: b.innerText.trim(), cut };
        });
        results.push({ shot: `prs-gl-${tag}-mr-${size}-${theme}-dock`, ...dockBtn, error: !dockBtn ? "no docked review button" : dockBtn.cut || !/· \d+$/.test(dockBtn.text) ? `docked review button cut: ${dockBtn.text}` : null });
      }
      results.push({ shot: `prs-gl-${tag}-mr-${size}-${theme}-absent`, ...absent, error: absent.conversation ? "Conversation on a merge request" : before ? (absent.approve ? "Approve before invariant 409" : null) : (absent.approve ? null : "no review button on a merge request") });
    });
    if (before) continue;
    // The review box on a merge request (invariant 410): the comment, "and 1 you started on GitLab", Approve.
    await shoot(`prs-gl-${tag}-review-${size}-${theme}`, vp, theme, async page => {
      if (size === "phone") await open(page, vp, { item: MR_KEY }, "keeps the order per endpoint");
      else {
        await open(page, vp, {}, "Retry webhook deliveries on 5xx");
        await visible(page.getByRole("button", { name: /Retry webhook deliveries on 5xx/ })).click();
        await visible(page.getByText("keeps the order per endpoint")).waitFor({ timeout: 60_000 }); await page.waitForTimeout(800);
      }
      await visible(page.getByRole("button", { name: /Submit review/ })).click();
      await visible(page.getByText(/you started on GitLab/)).waitFor({ timeout: 30_000 }); await page.waitForTimeout(600);
      const text = await page.evaluate(() => document.body.innerText);
      await check(page, `prs-gl-${tag}-review-${size}-${theme}`);
      const ok = /1 comment you started on GitLab/.test(text) && text.includes("Does a retry wait") && text.includes("should the cap be five") && /Delivery log · box at/.test(text);
      results.push({ shot: `prs-gl-${tag}-review-${size}-${theme}-box`, started: /1 comment you started on GitLab/.test(text), comment: text.includes("Does a retry wait"), boxComment: /Delivery log · box at/.test(text), error: ok ? null : "review box without its comments (the quote and the image box) or GitLab's drafts" });
    });
  }
  // What GitLab gets for the boxed image (invariants 410, 411): the plan an agent sees, then a real Submit through the
  // fake glab, whose log holds every body glab sent: the boxed PNG upload, each draft note, the publish.
  if (!before) {
    const plan = await call("follow.pr-review-plan", { key: MR_KEY, op: "submit", event: "comment" });
    await fs.writeFile(kit.GL_LOG, "");
    const sent = await call("follow.pr-review-act", { key: MR_KEY, op: "submit", event: "comment" });
    const log = (await fs.readFile(kit.GL_LOG, "utf8")).split("\n");
    const bodies = []; for (let i = 0; i < log.length; i++) {
      // [^\n], not ".": the upload is a PNG now, and its first bytes (logged raw) hold a \r.
      const m = log[i].match(/^ {2}(input|form): ([^\n]*)$/); if (!m) continue;
      const call = log.slice(0, i).reverse().find(l => !/^ {2}/.test(l) && l.trim()) ?? "";
      bodies.push({ kind: m[1], call: (call.match(/--method (\w+)/)?.[1] ?? "") + " " + (call.match(/(projects\/\S+)/)?.[1] ?? ""), body: m[2] });
    }
    // Since 531195d3 a box on a PNG upload is drawn into its pixels (server/png-box.ts); the page shows that PNG.
    const { drawBoxOnPng } = await tsImport("../../server/png-box.ts", import.meta.url);
    const boxed = await drawBoxOnPng(await fs.readFile(kit.GL_IMAGE_FILE), { x: 0.04, y: 0.5, w: 0.92, h: 0.1 });
    if (!boxed) throw new Error("prs-gitlab: drawBoxOnPng couldn't read the fixture PNG");
    const esc = t => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const notes = bodies.filter(b => b.kind === "input" && /draft_notes$/.test(b.call)).map(b => JSON.parse(b.body).note);
    const publish = bodies.find(b => /bulk_publish/.test(b.call));
    const upload = bodies.find(b => b.kind === "form");
    const noteHtml = n => esc(n).split("\n").map((l, i, all) => /^!\[.*\]\(\/uploads\//.test(l) ? `<span id="upload-md">${l}</span>` : /^!\[.*\]\(\/uploads\//.test(all[i - 2] ?? "") ? `<span id="words">${l}</span>` : /^&lt;!-- follow-up:box/.test(l) ? `<span id="marker">${l}</span>` : l).join("\n");
    const html = `<!doctype html><meta charset="utf-8"><style>
      :root { color-scheme: light dark; --bg: #fff; --fg: #1d2126; --muted: #6b7280; --card: #f6f7f9; --line: #e3e5e8; }
      @media (prefers-color-scheme: dark) { :root { --bg: #1b1d1f; --fg: #e8eaed; --muted: #9aa0a6; --card: #24272a; --line: #3a3e42; } }
      body { margin: 0; padding: 28px 36px; background: var(--bg); color: var(--fg); font: 15px/1.45 Helvetica, Arial, sans-serif; }
      h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 13px; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin: 0 0 8px; }
      .sub { color: var(--muted); margin-bottom: 20px; } .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
      pre { white-space: pre-wrap; word-break: break-word; background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; margin: 0 0 18px; font: 13px/1.5 ui-monospace, Menlo, monospace; }
      img { width: 100%; border-radius: 8px; border: 1px solid var(--line); display: block; margin-bottom: 18px; } span[id] { display: inline-block; }
    </style><h1>What GitLab gets: !61, a box on the description's image</h1>
    <div class="sub">gitlab.acme.dev/platform/web/app · Comment · invented fixture · the fake glab's log of this Submit (published: ${notes.length} notes and the 1 the developer started on GitLab, this host being on 19.6)</div>
    <div class="grid"><div>
      <h2>The plan (pr_review submit, dry run)</h2><pre id="plan">${esc(plan.body ?? plan.plan ?? JSON.stringify(plan))}</pre>
      <h2>Uploaded first: ${esc(upload?.call ?? "")}</h2><img id="boxed" src="data:image/png;base64,${boxed.toString("base64")}">
      <pre>${esc(upload?.body.match(/^\S+ \d+ bytes/)?.[0] ?? "no upload")}</pre>
    </div><div>
      ${notes.map((n, i) => `<h2>Draft note ${i + 1}: POST …/merge_requests/61/draft_notes</h2><pre id="note-${i + 1}">${noteHtml(n)}</pre>`).join("")}
      <h2>Then: POST …/draft_notes/bulk_publish</h2><pre id="publish">${esc(publish?.body ?? "no publish")}</pre>
    </div></div>`;
    const GETS = { width: 1440, height: 1100 };
    for (const theme of ["light", "dark"]) await shoot(`prs-gl-${tag}-gets-1440-${theme}`, GETS, theme, async page => {
      await page.setViewportSize(GETS); await page.setContent(html); await page.waitForTimeout(400);
      const r = await page.evaluate(() => Object.fromEntries(["upload-md", "words", "marker", "boxed"].map(id => { const e = document.getElementById(id); if (!e) return [id, null]; const b = e.getBoundingClientRect(); const d = devicePixelRatio; return [id, [b.x, b.y, b.width, b.height].map(v => Math.round(v * d))]; })));
      const missing = Object.entries(r).filter(([, v]) => !v).map(([k]) => k);
      results.push({ shot: `prs-gl-${tag}-gets-1440-${theme}`, rects: r, notes: notes.length, upload: !!upload, publish: !!publish, error: missing.length || notes.length !== 2 || !upload || !publish ? `what GitLab gets is missing: ${missing.join(", ") || "a note, the upload or the publish"}` : null });
    }, { noWide: true });
  }
  await fs.writeFile(join(out, `prs-gitlab-${tag}.json`), JSON.stringify(results, null, 2));
  for (const r of results) console.log(`[shots] ${r.error ? "FAIL" : "ok"} ${JSON.stringify(r)}`);
}
