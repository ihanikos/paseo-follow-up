import type { Forward } from "../shared/channel";

/**
 * What one Slack DM holds besides its text (invariant 1282, `nothing-sent-to-the-line-disappears`): the messages the
 * developer forwarded, and every part that can't be delivered, by name.
 *
 * Slack puts a forward in the event's `attachments` and leaves `text` empty, or puts the developer's comment there. Its
 * docs don't describe the shape; recorded events (2022 to 2024) carry `is_share: true` with `text`, `fallback`,
 * `author_name`, `channel_id`, `channel_name` or a footer, `ts`, and the original's blocks under `message_blocks`. A
 * link Slack unfurled is an attachment too, without `is_share`: a preview is one whose link is in the text, and it is
 * no forward. Any other attachment is read as a forward, or named when nothing in it can be read.
 */
type Raw = Record<string, any>;
const list = (v: unknown): Raw[] => Array.isArray(v) ? v.filter(x => x && typeof x === "object") : [];
const str = (v: unknown): string => typeof v === "string" ? v : "";

/** The most forwarded text one message brings; the rest is cut, said in the message and in the thread. */
export const FORWARD_MAX = 20_000;

/** A rich text element's words, as Slack's own `text` field writes them. */
function elementText(e: Raw): string {
  switch (e.type) {
    case "text": return str(e.text);
    case "link": return str(e.text) && e.text !== e.url ? `${e.text} (${str(e.url)})` : str(e.url);
    case "emoji": return `:${str(e.name)}:`;
    case "user": return `<@${str(e.user_id)}>`;
    case "usergroup": return `<!subteam^${str(e.usergroup_id)}>`;
    case "channel": return "<#" + str(e.channel_id) + ">";
    case "broadcast": return `@${str(e.range)}`;
    case "date": return str(e.fallback);
    case "rich_text_list": return list(e.elements).map(x => `- ${elementText(x)}`).join("\n");
    default: return list(e.elements).map(elementText).join("");
  }
}
/** Blocks as plain text: rich text, sections, headers and context lines. */
export function blocksText(blocks: unknown): string {
  return list(blocks).map(b => b.type === "rich_text" ? list(b.elements).map(elementText).join("\n")
    : [str(b.text?.text), ...list(b.fields).map(f => str(f.text)), ...(b.type === "context" ? list(b.elements).map(e => str(e.text)) : [])].filter(Boolean).join("\n")).filter(Boolean).join("\n").trim();
}
/** Pictures drawn by blocks: they carry no file, so they are named as parts of their own. */
const blockImages = (blocks: unknown): number => list(blocks).filter(b => b.type === "image").length;

const short = (name: string) => { const n = name.replace(/\s+/g, " ").trim(); return n.length > 60 ? `${n.slice(0, 57)}...` : n; };
export const isClip = (f: Raw) => str(f.mimetype).startsWith("audio/") || f.subtype === "slack_audio";
/** A file by kind and name: "an image (plan.png)". */
export function fileWords(f: Raw, forwarded = false): string {
  const type = str(f.mimetype), name = short(str(f.name) || str(f.title));
  const a = (kind: string, article: string) => forwarded ? `a forwarded ${kind}` : `${article} ${kind}`;
  if (isClip(f)) return a("voice clip", "a");
  return `${type.startsWith("image/") ? a("image", "an") : type.startsWith("video/") ? a("video", "a") : a("file", "a")}${name ? ` (${name})` : ""}`;
}

/** An address to compare, as text and as an attachment write it: escapes, scheme and what trails it aside. */
const address = (url: string) => url.replace(/&amp;/g, "&").replace(/^https?:\/\/(?:www\.)?/i, "").replace(/[).,;!?/]+$/, "");
/** Slack's preview of a link in the text: the text has the attachment's own address. */
function previews(a: Raw, text: string): boolean {
  const links = new Set((text.match(/https?:\/\/[^\s<>|]+/gi) ?? []).map(address));
  return a.is_share !== true && [a.from_url, a.original_url, a.app_unfurl_url].some(u => !!str(u) && links.has(address(u)));
}

/** Where a forwarded message was written, as far as the event says. */
function placeOf(a: Raw): string | null {
  if (str(a.channel_name)) return "#" + a.channel_name.replace(/^#/, "");
  const channel = /#\S+/.exec(str(a.footer))?.[0];
  if (channel) return channel;
  if (/^D/.test(str(a.channel_id))) return "a direct message";
  return null;
}

/** One forward, or null when nothing in it can be read. */
function forwardOf(a: Raw): Forward | null {
  const inner = [blocksText(a.blocks), ...list(a.message_blocks).map(m => blocksText(m.message?.blocks))].filter(Boolean).join("\n\n");
  // `text` can be a shortened preview, and the blocks the whole message: the longer one holds more of it.
  let text = [str(a.text).trim(), inner].reduce((x, y) => y.length > x.length ? y : x);
  // The preview line, "[<date>] <name>: <words>": the last resort, for an app's message with neither.
  if (!text && !list(a.files).length && !/no preview available/i.test(str(a.fallback))) text = str(a.fallback).trim();
  if (!text) return null;
  const at = Math.round(Number(a.ts) * 1000);
  return { by: str(a.author_name) || str(a.author_subname) || null, where: placeOf(a), at: Number.isFinite(at) && at > 0 ? at : null, text };
}

export type SlackContent = { text: string; forwards: Forward[]; /** What can't be delivered, by name. */ undelivered: string[]; /** Characters of forwarded text left out. */ cut: number };

/** The parts of a DM event. A voice clip of the developer's own is not listed: the line transcribes it (`clipOf`). */
export function slackContent(e: Raw): SlackContent {
  const typed = str(e.text).trim(), blocks = typed ? "" : blocksText(e.blocks);
  const forwards: Forward[] = [], undelivered: string[] = [];
  let left = FORWARD_MAX, cut = 0, beside = false;
  const add = (forward: Forward) => {
    const kept = forward.text.slice(0, left), over = forward.text.length - kept.length;
    left -= kept.length; cut += over;
    forwards.push({ ...forward, text: kept, ...(over ? { cut: over } : {}) });
  };
  for (const a of list(e.attachments)) {
    if (previews(a, typed || blocks)) continue;
    beside = true;
    const files = [...list(a.files), ...list(a.message_blocks).flatMap(m => list(m.message?.files))];
    const images = blockImages(a.blocks) + list(a.message_blocks).reduce((n, m) => n + blockImages(m.message?.blocks), 0) + (!files.length && str(a.image_url) ? 1 : 0);
    const seen = new Set<string>();
    for (const f of files) { const id = str(f.id); if (id && seen.has(id)) continue; seen.add(id); undelivered.push(fileWords(f, true)); }
    for (let i = 0; i < images; i++) undelivered.push("a forwarded image");
    const forward = forwardOf(a);
    if (!forward) { if (!files.length && !images) undelivered.push(a.is_share === true || a.is_msg_unfurl === true ? "a forwarded message with nothing readable in it" : "an attachment"); continue; }
    add(forward);
  }
  // Words found only in the blocks beside someone else's message may be that message's: marked, never the developer's.
  if (beside && blocks && !forwards.some(f => f.text.includes(blocks))) add({ by: null, where: null, at: null, text: blocks });
  const text = beside ? typed : typed || blocks;
  let clips = 0;
  for (const f of list(e.files)) if (!isClip(f)) undelivered.push(fileWords(f)); else if (clips++) undelivered.push("a second voice clip");
  if (!text && !forwards.length && !undelivered.length && !clips) undelivered.push("a message with nothing readable in it");
  return { text, forwards, undelivered, cut };
}
