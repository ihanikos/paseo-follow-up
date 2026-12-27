// --only settings-connections: Settings → Connections (docs/settings.md#connections) as one list, whole in one frame:
// a new install (nothing connected, sources off), everything read with every row closed, the rows open for their own
// options, and a read that failed beside a server that is off with its preview. 1440 and the phone, light and dark.
// Checks: no sideways scroll, and no service in both lists. Every name is invented. Writes settings-connections.json.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { keepSettings } from "../keep-settings.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["settings-connections"],
  review: true,
  traits: ["compass-claude"],
  init: k => { kit = k; },
  run: ctx => keepSettings(ctx, () => connectionsShots(ctx).finally(() => fs.rm(join(ctx.home, "sources-fixture.json"), { force: true }))),
};

async function connectionsShots({ shoot, call, home, out }) {
  const { DESKTOP, PHONE, openSettingsAt } = kit;
  const results = [];
  const fixture = v => fs.writeFile(join(home, "sources-fixture.json"), JSON.stringify(v));
  /** Opens or closes a row by its chevron, whatever the shot before left it at. */
  const row = async (page, name, open) => {
    const b = page.getByRole("button", { name: `${open ? "Show" : "Hide"} ${name}'s settings`, exact: true }).filter({ visible: true }).first();
    if (await b.count()) { await b.click(); await page.getByRole("button", { name: `${open ? "Hide" : "Show"} ${name}'s settings`, exact: true }).filter({ visible: true }).first().waitFor(); }
  };
  const state = async (name, ready, drive) => {
    for (const [device, vp] of [["1440", DESKTOP], ["phone", PHONE]]) for (const theme of ["light", "dark"]) {
      const shot = `settings-connections-${name}-${device}-${theme}`;
      await shoot(shot, vp, theme, async page => {
        await openSettingsAt(page, "connections", vp);
        await page.getByText(ready).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
        await page.getByText("Works well with", { exact: true }).filter({ visible: true }).first().waitFor();
        await drive?.(page);
        await page.waitForTimeout(800);
        // As tall as the page's own scroller, so nothing is below the frame.
        const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter(el => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el => el.scrollHeight - el.clientHeight), 0));
        await page.setViewportSize({ width: vp.width, height: Math.min(vp.height + tall + 40, 7000) });
        await page.waitForTimeout(600);
        const twice = await Promise.all(["GitHub", "Slack", "Telegram"].map(async s => await page.getByText(s, { exact: true }).filter({ visible: true }).count() > 1 ? s : null));
        results.push({ shot, tall, twice: twice.filter(Boolean), ok: !twice.some(Boolean) && !await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1) });
      }, { noWide: true });
    }
  };
  await call("follow.set-feature", { id: "compass", on: false });
  await state("new", "Another source");
  await kit.sourcesOn(call, home);
  await fixture({ compass: true, linear: true });
  await call("follow.brief-sources", { check: true });
  await call("follow.set-compass", { source: { label: "Dana · product", who: { kind: "person", person: { id: "UDANA00001", name: "dana" } }, places: [{ kind: "conversation", sub: "dm", id: "UDANA00001", name: "dana" }],
    roles: ["priorities"], instructions: "A thumbs up means it can wait." } });
  await call("follow.set-compass", { glossary: [{ words: "the retry work", means: { issue: "APP-142" } }] });
  await call("follow.read-compass", {});
  await call("follow.sweep-queue", {});
  await state("list", /^Checked /);
  await state("open", /^Checked /, async page => {
    for (const name of ["GitHub", "Slack", "Linear", "Dana · product", "Google Calendar"]) await row(page, name, true);
    await page.getByRole("button", { name: /^How to read them/ }).filter({ visible: true }).first().click();
    await page.getByText("Your own words", { exact: true }).filter({ visible: true }).first().waitFor();
  });
  await fs.writeFile(join(out, "settings-connections.json"), JSON.stringify(results, null, 2));
  if (results.some(r => !r.ok)) kit.fail?.(`settings-connections: ${JSON.stringify(results.filter(r => !r.ok))}`);
}
