// closed-notes-stay-closed. 2026-12-23: with Follow-up on a laptop and on a VM, What's new came back on every workspace
// opened. "Seen" was one mark per device that each host set to its own version, so the older host lowered it and the
// newer one opened the same notes again. Each host's copy of Follow-up is its own module on one page. Fixtures are fictional.
import test from "node:test";
import assert from "node:assert/strict";
import { Fragment } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme } from "./support/render";
import { LAST_SEEN_KEY, NOTES_SEEN_KEY, parseChangelog, quietRelease, whatsNew, type ReleaseNotesView } from "../shared/changelog";
import { compareVersions } from "../shared/version";

const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };
const nav = await import("../shared/settings-nav");
const { onboardingKey, releaseNotesKey } = await import("../client/install-scope");
type Gate = typeof import("../client/release-notes");
const laptop = await import("../client/release-notes");
const vm = await import("../client/release-notes.tsx?host=vm" as string) as Gate;

const STABLES = ["4.2.0", "4.1.1", "4.1.0", "4.0.0"];
const notes = parseChangelog(STABLES.map(v => `## ${v} (2031-04-02)\n\n- Note for ${v}.`).join("\n\n"));
const view = (version: string, previous: string | null = "4.0.0"): ReleaseNotesView => ({ version, name: "Follow-up", installKind: "npm", previous, updatedAt: null, hostSeen: null, enable_whats_new: true, notes: notes.filter(n => compareVersions(n.version, version) <= 0), releases: null });
const settled = { install: "existing", status: "done", step: "connect", show: false, offer: false, holdsAutoSends: false, closed: false, reopened: false };

type Mem = Map<string, string>;
const storage = (data: Mem) => ({ getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, String(v)); }, removeItem: (k: string) => { data.delete(k); }, key: (i: number) => [...data.keys()][i] ?? null, get length() { return data.size; } });
/** A browser: its storage lives through reloads; a reload is a new page. */
const device = (data: Mem = new Map()) => {
  // Another device: this process's cache of the last one's view state goes too.
  delete (globalThis as { localStorage?: unknown }).localStorage;
  for (const key of [LAST_SEEN_KEY, NOTES_SEEN_KEY]) nav.localViewStorage.set(key, undefined as never);
  (globalThis as { localStorage?: unknown }).localStorage = storage(data); nav.setDeviceBackend(null); nav.setViewStatus("none"); reload(); return data; };
const reload = () => { delete (globalThis as Record<symbol, unknown>)[Symbol.for("paseo-follow-up.whats-new")]; };
/** What a host still on a version from before this fix does on every visit. */
const olderHostVisits = (data: Mem, version: string) => { data.set(LAST_SEEN_KEY, version); };

type Host = { copy: Gate; view: ReleaseNotesView; surface?: string };
/** Pages still open: a failed test leaves none behind (two hosts' leftovers would fight over the mark for good). */
const pages = new Set<{ unmount(): void }>();
test.afterEach(async () => { await act(async () => { for (const p of pages) p.unmount(); }); pages.clear(); });
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
async function open(...hosts: Host[]) {
  rpc.reply = () => new Promise(() => undefined);
  const gates = hosts.map((h, i) => {
    const client = testQueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(releaseNotesKey, h.view); client.setQueryData(onboardingKey, settled);
    return createElement(QueryClientProvider, { client, key: i }, createElement(h.copy.WhatsNewGate, { surface: h.surface ?? "home", theme, compact: true }));
  });
  let r!: ReturnType<typeof create>;
  const orig = console.error; console.error = () => {};
  try { await act(async () => { r = create(createElement(Fragment, null, ...gates)); }); await tick(); } finally { console.error = orig; }
  pages.add(r);
  const sheets = () => r.root.findAll(n => typeof n.props?.title === "string" && n.props.title.startsWith("What's new") && n.props.open === true && typeof n.props.onOpenChange === "function");
  return { count: () => sheets().length, close: async () => { await act(async () => { sheets()[0]!.props.onOpenChange(false); }); await tick(); }, leave: () => act(async () => { pages.delete(r); r.unmount(); }) };
}
/** One visit to one host: whether What's new opened; it is closed when it did. */
async function visit(host: Host) { const p = await open(host); const shown = p.count(); if (shown) await p.close(); assert.equal(p.count(), 0); await p.leave(); return shown; }

test("closed-notes-stay-closed: closed on one host, they stay closed whichever host shows next, in any order", async () => {
  const data = device();
  const a = { copy: laptop, view: view("4.1.1") }, b = { copy: vm, view: view("4.0.0", "4.0.0") };
  assert.equal(await visit(a), 1, "the update's notes, once");
  for (let i = 0; i < 3; i++) { assert.equal(await visit(b), 0); reload(); assert.equal(await visit(a), 0, `round ${i}`); }
  assert.equal(data.get(NOTES_SEEN_KEY), "4.1.1", "the mark never went back");
});

test("closed-notes-stay-closed: a host still on an older Follow-up can't bring them back", async () => {
  const data = device(new Map([[LAST_SEEN_KEY, "4.0.0"]]));
  const a = { copy: laptop, view: view("4.1.1") };
  assert.equal(await visit(a), 1);
  for (let i = 0; i < 3; i++) { olderHostVisits(data, "4.0.0"); reload(); assert.equal(await visit(a), 0, `round ${i}`); }
  olderHostVisits(data, "4.0.0"); reload();
  assert.equal(await visit({ copy: laptop, view: view("4.2.0", "4.1.1") }), 1, "the next update still shows");
});

test("closed-notes-stay-closed: what a device closed before this version stays closed", async () => {
  device(new Map([[LAST_SEEN_KEY, "4.1.1"]]));
  assert.equal(await visit({ copy: laptop, view: view("4.1.1") }), 0);
});

test("closed-notes-stay-closed: both hosts on one page open one window, and closing it closes it for both", async () => {
  device();
  const p = await open({ copy: laptop, view: view("4.1.1") }, { copy: vm, view: view("4.1.1") }, { copy: vm, view: view("4.1.1"), surface: "sidebar" });
  assert.equal(p.count(), 1, "one window");
  await p.close();
  assert.equal(p.count(), 0, "the other copy doesn't open it next");
  await p.leave();
});

test("closed-notes-stay-closed: a phone whose saved mark lags behind the other copy's write doesn't open them again", async () => {
  // No localStorage; each copy reads its own view of the device document, and the VM copy's never sees the write here.
  device(); delete (globalThis as { localStorage?: unknown }).localStorage;
  nav.setDeviceBackend({ get: () => null, set: () => undefined });
  try {
    const p = await open({ copy: laptop, view: view("4.1.1") }, { copy: vm, view: view("4.1.1") });
    assert.equal(p.count(), 1); await p.close(); assert.equal(p.count(), 0);
    await p.leave();
  } finally { nav.setDeviceBackend(null); nav.setViewStatus("none"); }
});

test("closed-notes-stay-closed: a beta on one host never hides a stable's notes on the other", async () => {
  const data = device();
  assert.equal(await visit({ copy: vm, view: view("4.3.0-beta.2", "4.1.0") }), 0, "a beta stays quiet");
  assert.equal(data.get(NOTES_SEEN_KEY), undefined);
  olderHostVisits(data, "4.3.0-beta.1");
  assert.equal(await visit({ copy: laptop, view: view("4.1.1", "4.1.0") }), 1, "nor does the mark an older beta left");
  assert.equal(await visit({ copy: laptop, view: view("4.1.1", "4.1.0") }), 0);
});

test("closed-notes-stay-closed: a downgrade is quiet, and the way back up shows only what is new", async () => {
  device();
  assert.equal(await visit({ copy: laptop, view: view("4.1.1") }), 1);
  assert.equal(await visit({ copy: laptop, view: view("4.0.0", null) }), 0);
  assert.equal(await visit({ copy: laptop, view: view("4.1.1", "4.0.0") }), 0, "closed before the downgrade");
  assert.equal(await visit({ copy: laptop, view: view("4.2.0", "4.1.1") }), 1);
});

test("closed-notes-stay-closed: no decision ever records a version below the mark, or a beta", () => {
  const versions = [...STABLES, "4.2.0-beta.1", "4.2.0-rc.0", "4.3.0-beta.0"];
  for (const enabled of [true, false]) for (const deviceSeen of [null, ...versions]) for (const previous of [null, ...versions]) for (const installed of versions) {
    const d = whatsNew({ installed, deviceSeen, previous, onboarding: false, enabled, notes });
    if (d.show || d.record === null) continue;
    assert.ok(!quietRelease(d.record), `${installed} over ${deviceSeen}`);
    assert.ok(!deviceSeen || compareVersions(d.record, deviceSeen) > 0, `${installed} over ${deviceSeen}`);
  }
});
