// an-image-in-text-is-never-its-link (AGENTS.md invariant 185). 2026-11-29, after #409: a developer message that carried
// an attached image showed `![Image](file:///tmp/paseo-attachments-<random>/<hash>.png)` as raw text in the Chat
// section, because shared/markdown.ts had no image syntax: the link rule refused the file:// source and left it all
// literal, and plain RichText printed it raw too. These check the parser, RichText (markdown mode and not) under the
// phone's rules, and the one read that draws an attachment's thumbnail: follow.attachment-image refuses every other path.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hasImage, imagesAsWords, markdownPlain, parseInline, parseMarkdown } from "../shared/markdown";
import { attachmentImagePath, MAX_IMAGE_BYTES, NOT_AN_ATTACHMENT } from "../shared/images";
import { readAttachmentImage } from "../server/image-store";
// @ts-expect-error: a plain .mjs script, no types
import { installedPaseoServer, paseoPictureMarkdown } from "../scripts/paseo-picture.mjs";
import { rm, fileTempDir } from "./support/store-temp-dir";
import { act, create, createElement } from "./support/render";

const HASH = "a".repeat(64);
// Paseo's own forms (packages/server/src/server/agent/providers/provider-image-output.test.ts).
const PASEO_FORMS = [
  `/home/me/.paseo/paseo-attachments/${HASH}.png`,
  `/tmp/paseo-attachments/${HASH}.png`,
  `/tmp/paseo-attachments-a1B2c3/${HASH}.png`,
  `/tmp/paseo-attachments/user-1000/${HASH}.png`,
  `/var/folders/x/paseo-attachments/${HASH}.webp`,
  `file:///tmp/paseo-attachments-xY12zq/${HASH}.png`,
  `file:///C:/Users/me/AppData/Local/Temp/paseo-attachments/${HASH}.png`,
  `C:\\Users\\me\\AppData\\Local\\Temp\\paseo-attachments\\${HASH}.png`,
];

// ---------- the parser ----------

test("an image is a span for any source: its alt with the source, never the raw link", () => {
  const msg = `Here is the bug ![Image](file:///tmp/paseo-attachments-xY12zq/${HASH}.png) on checkout.`;
  assert.deepEqual(parseInline(msg), [{ text: "Here is the bug " }, { text: "Image", image: `file:///tmp/paseo-attachments-xY12zq/${HASH}.png` }, { text: " on checkout." }]);
  assert.deepEqual(parseInline("![](https://example.com/a(1).png \"t\")"), [{ text: "Image", image: "https://example.com/a(1).png" }], "no alt reads Image; a title is dropped");
  // Paseo escapes a Windows path's backslashes and a ) in the source.
  assert.deepEqual(parseInline(`![shot](C:\\\\Temp\\\\paseo-attachments\\\\${HASH}.png)`), [{ text: "shot", image: `C:\\Temp\\paseo-attachments\\${HASH}.png` }]);
  assert.deepEqual(parseInline("\\![not](an-image.png)"), [{ text: "![not](an-image.png)" }], "an escaped ! stays text");
  assert.equal(markdownPlain(parseMarkdown(msg)), "Here is the bug Image on checkout.");
  assert.equal(imagesAsWords(msg), "Here is the bug Image on checkout.");
  assert.ok(hasImage(msg) && !hasImage("a ![b] c") && !hasImage("\\![x](y)"));
  const [list] = parseMarkdown("- see ![Image](/tmp/x.png)\n  and more") as { kind: "list"; items: { spans: { image?: string }[] }[] }[];
  assert.ok(list!.items[0]!.spans.some(s => s.image === "/tmp/x.png"), "a wrapped list item keeps its image");
});

test("the attachment shape: Paseo's forms only", () => {
  for (const f of PASEO_FORMS) assert.ok(attachmentImagePath(f), f);
  for (const bad of [
    "/etc/passwd", "/home/user/.ssh/id_rsa", `/tmp/paseo-attachments/${HASH}.svg`, `/tmp/paseo-attachments/notes.png`,
    `/tmp/paseo-attachments/../../etc/${HASH}.png`, `/tmp/paseo-attachments/a/b/${HASH}.png`, `/tmp/paseo-attachments/cache/${HASH}.png`, `./paseo-attachments/${HASH}.png`,
    `/tmp/not-paseo-attachments/${HASH}.png`, `file://host/share/paseo-attachments/${HASH}.png`, `https://example.com/paseo-attachments/${HASH}.png`,
    `/tmp/paseo-attachments/${HASH}.png\0.txt`, `file:///tmp/paseo-attachments/%2e%2e/${HASH}.png`,
  ]) assert.equal(attachmentImagePath(bad), null, bad);
});

// ---------- follow.attachment-image: the read ----------

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");

// Each case gets its own Paseo home and temp dir (the OS temp dir in production).
async function inPlaces(run: (at: { home: string; temp: string; /** Paseo's folder in the home. */ own: string; /** An older Paseo's in the temp dir. */ old: string; read: (src: string) => ReturnType<typeof readAttachmentImage> }) => Promise<void>) {
  const home = fileTempDir("fu-paseo-"), temp = fileTempDir("fu-temp-");
  const own = join(home, "paseo-attachments"), old = join(temp, "paseo-attachments-t3st01");
  try {
    for (const dir of [own, old]) await mkdir(dir, { mode: 0o700 }); // Paseo saves into a private folder only
    await run({ home, temp, own, old, read: src => readAttachmentImage(src, home, temp) });
  } finally { for (const dir of [home, temp]) await rm(dir, { recursive: true, force: true }); }
}
/** A picture at `path`, its folder made with it. */
const picture = async (path: string) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, PNG); return path; };
const refused = { message: NOT_AN_ATTACHMENT };

test("follow.attachment-image reads a picture where Paseo keeps it: in its home, and in the temp dir of an older Paseo", async () => {
  await inPlaces(async ({ temp, own, old, read }) => {
    for (const file of [join(own, `${HASH}.png`), join(old, `${HASH}.png`), join(temp, "paseo-attachments", "user-1000", `${HASH}.png`)]) {
      await picture(file);
      for (const src of [`file://${file}`, file]) {
        const out = await read(src);
        assert.equal(out.mimeType, "image/png");
        assert.equal(Buffer.from(out.data, "base64").compare(PNG), 0);
      }
    }
  });
});

test("a home or temp dir reached through a link still reads; one that isn't there doesn't stop the other", async () => {
  await inPlaces(async ({ home, temp, own, old, read }) => {
    const inHome = await picture(join(own, `${HASH}.png`)), inTemp = await picture(join(old, `${HASH}.png`));
    const links = fileTempDir("fu-links-"); await symlink(home, join(links, "home")); await symlink(temp, join(links, "temp"));
    for (const src of [inHome, join(links, "home", "paseo-attachments", `${HASH}.png`)]) assert.ok(await readAttachmentImage(src, join(links, "home"), join(links, "temp")));
    assert.ok(await readAttachmentImage(inTemp, join(home, "missing"), temp));
    assert.ok(await readAttachmentImage(inHome, home, join(temp, "missing")));
    assert.ok(await read(inHome));
  });
});

test("the picture the installed Paseo saves for an agent's message is one this reads", async t => {
  const server = installedPaseoServer();
  if (!server) { if (process.env.CI) assert.fail("no Paseo CLI on PATH: CI installs one before verify"); t.skip("no Paseo CLI on PATH"); return; }
  await inPlaces(async ({ home, temp, read }) => {
    const text = paseoPictureMarkdown(server, { home, temp, png: PNG });
    const src = parseInline(text).find(s => s.image)?.image;
    assert.ok(src, `Paseo's Markdown for a picture changed: ${text}`);
    const out = await read(src).catch(e => assert.fail(`Paseo keeps an agent's pictures somewhere new (${src}): re-read ${server}/agent/providers/provider-image-output.js and update server/image-store.ts. ${(e as Error).message}`));
    assert.equal(Buffer.from(out.data, "base64").compare(PNG), 0);
  });
});

test("refused: traversal", async () => {
  await inPlaces(async ({ home, temp, own, old, read }) => {
    for (const [root, folder] of [[home, own], [temp, old]] as const) {
      await picture(join(root, `${HASH}.png`));
      await assert.rejects(read(`${folder}/../${HASH}.png`), refused);
      await assert.rejects(read(`file://${folder}/%2e%2e/${HASH}.png`), refused);
    }
  });
});

test("refused: a symlink that resolves outside Paseo's folder (the file or the folder)", async () => {
  await inPlaces(async ({ home, temp, own, old, read }) => {
    const outside = fileTempDir("fu-out-");
    const secret = await picture(join(outside, `${HASH}.png`)), kept = await picture(join(home, "secrets", `${HASH}.png`));
    for (const folder of [own, old]) for (const [i, target] of [secret, kept].entries()) {
      const link = join(folder, `${"de"[i]!.repeat(64)}.png`); await symlink(target, link);
      await assert.rejects(read(link), refused, `${link} -> ${target}`);
    }
    await symlink(outside, join(temp, "paseo-attachments-linked"));
    await assert.rejects(read(join(temp, "paseo-attachments-linked", `${HASH}.png`)), refused);
    // The home's folder itself a link: to somewhere else, and to another folder of the home.
    for (const target of [outside, join(home, "secrets")]) {
      await rm(own, { recursive: true, force: true }); await symlink(target, own);
      await assert.rejects(read(join(own, `${HASH}.png`)), refused, `${own} -> ${target}`);
    }
  });
});

test("refused: a folder that only looks like Paseo's", async () => {
  await inPlaces(async ({ home, temp, own, read }) => {
    const other = fileTempDir("fu-elsewhere-");
    for (const dir of [
      join(temp, "deeper", "paseo-attachments-x1"), join(temp, "paseo-attachments", "cache"), join(temp, "not-paseo-attachments"),
      join(other, "paseo-attachments-x2"), join(other, "paseo-attachments"),
      // In the home only `paseo-attachments` itself: nothing beside it, above it or deeper, and none of the temp dir's older shapes.
      home, join(home, "paseo-attachments-x3"), join(home, "not-paseo-attachments"), join(home, "uploads"), join(own, "user-1000"), join(own, "cache"),
      join(home, "plugin-data", "paseo-attachments"), join(home, "workspaces", "acme", "paseo-attachments"), `${home}-other/paseo-attachments`,
    ]) await assert.rejects(read(await picture(join(dir, `${HASH}.png`))), refused, dir);
    await rm(`${home}-other`, { recursive: true, force: true });
    await assert.rejects(read("/etc/passwd"), refused);
  });
});

test("refused: another file of Paseo's home or of its folder", async () => {
  await inPlaces(async ({ home, own, read }) => {
    for (const file of [join(home, "config.json"), join(home, "secrets", "acme.png"), join(own, "notes.png"), join(own, `.pending-${HASH}.png`), join(own, `${"a".repeat(63)}.png`), join(own, `${"A".repeat(64)}.png`), join(own, `${HASH}.bmp`)]) {
      await assert.rejects(read(await picture(file)), refused, file);
    }
  });
});

test("refused: the wrong extension (not an image type, or not the bytes' type)", async () => {
  await inPlaces(async ({ own, old, read }) => {
    for (const folder of [own, old]) {
      for (const name of [`${HASH}.svg`, `${HASH}.txt`, HASH]) await assert.rejects(read(await picture(join(folder, name))), refused, name);
      await assert.rejects(read(await picture(join(folder, `${HASH}.gif`))), refused, "PNG bytes named .gif");
    }
  });
});

test("refused: bytes that aren't an image, or over 5 MB", async () => {
  await inPlaces(async ({ own, old, read }) => {
    for (const folder of [own, old]) {
      const file = join(folder, `${HASH}.png`);
      await writeFile(file, "#!/bin/sh\necho not an image\n");
      await assert.rejects(read(file), /Only PNG, JPEG, GIF and WebP images/);
      await writeFile(file, Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]));
      await assert.rejects(read(file), /the most is 5 MB/);
    }
  });
});

test("an attachment that isn't there any more says so", async () => {
  await inPlaces(async ({ own, old, read }) => {
    for (const folder of [own, old]) await assert.rejects(read(join(folder, `${"e".repeat(64)}.png`)), /no longer on this machine/);
  });
});

test("follow.attachment-image is wired: a contract, a handler, a parity exemption", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = (f: string) => readFile(join(import.meta.dirname, "..", f), "utf8");
  assert.match(await src("shared/contracts.ts"), /attachmentImageRpc = defineRpc\(\{ name: "follow.attachment-image"/);
  assert.match(await src("index.server.ts"), /handle\(rpc\.attachmentImageRpc, async \(\{ src \}\) => readAttachmentImage\(src, paseoHome\)\)/);
  assert.match(await src("server/agent-parity.ts"), /"follow.attachment-image": \{ exempt:/);
});

const { RichText } = await import("../client/rich-text");
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: unknown }[] };
const colors = new Proxy({}, { get: () => "#888888" }) as never;

async function render(text: string, props: Record<string, unknown> = {}) {
  let r: ReturnType<typeof create> | undefined; let error: unknown = null;
  const orig = console.error; console.error = () => {};
  try { await act(async () => { r = create(createElement(RichText, props, text)); }); await act(async () => { await new Promise(res => setTimeout(res, 0)); }); } catch (e) { error = e; } finally { console.error = orig; }
  assert.equal(error, null, `crashed: ${(error as Error)?.message}`);
  const strings: string[] = [];
  const walk = (j: unknown) => { if (typeof j === "string") strings.push(j); else if (j && typeof j === "object") { const n = j as { children?: unknown[] }; for (const c of n.children ?? []) walk(c); if (Array.isArray(j)) for (const c of j) walk(c); } };
  walk(r!.toJSON());
  return { r: r!, text: strings.join("") };
}
const msg = `The checkout bug: ![Image](file:///tmp/paseo-attachments-xY12zq/${HASH}.png) see?`;
const images = (r: Awaited<ReturnType<typeof render>>["r"]) => r.root.findAll(n => n.type === "Image");

test("every RichText draws an attachment as a thumbnail through the read, never the raw link", async () => {
  rpc.reply = (name, input) => name === "follow.attachment-image" ? { mimeType: "image/png", data: PNG.toString("base64"), input } : {};
  for (const props of [{ markdown: colors }, {}]) {
    rpcCalls.length = 0;
    const { r, text } = await render(msg, props);
    assert.ok(!text.includes("paseo-attachments") && !text.includes("!["), `${JSON.stringify(Object.keys(props))}: no raw link: ${text}`);
    assert.ok(text.includes("The checkout bug:") && text.includes("see?"), "the words around it stay");
    assert.deepEqual(rpcCalls.map(c => c.name), ["follow.attachment-image"].slice(0, rpcCalls.length), "only the attachment read");
    const imgs = images(r);
    assert.equal(imgs.length, 1, "one thumbnail");
    assert.match(String((imgs[0]!.props.source as { uri: string }).uri), /^data:image\/png;base64,/);
    assert.ok(r.root.findAll(n => n.props.accessibilityLabel === "View image" && typeof n.props.onPress === "function").length, "a thumbnail opens the viewer");
  }
});

test("a clamped or inert line, a failed read, a remote image and another path are a quiet chip", async () => {
  rpc.reply = () => { throw new Error("That image is gone."); };
  for (const [name, text, props] of [
    ["a failed read", msg.replace(HASH, "f".repeat(64)), { markdown: colors }],
    ["a two-line clamp", msg, { markdown: colors, numberOfLines: 2 }],
    ["inert", msg, { plain: true }],
    ["another local path", "see ![Image](/home/user/shot.png)", {}],
  ] as const) {
    const out = await render(text, props);
    assert.ok(!out.text.includes("![") && !out.text.includes("/home/user") && !out.text.includes("paseo-attachments"), `${name}: ${out.text}`);
    assert.ok(out.text.includes("Image"), `${name}: the chip says Image`);
    assert.equal(images(out.r).length, 0, `${name}: no thumbnail`);
  }
  rpcCalls.length = 0;
  const remote = await render("Logo: ![the new logo](https://example.com/logo.png)", { markdown: colors });
  assert.ok(remote.text.includes("the new logo") && !remote.text.includes("example.com"), "the alt text, not the URL");
  assert.equal(images(remote.r).length, 0, "a remote image is never loaded in place");
  assert.equal(rpcCalls.length, 0, "and never read through the host");
  assert.ok(remote.r.root.findAll(n => n.props.accessibilityRole === "link" && n.props.accessibilityLabel === "Open image: the new logo").length, "its chip opens it in the browser");
});

test("a clamped message with an image shows it whole, with no '…' or Show more that only stands for the image", async () => {
  const { overflows } = await import("../shared/turn-clamp");
  const short = `Here it is.\n\n![Image](file:///tmp/paseo-attachments-xY12zq/${"9".repeat(64)}.png)`;
  assert.equal(overflows(short, 4), false, "the path never counts as lines (Show more stays away)");
  rpc.reply = () => ({ mimeType: "image/png", data: PNG.toString("base64") });
  const { r, text } = await render(short, { markdown: colors, numberOfLines: 4 });
  assert.equal(images(r).length, 1, "the thumbnail is drawn");
  assert.ok(!text.includes("…"), `no cut mark: ${text}`);
});

test("an inert chip says why it shows no picture; a remote chip says it opens the browser", async () => {
  rpc.reply = () => { throw new Error("gone"); };
  const gone = await render(`Cleared: ![Image](file:///tmp/paseo-attachments-xY12zq/${"8".repeat(64)}.png)`, { markdown: colors });
  assert.ok(gone.r.root.findAll(n => typeof n.props.accessibilityLabel === "string" && /This image is no longer on this machine/.test(n.props.accessibilityLabel as string)).length, "the attachment's reason");
  const other = await render("See ![Image](/home/user/shot.png)", {});
  assert.ok(other.r.root.findAll(n => typeof n.props.accessibilityLabel === "string" && /Can't show this image here/.test(n.props.accessibilityLabel as string)).length, "another path's reason");
  const remote = await render("Logo: ![the new logo](https://example.com/logo.png)", { markdown: colors });
  assert.ok(remote.r.root.findAll(n => n.props.accessibilityHint === "Opens in your browser").length);
});
