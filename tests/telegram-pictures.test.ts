import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { asItWent, asReadThere, cardAlbum, loadPictures, PHOTO_BYTES } from "../server/telegram-pictures";
import { tempDir } from "./support/store-temp-dir";

// telegram_send's images (1077, #1076): a path in the sender's folder, or a card picture by its hash. Invented files.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

test("pictures (1077, #1076): paths read inside the sender's folder, card hashes from the cards media store; anything else is named, never thrown", async t => {
  const root = await tempDir(t, "tg-pic-");
  const work = join(root, "work");
  const media = join(root, "cards-media");
  await mkdir(join(work, "icons"), { recursive: true }); await mkdir(media);
  await writeFile(join(work, "icons", "round.png"), PNG);
  await writeFile(join(work, "notes.txt"), "not a picture");
  await writeFile(join(root, "outside.png"), PNG);
  await symlink(join(root, "outside.png"), join(work, "escape.png"));
  await writeFile(join(media, "ab12.jpg"), JPEG);
  const cardFile = async (hash: string) => hash === "ab12" ? { path: join(media, "ab12.jpg"), name: "square.jpg" } : null;

  const got = await loadPictures([
    { path: "icons/round.png", caption: "A: round" },
    { hash: "ab12", caption: "B: square" },
    { path: "notes.txt" },
    { path: "escape.png" },
    { path: "gone.png" },
    { hash: "ffff" },
  ], { root: work, cardFile });
  assert.equal(got.length, 6);
  assert.deepEqual(got[0], { bytes: new Uint8Array(PNG), name: "round.png", mime: "image/png", caption: "A: round" });
  assert.deepEqual(got[1], { bytes: new Uint8Array(JPEG), name: "square.jpg", mime: "image/jpeg", caption: "B: square" });
  assert.match((got[2] as { missing: string }).missing, /notes\.txt isn't a PNG, JPEG, GIF or WebP picture/);
  assert.match((got[3] as { missing: string }).missing, /escape\.png is outside your folder/);
  assert.match((got[4] as { missing: string }).missing, /gone\.png: no such file/);
  assert.match((got[5] as { missing: string }).missing, /ffff isn't a picture on any card/);

  // No folder (the Assistant): only card pictures.
  const assistant = await loadPictures([{ path: "icons/round.png" }, { hash: "ab12" }], { root: null, cardFile });
  assert.match((assistant[0] as { missing: string }).missing, /pass a card picture's hash instead/);
  assert.equal((assistant[1] as { mime: string }).mime, "image/jpeg");
});

test("pictures (1077, #1076): a picture over Telegram's 10 MB photo limit is named, not uploaded", async t => {
  const root = await tempDir(t, "tg-pic-big-");
  const big = new Uint8Array(PHOTO_BYTES + 1); big.set(PNG);
  await writeFile(join(root, "huge.png"), big);
  const [got] = await loadPictures([{ path: "huge.png" }], { root, cardFile: async () => null });
  assert.match((got as { missing: string }).missing, /huge\.png is over 10 MB/);
});

test("pictures (1077, #1076): a card's images make one album, in order, captioned; pairs are two; videos and missing left out; past the limit counted", () => {
  const img = (hash: string) => ({ hash, mime: "image/png", bytes: 10, name: `${hash}.png` });
  const card = { blocks: [
    { type: "text", id: "b1", text: "Pick one" },
    { type: "media", id: "b2", items: [
      { src: img("aa01"), label: "A", caption: "round <corners>" },
      { src: img("aa03"), before: img("aa02"), label: "B", caption: "square" },
      { src: { hash: "vv01", mime: "video/mp4", bytes: 10 }, label: "demo" },
      { src: { missing: "gone.png: no such file", name: "gone.png" }, label: "C" },
      { src: img("aa04") },
    ] },
  ] };
  const { pictures, left } = cardAlbum(card, 10);
  assert.deepEqual(pictures, [
    { hash: "aa01", caption: "<b>A</b>: round &lt;corners&gt;" },
    { hash: "aa02", caption: "<b>B</b> before: square" },
    { hash: "aa03", caption: "<b>B</b> after" },
    { hash: "aa04" },
  ]);
  assert.equal(left, 0);
  const many = { blocks: [{ type: "media", items: Array.from({ length: 12 }, (_, i) => ({ src: img(`bb${i}`) })) }] };
  const cut = cardAlbum(many, 10);
  assert.equal(cut.pictures.length, 10);
  assert.equal(cut.left, 2);
  assert.deepEqual(cardAlbum({ blocks: [{ type: "table" }] }, 10), { pictures: [], left: 0 });
});

test("pictures (1077, #1076): one picture failing to read is named; the others still go (a folder where a file was, a card copy that can't open)", async t => {
  const root = await tempDir(t, "tg-pic-each-");
  await writeFile(join(root, "round.png"), PNG);
  await mkdir(join(root, "now-a-folder.png"));
  const cardFile = async (hash: string) => { if (hash === "dead") throw new Error("cards store unreadable"); return null; };
  const got = await loadPictures([{ path: "round.png" }, { path: "now-a-folder.png", caption: "B: keep me" }, { hash: "dead", caption: "C" }], { root, cardFile });
  assert.equal(got.length, 3);
  assert.ok("bytes" in got[0], "the readable one still goes");
  assert.ok("missing" in got[1] && got[1].caption === "B: keep me", "named, its caption kept");
  assert.ok("missing" in got[2] && got[2].caption === "C");
});

test("pictures (1077, #1076): a card's before image goes even when its after is missing", () => {
  const img = (hash: string) => ({ hash, mime: "image/png", bytes: 10, name: `${hash}.png` });
  const card = { blocks: [{ type: "media", id: "b1", items: [{ src: { missing: "after.png: no such file", name: "after.png" }, before: img("bb01"), label: "Header", caption: "old look" }] }] };
  assert.deepEqual(cardAlbum(card, 10).pictures, [{ hash: "bb01", caption: "<b>Header</b> before: old look" }]);
});

test("what the sender is shown of a message is what went: the pictures that arrived, and the note about the others", async () => {
  const pictures = [{ bytes: Buffer.from("x"), name: "round.png", mime: "image/png", caption: "<b>A</b>" }, { missing: "gone.png can't be read", name: "gone.png" }], note = "(1 picture couldn't be sent: gone.png can't be read)";
  const outgoing = async (t: string) => t.replaceAll("Hello", "[hidden]");
  assert.deepEqual(await asReadThere(outgoing, "<i>Hello</i>", pictures), ["[hidden]", "A", "(1 picture)", note], "before it goes");
  assert.deepEqual(asItWent({ read: { text: "<i>[hidden]</i>", captions: ["<b>A</b>"] }, pictures: 0, notes: ["(2 pictures couldn't be sent: too large)"] }), ["[hidden]", "A", "(2 pictures couldn't be sent: too large)"], "Telegram refused them");
  assert.deepEqual(asItWent({ read: { text: "Hi" } }), ["Hi"]);
  assert.deepEqual(asItWent({ read: { text: "", captions: ["A &lt; B"] }, pictures: 1 }), ["A < B", "(1 picture)"], "pictures alone");
  assert.equal(await asReadThere(async () => null, "Hi", pictures), null, "held back");
});
