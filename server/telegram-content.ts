import type { Forward } from "../shared/channel";
import type { TgFileInfo, TgMessage, TgOrigin, TgOtherParts } from "./telegram-api";

/**
 * What one Telegram message holds besides its words and its voice note (invariant 1282): who wrote it when it is a
 * forward, and every part that can't be delivered, by name. Telegram sends each forward, and each file of an album, as a
 * message of its own.
 */
export type ForwardOrigin = Pick<Forward, "by" | "where" | "at">;

const full = (u: { first_name?: string; last_name?: string }) => [u.first_name, u.last_name].filter(Boolean).join(" ") || null;
export function forwardOrigin(o: TgOrigin | undefined): ForwardOrigin | null {
  if (!o) return null;
  const at = Number.isFinite(o.date) && o.date > 0 ? o.date * 1000 : null;
  switch (o.type) {
    case "user": return { by: full(o.sender_user), where: null, at };
    case "hidden_user": return { by: o.sender_user_name || null, where: null, at };
    case "chat": return { by: o.author_signature ?? null, where: o.sender_chat.title ?? null, at };
    case "channel": return { by: o.author_signature ?? null, where: o.chat.title ?? null, at };
    default: return { by: null, where: null, at }; // a kind added later is still someone else's
  }
}

const fileName = (f: TgFileInfo | undefined) => { const n = (f?.file_name ?? f?.title ?? "").replace(/\s+/g, " ").trim(); return n ? ` (${n.length > 60 ? `${n.slice(0, 57)}...` : n})` : ""; };
const KINDS: readonly (readonly [keyof TgOtherParts | "photo" | "audio", string])[] = [
  ["photo", "photo"], ["video", "video"], ["animation", "GIF"], ["audio", "audio file"], ["document", "file"], ["video_note", "video message"], ["sticker", "sticker"],
  ["venue", "place"], ["location", "location"], ["contact", "contact"], ["poll", "poll"], ["dice", "dice"], ["story", "story"], ["paid_media", "paid post"], ["checklist", "checklist"],
];
/** The parts that can't be delivered, by name; an album's files are one part, said once by its first message. */
export function undeliveredParts(m: TgMessage): string[] {
  const forwarded = !!m.forward_origin;
  const a = (kind: string) => forwarded ? `a forwarded ${kind}` : `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}`;
  const out: string[] = [];
  // Only the first: a GIF is also sent as a document, and a place as a location.
  const kind = KINDS.find(([field]) => m[field] !== undefined);
  if (kind) out.push(m.media_group_id ? `the photos and files of ${a("album")}` : `${a(kind[1])}${fileName(m[kind[0]] as TgFileInfo)}`);
  if (m.external_reply) out.push("the message you replied to in another chat");
  if (!out.length && !m.voice && !(m.text ?? m.caption ?? "").trim()) out.push("a message with nothing readable in it");
  return out;
}
