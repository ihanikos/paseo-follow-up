// --only connect-mcp-proxy --mcp-proxy <checkout>: connecting through the MCP Proxy plugin on the connect card
// (docs/morning-brief.md#setup-by-conversation), in the Assistant's chat and in Settings → Connections, desktop and phone:
// not installable yet, the option, its install, ready, signing in, connected, and without Claude. The checkout is a real
// MCP Proxy with the RPC Follow-up reads it by (its node_modules installed); it signs in at a stand-in tracker
// (scripts/fake-oauth-mcp.mjs). Besides the pictures it proves both ways to sign in: in a Paseo browser tab, and in the
// person's usual browser when the sign-in page refuses embedded browsers or its last page doesn't load. All names are
// invented, and no model runs.
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { fakeOauthMcp, SIGN_IN } from "../fake-oauth-mcp.mjs";

let kit; let fake = null;

export default {
  names: ["connect-mcp-proxy"],
  paseo: 16,
  review: true,
  traits: ["fixture-owners", "seed-audit-billing-email", "overseer-provider", "claude-connectors"],
  init: async k => {
    kit = k;
    if (!k.only?.includes("connect-mcp-proxy")) return;
    if (!k.arg("--mcp-proxy", null)) k.fail("--only connect-mcp-proxy needs --mcp-proxy <MCP Proxy checkout with node_modules>");
    fake = await fakeOauthMcp();
  },
  env: () => ({ FOLLOW_UP_PLUGIN_LIST: fake.list, FOLLOW_UP_LINEAR_MCP: fake.mcp }),
  run: ctx => proxyShots(ctx).finally(() => fake.close()),
};

const PLUGIN = "paseo-mcp-proxy";
/**
 * Paseo's desktop app to the page, as far as its web build asks: its settings (it runs no daemon of its own here) and its
 * events. Only then does a plugin get `navigation.openBrowser`. The desktop app adds no host by itself, so a shot opens the
 * page as the web app first (`desktopApp`), which keeps this one.
 */
const DESKTOP_APP = () => {
  const settings = { releaseChannel: "stable", updates: { mode: "off" }, daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: false } };
  window.paseoDesktop = { platform: "linux", invoke: async command => (/_desktop_settings$/.test(command) ? settings : /^desktop_daemon_/.test(command) ? { status: "stopped", logPath: "", contents: "" } : null), events: { on: async () => () => {} },
    /** The person's usual browser. */ opener: { openUrl: async url => { window.open(url); } } };
};

async function proxyShots({ shoot, call, cli, home }) {
  const { arg, clockFile, DESKTOP, log, openHome, openSettingsAt, PHONE, scrollsSideways, setDaemonClock, until } = kit;
  const step = async ms => { const c = JSON.parse(await fs.readFile(clockFile, "utf8")); await setDaemonClock(Math.round(c.fake + (Date.now() - c.real) * c.rate) + ms, 1); };
  await step(0);
  const visible = l => l.filter({ visible: true }).first();
  const claude = (more = {}) => fs.writeFile(join(home, "claude-world.json"), JSON.stringify({ servers: { "acme-database": { kind: "database" } }, ...more }));
  const read = async () => { const v = await call("follow.connect-tools", { look: true }); if (!v.looking && !v.rows.some(r => r.state === "testing")) await step(31_000); return v; };
  const settle = (what, ok) => until(what, async () => ok(await read()), { tries: 60, every: 1_000 });
  const linear = v => v.rows.find(r => r.id === "linear");
  const proxy = (method, input) => kit.client.invokePluginRpc(PLUGIN, method, input);
  const proxied = async () => (await proxy("mcp-proxy.read", { scope: "" })).rows.find(r => r.server.target === fake.mcp);

  // The scene steps the clock over an hour, after which Paseo unloads idle agents: the Assistant's chat has to stay.
  await kit.client.patchDaemonConfig({ idleRuntimeCleanup: false });
  await claude();
  const started = await call("follow.overseer-start", {});
  const file = join(home, "fixture-scripts.json");
  const scripts = JSON.parse(await fs.readFile(file, "utf8").catch(() => "{}"));
  const say = text => ({ item: { type: "assistant_message", text } });
  const scan = { item: { type: "tool_call", callId: "scan-1", name: "mcp__paseo__follow_sources_scan", status: "completed", error: null, detail: { type: "unknown", input: {}, output: JSON.stringify({ found: [], github: null }) } } };
  scripts["Set up my sources."] = [say("Here's what I can use so far. Connect the rest here and I'll carry on by myself."), scan];
  scripts[`agent:${started.agentId}`] = [say("Got it.")];
  await fs.writeFile(file, JSON.stringify(scripts));
  await call("follow.source-setup-start", {});
  await until("setup is running", async () => (await call("follow.source-setup-state", {})).active, { tries: 60, every: 250 });

  const card = page => visible(page.getByTestId("follow-up-connect-tools"));
  const button = (c, name) => c.getByRole("button", { name, exact: true });
  const places = {
    chat: async (page, vp) => {
      await openHome(page);
      if (vp === PHONE) { await page.setViewportSize(PHONE); await visible(page.getByRole("button", { name: /^Assistant\. / })).click(); }
      await visible(page.getByTestId("follow-up-overseer-panel").getByTestId("follow-up-connect-tools")).waitFor({ timeout: 60_000 });
    },
    settings: async (page, vp) => { await openSettingsAt(page, "brief", vp); await card(page).waitFor({ timeout: 60_000 }); const slack = card(page).getByTestId("slack-set-up").filter({ visible: true }); if (await slack.count()) await slack.first().click(); },
  };
  const desktopApp = async page => { await places.settings(page, DESKTOP); await page.addInitScript(DESKTOP_APP); };
  /** Settings as the person gets there, from Home: Paseo gives a settings page no browser, Home had one. */
  const settingsFromHome = async page => {
    await openHome(page); await visible(page.getByRole("button", { name: "Follow-up settings", exact: true })).click();
    await visible(page.getByTestId("plugin-settings-tab-brief")).click(); await card(page).waitFor({ timeout: 60_000 });
  };
  const box = async (page, name) => { const b = await card(page).boundingBox(); console.log(`BOX ${name} ${[b.x, b.y, b.width, b.height].map(Math.round).join(",")}`); };
  /** Something asked the way a real page does: no address, no key, no claude.ai line twice. */
  const shots = async (state, check, { where = Object.keys(places), devices = [["desktop", DESKTOP], ["phone", PHONE]], app = false } = {}) => {
    for (const place of where) for (const [device, vp] of devices) {
      const name = `connect-mcp-proxy-${state}-${place}-${device}`;
      await shoot(name, vp, "dark", async page => {
        const desktop = app && device === "desktop"; if (desktop) await desktopApp(page);
        await (desktop && place === "settings" ? settingsFromHome(page) : places[place](page, vp)); const c = card(page);
        await check(c, page); await c.scrollIntoViewIfNeeded(); await page.waitForTimeout(500);
        if (await scrollsSideways(page)) throw new Error(`${state}: scrolls sideways`);
        const words = await c.innerText();
        if (/127\.0\.0\.1|localhost|mcpproxy|acme-database/.test(words)) throw new Error(`${state}: ${words}`);
        await box(page, name);
      }, { noWide: true });
    }
  };
  const OFFER = "Connect Linear through MCP Proxy for all your agents";
  const none = async c => { await button(c, "Connect: Slack").waitFor(); if (await c.getByText(/MCP Proxy/).count()) throw new Error("not installable yet: MCP Proxy is offered"); };

  // Listed, but without what Follow-up needs: no option at all.
  await settle("the first look", v => v.way === "claude" && linear(v).state === "off");
  await shots("not-yet", none);

  // Listed in a version that works: the option beside the claude.ai line, then its one-click install.
  fake.world.listed = "new"; await step(61 * 60_000);
  await settle("MCP Proxy can be installed", v => v.mcpProxy?.state === "install");
  await shots("option", async c => { await button(c, OFFER).waitFor(); });
  await call("follow.connect-tool", { through: true });
  await shots("install", async c => { await button(c, "Install MCP Proxy").waitFor(); await button(c, "Not now").waitFor(); });
  await claude({ apiKey: true }); await settle("no claude.ai account", v => v.way === "none");
  await shots("no-claude-install", async c => { await button(c, "Install MCP Proxy").waitFor(); });
  await claude(); await settle("Claude again", v => v.way === "claude");

  // Installed: the real plugin, from the checkout (the one-click install itself needs Paseo's list and the network).
  const from = arg("--mcp-proxy", null), dir = join(home, "mcp-proxy");
  const files = (await promisify(execFile)("git", ["-C", from, "ls-files", "-z"])).stdout.split("\0").filter(f => f && !/^(website|\.github)\//.test(f));
  for (const f of files) { await fs.mkdir(join(dir, f, ".."), { recursive: true }); await fs.copyFile(join(from, f), join(dir, f)); }
  await fs.symlink(join(from, "node_modules"), join(dir, "node_modules"), "dir");
  await cli("plugin", "install", dir);
  await call("follow.works-well", { fresh: true });
  await settle("MCP Proxy is ready", v => v.mcpProxy?.state === "ready");
  await shots("ready", async c => { await button(c, "Connect: Linear").waitFor(); await button(c, "Connect on claude.ai instead").waitFor(); await c.getByText(/Linear signs in through MCP Proxy and works for all your agents/).waitFor(); });
  await claude({ apiKey: true }); await settle("no claude.ai account", v => v.way === "none");
  await shots("no-claude", async c => { await button(c, "Connect: Linear").waitFor(); if (await button(c, "Connect: Slack").count()) throw new Error("no-claude: Slack has a Connect that can't work"); });
  await claude(); await settle("Claude again", v => v.way === "claude");
  if ((await proxied())) throw new Error("a server was added before anyone pressed Connect");

  /** A browser of the person's own at the sign-in, `embedded` as Paseo's tab says it is. */
  const tab = async (page, url, embedded) => {
    const agent = await page.evaluate(() => navigator.userAgent);
    const context = await page.context().browser().newContext({ userAgent: embedded ? `${agent} Electron/38.0.0` : agent });
    await context.route(`${SIGN_IN}/**`, r => forward(r));
    const p = await context.newPage(); await p.goto(url); return p;
  };
  /** The consent page has an https address; its request is answered by the stand-in. */
  const forward = async r => {
    const reply = await fetch(r.request().url().replace(SIGN_IN, fake.base), { headers: { "user-agent": r.request().headers()["user-agent"] ?? "" } });
    await r.fulfill({ status: reply.status, contentType: "text/html", body: await reply.text() });
  };
  const allow = async p => { await p.locator("#allow").click(); await p.getByText("Connected. Return to Paseo.").waitFor(); };
  /** The address the Paseo tab was opened with. The web build keeps the tab but can't draw its page (only the desktop app has a webview). */
  const paseoTab = async page => {
    let url; await until("the Paseo tab is open", async () => (url = await page.evaluate(at => Object.values(JSON.parse(localStorage.getItem("workspace-browser-store") ?? "{}").state?.browsersById ?? {}).map(b => b.url).findLast(u => u.startsWith(at)), SIGN_IN)), { tries: 60, every: 500 });
    return url;
  };
  const lastPage = async c => { await button(c, "The last page of the Linear sign-in didn't load").click(); const field = c.getByLabel("Paste its address", { exact: true }).last(); await field.waitFor(); return field; };
  const green = async page => { await visible(card(page).getByText("Read 23 issues", { exact: true }).or(button(page, "Show Linear's settings"))).waitFor({ timeout: 90_000 }); };
  /** Signed out and gone from both, so the next way starts from nothing. */
  const reset = async () => {
    const on = (await call("follow.brief-sources", {})).sources.filter(s => s.on && /^MCP Proxy /.test(s.server ?? "")).map(s => [s.id, false]);
    if (on.length) await call("follow.set-brief-sources", { on: Object.fromEntries(on) });
    const row = await proxied(); if (row) await proxy("mcp-proxy.change", { action: "remove", scope: "", name: row.server.name, id: row.id });
    await call("follow.connect-tool", { service: "linear", cancel: true });
    await step(31_000); await settle("Linear is off again", v => linear(v).state === "off");
  };
  const connects = async (name, drive) => {
    await reset();
    await shoot(`connect-mcp-proxy-${name}`, DESKTOP, "dark", async page => { await drive(page); await box(page, `connect-mcp-proxy-${name}`); log(`PROVED ${name}`); }, { noWide: true });
  };

  // 1. In a Paseo browser tab: Connect opens it, and the row is green when the person is back.
  await connects("paseo-tab-settings-desktop", async page => {
    await desktopApp(page); await settingsFromHome(page);
    await button(card(page), "Connect: Linear").click();
    const guest = await tab(page, await paseoTab(page), true); await allow(guest); await guest.context().close();
    await places.settings(page, DESKTOP); await green(page);
  });

  // 2. The page refuses an embedded browser: the usual browser, from the same row, and it turns green by itself.
  fake.world.refuseEmbedded = true;
  await connects("refused-tab-chat-desktop", async page => {
    await page.context().route(`${SIGN_IN}/**`, forward);
    await desktopApp(page); await places.chat(page, DESKTOP);
    await button(card(page), "Connect: Linear").click();
    const guest = await tab(page, await paseoTab(page), true); await guest.getByText("This browser can't be used to sign in").waitFor(); await guest.context().close();
    await places.chat(page, DESKTOP);
    const [usual] = await Promise.all([page.context().waitForEvent("page"), button(card(page), "Open in your usual browser instead: Linear").click()]);
    await allow(usual); await usual.close(); await green(page);
  });
  fake.world.refuseEmbedded = false;

  // 3. The usual browser from the start, on another machine than Paseo's: the last page doesn't load, and its address
  // pasted under the row finishes the sign-in there. An address of another sign-in is refused in words, and nothing ends.
  await connects("pasted-settings-desktop", async page => {
    await page.context().route(`${SIGN_IN}/**`, forward);
    await page.context().route(/\/callback\?/, r => r.abort());
    await places.settings(page, DESKTOP);
    const [usual] = await Promise.all([page.context().waitForEvent("page"), button(card(page), "Connect: Linear").click()]);
    const back = await usual.locator("#allow").getAttribute("href"); await usual.locator("#allow").click(); await usual.close();
    if (linear(await call("follow.connect-tools", {})).state !== "waiting") throw new Error("pasted: connected without the last page");
    const field = await lastPage(card(page)), finish = button(card(page), "Finish the Linear sign-in");
    await field.fill(back.replace(/state=[^&]+/, "state=another")); await finish.click();
    await card(page).getByText(/That isn't the last page of this sign-in/).waitFor();
    if (linear(await call("follow.connect-tools", {})).state !== "waiting") throw new Error("pasted: a wrong address ended the sign-in");
    await field.fill(back); await finish.click();
    await green(page);
    const code = new URL(back).searchParams.get("code");
    const kept = await promisify(execFile)("grep", ["-rlF", "--exclude-dir=node_modules", code, home]).then(r => r.stdout.trim(), e => { if (e.code === 1) return ""; throw e; });
    if (kept) throw new Error(`pasted: the one-time code is on disk in ${kept}`);
  });
  await shots("connected", async c => { await c.getByText("Read 23 issues", { exact: true }).waitFor(); }, { where: ["chat"] });

  // Signing in, as each place shows it: with Paseo's browser tab (desktop), and without one (a phone).
  await reset();
  await call("follow.connect-tool", { service: "linear" });
  await shots("waiting", async c => { await button(c, "Stop waiting for Linear").waitFor(); }, { app: true });
  await shots("last-page", async c => { await lastPage(c); });
  await shots("last-page-refused", async c => {
    await (await lastPage(c)).fill("https://tracker.acme.example/home"); await button(c, "Finish the Linear sign-in").click();
    await c.getByText(/That isn't the last page of this sign-in/).waitFor(); await button(c, "Stop waiting for Linear").waitFor();
  });
  await call("follow.connect-tool", { service: "linear", cancel: true });
  await shots("ready-app", async c => { await button(c, "Open in your usual browser instead: Linear").waitFor(); }, { where: ["settings"], devices: [["desktop", DESKTOP]], app: true });
}
