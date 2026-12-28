import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { WEEKDAYS, clockFor } from "../shared/linear-queue";
import { applyQueueChange, emptyMorningBrief, type BriefSettingsView, type QueueChange } from "../shared/morning-brief";
import { until } from "./support/until";

/**
 * a-click-draws-in-its-frame (invariant 1143): the days saved are the days shown. "The zone's usual week" is saved as
 * null, which only means the same days once the zone itself is known (PR #1182's review: Sun-Thu picked while the
 * automatic zone was being saved went out as null, and came back Mon-Fri).
 */
const { QueryClientProvider } = await import("@tanstack/react-query");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: unknown } };
const { WhenRows, briefSettingsKey, useBriefSettings } = await import("../client/morning-brief-settings");
/** The fold's rows as Connections draws them: from the settings' own read. */
const When = () => { const view = useBriefSettings(true).data; return view ? createElement(WhenRows, { theme, compact: false, view }) : null; };
const DEVICE = "UTC"; const SUN_THU = ["Sun", "Mon", "Tue", "Wed", "Thu"];
const tick = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); });

async function whenSection(start: QueueChange) {
  let queue = applyQueueChange(emptyMorningBrief().queue, start);
  const view = (): BriefSettingsView => ({ queue, clock: { ...clockFor(queue, DEVICE), zoneFrom: queue.timeZone ? "setting" : "device" },
    plan: { mode: "off", link: null, linkAt: null, replaceWhenNewer: false, env: null, found: null, previous: null, sources: [], unmoved: [], importedAt: null, url: null, source: null, read: null } as never });
  const writes: { input: QueueChange; land: () => Promise<void>; refuse: () => Promise<void> }[] = [];
  const prior = rpc.reply;
  rpc.reply = ((name: string, input: QueueChange) => {
    if (name === "follow.brief-settings") return view();
    if (name !== "follow.set-brief-settings") return new Promise(() => {});
    return new Promise((res, rej) => writes.push({ input,
      land: async () => { queue = applyQueueChange(queue, input); res(view()); await tick(); }, refuse: async () => { rej(new Error("offline")); await tick(); } }));
  });
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(briefSettingsKey, view());
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(When, null))); });
  await tick();
  const chip = (day: string) => { const [c] = r.root.findAll(n => n.props.accessibilityRole === "checkbox" && n.props.accessibilityLabel === day); assert.ok(c, `the ${day} chip`); return c!; };
  const days = () => WEEKDAYS.filter(d => chip(d).props.accessibilityState.checked);
  return { writes, week: () => clockFor(queue, DEVICE).workdays,
    /** The chips end on these days: the last reply can draw a turn after it lands. */
    shows: async (want: string[]) => { await until(async () => { await tick(); return days().join() === want.join(); }, `the days ${want.join(", ")}`); },
    press: async (day: string) => { await act(async () => { chip(day).props.onPress(); }); await tick(); },
    zone: async (z: string) => {
      const field = () => r.root.findAll(n => n.props.accessibilityLabel === "Time zone" && typeof n.props.onChangeText === "function")[0]!;
      await act(async () => { field().props.onChangeText(z); }); await act(async () => { field().props.onSubmitEditing(); }); await tick(); },
    done: async () => { await act(async () => { r.unmount(); }); client.clear(); rpc.reply = prior; } };
}

test("a-click-draws-in-its-frame: workdays picked while the automatic zone is being saved stay the days picked", async () => {
  const h = await whenSection({ timeZone: "Asia/Jerusalem", workdays: ["Sun", "Mon", "Tue", "Wed"] });
  try {
    await h.zone(""); assert.deepEqual(h.writes.map(w => w.input), [{ timeZone: null }]);
    await h.press("Thu"); await h.shows(SUN_THU);
    for (const w of [...h.writes]) await w.land();
    assert.deepEqual(h.week(), SUN_THU, "never null: that would be the new zone's Mon-Fri");
    await h.shows(SUN_THU);
  } finally { await h.done(); }
});

test("a-click-draws-in-its-frame: workdays picked while a named zone is being saved survive its refusal", async () => {
  const h = await whenSection({ timeZone: "Asia/Jerusalem", workdays: ["Mon", "Tue", "Wed", "Thu"] });
  try {
    await h.zone("Europe/Paris"); await h.press("Fri");
    const picked = ["Mon", "Tue", "Wed", "Thu", "Fri"]; await h.shows(picked);
    await h.writes[0]!.refuse(); await h.writes[1]!.land();
    assert.deepEqual(h.week(), picked, "not Jerusalem's Sun-Thu");
    await h.shows(picked);
  } finally { await h.done(); }
});

test("a-click-draws-in-its-frame: with the zone settled, its usual week is still saved as following the zone", async () => {
  const h = await whenSection({ timeZone: "Asia/Jerusalem", workdays: ["Sun", "Mon", "Tue", "Wed"] });
  try {
    await h.press("Thu"); assert.deepEqual(h.writes.map(w => w.input), [{ workdays: null }]);
    await h.writes[0]!.land(); await h.shows(SUN_THU);
  } finally { await h.done(); }
});
