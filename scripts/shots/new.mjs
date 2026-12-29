// --only new: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { composer } from "../composer.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["new"],
  review: true,
  traits: ["linear-new-issues"],
  init: k => { kit = k; },
  run: ({ shoot, call, out, home, billing }) => newShots({ shoot, call, out, home, billing }),
};

async function newShots({ shoot, call, out, home, billing }) {
  const { DESKTOP, PHONE, clockFile, failures, log, newIssues, openChat, openHome, openSettingsAt, setDaemonClock } = kit;
  const checks = [];
  const check = (name, okay, detail = {}) => { checks.push({ name, ok: !!okay, ...detail }); if (!okay) failures.push(`new: ${name}`); log(`new check ${okay ? "ok" : "FAILED"}: ${name} ${JSON.stringify(detail)}`); };
  const linear = mode => fs.writeFile(join(home, "linear-fixture.json.mode"), mode);
  // New's default agent copies the Overseer's (Settings → Agents → Dispatch, "Same as the Assistant"): the fixture provider here.
  await call("follow.set-agent-setting", { role: "overseer", entry: { provider: "followup-fixture", model: "fixture" } });
  const settings = await call("follow.dispatch-settings", {});
  const project = name => settings.projects.find(p => p.name === name || p.name.endsWith(`/${name}`));
  if (project("web")) await call("follow.set-dispatch-settings", { rules: { WEB: project("web").id } });
  // An action whose agent can't start: the agent-failure state (the workspace is archived again).
  await call("follow.set-dispatch-actions", { change: { op: "upsert", action: { id: "elsewhere", name: "Try elsewhere", icon: "play", description: "On a provider this host lacks",
    instructions: "Work on {title}.", agent: { provider: "no-such-provider" }, workspace: "worktree", branch: "title", follow: { goalFromSource: false, specFromArtifact: false, askWhenPlanReady: false }, appliesTo: ["issue"], hidden: false } } });

  const FIELD = "Task";
  const dialog = page => page.locator('[role="dialog"][aria-label="Dispatch"]').filter({ visible: true }).first();
  const row = (page, name) => dialog(page).getByRole("button", { name }).filter({ visible: true }).first();
  // A preview is up: its instructions toggle, or (project still to pick) the line standing in for the fields.
  const preview = page => dialog(page).getByText(/^((Show|Hide) instructions|The agent gets exactly what you wrote\.|From, branch and agent fill in once you pick a project\.)$/).filter({ visible: true }).first().waitFor();
  const narrow = async (page, vp) => { if (vp.width < 768) { await page.setViewportSize(vp); await page.waitForTimeout(300); } };
  const openFromHome = async (page, vp, { list = true } = {}) => {
    await openHome(page); await narrow(page, vp);
    await page.getByRole("button", { name: /^Dispatch( \(.+\))?$/ }).filter({ visible: true }).last().click();
    await dialog(page).waitFor();
    if (list) await row(page, /^WEB-31 Invoice/).waitFor();
  };
  const type = async (page, text) => { const f = dialog(page).getByRole("textbox", { name: FIELD }).first(); await f.fill(text); await page.waitForTimeout(250); };
  /** Phones: a row opens the preview screen; desktop: it selects in place. */
  const pick = async (page, name) => { await row(page, name).click(); await preview(page); };
  const primary = (page, name) => dialog(page).getByRole("button", { name }).filter({ visible: true }).first();
  // The harness's Paseo makes a worktree in 30 s or more (0.15: slower each time), so a dispatch gets three minutes.
  const DISPATCH_WAIT = 180_000;
  // A dispatch runs on the real clock (`dispatches-run-on-the-real-clock`). Under the crawling clock (1 ms a real second)
  // Paseo 0.15.4's worktree took 3-6 real minutes and the agent after it started only when the next phase moved the
  // clock (2026-12-01: every created/fail-worktree/fail-agent shot timed out at DISPATCH_WAIT). From the click until
  // the record settles the clock runs at rate 1 from where it is; then it crawls again from where it got to.
  const fakeNow = async () => { const c = JSON.parse(await fs.readFile(clockFile, "utf8")); return Math.round(c.fake + (Date.now() - c.real) * c.rate); };
  const realSpeed = async run => { await setDaemonClock(await fakeNow(), 1); try { return await run(); } finally { await setDaemonClock(await fakeNow()); } };
  // dispatch-is-quick: a pick closes Dispatch and a toast follows the dispatch. Its words by their start ("Starting
  // <short title>…", "Started <short title>", "<short title> didn't start: …"): words longer than 40 characters are
  // cut, so the shots match the title's first words, never a /^Started / alone (Home's "Started from here" list).
  const toastLine = (page, re) => page.getByText(re).filter({ visible: true }).first();
  const toastButton = (page, name) => page.getByRole("button", { name }).filter({ visible: true }).first();
  const startWords = async (page, vp, words, action = /^Create PR/) => {
    // A worktree-failure shot saves a base that doesn't exist; a shot that died before clearing it must not fail the rest.
    if (project("app")) await call("follow.set-dispatch-settings", { bases: { [project("app").id]: null } });
    await openFromHome(page, vp); await type(page, words);
    if (vp.width < 768) await row(page, /^Start from your words/).click();
    await preview(page);
    // Words with no last project ask which project (two projects here): pick app, as a developer would.
    // (Once app has been used, words guess it and there's nothing to pick.)
    const app = dialog(page).getByRole("button", { name: "Start in app" });
    if (await app.count()) await app.first().click();
    await primary(page, action).waitFor();
    return action;
  };

  // Linear down and Linear missing first: a failed list is never cached, an answered one is (for the worker's minute).
  for (const theme of ["light", "dark"]) for (const [device, vp] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    await linear("error");
    await shoot(`new-fail-linear-${device}-${theme}`, vp, theme, async page => { await openFromHome(page, vp, { list: false }); await dialog(page).getByText("Couldn't read Linear").waitFor(); });
    await linear("missing");
    await shoot(`new-no-linear-${device}-${theme}`, vp, theme, async page => { await openFromHome(page, vp, { list: false }); await dialog(page).getByText(/^Connect Linear to see your issues here/).first().waitFor(); });
  }
  await linear("ok");

  let n = 0;
  for (const theme of ["light", "dark"]) for (const [device, vp] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    const name = state => `new-${state}-${device}-${theme}`;
    const phone = vp.width < 768;
    await shoot(name("issues"), vp, theme, async page => {
      await openFromHome(page, vp);
      if (!phone) { await preview(page); check(`${device} ${theme}: the first issue that can start is preselected (not one with a live workspace)`, await dialog(page).getByText("Invoice PDF rounds VAT wrong for CHF totals").count() >= 2); }
      check(`${device} ${theme}: an unruled team's row asks which project`, await dialog(page).getByText("→ which project?").count() > 0);
    });
    await shoot(name("search"), vp, theme, async page => { await openFromHome(page, vp); await type(page, "webhook"); await row(page, /^Search all of Linear/).waitFor(); });
    await shoot(name("url"), vp, theme, async page => { await openFromHome(page, vp); await type(page, "https://linear.app/example/issue/WEB-31/invoice-pdf-rounds-vat");
      check(`${device} ${theme}: a pasted key in the list selects that row`, await dialog(page).getByText("From your link").count() > 0);
      if (phone) await pick(page, /^WEB-31 /); else await preview(page); });
    await shoot(name("text"), vp, theme, async page => { await startWords(page, vp, "Add a CSV export to the audit log page. The finance team asked for it."); });
    // the-words-name-the-project (#634): words that name one project guess it ("From your words: example/web", dashed,
    // one tap to change); words that name two ask, those two first and tagged "in your words"; a generic word alone
    // ("web") never drives the guess.
    await shoot(name("words"), vp, theme, async page => {
      await openFromHome(page, vp); await type(page, "Fix the date picker in example/web: it drops the time zone on save.");
      if (phone) await row(page, /^Start from your words/).click();
      await preview(page);
      await dialog(page).getByText("From your words: example/web").filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      check(`${device} ${theme}: words naming one project guess it`, await dialog(page).getByText("From your words: example/web").count() > 0);
    });
    await shoot(name("words-generic"), vp, theme, async page => {
      await openFromHome(page, vp); await type(page, "Fix the date picker in web: it drops the time zone on save.");
      if (phone) await row(page, /^Start from your words/).click();
      await preview(page);
      // With a last-used project the form guesses that; with none yet it asks Which project? Either way, not the words.
      await dialog(page).getByText(/^(Project|Which project\?)$/).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      check(`${device} ${theme}: a generic word alone doesn't guess from the words`,
        await dialog(page).getByText(/^From your words/).count() === 0 && await dialog(page).getByText(/^Your words name /).count() === 0);
    });
    await shoot(name("words-several"), vp, theme, async page => {
      await openFromHome(page, vp); await type(page, "Move the date helpers from example/web into example/app so both use one copy.");
      if (phone) await row(page, /^Start from your words/).click();
      await preview(page);
      await dialog(page).getByText(/^Your words name /).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      check(`${device} ${theme}: words naming two projects ask, both tagged`, await dialog(page).getByText("in your words").count() >= 2);
    });
    // A real task's worth of words: the field grows with them (to about seven lines), the preview stays put while
    // typing (preview-stays-while-typing).
    await shoot(name("long"), vp, theme, async page => {
      await startWords(page, vp, "Add a CSV export to the audit log page. The finance team asked for it for the quarterly review, so include the actor, the action, the target and the time in the workspace's zone. Keep the existing filters: whatever the page shows is what the file holds. Large exports should stream rather than build in memory, and the button should say how many rows it will write.");
      if (!phone) {
        const field = dialog(page).getByRole("textbox", { name: FIELD }).first();
        const box = await field.boundingBox();
        // Wide, with every line in view (no scroll inside the field). At the dialog's ~1000 px these words fit the
        // 96 px start, so growth is checked with twice the words, then the shot's words go back.
        const hidden = await field.evaluate(el => el.scrollHeight - el.clientHeight);
        check(`${theme} ${device}: the task field is wide and shows every line`, !!box && box.width >= 600 && hidden <= 1, { box, hidden });
        const words = await field.inputValue();
        await field.fill(`${words} ${words}`); await page.waitForTimeout(400);
        const grown = await field.boundingBox(); const grownHidden = await field.evaluate(el => el.scrollHeight - el.clientHeight);
        check(`${theme} ${device}: the task field grows with the words`, !!grown && !!box && grown.height > box.height && grown.height > 96 && grownHidden <= 1, { grown, grownHidden });
        await field.fill(words); await page.waitForTimeout(400);
        // Typed words go as they are (Send as is): the first button, with nothing of ours to unfold.
        await dialog(page).getByText("The agent gets exactly what you wrote.").filter({ visible: true }).first().waitFor();
        const buttons = await dialog(page).getByRole("button", { name: /^(Send as is|Create PR)/ }).filter({ visible: true }).evaluateAll(els => els.map(el => el.getAttribute("aria-label") ?? el.innerText));
        check(`${theme} ${device}: typed words offer Send as is first, then Create PR`, /^Send as is/.test(buttons[0] ?? "") && /^Create PR/.test(buttons[1] ?? "") && await dialog(page).getByText("Show instructions", { exact: true }).filter({ visible: true }).count() === 0, { buttons });
      }
    });
    await shoot(name("github"), vp, theme, async page => { await openFromHome(page, vp); await type(page, "https://github.com/example/app/issues/77"); if (phone) await pick(page, /^Pasted/); else await preview(page); });
    await shoot(name("existing"), vp, theme, async page => { await openFromHome(page, vp); await row(page, /^\d+ issues? already ha(s|ve) a workspace/).click(); await pick(page, /^APP-142 /);
      check(`${device} ${theme}: a source with a workspace offers Open it`, await primary(page, /^Open it/).count() > 0); });
    await shoot(name("ambiguous"), vp, theme, async page => { await openFromHome(page, vp); await pick(page, /^OPS-12 /); await dialog(page).getByText("Which project for OPS?").first().waitFor();
      // Say it once (client/new.tsx `asking`): the question card asks, and the bar's actions are off with no second line.
      const actions = await dialog(page).getByRole("button", { name: /^(Create PR|Plan as artifact)/ }).filter({ visible: true }).evaluateAll(els => els.map(el => el.getAttribute("aria-disabled")));
      check(`${device} ${theme}: ambiguous blocks every action`, actions.length > 0 && actions.every(d => d === "true"), { actions }); });
    await shoot(name("instructions"), vp, theme, async page => { await openFromHome(page, vp); if (phone) await pick(page, /^WEB-31 /); else await preview(page);
      if (phone) { const show = dialog(page).getByText("Show instructions", { exact: true }).filter({ visible: true }).first(); await show.evaluate(el => el.scrollIntoView({ block: "center" })); await show.click(); } else await page.keyboard.press("Control+i");
      await dialog(page).getByText("Follow-up then adds its usual workspace instructions.").waitFor(); });
    // The bar's chords with More open: ⌘↵ on the green action, ⌥↵ on the second, ⌥⇧↵ on More's first (desktop web).
    if (!phone) await shoot(name("keys"), vp, theme, async page => {
      await openFromHome(page, vp); await preview(page);
      await primary(page, /^More/).click();
      check(`${device} ${theme}: the green action shows Ctrl ↵`, await dialog(page).getByText("Ctrl ↵", { exact: true }).count() > 0);
      check(`${device} ${theme}: More's first action shows Alt ⇧↵`, await dialog(page).getByText("Alt ⇧↵", { exact: true }).count() > 0);
    });
    // A dispatch from the developer's words (a new workspace each time): the pick closes Dispatch at once, and the toast
    // goes from Starting to Started with Open workspace and Undo.
    await shoot(name("created"), vp, theme, async page => {
      const title = `Add a CSV export to the audit log page (${++n})`;
      const action = await startWords(page, vp, `${title}.`);
      await realSpeed(async () => {
        await primary(page, action).click();
        await toastLine(page, /^(Starting|Started) Add a CSV export/).waitFor();
        check(`${device} ${theme}: picking closes Dispatch at once`, await dialog(page).count() === 0);
        await shoot.now(name("dispatching"), page, theme);
        await toastLine(page, /^Started Add a CSV export/).waitFor({ timeout: DISPATCH_WAIT });
      });
      check(`${device} ${theme}: the started toast offers Open workspace and Undo`, await toastButton(page, /^Open workspace/).count() > 0 && await toastButton(page, /^Undo/).count() > 0);
      // Home's row catches up once the follow settles (a Paseo without the home feed re-reads then, onDispatchSettled).
      const caught = await page.getByText(/ · started · Undo for \d+ min$/).filter({ visible: true }).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
      check(`${device} ${theme}: Home's row says started, not still creating`, caught);
    });
    // Home's row for the dispatches just made: Undo inside the window. Shot before the failed dispatches, which a wide
    // re-drive repeats: Home shows the newest 3 (homeRecords), so later failures would push the Undo row off.
    await shoot(name("home-row"), vp, theme, async page => { await openHome(page); await narrow(page, vp); await page.getByRole("button", { name: /^Undo / }).filter({ visible: true }).first().waitFor(); });
    await shoot(name("fail-worktree"), vp, theme, async page => {
      const action = await startWords(page, vp, `Fix the export button's spacing (${++n}).`);
      { const b = dialog(page).getByRole("button", { name: /^Base branch main/ }).filter({ visible: true }).first(); await b.scrollIntoViewIfNeeded(); await b.click(); }
      const base = dialog(page).getByRole("textbox", { name: "Base branch" }); await base.fill("release/no-such-branch"); await base.press("Enter");
      await dialog(page).getByRole("button", { name: /^Base branch release\/no-such-branch/ }).waitFor();
      await realSpeed(async () => { await primary(page, action).click(); await toastLine(page, /^Fix the export button.* didn't start: /).waitFor({ timeout: DISPATCH_WAIT }); });
      check(`${device} ${theme}: a worktree failure's toast offers Change base`, await toastButton(page, /^Change base/).count() > 0);
      if (project("app")) await call("follow.set-dispatch-settings", { bases: { [project("app").id]: null } });
    });
    await shoot(name("fail-agent"), vp, theme, async page => {
      await startWords(page, vp, `Tidy the audit log filters (${++n}).`);
      await primary(page, /^More/).click();
      await realSpeed(async () => { await dialog(page).getByRole("button", { name: "Try elsewhere" }).click(); await toastLine(page, /^Tidy the audit log.* didn't start: /).waitFor({ timeout: DISPATCH_WAIT }); });
      check(`${device} ${theme}: an agent failure's toast offers Change agent`, await toastButton(page, /^Change agent/).count() > 0);
    });
  }
  // a-taken-issue-is-not-a-suggestion: APP-142 (linked by Billing retries) and APP-160 (named by Webhook signing's PR
  // title) fold into one last row; opened, each is muted and names its workspace, and ↵ opens it. All taken: one line.
  for (const [device, vp, theme] of [["desktop", DESKTOP, "light"], ["phone", PHONE, "dark"]]) {
    const phone = vp.width < 768;
    const fold = page => row(page, /^\d+ issues? already ha(s|ve) a workspace/);
    await shoot(`new-taken-folded-${device}-${theme}`, vp, theme, async page => {
      await openFromHome(page, vp); await fold(page).waitFor();
      check(`${device} ${theme}: a taken issue is not listed until the fold opens`, !(await dialog(page).getByRole("button", { name: /^APP-142 / }).filter({ visible: true }).count()) && !(await dialog(page).getByRole("button", { name: /^APP-160 / }).filter({ visible: true }).count()));
      if (!phone) { await preview(page); check(`${device} ${theme}: ↵ starts a free issue, never a taken one`, !(await primary(page, /^Open it/).count())); }
    });
    await shoot(`new-taken-open-${device}-${theme}`, vp, theme, async page => {
      await openFromHome(page, vp); await fold(page).click();
      await dialog(page).getByText("Webhook signing · running").first().waitFor();
      check(`${device} ${theme}: the PR-named issue names its workspace`, true);
      // Phones keep the list in view (picking opens the preview screen, which new-existing renders).
      if (!phone) { await pick(page, /^APP-160 /); check(`${device} ${theme}: a taken issue's ↵ is Open it`, await primary(page, /^Open it/).count() > 0); }
    });
  }
  await fs.writeFile(join(home, "linear-list.json"), JSON.stringify(newIssues().filter(i => ["APP-142", "APP-160"].includes(i.id))));
  await call("follow.dispatch-sources", { fresh: true });
  for (const [device, vp, theme] of [["desktop", DESKTOP, "light"], ["phone", PHONE, "dark"]]) await shoot(`new-taken-all-${device}-${theme}`, vp, theme, async page => {
    await openFromHome(page, vp, { list: false }); await dialog(page).getByText("Nothing new to start.").waitFor();
    if (vp.width >= 768) check(`${device} ${theme}: all taken, the fold is selected and says what ↵ does`, await dialog(page).getByText("shows them").count() > 0);
  });
  await fs.writeFile(join(home, "linear-list.json"), JSON.stringify(newIssues()));
  await call("follow.dispatch-sources", { fresh: true });

  // The ways in (desktop): Home's + New, ⌘K, the sidebar row, the key in a browser tab (Ctrl+Shift+O) and in the
  // desktop app (Ctrl+Shift+N; Chrome keeps Ctrl+Shift+N for incognito, so only the app gets it).
  for (const theme of ["light", "dark"]) {
    await shoot(`new-entry-home-${theme}`, DESKTOP, theme, async page => { await openHome(page); await page.getByRole("button", { name: /^Dispatch \(Ctrl\+Shift\+O\)$/ }).click(); await dialog(page).waitFor(); });
    await shoot(`new-entry-cmdk-${theme}`, DESKTOP, theme, async page => {
      await openHome(page); await page.keyboard.press("Control+k"); await page.keyboard.type("new");
      // Paseo 0.21's Command Center draws the shortcut as a badge of its own; older ones put it in the title.
      const item = page.getByText(/^Follow-up: Dispatch…(?: \(Ctrl\+Shift\+O\))?$/).filter({ visible: true }).first();
      await item.waitFor(); await shoot.now(`new-cmdk-row-${theme}`, page, theme);
      await item.click(); await dialog(page).waitFor();
    });
    await shoot(`new-entry-sidebar-${theme}`, DESKTOP, theme, async page => {
      await openChat(page, billing.title, billing.prompt);
      const side = page.getByRole("button", { name: "Dispatch", exact: true }).filter({ visible: true }).first();
      await side.waitFor(); await side.click(); await dialog(page).waitFor();
      check(`${theme}: the sidebar row opens New`, true);
    });
    await shoot(`new-entry-key-${theme}`, DESKTOP, theme, async page => {
      await openChat(page, billing.title, billing.prompt);
      await composer(page).click(); await composer(page).fill("draft");
      await page.keyboard.press("Control+Shift+N"); await page.waitForTimeout(800);
      check(`${theme}: Ctrl+Shift+N does nothing in a browser tab`, await dialog(page).count() === 0);
      await page.keyboard.press("Control+Shift+O"); await dialog(page).waitFor();
      check(`${theme}: Ctrl+Shift+O opens New from a chat's composer in a browser tab`, true);
      await page.keyboard.press("Control+Shift+O"); await page.waitForTimeout(500);
      check(`${theme}: the key again closes New`, await dialog(page).count() === 0);
      await page.keyboard.press("Control+Shift+O"); await dialog(page).waitFor();
    });
    await shoot(`new-entry-key-app-${theme}`, DESKTOP, theme, async page => {
      await openChat(page, billing.title, billing.prompt);
      await composer(page).click();
      await page.keyboard.press("Control+Shift+N"); await dialog(page).waitFor();
      check(`${theme}: Ctrl+Shift+N opens New in the desktop app`, true);
    }, { init: () => { const ua = navigator.userAgent; Object.defineProperty(navigator, "userAgent", { get: () => `${ua} Electron/38.0.0` }); } });
    await shoot(`new-settings-${theme}`, DESKTOP, theme, async page => {
      await openSettingsAt(page, "general", DESKTOP);
      const r = page.getByText("Start work from anywhere", { exact: true }).filter({ visible: true }).first(); await r.waitFor(); await r.evaluate(el => el.scrollIntoView({ block: "center" }));
    });
    // Settings → Dispatch, whole (a tall window, so every section is in one frame), and Agents → Dispatch.
    for (const [device, vp] of [["desktop", { width: 1440, height: 1700 }], ["phone", { width: 390, height: 2300 }]]) {
      await shoot(`new-work-settings-${device}-${theme}`, vp, theme, async page => {
        if (project("app")) await call("follow.set-dispatch-settings", { bases: { [project("app").id]: "develop" } });
        // Frames open at desktop size: size the window first (tall, so every section is in one frame).
        await page.setViewportSize(vp);
        await openSettingsAt(page, "new", vp);
        await page.getByText("Where work goes", { exact: true }).filter({ visible: true }).first().waitFor();
        await page.getByText("Create PR", { exact: true }).filter({ visible: true }).first().waitFor();
        // The keys are a computer's, written its way; a phone's rows show none.
        if (device === "desktop") check(`${theme} ${device}: Settings → Dispatch lists the actions with their keys`, await page.getByText("Alt ↵", { exact: true }).filter({ visible: true }).count() > 0);
        check(`${theme} ${device}: an added action says so`, await page.getByText("Try elsewhere", { exact: true }).filter({ visible: true }).count() > 0 && await page.getByText(/(^| · )Added$/).filter({ visible: true }).count() > 0);
        await kit.openSettingsFold(page, /^A Linear team$/);
        // A name is never cut: Add a rule's "Pick a project" shows whole (it once rendered "Pi…" squeezed beside the key).
        const pick = page.getByText("Pick a project", { exact: true }).filter({ visible: true }).first();
        check(`${theme} ${device}: Add a rule's project select shows "Pick a project" whole`, await pick.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().width >= 60).catch(() => false));
        check(`${theme} ${device}: WEB's rule is listed`, await page.getByText("WEB issues", { exact: true }).filter({ visible: true }).count() > 0);
        check(`${theme} ${device}: the saved base shows`, await page.getByRole("textbox", { name: /^Base for .*app$/ }).filter({ visible: true }).first().inputValue().catch(() => "") === "develop");
        await page.evaluate(() => window.scrollTo(0, 0));
      });
      // The states a resting frame doesn't show: an edited built-in (Reset to built-in), Delete asked in place, a rule
      // being added (both fields), a base edited but not saved (Save).
      await shoot(`new-work-states-${device}-${theme}`, vp, theme, async page => {
        const pr = (await call("follow.dispatch-actions", {})).actions.find(a => a.id === "pr");
        const { builtin: _b, by: _by, ...edit } = pr;
        await call("follow.set-dispatch-actions", { change: { op: "upsert", action: { ...edit, instructions: pr.instructions + "\nRun the linter before the PR." } } });
        await page.setViewportSize(vp);
        await openSettingsAt(page, "new", vp);
        await kit.openSettingsRow(page, "Create PR"); await kit.openSettingsRow(page, "Try elsewhere"); await kit.openSettingsFold(page, /^A Linear team$/);
        await page.getByText("Reset to built-in", { exact: true }).filter({ visible: true }).first().waitFor();
        check(`${theme} ${device}: an edited built-in says Edited and offers Reset`, await page.getByText(/(^| · )Edited$/).filter({ visible: true }).count() > 0);
        await page.getByRole("button", { name: "Delete", exact: true }).filter({ visible: true }).first().click();
        check(`${theme} ${device}: Delete asks in place`, await page.getByRole("button", { name: "Keep it", exact: true }).filter({ visible: true }).count() > 0);
        await page.getByRole("textbox", { name: "Team key" }).filter({ visible: true }).first().fill("ops");
        const base = page.getByRole("textbox", { name: /^Base for .*app$/ }).filter({ visible: true }).first();
        await base.fill("release");
        check(`${theme} ${device}: an edited base offers Save`, await page.getByRole("button", { name: /^Save/ }).filter({ visible: true }).count() > 0);
        await page.evaluate(() => window.scrollTo(0, 0));
      });
      await call("follow.set-dispatch-actions", { change: { op: "reset", id: "pr" } });
      await shoot(`new-work-agent-${device}-${theme}`, device === "phone" ? PHONE : DESKTOP, theme, async page => {
        await page.setViewportSize(device === "phone" ? PHONE : DESKTOP);
        await openSettingsAt(page, "agents", device === "phone" ? PHONE : DESKTOP);
        // The row's title, not the tab of the same name.
        const r = page.getByText("Starts the work you ask for", { exact: false }).filter({ visible: true }).first(); await r.waitFor(); await r.evaluate(el => el.scrollIntoView({ block: "center" }));
        check(`${theme} ${device}: Agents → Dispatch copies the Assistant by default`, await page.getByText("Same as the Assistant").filter({ visible: true }).count() > 0);
      });
    }
    if (project("app")) await call("follow.set-dispatch-settings", { bases: { [project("app").id]: null } });
  }

  // The sidebar row is optional (new-row-is-optional, docs/dispatch.md#the-sidebar-row-is-optional): its switch and
  // the Paseo tip in Settings → Display, the sidebar with the row off (Home's + Dispatch still opens
  // it), and on again. `--shot '^new-row'` runs only these.
  const rowSwitch = page => page.getByRole("checkbox", { name: "Dispatch", exact: true }).filter({ visible: true }).first();
  // Sets the switch rather than flipping it, so the wide re-drive of a shot leaves it where the shot wants it. The
  // switch draws before its setting loads (a fresh page can read off, then show on), so it must hold the state twice.
  const setRowSwitch = async (page, on) => {
    const isOn = async () => await rowSwitch(page).getAttribute("aria-checked") === "true";
    for (let i = 0; i < 30; i++) {
      if (await isOn() !== on) { await rowSwitch(page).click(); await page.waitForTimeout(500); continue; }
      await page.waitForTimeout(500);
      if (await isOn() === on) return;
    }
    throw new Error(`new: the sidebar's Dispatch switch never stayed ${on ? "on" : "off"}`);
  };
  const sideRow = page => page.getByRole("button", { name: "Dispatch", exact: true }).filter({ visible: true });
  const tip = page => page.getByText(/Paseo's own New workspace row starts an empty workspace/).filter({ visible: true });
  /** The section's help holds the tip: a hover opens it on a computer, a tap on a phone. */
  const about = async page => { page.keepPointer = true; const b = page.getByRole("button", { name: "About Sidebar", exact: true }).filter({ visible: true }).first(); await (page.viewportSize().width < 768 ? b.click() : b.hover()); };
  for (const theme of ["light", "dark"]) {
    for (const [device, vp] of [["desktop", DESKTOP], ["phone", PHONE]]) {
      await shoot(`new-row-settings-${device}-${theme}`, vp, theme, async page => {
        await page.setViewportSize(vp); await openSettingsAt(page, "display", vp);
        await rowSwitch(page).waitFor();
        check(`${theme} ${device}: Settings → Display shows the row's switch, on`, await rowSwitch(page).getAttribute("aria-checked") === "true");
        await rowSwitch(page).scrollIntoViewIfNeeded(); await about(page); await tip(page).first().waitFor();
        check(`${theme} ${device}: the tip names where to hide Paseo's New workspace`, await tip(page).count() > 0 && await page.getByText(/Paseo Settings → Sidebar → Header/).filter({ visible: true }).count() > 0);
      });
    }
    await shoot(`new-row-off-${theme}`, DESKTOP, theme, async page => {
      await openSettingsAt(page, "display", DESKTOP);
      await setRowSwitch(page, false);
      await about(page); await page.getByText(/^Follow-up's rows at the top of Paseo's sidebar/).filter({ visible: true }).first().waitFor();
      check(`${theme}: off, the tip goes too`, await tip(page).count() === 0);
      await openHome(page); await openChat(page, billing.title, billing.prompt); await page.waitForTimeout(800);
      check(`${theme}: off, the sidebar has no Dispatch row`, await sideRow(page).count() === 0);
      await openHome(page); await page.getByRole("button", { name: /^Dispatch \(Ctrl\+Shift\+O\)$/ }).click(); await dialog(page).waitFor();
      check(`${theme}: off, Home's + Dispatch still opens Dispatch`, true);
      await page.keyboard.press("Escape");
    });
    await shoot(`new-row-on-${theme}`, DESKTOP, theme, async page => {
      await openSettingsAt(page, "display", DESKTOP);
      await setRowSwitch(page, true);
      await openHome(page); await openChat(page, billing.title, billing.prompt); await sideRow(page).first().waitFor();
      check(`${theme}: on again, one Dispatch row`, await sideRow(page).count() === 1);
    });
  }
  await fs.writeFile(join(out, "new.json"), JSON.stringify({ checks }, null, 2));
}
