// The Activity card's last line, "All of Follow-up's activity", lines up with the card's other rows and never touches
// its edge. 2026-12-25: it had room above and none beside or below, so on a phone it sat on the card's border.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { bigHistory } from "./support/big-history";
import { boundHistory, activityPage } from "../shared/history";
import { workspaceSchema } from "../shared/model";
import { act, create, createElement, theme, type Rendered } from "./support/render";

const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };
const { ActivityCard } = await import("../client/questions");
const { setOpenActivity } = await import("../client/activity-link");

const stored = workspaceSchema.parse(bigHistory()); const workspace = boundHistory(stored);
rpc.reply = (name, input) => name === "follow.activity" ? { ...activityPage(stored, input as never), error: null } : {};

for (const [name, compact, gutter] of [["phone", true, 14], ["desktop", false, 12]] as const) {
  test(`${name}: the link to all activity keeps the card's gutter`, async t => {
    const opened: unknown[] = []; setOpenActivity(s => opened.push(s)); t.after(() => setOpenActivity(null as never));
    const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
    let r!: Rendered;
    await act(() => { r = create(createElement(QueryClientProvider, { client }, createElement(ActivityCard, { workspace, theme, compact, now: Date.parse("2026-01-03T00:00:00Z"), open: () => false, toggle() {}, onOpenQuestion() {} }))); });
    t.after(() => r.unmount());
    const link = r.root.findAll(n => n.type === "Pressable" && n.props.accessibilityRole === "link").at(-1);
    assert.ok(link, "the card links to all activity");
    const s = link.props.style({ pressed: false }) as { paddingHorizontal?: number; paddingVertical?: number; minHeight?: number };
    assert.equal(s.paddingHorizontal, gutter, "beside it");
    assert.ok((s.paddingVertical ?? 0) >= 8, "below it as above it");
    if (compact) assert.ok((s.minHeight ?? 0) >= 44, "a finger's height on a phone");
    await act(() => { link.props.onPress(); }); assert.deepEqual(opened, ["did"]);
  });
}
