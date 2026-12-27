// --only works-well (invariant 917, works-well-with-is-optional): setup's Works well with step and Settings → General's
// section, every plugin absent, then with a stand-in Navigator installed (its card leaves), then all (the step and the
// section are gone, and Send to Paseo is setup's last page again). The stand-ins are empty plugins installed from a
// directory under the plugins' real ids, so nothing comes from npm. WORKS_WELL_REAL=1 instead clicks Install on MCP Proxy's
// card and waits for Installed: the real plugin from Paseo's list, over the network. WORKS_WELL_BEFORE=1 shoots only what main has (the
// Send to Paseo page and Settings → General), for the before/after pair.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["works-well"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, home, cli }) => worksWellShots({ shoot, call, home, cli }),
};

async function worksWellShots({ shoot, call, home, cli }) {
  const { DESKTOP, PHONE, openHome, openSettingsAt } = kit;
  const before = process.env.WORKS_WELL_BEFORE === "1";
  const sizes = [["phone", PHONE], ["1440", DESKTOP]];
  const themes = ["light", "dark"];
  /** Scrolls the nearest scroller so `text` sits a third of the way down (never the whole page: Paseo's phone sheet). */
  const centre = async (page, text) => page.getByText(text, { exact: typeof text === "string" }).filter({ visible: true }).first().evaluate(el => {
    let box = el.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 4;
  });
  const inSetup = async (page, vp, step) => {
    await call("follow.set-onboarding", { action: "restart" });
    await call("follow.set-onboarding", { action: "step", step });
    await openHome(page, { keepDialogs: true });
    if (vp.width < 768) await page.setViewportSize(vp);
    await page.getByRole("progressbar").first().waitFor();
  };
  const inSettings = async (page, vp) => {
    await openSettingsAt(page, "connections", DESKTOP);
    if (vp.width < 768) await page.setViewportSize(vp);
    await page.getByText("What Follow-up reads and changes", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(800);
  };
  const stage = async (state, { setup = true, settings = true, only = sizes, themeList = themes } = {}) => {
    await call("follow.works-well", { fresh: true }).catch(() => null);
    for (const [device, vp] of only) for (const theme of themeList) {
      if (setup) await shoot(`works-well-${state}-setup-${device}-${theme}`, vp, theme, async page => {
        const step = before || state === "all" ? "send" : "works";
        await inSetup(page, vp, step);
        if (step === "works") { await page.getByText("Works well with", { exact: true }).filter({ visible: true }).first().waitFor(); await page.waitForTimeout(1500); if (vp.width < 768) { await centre(page, /^MCP Proxy/); await page.waitForTimeout(400); } }
        else { await page.getByText("Not installed", { exact: false }).filter({ visible: true }).first().waitFor({ timeout: 30000 }).catch(() => {}); await page.waitForTimeout(1200); }
      });
      if (settings) await shoot(`works-well-${state}-settings-${device}-${theme}`, vp, theme, async page => {
        await inSettings(page, vp);
        if (!before && state !== "all") { await page.getByText("Works well with", { exact: true }).filter({ visible: true }).first().waitFor(); await page.waitForTimeout(1500); await centre(page, "Works well with"); }
        await page.waitForTimeout(400);
      });
    }
  };
  if (process.env.WORKS_WELL_REAL === "1") {
    await call("follow.works-well", { fresh: true }).catch(() => null);
    await shoot("works-well-real-1440-light", DESKTOP, "light", async page => {
      await inSettings(page, DESKTOP);
      await page.getByRole("button", { name: "Install MCP Proxy" }).filter({ visible: true }).first().click();
      await page.getByText("Installed", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 240_000 });
      await centre(page, "Works well with");
    }, { noWide: true });
    console.log(await cli("plugin", "ls"));
    await shoot("works-well-real-after-1440-light", DESKTOP, "light", async page => {
      await inSettings(page, DESKTOP);
      await page.getByText("Works well with", { exact: true }).filter({ visible: true }).first().waitFor();
      if (await page.getByText("MCP Proxy", { exact: false }).filter({ visible: true }).count()) console.log("NOTE: MCP Proxy text on the page after install (its sidebar row, or the card)");
      await centre(page, "Works well with");
    }, { noWide: true });
    return;
  }
  await stage("none");
  if (before) return;
  // A stand-in for each plugin: an empty plugin under its real id, installed from a directory (no npm).
  const stub = async id => {
    const dir = join(home, `stub-${id}`);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(join(dir, "paseo-plugin.json"), JSON.stringify({ id, name: id, requirements: { paseo: ">=0.11.0" } }));
    await fs.writeFile(join(dir, "index.server.ts"), "export default function contribute() { return () => {}; }\n");
    await cli("plugin", "install", dir);
  };
  await stub("paseo-switcher");
  await stage("navigator", { themeList: ["light"] });
  await stub("smart-session");
  await stub("paseo-mcp-proxy");
  await stage("all", { themeList: ["light"], only: [["1440", DESKTOP]] });
  await call("follow.set-onboarding", { action: "restart" });
}
