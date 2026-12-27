// Settings → General as it is drawn (docs/settings.md), with the worker's answers faked. Every name is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { updatesViewSchema } from "../shared/updates";
import { displayPreferences } from "../shared/display";
import { writeOpen } from "../shared/settings-nav";

const { ReportsRow } = await import("../client/settings");
const { UpdatesSections } = await import("../client/updates");
const { LanguageAndKeys } = await import("../client/display");
const { ADDS } = await import("../client/setup-dialog");
const { english } = await import("../shared/i18n");
const { rpc, settingsHost } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; settingsHost: { set: (state: unknown) => void } };

const look = { theme, compact: false };
async function drawn(node: ReactNode) {
  let r!: Rendered;
  await act(() => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, node)); });
  const under = (n: Rendered["root"]) => n.findAll(x => typeof x.type === "string").flatMap(x => [x.props.children].flat().filter((s): s is string => typeof s === "string"));
  const words = () => under(r.root);
  const seen = (what: string, check: () => boolean) => until(async () => { await act(async () => { await new Promise(res => setImmediate(res)); }); return check(); }, what);
  const hint = (label: string) => String(r.root.findAll(n => n.props.label === label && typeof n.props.hint === "string")[0]?.props.hint);
  return { r, words, under, seen, hint, unmount: () => act(() => r.unmount()) };
}

test("general: the closed fold says reports are public again once the picked workspace is gone, and never leaves a name out", async () => {
  const says = async (view: { workspaceId: string | null; title: string | null; available: boolean }) => {
    rpc.reply = () => ({ ...view, workspaces: [] });
    const d = await drawn(createElement(ReportsRow, look));
    try { await d.seen("the fold", () => d.words().length > 0); return d.words().join(" | "); } finally { await d.unmount(); }
  };
  assert.equal(await says({ workspaceId: null, title: null, available: true }), "Keep my reports on this computer instead");
  assert.equal(await says({ workspaceId: "ws-1", title: "Garden", available: true }), "Reports go to Garden | 1 changed");
  assert.equal(await says({ workspaceId: "ws-1", title: null, available: true }), "Reports go to that workspace | 1 changed");
  assert.equal(await says({ workspaceId: "ws-1", title: "Garden", available: false }), "Garden isn't followed any more, so reports become public GitHub issues. Pick another workspace.");
  assert.equal(await says({ workspaceId: "ws-1", title: null, available: false }), "The workspace you picked isn't followed any more, so reports become public GitHub issues. Pick another workspace.");
});

const HOST = { online: true, assistant: false, followUp: true, version: "2.9.0", seenAt: 1, state: "Up to date", behind: false };
const updates = (hosts: string[]) => updatesViewSchema.parse({
  version: "2.9.0", installKind: "npm", mode: "notify", channel: "stable", channels: { stable: "2.9.0", beta: null }, checkedAt: Date.now() - 5 * 60_000, nextCheckAt: null, registryError: null,
  phase: { kind: "current" }, pendingNotes: [], history: [], notice: null,
  hosts: hosts.length ? { at: 1, target: "2.9.0", hosts: hosts.map((label, i) => ({ ...HOST, id: `h${i}`, label, here: i === 0 })) } : null,
});

test("general: with two hosts Versions and What's new say they are every host's, and the Hosts card names all three rows as drawn", async () => {
  writeOpen("updates.more", true);
  try {
    for (const hosts of [[], ["dev-box", "laptop"]]) {
      rpc.reply = () => updates(hosts);
      const d = await drawn(createElement(UpdatesSections, { ...look, hostLabel: "dev-box" }));
      try {
        await d.seen("the fold's rows", () => d.r.root.findAll(n => n.props.label === "Versions").length > 0);
        for (const label of ["Versions", "Show What's new after updates"]) assert.equal(/The same on every host\.$/.test(d.hint(label)), hosts.length > 1, `${label}: ${d.hint(label)}`);
        const drawnMode = d.r.root.findAll(n => n.props.label === english("settings.hosts.modeEvery")).length > 0;
        assert.equal(drawnMode, hosts.length > 1);
      } finally { await d.unmount(); }
    }
    const footer = english("settings.hosts.footer");
    for (const name of [english("settings.hosts.modeEvery"), english("settings.updates.versions"), "Show What's new"]) assert.ok(footer.includes(name), `${name}: ${footer}`);
    assert.ok(!footer.includes("When a new version is out"), "the row's name with one host");
  } finally { writeOpen("updates.more", false); }
});

test("general: a screen reader hears the version's state change, not the clock beside it", async () => {
  rpc.reply = () => updates([]);
  const d = await drawn(createElement(UpdatesSections, look));
  try {
    await d.seen("the status", () => d.words().some(w => w.startsWith("Checked ")));
    const live = d.r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityLiveRegion === "polite");
    assert.equal(live.length, 1);
    const heard = d.under(live[0]!);
    assert.ok(heard.length >= 1 && heard.every(w => !w.startsWith("Checked ")), heard.join(" | "));
    assert.ok(d.words().includes("Checked 5m ago."), d.words().join(" | "));
  } finally { await d.unmount(); }
});

test("general: the keys' heading names only what is under it", async () => {
  settingsHost.set({ status: "ready", revision: "1", values: displayPreferences.schema.parse({}), saving: false, saveError: null, save: async () => true });
  const { Platform } = await import("react-native"), was = Platform.OS;
  Platform.OS = "web";
  const d = await drawn(createElement(LanguageAndKeys, look));
  try {
    const titles = d.r.root.findAll(n => typeof n.props.title === "string").map(n => n.props.title as string);
    assert.ok(titles.includes("Keys") && !titles.includes("Language and keys"), titles.join(" | "));
  } finally { await d.unmount(); Platform.OS = was; }
});

test("docs/data-access.md opens with what setup says Follow-up adds, word for word", () => {
  const doc = readFileSync(new URL("../docs/data-access.md", import.meta.url), "utf8");
  const first = doc.split("\n## ")[1]!;
  for (const { title, line } of ADDS) assert.ok(first.includes(`- **${title}.** ${line}`), title);
});
