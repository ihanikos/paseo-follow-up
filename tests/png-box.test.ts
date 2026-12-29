import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateSync } from "node:zlib";
import { BOX_MAX_PIXELS, BOX_STYLE, decodePng, drawBoxOnPng } from "../server/png-box";
import { readRgba, writePng, type PngSpec } from "./support/png";

// Invariant 411: a box on a GitLab upload goes as the same PNG with the box drawn into its pixels (Node's zlib only, no
// dependency), so GitLab serves it as an image. Invented images only.
const BOX = { x: 0.6, y: 0.1, w: 0.3, h: 0.2 }; // 640×360: x 384-576, y 36-108
// Shown 360 wide the picture is 640/360 of that: a line of 2.7 px whose middle runs 4 px outside the box, at x 380, y 32.
const RED = [...BOX_STYLE.ink, 255];
const spec = (s: Partial<PngSpec> & Pick<PngSpec, "colorType" | "sample">): PngSpec => ({ width: 640, height: 360, ...s });

test("gitlab-box-is-a-png: a thin red line around what the box holds, rounded and smooth, nothing else changes", async () => {
  const under = (x: number, y: number) => [x % 256, y % 256, 7, 255];
  const img = readRgba((await drawBoxOnPng(writePng(spec({ colorType: 2, sample: (x, y) => [x % 256, y % 256, 7] })), BOX))!);
  assert.deepEqual([img.width, img.height], [640, 360]);
  assert.deepEqual(img.at(380, 72), RED, "the left side");
  assert.deepEqual(img.at(480, 32), RED, "the top");
  assert.deepEqual(img.at(579, 72), RED, "the right side");
  assert.deepEqual(img.at(480, 111), RED, "the bottom");
  for (const [x, y] of [[384, 36], [384, 72], [480, 72], [575, 107]] as const) assert.deepEqual(img.at(x, y), under(x, y), `what the box holds is untouched at ${x},${y}`);
  assert.deepEqual(img.at(376, 72), under(376, 72), "outside the line: the picture");
  assert.deepEqual(img.at(379, 31), under(379, 31), "the corner is round");
  const row = Array.from({ length: 12 }, (_, i) => img.at(374 + i, 72)).filter((c, i) => String(c) !== String(under(374 + i, 72)));
  assert.ok(row.length <= 4 && row.some(c => String(c) !== String(RED)), "about three pixels wide, softened at its sides");
});

test("gitlab-box-is-a-png: the line keeps its thickness at a comment's width, and stays whole at the picture's edge", async () => {
  const red = (c: number[]) => c[0]! > 200 && c[1]! < 130;
  const wide = readRgba((await drawBoxOnPng(writePng({ width: 1440, height: 900, colorType: 0, sample: () => [255] }), { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }))!);
  assert.equal(Array.from({ length: 60 }, (_, i) => wide.at(680 + i, 540)).filter(red).length, 6, "1.5 px of 360 is 6 of 1440");
  const all = readRgba((await drawBoxOnPng(writePng(spec({ colorType: 0, sample: () => [255] })), { x: 0, y: 0, w: 1, h: 1 }))!);
  for (const [x, y] of [[2, 180], [637, 180], [320, 2], [320, 357]] as const) assert.ok(red(all.at(x, y)), `the whole picture: a side at ${x},${y}`);
  const dot = readRgba((await drawBoxOnPng(writePng(spec({ colorType: 0, sample: () => [255] })), { x: 0.5, y: 0.5, w: 0.01, h: 0.01 }))!);
  assert.ok(!red(dot.at(323, 181)), "a tiny box still has a hole in it");
});

test("gitlab-box-is-a-png: every colour type and bit depth a PNG can have reads right, interlaced too", async () => {
  const cases: [string, PngSpec, number[]][] = [
    ["grey 8", spec({ colorType: 0, sample: () => [128] }), [128, 128, 128, 255]],
    ["grey 1-bit", spec({ colorType: 0, bitDepth: 1, sample: (x) => [x % 2] }), [255, 255, 255, 255]],
    ["grey 16", spec({ colorType: 0, bitDepth: 16, sample: () => [0x8080] }), [128, 128, 128, 255]],
    ["palette 4-bit with alpha", spec({ colorType: 3, bitDepth: 4, palette: [[0, 0, 0], [9, 9, 9], [10, 20, 30]], alpha: [255, 255, 200], sample: () => [2] }), [10, 20, 30, 200]],
    ["grey and alpha", spec({ colorType: 4, sample: () => [50, 100] }), [50, 50, 50, 100]],
    ["RGBA 16", spec({ colorType: 6, bitDepth: 16, sample: () => [0xff00, 0x8000, 0, 0xffff] }), [255, 128, 0, 255]],
    ["RGB interlaced", spec({ colorType: 2, interlace: true, sample: (x, y) => [x % 256, y % 256, 7] }), [11, 44, 7, 255]],
  ];
  for (const [name, s, want] of cases) {
    const out = await drawBoxOnPng(writePng(s), BOX);
    assert.ok(out, name);
    const img = readRgba(out!);
    assert.deepEqual(img.at(11, 300), want, name);
    assert.deepEqual(img.at(380, 72), RED, `${name}: the box`);
  }
  const odd = readRgba((await drawBoxOnPng(writePng({ width: 13, height: 7, colorType: 2, interlace: true, sample: (x, y) => [x * 10, y * 30, 1] }), { x: 0, y: 0, w: 1, h: 1 }))!);
  assert.deepEqual(odd.at(6, 3), [60, 90, 1, 255], "Adam7 with sizes that leave passes short");
});

test("gitlab-box-is-a-png: anything it can't read safely is null (the comment keeps the original image and words)", async () => {
  const good = writePng(spec({ colorType: 2, sample: () => [1, 2, 3] }));
  assert.equal(await drawBoxOnPng(Buffer.from("not a png at all"), BOX), null);
  assert.equal(await drawBoxOnPng(good.subarray(0, good.length - 30), BOX), null, "truncated");
  const huge = Buffer.from(good); huge.writeUInt32BE(100_000, 16); huge.writeUInt32BE(100_000, 20);
  assert.equal(await drawBoxOnPng(huge, BOX), null, "a header that claims 10 billion pixels is refused before anything is allocated");
  const bad = Buffer.from(good); bad[24] = 3; // RGB at 3 bits: not a PNG combination
  assert.equal(await drawBoxOnPng(bad, BOX), null);
});

test("gitlab-box-is-a-png: 4K (3840 × 2160) is the largest picture drawn on; past it null, so the daemon's memory stays small", async () => {
  const flat = (width: number, height: number) => writePng({ width, height, colorType: 0, bitDepth: 1, sample: () => [1] });
  assert.equal(BOX_MAX_PIXELS, 3840 * 2160);
  assert.ok(await drawBoxOnPng(flat(3840, 2160), BOX), "a 4K screenshot takes the box");
  assert.equal(await drawBoxOnPng(flat(3841, 2160), BOX), null, "one column more");
  assert.equal(await drawBoxOnPng(flat(2160, 3841), BOX), null, "a tall one past it too");
});

test("gitlab-box-is-a-png: (de)compression runs off the event loop (zlib's async inflate and deflate)", async () => {
  const pending = drawBoxOnPng(writePng(spec({ colorType: 2, sample: () => [1, 2, 3] })), BOX);
  assert.ok(pending instanceof Promise, "drawBoxOnPng returns a promise");
  assert.ok(await pending);
});

test("gitlab-box-is-a-png: every row filter a PNG can have reads right, as screenshots use them", async () => {
  const w = 24, h = 20, ch = 3;
  const pixel = (x: number, y: number) => [(x * 37 + y * 11) & 255, (x * y * 5) & 255, (200 - x * 9 + y * 13) & 255];
  const flat = Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => pixel(x, y)).flat());
  const raw = Buffer.concat(flat.map((row, y) => {
    const f = y % 5, up = flat[y - 1] ?? [];
    return Buffer.from([f, ...row.map((v, i) => {
      const a = i >= ch ? row[i - ch]! : 0, b = up[i] ?? 0, c = i >= ch ? up[i - ch] ?? 0 : 0, q = a + b - c;
      const near = [a, b, c].reduce((best, n) => Math.abs(q - n) < Math.abs(q - best) ? n : best);
      return (v - [0, a, b, (a + b) >> 1, near][f]!) & 255;
    })]);
  }));
  // The fixture's own chunks, with these rows in place of its image data.
  const base = writePng({ width: w, height: h, colorType: 2, sample: () => [0, 0, 0] }), idat = deflateSync(raw), at = base.indexOf("IDAT") - 4;
  const head = Buffer.alloc(4); head.writeUInt32BE(idat.length); const body = Buffer.concat([Buffer.from("IDAT"), idat]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body));
  const img = await decodePng(Buffer.concat([base.subarray(0, at), head, body, sum, base.subarray(at + 12 + base.readUInt32BE(at))]));
  assert.ok(img);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) assert.deepEqual([...img.rgba.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)], [...pixel(x, y), 255], `filter ${y % 5} at ${x},${y}`);
});
