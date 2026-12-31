import { clipText } from "../shared/clip-text";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { jsonIfThere, NotRead, whenReadable } from "./kept-file";
import { backoffMs, channelInput, firstWords, threadPost, toldPost, type ChannelAuthor, type ChannelItem, type ChannelTarget, type ThreadContext, type ThreadPost } from "../shared/channel";
import { UnreadableVoice, type VoiceResult } from "./telegram-voice";
import type { InboundMessage, InboundPress } from "./telegram";
import { TelegramError, withRetries, worthRetry, type SendOptions, type TelegramApi, type TgPicture } from "./telegram-api";
import { LineNotes } from "./line-notes";
import { collect, failedLines, imageNames, imagesFit, inOrder, LineImages, type LineImage, type LineImagesOptions, type Picture } from "./line-images";
import type { ImageRef } from "../shared/images";
import { forwardOrigin, pictureOf, undeliveredParts, type ForwardOrigin } from "./telegram-content";
import { untag } from "./telegram-html";
import { missingNote, type OutPicture } from "./telegram-pictures";
import type { SentWords } from "./telegram-decisions";
import { botText } from "./telegram-text";

/**
 * A paired developer's messages, into Follow-up (docs/channels.md#inbound): collected, transcribed, routed, delivered
 * once.
 *
 * - **A stream of thoughts is one input.** A lone message (none in the `quietMs` before it) goes after `firstMs`
 *   (3 s). One that follows another within `quietMs` makes it a stream: they collect until it's been quiet for
 *   `quietMs`, and while a voice note is still being transcribed; then they go as ONE message, so the receiver answers
 *   once. `/send` sends what's collected now.
 * - **Acks.** Each message gets a reaction as soon as it's saved (eyes), a voice note writing-hand while it's transcribed, and thumbs-up
 *   once its batch is delivered, never before. A reaction that fails on the network goes again (backoff), and only the
 *   latest one for a message is sent. The reactions setting turns them off. A voice note's transcript comes back as a
 *   reply under it.
 * - **Commands and presses happen once (invariant 1021).** `/send`, `/to`, `/start` and a button press are marked
 *   handled before they run: a replay or a retry never runs one twice, and none is ever delivered as a message.
 * - **Everything goes to the Assistant** (invariant `everything-goes-to-the-assistant`), a reply to an agent's message too:
 *   what that agent sent is kept, and the reply brings it along. Only the developer's own `/to` sends elsewhere (buttons,
 *   or `/to <words>`), until `/to assistant`.
 * - **Nothing disappears without a word (invariant 1282).** A forwarded message goes marked as someone else's words, and is
 *   never a command or a decision's answer. A part that can't be delivered (a video, a file, an unknown kind) gets one
 *   line naming it, saved with the message and sent until Telegram takes it. An image is fetched while its batch waits
 *   (server/line-images.ts) and goes with it to the agent; one that can't be is named with why.
 * - **Nothing lost or twice.** Everything is saved to `telegram/inbound.json` before the update leaves the poller's
 *   journal: the items, each chat's target, the update ids already handled, frozen batches and the keys of delivered
 *   ones. A batch is frozen before its first try and goes again unchanged under the same key; the receiver's queue
 *   takes each key once. The state is per bot. A restart resumes transcriptions, timers and frozen batches.
 */

export type DeliverTarget = ChannelTarget;
export type TargetChoice = { agentId: string; label: string };

export type InboundOptions = {
  directory: string;
  /** The Bot API with the kept token, or null when not connected. */
  withApi: <T>(fn: (api: TelegramApi) => Promise<T>) => Promise<T | null>;
  /** A voice note's file to text (download + `server/telegram-voice.ts`). Throws `UnreadableVoice` for a bad file. */
  transcribe: (fileId: string) => Promise<VoiceResult>;
  /** One batch to its target, idempotent by `key`. */
  deliver: (target: DeliverTarget, text: string, key: string, images: ImageRef[], /** When the first of it was written. */ at: number) => Promise<{ noImages: string } | void>;
  /** Where fetched images are kept; absent, an image is named as not delivered. `deliver` answers `noImages`, who can't take them, when the words went alone. */
  images?: Pick<LineImagesOptions, "store" | "ms">;
  /** Where `/to` can send: live workspaces' main agents, best match first. */
  targets: (query?: string) => Promise<TargetChoice[]>;
  /** The connected bot's id: update and message ids are per bot, so the state is too (a new bot starts clean). */
  bot?: () => Promise<string | null>;
  /** Writes inbound.json (tests fail it); atomic by default. */
  write?: (path: string, text: string) => Promise<void>;
  /**
   * The hook every outgoing text passes through (docs/channels.md#outbound): the worker's redaction setting. Null
   * drops it. `mode` says how Telegram reads it (HTML, or plain words such as a button's label), so the rules match
   * what the developer reads (invariant 1063).
   */
  filter?: (text: string, mode: "html" | "plain") => string | null | Promise<string | null>;
  /** Whether messages get reactions (the setting); on when not given. */
  reactions?: () => Promise<boolean>;
  /** Decisions sent here (server/telegram-decisions.ts): a press on an option (`qa:`) or on what it shows (`qs:`), and a typed answer they claim (it returns what the bot says back). */
  decide?: {
    press: (chatId: number, data: string) => Promise<string | null>;
    claims: (chatId: number, replyTo: number | null, text: string) => Promise<boolean>;
    typed: (chatId: number, replyTo: number | null, text: string) => Promise<string | null>;
  };
  quietMs?: number;
  /** How soon a lone message goes (no other one in the `quietMs` before it). */
  firstMs?: number;
  /** The first wait before a failed delivery goes again (doubling to a minute). */
  retryMs?: number;
  now?: () => number;
  log?: (line: string) => void;
};

type Item = Omit<ChannelItem, "images"> & {
  updateId: number; messageId: number; state: "ready" | "transcribing" | "fetching" | "unreadable" | "failed"; target: ChannelTarget;
  /** The bot it came through (update ids are per bot): its batch's key names this bot, never one connected later. */
  bot?: string | null;
  /** Someone else wrote it: `text` is theirs, never the developer's. */
  origin?: ForwardOrigin;
  /** Its image: still to fetch (state "fetching"), then stored. */
  fetching?: Picture[]; images?: LineImage[];
  /** The words sent with a voice note (its writer's, as the note is). */
  caption?: string;
  /** A voice note: its file, failed tries, whether its transcript is in (`text`) and whether it was echoed back. */
  fileId?: string; tries?: number; heard?: boolean; echoed?: boolean; echoTries?: number;
};
/** A batch as it was first tried: a retry sends the same items under the same key. */
type Batch = { key: string; target: ChannelTarget; items: Item[]; name: string };
/**
 * `lastAt`: the latest message's arrival; `prevAt`: the one before it (a stream, when they're close). `sendNow`: a
 * `/send` came while a voice note was being transcribed; the batch goes once it's in (issue #994).
 */
type Chat = { chatId: number; name: string; items: Item[]; to: ChannelTarget | null; lastAt: number; prevAt?: number; batches?: Batch[]; sendNow?: boolean; /** The developer's newest message here: what an answer quotes. */ lastMessageId?: number };
/** An agent's message in a chat, for the reply that may quote it. */
type Post = ThreadPost & { chatId: number; messageId: number };
/** One as saved until 2.11.0-beta.4: whoever it names got the replies to it. */
type OldThread = { chatId: number; messageId: number; target: ChannelTarget };
const fromOld = ({ chatId, messageId, target }: OldThread): Post[] => target.kind === "agent" ? [{ chatId, messageId, agentId: target.agentId, label: target.label, text: null }] : [];
/** A send done under its caller's key; `part` marks one piece of a multi-part send (never what answers for the key). */
type Sent = { key: string; chatId: number; messageId: number; part?: string };
type State = { version: 1; bot?: string | null; chats: Chat[]; seen: number[]; delivered: string[]; posts: Post[]; sent: Sent[]; /** Lines about what didn't arrive, until they're sent. */ notes?: Note[]; /** Albums already named in one. */ albums?: string[] };
type Note = { key: string; chatId: number; messageId: number; text: string; bot: string | null };
/** What an agent's send did (telegram_send): sent (or already sent under that key), or dropped by the filter. */
export type ReplyResult = {
  sent: boolean; messageId: number | null; duplicate?: true; filtered?: true; plain?: true;
  /** With images: how many went, and `fallback` when one didn't (refused or unreadable; the note says which). */
  pictures?: number; fallback?: true;
  /** The notes sent about pictures that didn't go (the developer read them too). */
  notes?: string[];
  /** What went, as the filter left it: only of a send that went now. */
  read?: SentWords;
};

export const QUIET_MS = 30_000;
export const FIRST_MS = 3_000;
const SEEN_KEPT = 1000;
const DELIVERED_KEPT = 200;
/** Agents' messages kept, and how many of the newest keep every word. */
const POSTS_KEPT = 500, WHOLE_KEPT = 50;
const SENT_KEPT = 500;
const VOICE_TRIES = 4;
const ALBUMS_KEPT = 100;
const ECHO_MAX = 3_500;
const ACK = { received: "👀", transcribing: "✍", delivered: "👍" } as const;
const ASSISTANT: ChannelTarget = { kind: "assistant" };
const sameTarget = (a: ChannelTarget, b: ChannelTarget) => a.kind === b.kind && (a.kind === "assistant" || a.agentId === (b as { agentId: string }).agentId);
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Telegram's limits as the developer reads them: a caption, and a message. */
const CAPTION_MAX = 1024;
const TEXT_MAX = 4096;
/** Telegram refusing the HTML (a 400 "can't parse entities"): the same words go as plain text. */
const parseRefusal = (error: unknown) => error instanceof TelegramError && error.status === 400 && /parse entities/i.test(error.description);
/** A collected message as the receiver reads it: a forward's words in its marked block, a voice note's caption after it. */
function channelItem(i: Item): ChannelItem {
  const { at, undelivered, thread } = i, extra = { ...(undelivered ? { undelivered } : {}), ...(thread ? { thread } : {}) };
  const text = i.caption ? `${i.text}\n\n${i.caption}` : i.text;
  if (i.origin) return { kind: "text", text: "", at, ...imageNames({ images: i.images, forwards: [{ ...i.origin, text, ...(i.kind === "voice" ? { seconds: i.seconds ?? 0 } : {}) }] }), ...extra };
  return i.kind === "voice" ? { kind: "voice", text, at, seconds: i.seconds, ...extra } : { kind: "text", text, at, ...imageNames({ images: i.images }), ...extra };
}
/** Still on its way in: its batch waits. */
const busy = (i: Item) => i.state === "transcribing" || i.state === "fetching";
/** Parts joined by a blank line into messages of at most `max` shown characters; a part is never split. */
function chunk(parts: readonly string[], max: number): string[] {
  const out: string[] = [];
  for (const p of parts.flatMap(p => split(p, max))) {
    const last = out.at(-1);
    if (last !== undefined && untag(`${last}\n\n${p}`).length <= max) out[out.length - 1] = `${last}\n\n${p}`; else out.push(p);
  }
  return out;
}

/** `cut`, moved back before an entity ("&amp;") or a tag it would land inside, so each piece is still whole HTML. */
function outside(text: string, cut: number): number {
  const head = text.slice(0, cut);
  let at = cut;
  const amp = head.lastIndexOf("&");
  if (amp > head.lastIndexOf(";")) at = Math.min(at, amp);
  const lt = head.lastIndexOf("<");
  if (lt > head.lastIndexOf(">")) at = Math.min(at, lt);
  return at > 0 ? at : cut;
}

/** One part longer than a message, in pieces that fit, cut at a line or a space where it can be; no word is lost. */
function split(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (untag(rest).length > max) {
    const window = rest.slice(0, max);
    const at = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const cut = outside(rest, at > max / 2 ? at : max);
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return rest ? [...out, rest] : out;
}

export class TelegramInbound {
  private state: State | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private timers = new Map<number, ReturnType<typeof setTimeout>>();
  /** A failed delivery's retry: its own timer, so a new message's quiet time never pushes it back. */
  private retries = new Map<number, ReturnType<typeof setTimeout>>();
  private pumping: Promise<void> | null = null;
  private stopped = false;
  /** Ends an answer that waits for a file when the line stops. */
  private readonly stopping = new AbortController();
  private failures = new Map<number, number>();
  private flushing = new Map<number, Promise<unknown>>();
  private readonly retryMs: number;
  private readonly now: () => number;
  private readonly quietMs: number;
  private readonly firstMs: number;
  /** The reaction each message should end with, and whether a send of it is running (latest wins, see react). */
  private marks = new Map<string, { emoji: string | null; running: boolean }>();
  private readonly notes: LineNotes<Note>;
  private readonly pictures: LineImages | null;
  private readonly fetches = new Set<number>();
  constructor(private readonly o: InboundOptions) {
    this.now = o.now ?? Date.now;
    this.quietMs = o.quietMs ?? QUIET_MS;
    this.firstMs = Math.min(o.firstMs ?? FIRST_MS, this.quietMs);
    this.retryMs = o.retryMs ?? 5_000;
    this.pictures = o.images ? new LineImages({
      ...o.images, retryMs: this.retryMs, log: line => o.log?.(`telegram: ${line}`), final: error => !worthRetry(error),
      load: async (id, max, signal) => {
        const bytes = await o.withApi(async api => collect(api.download((await api.getFile(id, signal)).file_path ?? "", signal), max));
        if (!bytes) throw new Error("Telegram isn't connected");
        return bytes;
      },
      why: error => botText.imageFetchFailed(String((error as Error)?.message ?? error)),
    }) : null;
    this.notes = new LineNotes<Note>({
      list: async () => (await this.read()).notes ?? [], retryMs: this.retryMs, worthRetry, log: line => o.log?.(`telegram: ${line}`),
      drop: key => this.locked(async () => { const s = await this.read(); s.notes = (s.notes ?? []).filter(n => n.key !== key); await this.save(); }),
      send: async n => {
        if (((await this.locked(() => this.current())).bot ?? null) !== n.bot) return true; // another bot's chat: it goes nowhere
        const kept = (this.o.filter ? await this.o.filter(n.text, "html") : n.text) ?? botText.undeliveredPlain;
        return await this.o.withApi(api => api.sendMessage(n.chatId, kept, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_parameters: { message_id: n.messageId, allow_sending_without_reply: true } })) !== null;
      },
    });
  }

  /** Resume after a start: transcriptions in flight and every chat's timer. */
  async start(): Promise<void> {
    let s: State;
    try { s = await this.read(); } catch (error) { this.startLater(error); return; }
    if (!s.chats.some(c => c.items.some(i => i.state === "transcribing" || i.state === "fetching"))) this.unread = 0;
    for (const chat of s.chats) { if (chat.batches?.length) void this.flush(chat.chatId, false); else this.schedule(chat.chatId); }
    this.pump();
    this.fetchAll(s);
    if (s.notes?.length) this.notes.kick();
  }

  /** What was kept can't be read now: said, and started again soon (a-failed-read-is-not-nothing). */
  private startLater(error: unknown): void {
    if (this.stopped || this.restart) return;
    const wait = backoffMs(++this.unread, { min: this.retryMs, max: 60_000 });
    this.o.log?.(`telegram: ${String((error as Error)?.message ?? error)}; retrying in ${Math.round(wait / 1000)} s`);
    this.restart = setTimeout(() => { this.restart = null; void this.start(); }, wait);
    (this.restart as { unref?: () => void }).unref?.();
  }
  private restart: ReturnType<typeof setTimeout> | null = null;
  /** Failed reads in a row. A start alone doesn't end them while a clip or a picture waits: what it reads can come from memory, and only one that settles says the files can be read. */
  private unread = 0;

  stop(): void {
    this.stopped = true;
    this.stopping.abort();
    if (this.restart) clearTimeout(this.restart);
    this.restart = null;
    for (const timer of [...this.timers.values(), ...this.retries.values()]) clearTimeout(timer);
    this.timers.clear();
    this.retries.clear();
    this.notes.stop();
    this.pictures?.stop();
  }

  /** A paired developer's message (the poller's journal: a throw retries it, so everything is saved first). */
  async message(m: InboundMessage): Promise<void> {
    const text = (m.message.text ?? m.message.caption ?? "").trim();
    const voice = m.message.voice;
    const replyTo = m.message.reply_to_message?.message_id ?? null;
    // An answer to a decision sent here (a letter, or words replying to it) is that answer, not a message for an agent.
    // A forward is someone else's words: never an answer, never a command.
    const origin = forwardOrigin(m.message.forward_origin);
    const picture = this.pictures ? pictureOf(m.message) : null;
    const parts = undeliveredParts(m.message, picture);
    const decides = !voice && !origin && !picture && !!this.o.decide && await this.o.decide.claims(m.chatId, replyTo, text);
    const fresh = await this.locked(async () => {
      const s = await this.current();
      if (s.seen.includes(m.updateId)) return null;
      s.seen = [...s.seen, m.updateId].slice(-SEEN_KEPT);
      // A command is handled once (invariant 1021): saved as seen before it runs (see once). So is a decision's letter.
      const album = parts.length && m.message.media_group_id ? `${m.chatId}:${m.message.media_group_id}` : null;
      if (parts.length && !(album && s.albums?.includes(album))) {
        s.notes = [...(s.notes ?? []).filter(x => x.key !== `${m.updateId}`), { key: `${m.updateId}`, chatId: m.chatId, messageId: m.messageId, text: botText.undelivered(parts), bot: s.bot ?? null }];
        if (album) s.albums = [...(s.albums ?? []), album].slice(-ALBUMS_KEPT);
      }
      if (!voice && !origin && !picture && text.startsWith("/")) { await this.save(); return { kind: "command" as const, text }; }
      if (decides) { await this.save(); return { kind: "letter" as const, text }; }
      const chat = this.chat(s, m.chatId, m.name);
      if (!voice && !text && !picture) { await this.save(); return { kind: "nothing" as const }; }
      const reply = m.message.reply_to_message?.message_id;
      const target = chat.to ?? ASSISTANT;
      const quoted = reply === undefined ? null : this.replyTo(s, m.chatId, reply, m.message.reply_to_message?.text ?? m.message.reply_to_message?.caption ?? "");
      const bot = s.bot ?? null;
      const extra = { ...(quoted ? { thread: quoted } : {}), ...(origin ? { origin } : {}), ...(parts.length ? { undelivered: parts } : {}) };
      chat.items.push(voice
        ? { updateId: m.updateId, messageId: m.messageId, at: m.at, kind: "voice", text: "", state: "transcribing", fileId: voice.file_id, seconds: voice.duration, target, bot, ...(text ? { caption: text } : {}), ...extra }
        : { updateId: m.updateId, messageId: m.messageId, at: m.at, kind: "text", text, state: picture ? "fetching" : "ready", target, bot, ...(picture ? { fetching: [picture] } : {}), ...extra });
      chat.prevAt = chat.lastAt;
      chat.lastAt = this.now();
      // A /send kept for a transcript is over once nothing is transcribing: a message after it waits its quiet time.
      if (chat.sendNow && !chat.items.some(i => busy(i) && i.updateId !== m.updateId)) delete chat.sendNow;
      chat.lastMessageId = m.messageId;
      await this.save();
      return { kind: "item" as const, voice: !!voice };
    });
    if (!fresh) return;
    this.notes.kick();
    if (fresh.kind === "command") { await this.once(m.updateId, () => this.command(m.chatId, fresh.text)); return; }
    if (fresh.kind === "letter") {
      await this.once(m.updateId, async () => { const say = await this.o.decide!.typed(m.chatId, replyTo, fresh.text); if (say) await this.say(m.chatId, say, { reply_to_message_id: m.messageId }); });
      return;
    }
    if (fresh.kind === "nothing") return;
    void this.react(m.chatId, m.messageId, fresh.voice ? ACK.transcribing : ACK.received);
    if (fresh.voice) this.pump();
    if (picture) this.fetch(m.updateId);
    this.schedule(m.chatId);
  }

  /** A button under the bot's messages (the `/to` picker). */
  async press(p: InboundPress): Promise<void> {
    // Handled once (invariant 1021): marked before it runs, so a replay or a retry never routes twice.
    const fresh = await this.locked(async () => {
      const s = await this.current();
      if (s.seen.includes(p.updateId)) return false;
      s.seen = [...s.seen, p.updateId].slice(-SEEN_KEPT);
      await this.save();
      return true;
    });
    if (!fresh) return;
    await this.once(p.updateId, async () => {
      if (/^(?:q[as]|undo):/.test(p.data) && this.o.decide) {
        const toast = await this.o.decide.press(p.chatId, p.data);
        await this.o.withApi(api => api.answerCallbackQuery(p.id, toast ?? undefined)).catch(() => undefined);
        return;
      }
      await this.o.withApi(api => api.answerCallbackQuery(p.id)).catch(() => undefined);
      if (p.data.startsWith("to:")) await this.route(p.chatId, p.name, p.data.slice(3));
    });
  }

  /**
   * A command or a press, already saved as seen: a crash part way never runs it again. One that throws (Paseo
   * restarting, say) did nothing that counts, so it's unmarked and the poller's retry runs it.
   */
  private async once(updateId: number, run: () => Promise<void>): Promise<void> {
    try { await run(); } catch (error) {
      // `read`, not `current`: when it is the bot that can't be read, this must be unmarked all the same.
      await this.locked(async () => { const s = await this.read(); s.seen = s.seen.filter(id => id !== updateId); await this.save(); });
      throw error;
    }
  }

  /**
   * An agent's message to the developer (telegram_send, docs/channels.md#outbound): HTML, through the filter hook, at
   * most once per `key` (a repeated call returns the first send). `by`: who says it, for the Assistant when a reply quotes it. Telegram
   * refusing the HTML sends the same words as plain text instead. A failed send throws, so the caller can try again.
   *
   * Pictures (invariant 1077): one goes as a photo, 2 to 10 as one album. Their captions pass the same filter as the
   * text (one it drops drops the send). The text rides as the caption when no picture has its own and it fits;
   * otherwise it goes on its own, before pictures with their own captions or after bare ones. Nothing is cut: a
   * caption over Telegram's 1024 characters leaves its picture bare and follows as text. A picture Telegram refuses,
   * or one that couldn't be read, is named in a note after them, with the words that rode on it: never a silent drop.
   * Each part is recorded once sent, so a retry after a network failure sends only what's missing.
   */
  async reply(chatId: number, text: string, key: string, by: ChannelAuthor, replyTo: number | null = null, buttons: readonly (readonly { text: string; data: string }[])[] = [], pictures: readonly OutPicture[] = []): Promise<ReplyResult> {
    return this.locked(async () => {
      const s = await this.current();
      const done = s.sent.find(x => x.key === key && !x.part);
      if (done) return { sent: true, messageId: done.messageId, duplicate: true as const };
      // Text and captions go as HTML (parse_mode), so they are filtered as HTML; labels and notes as plain words.
      const filter = async (body: string, mode: "html" | "plain") => this.o.filter ? await this.o.filter(body, mode) : body;
      const filtered = { sent: false, messageId: null, filtered: true as const };
      const kept = text.trim() ? await filter(text, "html") : "";
      if (kept === null) return filtered;
      const captions: (string | undefined)[] = [];
      for (const p of pictures) {
        const c = p.caption?.trim() ? await filter(p.caption, "html") : undefined;
        if (c === null) return filtered;
        captions.push(c);
      }
      // Quoting the developer's message it answers; sent anyway if that message is gone.
      const quote = replyTo !== null ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {};
      const rows = await this.keyboard(buttons);
      const markup = rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
      const read: SentWords = { text: kept, captions: captions.filter(c => !!c) as string[], labels: rows.flat().map(b => ({ text: b.text, data: b.callback_data })) };
      const ids: number[] = [];
      let plain = false;
      /**
       * One part, once: one recorded under this key and part name is never sent again. The name carries a digest of what
       * the part sends, so a retry whose words changed (a picture's file moved meanwhile) sends the new words instead of
       * skipping them as sent. It is kept for a reply from the moment it's sent, so a later part failing never loses
       * what an answer to this one is about.
       */
      const part = async (role: string, content: string, words: string, send: () => Promise<number[]>) => {
        const name = `${role}:${createHash("sha256").update(content).digest("hex").slice(0, 12)}`;
        const at = s.sent.filter(x => x.key === key && x.part === name);
        if (at.length) { ids.push(...at.map(x => x.messageId)); return; }
        const got = await send();
        s.sent = [...s.sent, ...got.map(messageId => ({ key, part: name, chatId, messageId }))].slice(-SENT_KEPT);
        this.keep(s, chatId, got, by, words);
        ids.push(...got);
        await this.save();
      };
      const sendText = async (body: string, extra: Pick<SendOptions, "reply_parameters" | "reply_markup"> = {}): Promise<number[]> => {
        const once = (b: string, html: boolean) => this.o.withApi(api => api.sendMessage(chatId, b, { ...(html ? { parse_mode: "HTML" as const } : {}), link_preview_options: { is_disabled: true }, ...extra }));
        let message;
        try { message = await once(body, true); } catch (error) {
          if (!parseRefusal(error)) throw error;
          plain = true; message = await once(untag(body), false);
        }
        if (!message) throw new Error("Telegram isn't connected.");
        return [message.message_id];
      };

      if (!pictures.length) {
        if (!kept) throw new Error("A message needs text or images.");
        await part("text", kept, untag(kept), () => sendText(kept, { ...quote, ...markup }));
      } else {
        const ready = pictures.flatMap((p, i) => "bytes" in p ? [{ p, caption: captions[i] }] : []);
        const missing = pictures.filter((p): p is Extract<OutPicture, { missing: string }> => "missing" in p);
        const fits = (c?: string) => !!c && untag(c).length <= CAPTION_MAX;
        const own = ready.some(r => r.caption);
        // A question with buttons (a decision) goes last, as its own message: an album can't carry buttons, and the
        // answer quotes and settles that message.
        const asks = rows.length > 0 || replyTo !== null;
        const ride = !asks && !own && !!kept && fits(kept) && ready.length > 0;
        const upload = ready.map((r, i) => ({ bytes: r.p.bytes, name: r.p.name, mime: r.p.mime, caption: ride && i === 0 ? kept : fits(r.caption) ? r.caption : undefined }));
        const after: string[] = [];
        if (kept && !ride && !own && !asks) after.push(kept);
        after.push(...ready.flatMap(r => r.caption && !fits(r.caption) ? [r.caption] : []));
        if (kept && !ride && own && !asks) await part("text", kept, untag(kept), () => sendText(kept));
        let refused: string | null = null;
        let sent = 0;
        if (upload.length) {
          try {
            // What the album is: each picture's bytes digest and its caption (a changed file is a new album).
            const album = upload.map(u => `${createHash("sha256").update(u.bytes).digest("hex")}|${u.caption ?? ""}`).join("\n");
            await part("pictures", album, upload.map((u, i) => `[picture] ${u.caption ? untag(u.caption) : ready[i]!.p.name}`).join("\n"), async () => {
              const go = (list: TgPicture[]) => this.o.withApi(api => list.length === 1
                ? api.sendPhoto(chatId, list[0]).then(m => [m.message_id])
                : api.sendMediaGroup(chatId, list).then(ms => ms.map(m => m.message_id)));
              let got;
              try { got = await go(upload.map(u => u.caption ? { ...u, parse_mode: "HTML" as const } : u)); } catch (error) {
                if (!parseRefusal(error)) throw error;
                plain = true; got = await go(upload.map(u => u.caption ? { ...u, caption: untag(u.caption) } : u));
              }
              if (!got) throw new Error("Telegram isn't connected.");
              return got;
            });
            sent = upload.length;
          } catch (error) {
            // Telegram said no (a 4xx): the words come as text with a note. A network failure throws, for a retry.
            if (!(error instanceof TelegramError) || worthRetry(error)) throw error;
            refused = error.description;
            after.unshift(...upload.flatMap(u => u.caption ? [u.caption] : []));
          }
        }
        // A picture that couldn't be read keeps its words: its caption comes as text, before the note.
        after.push(...pictures.flatMap((p, i) => "missing" in p && captions[i] ? [captions[i]!] : []));
        const notes: string[] = [];
        if (refused !== null) notes.push(botText.picturesFailed(upload.length, refused));
        const unread = missingNote(pictures);
        if (unread) notes.push(unread);
        const told: string[] = [];
        for (const n of notes) { const k = await filter(n, "plain"); if (k !== null) { after.push(escape(k)); told.push(k); } }
        const chunks = chunk(after.filter(Boolean), TEXT_MAX);
        for (const [i, c] of chunks.entries()) await part(`after${i}`, c, untag(c), () => sendText(c));
        let first = ids[0];
        if (kept && asks) { await part("text", kept, untag(kept), () => sendText(kept, { ...quote, ...markup })); first = ids[ids.length - 1]; }
        if (!ids.length) throw new Error("Nothing to send.");
        s.sent = [...s.sent, { key, chatId, messageId: first }].slice(-SENT_KEPT);
        await this.save();
        return { sent: true, messageId: first, read, pictures: sent, ...(refused !== null || missing.length ? { fallback: true as const } : {}), ...(told.length ? { notes: told } : {}), ...(plain ? { plain: true as const } : {}) };
      }
      const messageId = ids[0];
      s.sent = [...s.sent, { key, chatId, messageId }].slice(-SENT_KEPT);
      this.keep(s, chatId, [messageId], by, untag(kept));
      await this.save();
      return { sent: true, messageId, read, ...(plain ? { plain: true as const } : {}) };
    });
  }

  /** Buttons as Telegram takes them. A label is outgoing text too (like the /to picker's): it passes the filter, and one it drops isn't offered. */
  private async keyboard(buttons: readonly (readonly { text: string; data: string }[])[]): Promise<{ text: string; callback_data: string }[][]> {
    return (await Promise.all(buttons.map(async row => (await Promise.all(row.map(async b => {
      const label = this.o.filter ? await this.o.filter(b.text, "plain") : b.text;
      return label === null ? null : { text: clipText(label, 60), callback_data: b.data };
    }))).filter(b => b !== null)))).filter(row => row.length);
  }

  /** Rewrite a message the bot sent (a settled decision): through the filter, as HTML, with only these buttons left. */
  async edit(chatId: number, messageId: number, text: string, buttons: readonly (readonly { text: string; data: string }[])[] = []): Promise<void> {
    const kept = this.o.filter ? await this.o.filter(text, "html") : text;
    if (kept === null) return;
    const rows = await this.keyboard(buttons);
    // Not connected: thrown like any failed rewrite, so the caller knows the message still says the old thing.
    const once = async (body: string, html: boolean) => {
      if (await this.o.withApi(api => api.editMessageText(chatId, messageId, body, { ...(html ? { parse_mode: "HTML" as const } : {}), link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: rows } }).then(() => true)) === null) throw new Error("Telegram isn't connected.");
    };
    try { await once(kept, true); } catch (error) {
      if (!(error instanceof TelegramError) || error.status !== 400 || !/parse entities/i.test(error.description)) throw error;
      await once(untag(kept), false);
    }
  }

  /** When the developer last wrote here (ms), or null: "while I'm on Telegram". */
  async lastAt(): Promise<number | null> {
    const s = await this.read();
    return s.chats.reduce<number | null>((n, c) => n === null || c.lastAt > n ? c.lastAt : n, null);
  }

  /** Their newest message in this chat (what an answer quotes), or null. */
  async lastMessage(chatId: number): Promise<number | null> {
    return (await this.read()).chats.find(c => c.chatId === chatId)?.lastMessageId ?? null;
  }

  /** The chat the developer wrote from last ("while I'm on Telegram"), or null before any message. */
  async lastChat(): Promise<number | null> {
    const s = await this.read();
    return [...s.chats].sort((a, b) => b.lastAt - a.lastAt)[0]?.chatId ?? null;
  }

  /** What a reply quotes: an agent's message with its words (told once), else the quoted message's own first words. Null: neither is known. */
  private replyTo(s: State, chatId: number, messageId: number, quoted: string): ThreadContext | null {
    const at = s.posts.findIndex(p => p.chatId === chatId && p.messageId === messageId);
    if (at < 0) return quoted.trim() ? { id: null, words: firstWords(quoted), posts: [] } : null;
    const { chatId: _, messageId: __, ...post } = s.posts[at]!;
    // A message saved without its words (before 2.11.0) still has the ones Telegram quotes.
    const told = post.text === null && quoted.trim() ? { ...post, text: quoted } : post;
    s.posts[at] = { ...toldPost(told), chatId, messageId };
    return { id: null, words: "", posts: [told] };
  }
  /** Keep what an agent sent, for a reply to it. The older ones keep only their start. */
  private keep(s: State, chatId: number, ids: readonly number[], by: ChannelAuthor, words: string): void {
    const post = threadPost(by, words);
    if (!post) return;
    s.posts = [...s.posts.filter(p => !(p.chatId === chatId && ids.includes(p.messageId))), ...ids.map(messageId => ({ ...post, chatId, messageId }))].slice(-POSTS_KEPT)
      .map((p, i, all) => i < all.length - WHOLE_KEPT && !p.told && p.text !== null ? { ...p, text: firstWords(p.text), cut: undefined } : p);
  }

  /** What's collected and waiting, per chat (status and tests). */
  async pending(): Promise<{ chatId: number; items: number; transcribing: number; to: string }[]> {
    const s = await this.read();
    return s.chats.map(c => ({ chatId: c.chatId, items: c.items.length + (c.batches ?? []).reduce((n, b) => n + b.items.length, 0), transcribing: c.items.filter(i => i.state === "transcribing").length, to: c.to?.kind === "agent" ? c.to.label : "Assistant" }));
  }

  private async command(chatId: number, text: string): Promise<void> {
    const [word, ...rest] = text.slice(1).split(/\s+/);
    const verb = word.replace(/@\w+$/, "").toLowerCase();
    const arg = rest.join(" ").trim();
    if (verb === "send") { await this.flush(chatId, true); return; }
    if (verb === "start") { await this.say(chatId, botText.alreadyPaired); return; }
    if (verb === "to") {
      if (arg) { await this.route(chatId, null, arg); return; }
      const choices = (await this.o.targets()).slice(0, 8);
      // A button's label is outgoing text too: it passes the filter hook (redaction), and one it drops isn't offered.
      const labels = await Promise.all(choices.map(async c => this.o.filter ? await this.o.filter(c.label, "plain") : c.label));
      const keyboard = [[{ text: "Assistant", callback_data: "to:assistant" }], ...choices.flatMap((c, i) => labels[i] === null ? [] : [[{ text: clipText(labels[i]!, 60), callback_data: `to:${c.agentId}` }]])];
      await this.say(chatId, "Where should your messages go?", { reply_markup: { inline_keyboard: keyboard } });
      return;
    }
    await this.say(chatId, "Write or send voice notes: they go to your Assistant once you pause. /to picks a workspace instead, /send sends now.");
  }

  /** `/to <words>`, a picker button, or `assistant`. */
  private async route(chatId: number, name: string | null, choice: string): Promise<void> {
    let target: ChannelTarget = ASSISTANT;
    if (choice.toLowerCase() !== "assistant") {
      // A picker button carries the agent id, which a name search never finds: match it exactly first.
      const hit = (await this.o.targets()).find(c => c.agentId === choice) ?? (await this.o.targets(choice))[0];
      if (!hit) { await this.say(chatId, "No workspace matches that. /to shows them."); return; }
      target = { kind: "agent", agentId: hit.agentId, label: hit.label };
    }
    await this.locked(async () => { const s = await this.read(); this.chat(s, chatId, name ?? "").to = target.kind === "assistant" ? null : target; await this.save(); });
    await this.say(chatId, target.kind === "assistant" ? "Messages go to your Assistant." : `Messages go to ${escape(target.label)} now. /to assistant goes back.`);
  }

  /**
   * Change a voice note that is being transcribed, saved. It is found again in the state as it is now: a change that
   * failed meanwhile dropped the one in memory, and with it the note read before the wait. False when it's gone.
   */
  private note(updateId: number, change: (item: Item) => void): Promise<boolean> {
    return this.locked(async () => {
      const item = (await this.read()).chats.flatMap(c => c.items).find(i => i.updateId === updateId && i.state === "transcribing");
      if (!item) return false;
      change(item);
      await this.save();
      return true;
    });
  }
  /** Transcribe waiting voice notes, one at a time, in arrival order. */
  private pump(): void {
    if (this.pumping || this.stopped) return;
    this.pumping = (async () => {
      for (;;) {
        if (this.stopped) return;
        const s = await this.read();
        const chat = s.chats.find(c => c.items.some(i => i.state === "transcribing"));
        const found = chat?.items.find(i => i.state === "transcribing");
        if (!chat || !found) return;
        const item = { ...found }; // only read here: each change goes through `note`
        // The note stays "transcribing" (so no batch is sent without it) until its echo and ack are out: its thumbs-up from
        // the delivery must be the last reaction it gets. `heard` keeps a transcript across a restart.
        let echo: string | null = null;
        let settled: Item["state"] = "ready";
        if (item.heard === undefined) {
          try {
            const voice = await this.o.transcribe(item.fileId!);
            const heard = { text: voice.text, seconds: voice.seconds, heard: !!voice.text };
            if (!await this.note(item.updateId, i => { Object.assign(i, heard); })) continue;
            Object.assign(item, heard);
          } catch (error) {
            if (error instanceof NotRead) throw error; // no try of this note: it waits until the line's files can be read
            const unreadable = error instanceof UnreadableVoice;
            const tries = (item.tries ?? 0) + 1;
            this.o.log?.(`telegram: voice note ${item.updateId}: ${String((error as Error)?.message ?? error)}`);
            if (!unreadable && tries < VOICE_TRIES) {
              await this.note(item.updateId, i => { i.tries = tries; });
              await new Promise(resolve => setTimeout(resolve, backoffMs(tries, { min: 2_000, max: 30_000 })));
              continue;
            }
            settled = unreadable ? "unreadable" : "failed";
            echo = unreadable ? "Couldn't read that voice note. Send it again, or write it." : `Couldn't transcribe that voice note: ${escape(String((error as Error)?.message ?? error).slice(0, 160))}`;
          }
        }
        if (!echo) {
          // Telegram takes 4096 characters: a long note's echo shows its start (the whole text goes in the batch).
          if (item.heard) echo = `<blockquote expandable>${escape(item.text.length > ECHO_MAX ? `${item.text.slice(0, ECHO_MAX)}…` : item.text)}</blockquote>`;
          else { settled = "unreadable"; echo = "Nothing to hear in that voice note."; }
        }
        if (!item.echoed) {
          const sent = await this.send(chat.chatId, echo, { reply_to_message_id: item.messageId });
          if (!sent && settled !== "ready" && (item.echoTries ?? 0) + 1 < VOICE_TRIES) {
            // A note that won't be delivered is only ever answered here: the developer must hear about it, so a
            // failed answer goes again (a transcript's echo is a courtesy: its words go in the batch anyway).
            const echoTries = (item.echoTries ?? 0) + 1;
            await this.note(item.updateId, i => { i.echoTries = echoTries; });
            await new Promise(resolve => setTimeout(resolve, backoffMs(echoTries, { min: 2_000, max: 30_000 })));
            continue;
          } else if (settled !== "ready") {
            // Telegram stayed out of reach: the answer is kept and goes once it's back, while the other notes go on.
            const kept = echo;
            await this.locked(async () => { const st = await this.current(); st.notes = [...(st.notes ?? []), { key: `${item.updateId}:voice`, chatId: chat.chatId, messageId: item.messageId, text: kept, bot: st.bot ?? null }]; await this.save(); });
            this.notes.kick();
          }
        }
        await this.react(chat.chatId, item.messageId, settled === "ready" ? ACK.received : null);
        await this.note(item.updateId, i => { i.echoed = true; i.state = settled;
          // Its caption still goes: only the recording couldn't be read.
          if (settled !== "ready" && i.caption) { i.kind = "text"; i.text = i.caption; delete i.caption; i.undelivered = [...(i.undelivered ?? []), i.origin ? "a forwarded voice note" : "a voice note"]; i.state = "ready"; }
        });
        this.unread = 0;
        this.schedule(chat.chatId);
      }
    })().catch(error => { if (error instanceof NotRead) this.startLater(error); else this.o.log?.(`telegram: transcribing stopped: ${String((error as Error)?.message ?? error)}`); }).finally(() => { this.pumping = null; });
  }

  private fetchAll(s: State): void { for (const c of s.chats) for (const i of c.items) if (i.state === "fetching") this.fetch(i.updateId); }
  /** Fetch a message's image unless that already runs here; its batch waits for it, bounded in time. */
  private fetch(updateId: number): void {
    if (this.stopped || !this.pictures || this.fetches.has(updateId)) return;
    this.fetches.add(updateId);
    void this.fetchItem(updateId, this.pictures)
      .then(() => { this.unread = 0; }, error => { if (error instanceof NotRead) this.startLater(error); else this.o.log?.(`telegram: fetching an image stopped: ${String((error as Error)?.message ?? error).slice(0, 200)}`); })
      .finally(() => this.fetches.delete(updateId));
  }
  private async fetchItem(updateId: number, pictures: LineImages): Promise<void> {
    const find = (s: State) => { for (const chat of s.chats) { const item = chat.items.find(i => i.updateId === updateId && i.state === "fetching"); if (item) return { chat, item }; } return null; };
    const at = find(await this.read());
    if (!at?.item.fetching) return;
    const { images, failed } = await pictures.get(at.item.fetching);
    let kept = false, empty = false;
    // Stopping: what's saved still says "fetching", so the next worker fetches again.
    for (let attempt = 1; !this.stopped && !kept; attempt++) {
      try {
        kept = await this.locked(async () => {
          const s = await this.current(), found = find(s);
          if (!found) return false;
          const { item, chat } = found;
          delete item.fetching;
          if (images.length) item.images = images;
          if (failed.length) {
            item.undelivered = [...(item.undelivered ?? []), ...failed.map(f => f.words)];
            const key = `${updateId}:images`;
            if ((item.bot ?? null) === (s.bot ?? null)) s.notes = [...(s.notes ?? []).filter(n => n.key !== key), { key, chatId: chat.chatId, messageId: item.messageId, text: botText.imagesFailed(failedLines(failed)), bot: s.bot ?? null }];
          }
          empty = !images.length && !item.text;
          item.state = empty ? "failed" : "ready";
          await this.save();
          return true;
        });
        break;
      } catch (error) {
        this.o.log?.(`telegram: a fetched image couldn't be saved yet: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        await new Promise<void>(resolve => { const t = setTimeout(resolve, backoffMs(attempt, { min: this.retryMs, max: 60_000 })); (t as { unref?: () => void }).unref?.(); });
      }
    }
    if (!kept) await pictures.remove(images);
    if (this.stopped) return;
    if (empty) void this.react(at.chat.chatId, at.item.messageId, null);
    this.notes.kick();
    this.schedule(at.chat.chatId);
  }

  /** The chat's timer: deliver once it's been quiet for `quietMs` (or now, if it already has). */
  private schedule(chatId: number, delayMs?: number): void {
    if (this.stopped) return;
    const chat = this.state?.chats.find(c => c.chatId === chatId);
    if (!chat?.items.length) return;
    const old = this.timers.get(chatId);
    if (old) clearTimeout(old);
    const wait = delayMs ?? (chat.sendNow ? 0 : Math.max(0, chat.lastAt + this.waitFor(chat) - this.now()));
    const timer = setTimeout(() => { this.timers.delete(chatId); void this.flush(chatId, false); }, wait);
    (timer as { unref?: () => void }).unref?.();
    this.timers.set(chatId, timer);
  }

  /**
   * Deliver what's collected: consecutive items to the same target as one message. Waits while a voice note is being
   * transcribed (its text belongs in the batch); `now` (from `/send`) doesn't wait for the quiet time.
   */
  private flush(chatId: number, now: boolean): Promise<void> {
    // One flush per chat at a time: a timer and a finished transcription can ask together, and the second must see
    // what the first delivered, never build the same batch again.
    const run = (this.flushing.get(chatId) ?? Promise.resolve()).then(() => this.flushOnce(chatId, now));
    // A failed save must not strand the messages until the next one arrives: it goes again like a failed delivery.
    const kept = run.catch(error => { this.o.log?.(`telegram: flush failed: ${String((error as Error)?.message ?? error)}`); this.retry(chatId); });
    this.flushing.set(chatId, kept);
    void kept.finally(() => { if (this.flushing.get(chatId) === kept) this.flushing.delete(chatId); });
    return run;
  }

  private async flushOnce(chatId: number, now: boolean): Promise<void> {
    const plan = await this.locked(async () => {
      const s = await this.current();
      const chat = s.chats.find(c => c.chatId === chatId);
      if (!chat) return { batches: [] as Batch[], early: false };
      const transcribing = chat.items.some(busy); // or an image still on its way
      // A /send that had to wait for a transcript is kept (saved), so the batch goes the moment the last one is in.
      if (now && transcribing && !chat.sendNow) { chat.sendNow = true; await this.save(); }
      const due = now || !!chat.sendNow || this.now() >= chat.lastAt + this.waitFor(chat);
      if (chat.items.length && !transcribing && due) {
        // Freeze the batches before their first try, saved: a retry sends the same items under the same key, and
        // messages that arrive meanwhile form the next batch (never a new key for words that may have gone already).
        const ready = chat.items.filter(i => i.state === "ready"); // unreadable and failed notes were answered already
        const out: Batch[] = [];
        // A batch never mixes bots: its key names the bot its update ids belong to (issue #998).
        const botOf = (item: Item) => item.bot === undefined ? s.bot ?? null : item.bot;
        for (const item of ready) {
          const last = out[out.length - 1];
          if (last && sameTarget(last.target, item.target) && botOf(last.items[0]) === botOf(item) && imagesFit(last.items, item)) last.items.push(item);
          else out.push({ target: item.target, items: [item], key: "", name: chat.name });
        }
        for (const b of out) b.key = `telegram:${botOf(b.items[0]) ?? "bot"}:${chatId}:${b.items[0].updateId}-${b.items[b.items.length - 1].updateId}`;
        chat.batches = [...(chat.batches ?? []), ...out];
        chat.items = [];
        delete chat.sendNow;
        await this.save();
      }
      // Nothing left to wait for (an unreadable note leaves nothing to send): a kept /send never rushes a later message.
      if (!transcribing && chat.sendNow) { delete chat.sendNow; await this.save(); }
      return { batches: [...(chat.batches ?? [])], early: chat.items.length > 0 && !transcribing && !due };
    });
    for (const batch of plan.batches) {
      let noImages: string | null = null;
      const images = batch.items.flatMap(i => inOrder(i.images));
      if (!(await this.read()).delivered.includes(batch.key)) {
        try {
          const done = await this.o.deliver(batch.target, channelInput({ channel: "telegram", name: batch.name, items: batch.items.map(channelItem), to: batch.target.kind }), batch.key, images.map(({ forward: _, ...ref }) => ref), Math.min(...batch.items.map(i => i.at)));
          noImages = done?.noImages ?? null;
        } catch (error) {
          this.o.log?.(`telegram: delivering ${batch.key} failed: ${String((error as Error)?.message ?? error)}`);
          this.retry(chatId);
          if (plan.early) this.schedule(chatId);
          return;
        }
      }
      await this.locked(async () => {
        const st = await this.read();
        st.delivered = [...st.delivered.filter(k => k !== batch.key), batch.key].slice(-DELIVERED_KEPT);
        const chat = st.chats.find(c => c.chatId === chatId);
        if (chat) chat.batches = (chat.batches ?? []).filter(b => b.key !== batch.key);
        const first = batch.items.find(i => i.images?.length);
        if (noImages && first && (first.bot ?? null) === (st.bot ?? null)) st.notes = [...(st.notes ?? []), { key: `${batch.key}:images`, chatId, messageId: first.messageId, text: botText.imagesNotTaken(images.length, noImages), bot: st.bot ?? null }];
        await this.save();
      });
      if (noImages) { await this.pictures?.remove(images); this.notes.kick(); }
      for (const item of batch.items) await this.react(chatId, item.messageId, ACK.delivered);
    }
    this.failures.delete(chatId);
    if (plan.early) this.schedule(chatId);
  }

  /** A lone message waits `firstMs`; a stream (a message within `quietMs` of the one before) waits `quietMs`. */
  private waitFor(chat: Chat): number {
    const lone = chat.items.length <= 1 && chat.lastAt - (chat.prevAt ?? 0) >= this.quietMs;
    return lone ? this.firstMs : this.quietMs;
  }

  /** A failed delivery goes again soon, on its own timer: the frozen batches first, new messages after their quiet. */
  private retry(chatId: number): void {
    if (this.stopped) return;
    const failures = (this.failures.get(chatId) ?? 0) + 1;
    this.failures.set(chatId, failures);
    const old = this.retries.get(chatId);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => { this.retries.delete(chatId); void this.flush(chatId, false); }, backoffMs(failures, { min: this.retryMs, max: 60_000 }));
    (timer as { unref?: () => void }).unref?.();
    this.retries.set(chatId, timer);
  }

  private chat(s: State, chatId: number, name: string): Chat {
    let chat = s.chats.find(c => c.chatId === chatId);
    if (!chat) { chat = { chatId, name, items: [], to: null, lastAt: 0 }; s.chats.push(chat); }
    if (name) chat.name = name;
    return chat;
  }

  /** Send through the filter hook; the sent message's id, or null (dropped, not connected or failed). */
  private async send(chatId: number, text: string, options: SendOptions = {}): Promise<number | null> {
    try { return await this.sendNow(chatId, text, options); } catch (error) { this.sendFailed(error); return null; }
  }
  private sendFailed(error: unknown): void { this.o.log?.(`telegram: sending failed: ${String((error as Error)?.message ?? error)}`); }
  private async sendNow(chatId: number, text: string, options: SendOptions): Promise<number | null> {
    const kept = this.o.filter ? await this.o.filter(text, "html") : text;
    if (kept === null) return null;
    const sent = await this.o.withApi(api => api.sendMessage(chatId, kept, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...options }));
    return sent?.message_id ?? null;
  }
  /**
   * The answer to a command, a press or a letter. When a file it needs can't be read now, it goes by itself once it can
   * (through the same bot only): what it answers is done and never runs again for it.
   */
  private async say(chatId: number, text: string, options: SendOptions = {}): Promise<void> {
    try { await this.sendNow(chatId, text, options); } catch (error) {
      this.sendFailed(error);
      if (!(error instanceof NotRead)) return;
      let bot: string | null | undefined; // as saved: what is in memory may just have been dropped by the failed read
      void whenReadable(async () => {
        if (bot === undefined) bot = (await this.read()).bot ?? null;
        if (((await this.locked(() => this.current())).bot ?? null) === bot) await this.sendNow(chatId, text, options);
      }, this.stopping.signal, this.retryMs).catch(e => this.sendFailed(e));
    }
  }

  /**
   * A message's reaction (unless the setting is off). It never holds up the caller: a send that fails on the network
   * goes again with backoff, and only the latest reaction asked for a message is sent (a thumbs-up is never undone by a late
   * eyes). The latest is recorded before anything is awaited, and the setting is read before every attempt: turned off,
   * nothing more is sent. Resolves once this one is sent or given up (tests wait on it).
   */
  private async react(chatId: number, messageId: number, emoji: string | null): Promise<void> {
    const id = `${chatId}:${messageId}`;
    const mark = this.marks.get(id);
    if (mark) { mark.emoji = emoji; if (mark.running) return; }
    const m = mark ?? { emoji, running: false };
    this.marks.set(id, m);
    m.running = true;
    try {
      for (;;) {
        let off = false;
        const want = m.emoji;
        try {
          await withRetries(async () => {
            if (this.o.reactions && !await this.o.reactions().catch(() => true)) { off = true; return null; }
            return m.emoji === want ? this.o.withApi(api => api.setMessageReaction(chatId, messageId, want)) : null;
          }, { stopped: () => this.stopped || m.emoji !== want });
        } catch (error) { this.o.log?.(`telegram: reaction failed: ${String((error as Error)?.message ?? error)}`); }
        if (off || this.stopped || m.emoji === want) break;
      }
    } finally {
      m.running = false;
      this.marks.delete(id);
    }
  }

  /** One change at a time. A change that throws (a failed save) leaves nothing behind in memory: the next read is
   *  what's on disk, so an update id is never kept as handled when its save didn't land. */
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn).catch(error => { this.state = null; throw error; });
    this.lock = run.catch(() => undefined);
    return run;
  }
  private async read(): Promise<State> {
    if (this.state) return this.state;
    const s = await jsonIfThere<State>(join(this.o.directory, "inbound.json"));
    if (this.state) return this.state; // another read landed meanwhile: never two objects
    if (s?.version === 1 && Array.isArray(s.chats)) {
      const { threads, ...rest } = s as State & { threads?: OldThread[] };
      this.state = { ...rest, seen: s.seen ?? [], delivered: s.delivered ?? [], posts: s.posts ?? (threads ?? []).flatMap(fromOld), sent: s.sent ?? [] };
      // A file from before 2.11.0: what waits for an agent only because it answered that agent goes to the Assistant.
      if (threads) for (const chat of s.chats) for (const x of [...chat.items, ...(chat.batches ?? []), ...(chat.batches ?? []).flatMap(b => b.items)]) if (x.target.kind === "agent" && !(chat.to && sameTarget(chat.to, x.target))) {
        if ("messageId" in x) x.thread ??= { id: null, words: "", posts: [{ agentId: x.target.agentId, label: x.target.label, text: null }] };
        x.target = ASSISTANT;
      }
      return this.state;
    }
    this.state = { version: 1, chats: [], seen: [], delivered: [], posts: [], sent: [] };
    return this.state;
  }
  /** The state for this bot (every write of a bot-scoped field goes through it, so the state is stamped with its bot
   *  before the first such write): another bot's update and message ids mean nothing here, so its seen ids, posts,
   *  delivered keys and sent messages go (collected items stay: they're the developer's words, still to be delivered). */
  private async current(): Promise<State> {
    const s = await this.read();
    const bot = this.o.bot ? await this.o.bot() : null; // one that can't be read now throws: this is tried again
    if (bot !== null && (s.bot ?? null) !== bot) { s.seen = []; s.posts = []; s.delivered = []; s.sent = []; s.albums = []; s.bot = bot; }
    return s;
  }
  private async save(): Promise<void> {
    // After stop the next worker owns inbound.json: a late save from this one would overwrite its state.
    if (this.stopped) throw new Error("Telegram inbound stopped.");
    if (!this.state) throw new Error("Telegram inbound has nothing loaded to save."); // never "null" over what waits
    const path = join(this.o.directory, "inbound.json");
    const text = JSON.stringify(this.state);
    if (this.o.write) await this.o.write(path, text); else await writeFileAtomic(path, text, { mkdir: true });
  }
}
