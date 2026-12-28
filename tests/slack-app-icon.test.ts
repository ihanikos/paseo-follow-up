// Slack gives an app made from a manifest a stock picture. 2026-12-23: Slack asked for an icon while the developer made
// the app, and setup offered none. Setup shows Follow-up's own, with the file and where Slack takes it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme } from "./support/render";
import { appPages, noNameAsk } from "../shared/slack-setup/index.mjs";
import { SLACK_ICON_URL } from "../shared/slack-steps";
import { until } from "./support/until";
import { serviceRow } from "./support/service-row";
import { writeOpen } from "../shared/settings-nav";
import type { SlackStatus } from "../shared/channel";

const { QueryClientProvider } = await import("@tanstack/react-query");
const { SlackSettings } = await import("../client/slack-settings");
const Slack = serviceRow(SlackSettings);
const { copied, failCopies } = await import("@getpaseo/plugin/client/ui" as string) as { copied: string[]; failCopies: (on: boolean) => void };
const { opened, rpc } = await import("@getpaseo/plugin/client" as string) as { opened: string[]; rpc: { reply: (name: string) => unknown } };

const APP = "A0INVENTED1", LIST = appPages(null).appLevelTokens, GENERAL = appPages(APP).appLevelTokens;
const status = (over: Partial<SlackStatus>, tokens: Partial<SlackStatus["tokens"]> = {}, app: string | null = null): SlackStatus => ({
  connected: false, team: null, app, user: null, dmLink: null, dropped: 0, aacVoice: null, dmUrl: null,
  setup: { name: "alice", manifest: "{}", link: "https://api.slack.com/apps?new_app=1" },
  tokens: { app: "empty", bot: "empty", why: null, pages: appPages(app), ...tokens },
  code: null, answer: null, transport: { state: "off", failures: 0 } as SlackStatus["transport"], ...over,
});
const connected = { connected: true, setup: null, team: { id: "T0INVENTED1", name: "Acme" }, transport: { state: "connected", failures: 0 } as SlackStatus["transport"] };
const KEPT = { app: "kept", bot: "kept" } as const;

type Node = { type: unknown; props: Record<string, any> };
async function drawn(s: SlackStatus, compact: boolean, run: (ui: { icon: () => Node[]; words: () => string; press: (label: string, inIcon?: boolean) => Promise<void>; id: (testID: string) => Node[] }) => Promise<void>, reopened = false) {
  if (!reopened) for (const id of ["slack-app-asked", "slack-manifest", "slack-details"]) writeOpen(id, false);
  writeOpen("brief.slack", true);
  rpc.reply = name => name === "follow.slack-status" ? s : name === "follow.features" ? { features: [{ id: "slack", on: true }] } : {};
  const cache = testQueryClient();
  let r: ReturnType<typeof create> | undefined;
  const all = (p: (n: Node) => boolean) => r!.root.findAll(n => typeof n.type === "string" && p(n as never)) as unknown as Node[];
  const said = (n: unknown): string => typeof n === "string" ? n : Array.isArray(n) ? n.map(said).join("") : n && typeof n === "object" ? said((n as { children?: unknown }).children) : "";
  try {
    cache.setQueryData(["follow-up", "slack-status"], s);
    await act(async () => { r = create(createElement(QueryClientProvider, { client: cache }, createElement(Slack, { theme, compact }))); });
    // The switch's own read: the row draws the line only once it says on.
    await until(async () => { await act(async () => { await new Promise(res => setImmediate(res)); }); return all(n => n.props.testID === (s.connected ? "slack-connected" : "slack-steps")).length > 0; }, "the line");
    await run({
      icon: () => all(n => n.props.testID === "slack-app-icon"),
      id: testID => all(n => n.props.testID === testID),
      words: () => said(r!.toJSON()),
      // The token boxes have links of the same name, so a press is looked for beside the icon.
      press: async (label, inIcon = true) => {
        const from = inIcon ? r!.root.findAll(n => typeof n.type === "string" && n.props.testID === "slack-app-icon")[0]! : r!.root;
        const [n] = (from.findAll(n => typeof n.type === "string") as unknown as Node[]).filter(n => typeof n.props.onPress === "function" && (n.props.accessibilityLabel === label || said(n.props.children) === label));
        assert.ok(n, `nothing to press called ${label}`);
        await act(async () => { await n.props.onPress({}); });
      },
    });
  } finally { await act(async () => { r?.unmount(); }); cache.clear(); }
}

test("slack icon: nothing before there is an app to give it to; Create or a copied manifest brings it", async () => {
  for (const compact of [false, true]) {
    await drawn(status({}), compact, async ui => {
      assert.equal(ui.icon().length, 0);
      assert.doesNotMatch(ui.words(), /icon/);
      await ui.press("Create your Slack app", false);
      assert.equal(ui.icon().length, 1);
    });
    await drawn(status({}), compact, async ui => {
      await ui.press("Copy the manifest instead", false);
      assert.equal(ui.icon().length, 0, "looking at the manifest makes no app");
      failCopies(true);
      try { await ui.press("Copy", false); } finally { failCopies(false); }
      assert.equal(ui.icon().length, 0, "nor does a copy that failed");
      copied.length = 0;
      await ui.press("Copy", false);
      assert.deepEqual([copied, ui.icon().length], [["{}"], 1]);
    });
  }
});

test("slack icon: the press is remembered, since making the app leaves Paseo", async () => {
  await drawn(status({}), true, async ui => { await ui.press("Create your Slack app", false); });
  await drawn(status({}), true, async ui => { assert.equal(ui.icon().length, 1); }, true);
});

test("slack icon: before the app is known, the file and the list of apps", async () => {
  for (const compact of [false, true]) await drawn(status({}), compact, async ui => {
    await ui.press("Create your Slack app", false);
    assert.equal(ui.icon().length, 1);
    assert.match(ui.words(), /Open the icon and save it\. Then add it in Slack, on Basic Information under Display Information\./);
    opened.length = 0;
    await ui.press("Open the icon");
    await ui.press("Your Slack apps");
    assert.deepEqual(opened, [SLACK_ICON_URL, LIST]);
    assert.ok(ui.id("slack-create").length && ui.id("slack-box-app").length && ui.id("slack-box-bot").length, "the button and both boxes are there all the same");
  });
});

test("slack icon: once the app token named the app, the link is that app's own page", async () => {
  await drawn(status({}, { app: "checked" }, APP), false, async ui => {
    assert.equal(ui.icon().length, 1);
    opened.length = 0;
    await ui.press("Open Basic Information");
    assert.deepEqual(opened, [GENERAL]);
  });
});

test("slack icon: a good bot token alone names no app, so the link stays the list", async () => {
  await drawn(status({}, { bot: "checked" }), false, async ui => {
    opened.length = 0;
    await ui.press("Your Slack apps");
    assert.deepEqual(opened, [LIST]);
  });
});

test("slack icon: under the code until it is used, and once setup is finished only under Details", async () => {
  const code = { state: "open", code: "K7M2QX", expiresAt: Date.now() + 600_000, left: null } as const;
  await drawn(status({ ...connected, code }, KEPT, APP), false, async ui => {
    assert.equal(ui.id("slack-code").length, 1);
    assert.equal(ui.icon().length, 1);
    assert.ok(ui.words().indexOf("K7M2QX") < ui.words().indexOf("Give it an icon"), "the code comes first");
  });
  await drawn(status({ ...connected, user: "U0INVENTED1" }, KEPT, APP), false, async ui => {
    assert.equal(ui.icon().length, 0, "finished: nothing asks for it");
    await ui.press("Details", false);
    assert.equal(ui.icon().length, 1, "still there for whoever looks");
  });
});

test("slack icon: drawn here, never loaded, and its file is a public link the package doesn't need", async () => {
  await drawn(status({}, { app: "checked" }, APP), false, async ui => { assert.equal(ui.icon().length, 1); assert.ok(!ui.words().includes("http")); });
  const src = await readFile(join(import.meta.dirname, "..", "client", "slack-settings.tsx"), "utf8");
  assert.ok(/<FollowUpTile\b/.test(src) && !/<Image\b/.test(src));
  assert.match(SLACK_ICON_URL, /^https:\/\/raw\.githubusercontent\.com\/tomgrin10\/paseo-follow-up\/main\/docs\/slack-app-icon\.png$/);
});

// Tom, 2026-12-28: "if the user doesnt put a name, it asks him if hes sure he wants to create without a name and why a name will help".
test("slack setup: without a name, Create asks first, once for each press, and says why one helps", async () => {
  const ask = noNameAsk("Follow-up"), setup = { name: "", manifest: "{}", link: "https://api.slack.com/apps?new_app=1", note: null, ask };
  for (const compact of [false, true]) await drawn(status({ setup }), compact, async ui => {
    opened.length = 0;
    await ui.press("Create your Slack app", false);
    assert.deepEqual([opened, ui.icon().length], [[], 0], "nothing opened yet");
    for (const words of Object.values(ask)) assert.ok(ui.words().includes(words), words);
    assert.ok(!ui.words().includes("Create your Slack app"), "asked in the button's place");
    await ui.press(ask.back, false);
    assert.deepEqual([opened, ui.words().includes(ask.why)], [[], false]);
    await ui.press("Create your Slack app", false);
    await ui.press(ask.create, false);
    assert.deepEqual([opened, ui.words().includes(ask.why), ui.icon().length], [[setup.link], false, 1]);
  });
  // A name, an older host that says nothing about it, and an app that is already made.
  for (const s of [status({}), status({ setup: { name: "", manifest: "{}", link: setup.link } })]) await drawn(s, false, async ui => {
    opened.length = 0; await ui.press("Create your Slack app", false);
    assert.deepEqual([opened, ui.words().includes(ask.why)], [[setup.link], false]);
  });
  await drawn(status({ setup }, { app: "checked" }), false, async ui => assert.equal(ui.id("slack-create").length, 0, "the app is made: no step left to ask in"));
});
