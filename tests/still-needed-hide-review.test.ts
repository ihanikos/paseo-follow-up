// the-still-needed-row-can-be-hidden (invariant 1165.3), #1196's review: each way back works, and every list hears of it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { DEFAULT_STILL_NEEDED } from "../shared/still-needed";
import { questionPreferences } from "../shared/questions";
import { ALERTS, settledAlerts } from "../shared/optimistic-removals";

const { rpc, settingsHost } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: unknown }; settingsHost: { set(state: unknown): void } };
const { MoreRows } = await import("../client/agents-page");
const { writeOpen } = await import("../shared/settings-nav");
writeOpen("agents.more", true);
rpc.reply = () => new Promise(() => {}); // the section's other rows keep loading

for (const [after, want] of [["never", DEFAULT_STILL_NEEDED], ["30d", "30d"]] as const)
  test(`Show now with the period at ${after} brings the row back`, async t => {
    const saves: Record<string, unknown>[] = [];
    const values = questionPreferences.schema.parse({ mode: "stop", still_needed_after: after, still_needed_hidden_until: new Date(Date.now() + 86_400_000).toISOString() });
    const questions = { status: "ready", values, revision: "1", saving: false, save: async (next: Record<string, unknown>) => { saves.push(next); return true; } };
    settingsHost.set(questions);
    const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); let r!: Rendered;
    await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(MoreRows, { theme, compact: false, data: { workspaces: [] }, change: {}, questions } as never))); });
    t.after(async () => { await act(async () => r.unmount()); client.clear(); settingsHost.set({ data: undefined }); });
    const [show] = r.root.findAll(n => n.props.actionLabel === "Show now"); assert.ok(show);
    await act(async () => { show!.props.onPress(); });
    assert.deepEqual(saves, [{ ...values, still_needed_after: want, still_needed_hidden_until: null }]);
  });

test("a list that never had the row doesn't end its hide; the list that had it does", () => {
  const row = { source: "follow-up", key: "still-needed" }, other = { source: "x", key: "y" };
  const key = `${ALERTS}/follow-up/still-needed`; const pending = { [key]: { at: 1 } };
  assert.deepEqual(settledAlerts([other], pending, []), [], "another host's list changed while the hide was being saved");
  assert.deepEqual(settledAlerts([row, other], pending, [row]), []);
  assert.deepEqual(settledAlerts([other], pending, [row]), [key], "the worker's list let it go");
  assert.deepEqual(settledAlerts([row], { [key]: { at: 1, restore: {}, confirmed: true } }, []), [key], "an Undo's row is back");
});

test("any save of the questions document refreshes open Homes and tells the other hosts", () => {
  const src = readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.match(src, /questionSettings\.subscribe\(\(\) => \{ feeds\.home\(\); settingsTouched\(\); \}\)/, "the row's x, Settings, set_question_mode and another host's sync all write it");
});
