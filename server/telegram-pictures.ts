import { open } from "node:fs/promises";
import { sniffImageType } from "../shared/images";
import { resolveInside } from "./cards";
import type { TgUpload } from "./telegram-api";
import type { SentWords } from "./telegram-decisions";
import { untag } from "./telegram-html";
import { botText } from "./telegram-text";

/**
 * telegram_send's images (docs/channels.md#outbound, invariant 1077): each a path in the sender's own folder or a
 * card picture by its hash, read into bytes for an upload. A picture that can't be read is named (`missing`), never
 * thrown: the send goes on with the rest and the developer is told what didn't come (a note, never a silent drop).
 */
export type PictureInput = { path?: string; hash?: string; caption?: string };
/** A picture ready to upload, or the reason it can't be. */
export type OutPicture = (TgUpload & { caption?: string }) | { missing: string; name: string; caption?: string };

/** What the developer is told about pictures that couldn't be read; null when all could. */
export function missingNote(pictures: readonly OutPicture[]): string | null {
  const missing = pictures.flatMap(p => "missing" in p ? [p.missing] : []);
  return missing.length ? botText.picturesFailed(missing.length, missing.join("; ")) : null;
}

/** A message's lines for its sender: the words and captions without their markup, how many pictures, and the notes about the others. */
const lines = (words: readonly string[], pictures: number, notes: readonly string[]) => [...words.map(untag), ...(pictures ? [`(${pictures} ${pictures === 1 ? "picture" : "pictures"})`] : []), ...notes];

/** A message without decisions as the developer would read it (a dry run), once the line's redaction (`outgoing`) is done with it. Null: held back. */
export async function asReadThere(outgoing: (text: string, mode: "html" | "plain") => Promise<string | null>, text: string | undefined, pictures: readonly OutPicture[]): Promise<string[] | null> {
  const seen = await Promise.all([text, ...pictures.map(p => p.caption)].flatMap(t => t?.trim() ? [outgoing(t, "html")] : [])), words = seen.filter(t => t !== null);
  if (words.length < seen.length) return null;
  const note = missingNote(pictures), told = note && await outgoing(note, "plain");
  return lines(words, pictures.filter(p => "bytes" in p).length, told ? [told] : []);
}
/** One that went, from what its send says went: filtering it again could show what later rules make of it. */
export const asItWent = (went: { read: SentWords; pictures?: number; notes?: readonly string[] }) => lines([went.read.text, ...went.read.captions ?? []].filter(Boolean), went.pictures ?? 0, went.notes ?? []);

/** Telegram's limit for a photo upload. */
export const PHOTO_BYTES = 10 * 1024 * 1024;

export async function loadPictures(items: readonly PictureInput[], o: {
  /** The sender's folder; null (the Assistant) takes card pictures only. */
  root: string | null;
  /** A card picture's copy by its hash, or null when no card shows it. */
  cardFile: (hash: string) => Promise<{ path: string; name: string } | null>;
}): Promise<OutPicture[]> {
  return Promise.all(items.map(async item => {
    const caption = item.caption ? { caption: item.caption } : {};
    const label = item.path ?? item.hash ?? "picture";
    const name = label.split(/[\\/]/).pop() || label;
    const missing = (why: string): OutPicture => ({ missing: why, name, ...caption });
    // Each picture on its own: one that fails in any way (a folder where a file was, a store that won't open) is
    // named with its caption, and the others still go.
    return one().catch((error: unknown) => missing(`${label} can't be read: ${String((error as Error)?.message ?? error).slice(0, 120)}`));
    async function one(): Promise<OutPicture> {
    let abs: string;
    if (item.hash) {
      const found = await o.cardFile(item.hash);
      if (!found) return missing(`${item.hash} isn't a picture on any card`);
      abs = found.path;
      return read(abs, found.name, item.hash, caption, missing);
    }
    if (!item.path) return missing("an image needs a path or a card picture's hash");
    if (o.root === null) return missing(`${item.path}: you have no folder here; pass a card picture's hash instead`);
    const found = await resolveInside(o.root, item.path);
    if (!found.ok) return missing(found.reason.replace("outside the workspace", "outside your folder"));
    return read(found.abs, name, item.path, caption, missing);
    }
  }));
}

async function read(abs: string, name: string, label: string, caption: { caption?: string }, missing: (why: string) => OutPicture): Promise<OutPicture> {
  const handle = await open(abs, "r").catch(() => null);
  if (!handle) return missing(`${label} can't be read`);
  try {
    const { size } = await handle.stat();
    if (size > PHOTO_BYTES) return missing(`${label} is over ${PHOTO_BYTES / 1024 / 1024} MB, Telegram's limit for a picture`);
    const bytes = new Uint8Array(await handle.readFile());
    // The first bytes say what it is; its name never does.
    const mime = sniffImageType(bytes.subarray(0, 16));
    if (!mime) return missing(`${label} isn't a PNG, JPEG, GIF or WebP picture`);
    return { bytes, name, mime, ...caption };
  } finally { await handle.close(); }
}

/**
 * A card's pictures as one Telegram album (invariant 1077, issue #1076's decision cards): each image of its media
 * blocks by hash, in order, captioned with its label and caption (HTML-escaped, the label bold). A before/after
 * pair is two pictures, "before" and "after". Videos and missing files are left out; past Telegram's album limit
 * the rest are counted in `left`, so the text can say how many more the card has.
 */
export function cardAlbum(card: { blocks: readonly unknown[] }, max: number): { pictures: PictureInput[]; left: number } {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const all: PictureInput[] = [];
  type Source = { hash?: string; mime?: string };
  type Item = { src: Source; before?: Source; label?: string; caption?: string };
  const image = (s?: Source): s is Source & { hash: string } => !!s?.hash && !!s.mime && s.mime.startsWith("image/");
  const words = (label?: string, caption?: string, side?: string) => {
    const head = [label ? `<b>${esc(label)}</b>` : "", side ?? ""].filter(Boolean).join(" ");
    const out = [head, caption ? esc(caption) : ""].filter(Boolean).join(": ");
    return out ? { caption: out } : {};
  };
  for (const b of card.blocks as { type?: string; items?: Item[] }[]) {
    if (b.type !== "media") continue;
    for (const i of b.items ?? []) {
      // A before/after pair: each side on its own (one can be missing while the other is there), before first.
      const pair = !!i.before;
      if (pair && image(i.before)) all.push({ hash: i.before.hash, ...words(i.label, i.caption, "before") });
      if (image(i.src)) all.push({ hash: i.src.hash, ...words(i.label, pair && image(i.before) ? undefined : i.caption, pair ? "after" : undefined) });
    }
  }
  return { pictures: all.slice(0, max), left: Math.max(0, all.length - max) };
}

/** The pictures on the cards a question links, up to `room`; `left`: the titles of the cards with some that didn't fit. */
export function askAlbum(q: { links?: readonly { card?: string | null }[] | null }, shown: readonly { id: string; title: string; blocks: readonly unknown[] }[], room: number): { pictures: PictureInput[]; left: string[] } {
  const pictures: PictureInput[] = [], left: string[] = [];
  for (const id of new Set((q.links ?? []).flatMap(l => l.card ? [l.card] : []))) {
    const card = shown.find(c => c.id === id), album = card && cardAlbum(card, room - pictures.length);
    if (!album) continue;
    pictures.push(...album.pictures);
    if (album.left) left.push(card.title);
  }
  return { pictures, left };
}
