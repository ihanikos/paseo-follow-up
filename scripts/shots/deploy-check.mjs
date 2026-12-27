// --only deploy-check: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["deploy-check"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call }) => deployCheckShots({ shoot, call }),
};

/** A fictional deploy check (Q55 mocks): the values live in host settings, set by an agent. */
const DEPLOY_FIXTURE = { gcpProject: "acme-prod", serviceLabel: "app=shop", servicePrefix: "acme-shop-", roles: ["api", "site", "jobs"], registry: "us-central1-docker.pkg.dev", imagePath: "acme-prod/shop-images", images: ["shop-api", "shop-site"] };

async function deployCheckShots({ shoot: shootAny, call }) {
  const { DESKTOP, PHONE, openSettingsAt } = kit;
  // Paseo 0.19 asks "Allow plugin in this app?" before a plugin's screen; the harness trusts it up front.
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  // Settings → Pull requests → How they ship, scrolled to example/app's row: its line names the deploy check when set.
  const fold = async (page, vp, set) => {
    await page.setViewportSize(vp);
    await openSettingsAt(page, "prs", vp);
    const label = page.getByText("example/app", { exact: true }).filter({ visible: true }).first();
    if (!set) await kit.addSettingsRepo(page, /^Another repository that ships differently$/, "example/app");
    await label.waitFor();
    await label.evaluate(el => el.scrollIntoView({ block: "center" }));
    if (set) await page.getByText(/deploy check in acme-prod/).filter({ visible: true }).first().waitFor();
    // Only Follow-up's own pane: the host settings sidebar beside it names the machine.
    return vp.width >= 768 ? { x: 400, y: 0, width: vp.width - 400, height: vp.height } : undefined;
  };
  for (const theme of ["light", "dark"]) for (const [size, vp] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    await call("follow.set-pr-workflow", { repo: "example/app", deploy: DEPLOY_FIXTURE });
    await shoot(`deploy-set-${size}-${theme}`, vp, theme, page => fold(page, vp, true));
    await call("follow.set-pr-workflow", { repo: "example/app", deploy: null });
    await shoot(`deploy-none-${size}-${theme}`, vp, theme, page => fold(page, vp));
  }
}
