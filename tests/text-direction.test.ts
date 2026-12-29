import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";
import { createElement } from "react";
import { linesIn, readsAs } from "../shared/text-direction";

test("a-paragraph-reads-by-its-letters: the share of its letters decides, not the first one", () => {
  assert.equal(readsAs("Submit של הטופס מוכן, אפשר לעשות merge?"), "rtl");
  assert.equal(readsAs("[voice 0:12] תסתכל על הגינה"), "rtl");
  assert.equal(readsAs("مرحبا, the garden"), "rtl");
  assert.equal(readsAs("שרך is the word for a fern, and it stays an English sentence"), "ltr");
});

test("a-paragraph-reads-by-its-letters: code and paths don't outvote the words", () => {
  assert.equal(readsAs("נשמר ב-`src/client/garden/fern-list-with-a-long-name.ts`"), "rtl");
  assert.equal(readsAs("נשמר תחת ~/garden/plants/fern-list-with-a-long-name.ts"), "rtl");
});

test("a-paragraph-reads-by-its-letters: a text without Hebrew or Arabic gets no direction of ours", () => {
  for (const text of ["", "The fern is green.", "12:30", "Größe und Maß"]) assert.equal(readsAs(text), null);
});

test("a-paragraph-reads-by-its-letters: a text cut into its lines loses nothing", () => {
  for (const text of ["שלום\r\nעולם", "שלום\r", "שלום\rעולם\n", "שלום\u2028עולם", "\n\nשלום\n\n\nעולם", "שלום\n", "שלום", "\n", ""]) {
    const lines = linesIn(text);
    assert.equal(lines.join(""), text);
    assert.ok(lines.every((line, i) => line.indexOf("\n") === (i < lines.length - 1 || line.endsWith("\n") ? line.length - 1 : -1)), JSON.stringify(lines));
  }
  assert.deepEqual(linesIn("שלום\r\nעולם"), ["שלום\r\n", "עולם"]);
});

test("a-paragraph-reads-by-its-letters: a long run without a space costs no more than its length", () => {
  // Wide on purpose: in proportion to the length it takes milliseconds, with its square it took about 9 s a line.
  const run = "x".repeat(100_000), start = performance.now();
  assert.equal(readsAs(run), null);
  assert.equal(readsAs(`${run}ש`), "ltr");
  assert.equal(readsAs(`${run}/ שלום`), "rtl");
  assert.equal(readsAs(`שלום ${"`".repeat(99_999)}`), "rtl");
  assert.ok(performance.now() - start < 4000, `took ${Math.round(performance.now() - start)} ms`);
});

test("a-paragraph-reads-by-its-letters: an answer option's label and consequence start on one side, the letter stays", async () => {
  register("./support/native/hooks.mjs", import.meta.url);
  type Node = { type: unknown; props: { style?: unknown }; children: unknown[] };
  const { create, act } = await import("react-test-renderer" as string) as { create: (el: unknown) => { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void }; act: (f: () => void) => Promise<void> };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { OptionRow } = await import("../client/option-list");
  const flat = (n: Node) => Object.assign({}, ...[n.props.style].flat(Infinity as 1)) as Record<string, unknown>;
  /** The side of the label, the side of the consequence, and which way the label's row runs. */
  const drawn = async (label: string, consequence: string, hidden = false) => {
    let r!: ReturnType<typeof create>;
    await act(() => { r = create(createElement(OptionRow, { c: {} as never, letter: "A", label, consequence: hidden ? null : consequence, whole: consequence, recommended: true, selected: false, disabled: false, compact: false, onPress: () => {} })); });
    const text = (words: string) => flat(r.root.findAll(n => n.type === "Text" && n.children.includes(words))[0]!).textAlign;
    const rows = r.root.findAll(n => n.type === "View" && flat(n).flexWrap === "wrap").map(n => flat(n).flexDirection);
    const all = [text(label), hidden ? null : text(consequence), rows[0], text("A")];
    await act(() => r.unmount());
    return all;
  };
  assert.deepEqual(await drawn("לחכות למחר", "נשארה בדיקה אחת."), ["right", "right", "row-reverse", undefined]);
  assert.deepEqual(await drawn("Split", "העמוד נכנס היום, והתמונות בנפרד."), ["right", "right", "row-reverse", undefined]);
  assert.deepEqual(await drawn("למחוק", "Removes the page and its pictures."), ["left", "left", "row", undefined]);
  assert.deepEqual(await drawn("Split", "העמוד נכנס היום, והתמונות בנפרד.", true), ["right", null, "row-reverse", undefined], "hidden until a tap, on the side it opens to");
  assert.deepEqual(await drawn("Close it", "Nothing changes."), [undefined, undefined, "row", undefined], "an English option as before");
});
