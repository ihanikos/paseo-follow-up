// Settings → Display as it is drawn (docs/settings.md), with Paseo's saved Display document faked.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { displayPreferences } from "../shared/display";
import { oneRowOn } from "../shared/sidebar-rows";

const { DisplaySections } = await import("../client/display");
const { publishDisplay } = await import("../client/display-store");
const { SidebarSetup } = await import("../client/sidebar-rows");
const { settingsHost } = await import("./support/native/plugin-client.mjs" as string) as { settingsHost: { set: (state: unknown) => void } };
const { errorToasts } = await import("./support/native/plugin-ui.mjs" as string) as { errorToasts: string[] };

type Values = ReturnType<typeof displayPreferences.schema.parse>;
const saves: Values[] = [];
const paseo = (values: Values, saveError: string | null = null, saving = false) => settingsHost.set({ status: "ready", revision: "1", values, saving, saveError, save: async (next: Values) => { saves.push(next); return true; } });
async function drawn(Page: unknown) {
  let r!: Rendered;
  const el = () => createElement(QueryClientProvider, { client }, createElement(Page, { theme, compact: true })); const client = testQueryClient();
  await act(() => { r = create(el()); });
  return { r, again: () => act(() => { r.update(el()); }), chip: (label: string) => r.root.findAll(n => n.props.accessibilityRole === "checkbox" && n.props.accessibilityLabel === label && typeof n.props.onPress === "function")[0]!, unmount: () => act(() => r.unmount()) };
}

test("display: with Follow-up's row off and no choice saved, ticking it keeps the row each the page shows", async () => {
  const before = displayPreferences.schema.parse({ enable_follow_up_sidebar_row: false });
  assert.equal(before.sidebar_rows, undefined);
  paseo(before); saves.length = 0;
  const d = await drawn(SidebarSetup);
  try {
    assert.equal(d.chip("Follow-up").props["aria-checked"], false, "its rows, Follow-up's own unticked");
    await act(async () => { d.chip("Follow-up").props.onPress(); });
    const after = saves[0]!;
    assert.equal(after.enable_follow_up_sidebar_row, true);
    assert.equal(after.sidebar_rows, "four");
    assert.equal(oneRowOn(after), false, "still a row each");
  } finally { await d.unmount(); }
});

test("display: with one row saved and Follow-up's row off, ticking another row keeps the saved one row", async () => {
  const before = displayPreferences.schema.parse({ enable_follow_up_sidebar_row: false, sidebar_rows: "one" });
  paseo(before); saves.length = 0;
  const d = await drawn(SidebarSetup);
  try {
    await act(async () => { d.chip("Catch up").props.onPress(); });
    const after = saves[0]!;
    assert.equal(after.enable_catch_up_sidebar_row, false);
    assert.equal(after.sidebar_rows, "one");
    assert.equal(oneRowOn({ ...after, enable_follow_up_sidebar_row: true }), true, "one row again once Follow-up's row is back");
  } finally { await d.unmount(); }
});

test("display: a button of the one row leaves the choice alone", async () => {
  paseo(displayPreferences.schema.parse({})); saves.length = 0;
  const d = await drawn(SidebarSetup);
  try {
    await act(async () => { d.chip("Catch up").props.onPress(); });
    assert.equal(saves[0]!.enable_catch_up_sidebar_row, false);
    assert.equal("sidebar_rows" in saves[0]!, false, "left out, not sent as undefined");
  } finally { await d.unmount(); }
});

test("display: a feature that is off keeps its choice in the sidebar, says why it isn't shown, and can be set first", async () => {
  const values = displayPreferences.schema.parse({ enable_prs: false });
  publishDisplay(values); paseo(values); saves.length = 0;
  const d = await drawn(SidebarSetup);
  try {
    assert.equal(d.chip("Pull requests")?.props["aria-checked"], true, "what is saved, not what shows now");
    assert.ok(d.r.root.findAll(n => n.type === "Text" && [n.props.children].flat().join("") === "Off for now, so not shown: Pull requests.").length > 0, "why it isn't in the sidebar");
    await act(async () => { d.chip("Pull requests").props.onPress(); });
    assert.equal(saves[0]!.enable_prs_sidebar_row, false);
  } finally { await d.unmount(); publishDisplay(displayPreferences.schema.parse({})); }
});

test("display: flagging merged pull requests can be set while the flags are off", async () => {
  paseo(displayPreferences.schema.parse({ enable_inbox: false }));
  const d = await drawn(DisplaySections);
  try {
    const all = d.r.root.findAll(n => typeof n.props.onChange === "function" && typeof n.props.value === "boolean" && n.props.accessibilityLabel);
    assert.ok(all.length >= 8);
    assert.deepEqual(all.filter(n => n.props.disabled).map(n => n.props.accessibilityLabel), []);
  } finally { await d.unmount(); }
});

test("display: a refused save is said in a toast, each time, wherever the page is scrolled", async () => {
  const values = displayPreferences.schema.parse({}), why = "changed on another device";
  for (const Page of [DisplaySections, SidebarSetup]) {
    paseo(values); errorToasts.length = 0;
    const d = await drawn(Page);
    try {
      // Paseo clears the reason while the next save is out. The stand-in hands both of the page's reads one document.
      const refuse = async () => { paseo(values, null, true); await d.again(); paseo(values, why); await d.again(); };
      await refuse();
      const once = errorToasts.length;
      assert.ok(once > 0 && errorToasts.every(t => t === why));
      await refuse();
      assert.equal(errorToasts.length, once * 2, "the same reason again is said again");
    } finally { await d.unmount(); }
  }
});
