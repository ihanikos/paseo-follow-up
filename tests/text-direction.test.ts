import assert from "node:assert/strict";
import test from "node:test";
import { readsAs } from "../shared/text-direction";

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
