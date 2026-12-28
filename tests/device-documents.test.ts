// The documents a phone has from before (client/device-document.ts): their names, versions and shapes never change, or what
// is on every phone is lost. Each is written out here as the app saved it. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement } from "./support/render";

type Definition = { id: string; scope: string; version: number; schema: { parse(v: unknown): unknown } };
const WORDS = "follow-up:written:pr-review:github.com/acme/web#7:line:src/a.ts|new|3|sha1", RECORD = "follow-up:last-known:v2:sidebar";
const ON_PHONE: Record<string, unknown> = {
  "follow-up-words": { entries: { [WORDS]: JSON.stringify({ words: "Why is this read twice?" }) } },
  "follow-up-last-known": { records: { [RECORD]: "kept by the app before" } },
  "follow-up-view": { migrated: true, entries: { "follow-up.settings.category": "agents" } },
};
const sdk = await import("./support/native/plugin-client.mjs" as string) as { settingsHost: { hook(f: unknown): void } }, asked = new Map<string, Definition>();
sdk.settingsHost.hook((d: Definition) => { asked.set(d.id, d); return { status: "ready", values: d.schema.parse(ON_PHONE[d.id]), revision: "r1", save: async () => true }; });
const { ViewSync } = await import("../client/view-store"), { readKept, forgetKept } = await import("../client/kept"), { deviceStorage, setDeviceBackend, setViewStatus } = await import("../shared/settings-nav");

test("what a phone kept before is read: words, the last sidebar and view choices", async t => {
  t.after(() => { forgetKept(); setDeviceBackend(null); setViewStatus("none"); });
  let r!: ReturnType<typeof create>; await act(async () => { r = create(createElement(ViewSync as never, {})); }); t.after(() => act(() => { r.unmount(); }));
  assert.deepEqual([...asked.values()].map(d => [d.id, d.scope, d.version]).sort(), [["follow-up-last-known", "device", 1], ["follow-up-view", "device", 1], ["follow-up-words", "device", 1]]);
  for (const [id, was] of Object.entries(ON_PHONE)) assert.deepEqual(asked.get(id)!.schema.parse(was), was, id);
  assert.deepEqual(readKept(WORDS.replace("follow-up:written:", ""), null), { words: "Why is this read twice?" });
  assert.equal((globalThis as { __followUpKeptDevice?: { records: Map<string, string> } }).__followUpKeptDevice!.records.get(RECORD), "kept by the app before");
  assert.equal(deviceStorage.get("follow-up.settings.category"), "agents");
});
