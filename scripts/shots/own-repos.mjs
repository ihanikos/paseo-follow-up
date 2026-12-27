// --only own-repos: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["own-repos"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call }) => ownReposShots({ shoot, call }),
};

/**
 * own-repos (Workflows, own-repos-are-opt-in): Settings → Pull requests → How they ship with the rule giving your own
 * repositories Agent merges (the fake gh signed in as dana-dev): the Workflows list with Agent merges open, New
 * repositories (the rule) naming the account, and each repository's workflow picker, dana-dev/notes on Agent merges
 * "Your own repo, by the rule" and example/app on Team review. Desktop and phone, light and dark. Fails when a row
 * doesn't say why, the org's repository leaves Team review, or the page scrolls sideways.
 */
async function ownReposShots({ shoot: shootAny, call }) {
  const { DESKTOP, PHONE, openSettingsAt } = kit;
  // Paseo 0.19 asks "Allow plugin in this app?" before a plugin's screen; the harness trusts it up front.
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  await call("follow.set-pr-workflow", { rule: { own: "agent-merges" } });
  const H = { desktop: 1300, phone: 1900 };
  const visible = l => l.filter({ visible: true }).first();
  for (const theme of ["light", "dark"]) for (const [size, vp0] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    const vp = { width: vp0.width, height: H[size] };
    await shoot(`or-settings-${size}-${theme}`, vp, theme, async page => {
      await page.setViewportSize(vp);
      await openSettingsAt(page, "prs", vp);
      await visible(page.getByText("How they ship", { exact: true })).waitFor({ timeout: 60_000 });
      // Only repositories that ship differently are listed: both on the rule are added from the search.
      for (const repo of ["dana-dev/notes", "example/app"]) await kit.addSettingsRepo(page, /^Another repository that ships differently$/, repo);
      await visible(page.getByText(/^Your own repo, by the rule · ships with/)).waitFor();
      await kit.openSettingsFold(page, /^Ways to ship/);
      const fold = visible(page.getByRole("button", { name: /^(Show|Hide) Agent merges's settings$/ }));
      if (await fold.getAttribute("aria-expanded") !== "true") await fold.click();
      await visible(page.getByText(REVIEW_NONE_HINT)).waitFor();
      const rows = await page.evaluate(() => document.body.innerText);
      if (!/dana-dev\/notes[\s\S]{0,200}Your own repo, by the rule/.test(rows)) throw new Error("own-repos: dana-dev/notes doesn't say it's on the rule as your own repo");
      if (!/example\/app[\s\S]{0,200}By the rule · ships with/.test(rows)) throw new Error("own-repos: example/app isn't on the rule's other workflow");
      await visible(page.getByText("How they ship", { exact: true })).evaluate(el => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(600);
      if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error("own-repos scrolls sideways");
      return vp.width >= 768 ? { x: 400, y: 0, width: vp.width - 400, height: vp.height } : undefined;
    });
  }
  await call("follow.set-pr-workflow", { rule: { own: "team-review" } });
}

const REVIEW_NONE_HINT = "The agent merges its own PRs once checks pass.";
