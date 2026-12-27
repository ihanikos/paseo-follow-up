// The card a settings page's rows stand in (docs/settings.md#rows), drawn under the phone's native stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered } from "./support/render";

const { RowsCard } = await import("../client/settings-rows");
const NONE = "Nothing yet. What you set up below moves up here.";

test("a card whose rows draw nothing says so, only while that is known and so", async () => {
  let r!: Rendered;
  const draw = (none?: string | null) => createElement(RowsCard, { theme, none, children: null });
  const shows = () => r.root.findAll(n => n.props.children === NONE).length > 0;
  const laid = (height: number) => act(() => r.root.findAll(n => typeof n.props.onLayout === "function")[0]!.props.onLayout({ nativeEvent: { layout: { height } } }));
  await act(() => { r = create(draw(null)); });
  try {
    await laid(0);
    assert.ok(!shows(), "not before the first read");
    await act(() => { r.update(draw(NONE)); });
    assert.ok(shows(), "nothing connected");
    await laid(71);
    assert.ok(!shows(), "a row moved up");
    await act(() => { r.update(draw()); });
    assert.equal(r.root.findAll(n => typeof n.props.onLayout === "function").length, 0, "a card that always has rows measures nothing");
  } finally { await act(() => r.unmount()); }
});
