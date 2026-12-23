/**
 * The few Telegram Bot API calls Follow-up makes (docs/channels.md#telegram). Outbound HTTPS only: Follow-up never
 * opens a port or sets a webhook; messages come in through long polling (`server/telegram-poller.ts`).
 *
 * The bot token is part of every request URL, so it never leaves this module: errors carry Telegram's status and
 * description with the token cut out, never the URL. Tests point `base` at a local fake (tests/support/fake-telegram.ts);
 * nothing in tests or CI calls the real API.
 */
import { backoffMs } from "../shared/channel";

export const TELEGRAM_API = "https://api.telegram.org";

export type TgUser = { id: number; is_bot: boolean; first_name: string; last_name?: string; username?: string; language_code?: string };
export type TgChat = { id: number; type: "private" | "group" | "supergroup" | "channel"; title?: string; username?: string; first_name?: string };
export type TgVoice = { file_id: string; file_unique_id: string; duration: number; mime_type?: string; file_size?: number };
/** A file a message holds; Follow-up names it. */
export type TgFileInfo = { file_id?: string; file_name?: string; title?: string };
/** Who wrote a forwarded message, and where, as far as their privacy settings let Telegram say. */
export type TgOrigin = { date: number } & (
  { type: "user"; sender_user: TgUser } | { type: "hidden_user"; sender_user_name: string }
  | { type: "chat"; sender_chat: TgChat; author_signature?: string } | { type: "channel"; chat: TgChat; author_signature?: string });
/** What a message can hold that Follow-up names but doesn't read. */
export type TgOtherParts = { document?: TgFileInfo; video?: TgFileInfo; animation?: TgFileInfo; video_note?: object; sticker?: { emoji?: string }; location?: object; venue?: object; contact?: object; poll?: object; dice?: object; story?: object; paid_media?: object; checklist?: object; external_reply?: object };
export type TgMessage = TgOtherParts & { forward_origin?: TgOrigin; media_group_id?: string;  message_id: number; date: number; chat: TgChat; from?: TgUser; text?: string; caption?: string; photo?: TgPhotoSize[]; voice?: TgVoice; audio?: TgFileInfo; message_thread_id?: number; reply_to_message?: TgMessage };
export type TgFile = { file_id: string; file_unique_id: string; file_size?: number; file_path?: string };
export type TgCallbackQuery = { id: string; from: TgUser; message?: TgMessage; data?: string };
export type TgUpdate = { update_id: number; message?: TgMessage; edited_message?: TgMessage; callback_query?: TgCallbackQuery };

/** An image to upload (sendPhoto, sendMediaGroup): its bytes, a file name and its type, read from the bytes. */
export type TgUpload = { bytes: Uint8Array; name: string; mime: string };
/** One picture of an upload, with its own caption (at most 1024 characters as shown). */
export type TgPicture = TgUpload & { caption?: string; parse_mode?: "HTML" };
/** A sent photo's sizes; Follow-up only needs that it is one. */
export type TgPhotoSize = { file_id: string; file_unique_id: string; width: number; height: number; file_size?: number };

export type SendOptions = { parse_mode?: "HTML"; reply_to_message_id?: number; reply_parameters?: { message_id: number; allow_sending_without_reply?: boolean }; message_thread_id?: number; disable_notification?: boolean; link_preview_options?: { is_disabled?: boolean }; reply_markup?: unknown };

/** A refused or failed call. `status` 0 means no HTTP answer (network, timeout, abort). */
export class TelegramError extends Error {
  constructor(readonly status: number, readonly description: string, readonly retryAfterS: number | null = null) {
    super(status ? `Telegram answered ${status}: ${description}` : description);
    this.name = "TelegramError";
  }
  get unauthorized() { return this.status === 401 || this.status === 404; }
  get conflict() { return this.status === 409; }
}

/** A network failure (Telegram unreachable, or its 5xx or 429): worth another try. A 4xx answer isn't. */
export function worthRetry(error: unknown): boolean {
  if (!(error instanceof TelegramError)) return true;
  return error.status === 0 || error.status === 429 || error.status >= 500;
}

/**
 * `fn` again after a network failure, with backoff (1 s doubling, or longer when a 429 says how long), up to `tries`
 * times; the last error is thrown. `stopped` is asked before each wait and again after it, so a retry that became
 * pointless while it waited never calls again.
 */
export async function withRetries<T>(fn: () => Promise<T>, o: { tries?: number; minMs?: number; stopped?: () => boolean } = {}): Promise<T> {
  const tries = o.tries ?? 4;
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); } catch (error) {
      if (attempt >= tries || !worthRetry(error) || o.stopped?.()) throw error;
      const asked = error instanceof TelegramError && error.retryAfterS ? error.retryAfterS * 1000 : 0;
      const wait = Math.max(backoffMs(attempt, { min: o.minMs ?? 1_000, max: 30_000 }), asked);
      await new Promise(resolve => { const t = setTimeout(resolve, wait); (t as { unref?: () => void }).unref?.(); });
      if (o.stopped?.()) throw error;
    }
  }
}

export type TelegramApi = {
  getMe(signal?: AbortSignal): Promise<TgUser>;
  getUpdates(args: { offset?: number; timeout: number; allowed_updates?: string[] }, signal?: AbortSignal): Promise<TgUpdate[]>;
  sendMessage(chatId: number, text: string, options?: SendOptions, signal?: AbortSignal): Promise<TgMessage>;
  /** One picture, uploaded (multipart), with its caption. */
  sendPhoto(chatId: number, picture: TgPicture, options?: SendOptions, signal?: AbortSignal): Promise<TgMessage>;
  /** An album of 2 to 10 pictures, uploaded together; Telegram answers one message per picture. */
  sendMediaGroup(chatId: number, pictures: TgPicture[], options?: Pick<SendOptions, "reply_to_message_id" | "message_thread_id" | "disable_notification">, signal?: AbortSignal): Promise<TgMessage[]>;
  getFile(fileId: string, signal?: AbortSignal): Promise<TgFile>;
  /** A reaction on a message (an ack); `null` clears it. */
  setMessageReaction(chatId: number, messageId: number, emoji: string | null, signal?: AbortSignal): Promise<true>;
  answerCallbackQuery(id: string, text?: string, signal?: AbortSignal): Promise<true>;
  /** Rewrite a message the bot sent (a decision once it's answered); its buttons go unless `reply_markup` keeps some. */
  editMessageText(chatId: number, messageId: number, text: string, options?: Pick<SendOptions, "parse_mode" | "reply_markup" | "link_preview_options">, signal?: AbortSignal): Promise<TgMessage | true>;
  /** A file's bytes as they arrive (`getFile`'s `file_path`), for a voice note decoded while it downloads. */
  download(filePath: string, signal?: AbortSignal): AsyncIterable<Uint8Array>;
};

/** An upload's body: multipart/form-data, built here (text fields, then each picture as file `p<i>`). */
type Multipart = { multipart: true; fields: [string, string][]; files: [string, TgUpload][] };
/** The chat and the options (JSON-encoded when not text) as fields, the pictures as files `p<i>`. */
function upload(chatId: number, options: Record<string, unknown>, pictures: readonly TgUpload[]): Multipart {
  const fields: [string, string][] = [["chat_id", String(chatId)]];
  for (const [k, v] of Object.entries(options)) if (v !== undefined) fields.push([k, typeof v === "string" ? v : JSON.stringify(v)]);
  return { multipart: true, fields, files: pictures.map((p, i) => [`p${i}`, p]) };
}
/** Extra seconds an upload may take on a slow link: one per 256 KB. */
const uploadS = (form: Multipart) => Math.ceil(form.files.reduce((n, [, f]) => n + f.bytes.length, 0) / 262_144);
const quoted = (s: string) => s.replace(/["\r\n\\]/g, "_");
function encode(form: Multipart): { type: string; body: Uint8Array } {
  const boundary = `follow-up-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const [k, v] of form.fields) parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${quoted(k)}"\r\n\r\n${v}\r\n`));
  for (const [k, f] of form.files) {
    parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${quoted(k)}"; filename="${quoted(f.name)}"\r\nContent-Type: ${quoted(f.mime)}\r\n\r\n`), f.bytes, enc.encode("\r\n"));
  }
  parts.push(enc.encode(`--${boundary}--\r\n`));
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { body.set(p, at); at += p.length; }
  return { type: `multipart/form-data; boundary=${boundary}`, body };
}

/** Text with every copy of `secret` cut out, for errors and logs. */
export function redact(text: string, secret: string): string {
  return secret ? text.split(secret).join("<token>") : text;
}

export function telegramApi({ token, base = TELEGRAM_API, fetch = globalThis.fetch, timeoutMs = 15_000 }: {
  token: string; base?: string; fetch?: typeof globalThis.fetch;
  /** The limit for one call on top of its own long-poll timeout. */
  timeoutMs?: number;
}): TelegramApi {
  const call = async <T>(method: string, body: Record<string, unknown> | Multipart, signal: AbortSignal | undefined, waitS = 0): Promise<T> => {
    // One controller for both the caller's stop and this call's limit (the plain API, so any Node the host runs has it).
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs + waitS * 1000);
    const stop = () => controller.abort();
    if (signal?.aborted) controller.abort(); else signal?.addEventListener("abort", stop, { once: true });
    let response: Response;
    try {
      response = await fetch(`${base}/bot${token}/${method}`, {
        method: "POST", signal: controller.signal,
        // An upload is multipart; everything else is JSON.
        ...(body.multipart === true ? (({ type, body: bytes }) => ({ headers: { "content-type": type }, body: bytes }))(encode(body as Multipart)) : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
    } catch (error) {
      if (signal?.aborted) throw new TelegramError(0, "Stopped.");
      throw new TelegramError(0, timedOut ? `No answer from Telegram in ${Math.round(timeoutMs / 1000 + waitS)} s.` : `Couldn't reach Telegram (${redact(String((error as Error)?.message ?? error), token)}).`);
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); }
    const json = await response.json().catch(() => null) as { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } } | null;
    if (!response.ok || !json?.ok) {
      const description = redact(String(json?.description ?? response.statusText ?? "no description"), token).slice(0, 300);
      throw new TelegramError(response.status || 500, description, json?.parameters?.retry_after ?? null);
    }
    return json.result as T;
  };
  return {
    getMe: signal => call<TgUser>("getMe", {}, signal),
    getUpdates: (args, signal) => call<TgUpdate[]>("getUpdates", args, signal, args.timeout),
    sendMessage: (chatId, text, options = {}, signal) => call<TgMessage>("sendMessage", { chat_id: chatId, text, ...options }, signal),
    sendPhoto: (chatId, picture, options = {}, signal) => {
      const form = upload(chatId, options, [picture]);
      form.fields.push(["photo", "attach://p0"]);
      if (picture.caption) form.fields.push(["caption", picture.caption]);
      if (picture.parse_mode) form.fields.push(["parse_mode", picture.parse_mode]);
      return call<TgMessage>("sendPhoto", form, signal, uploadS(form));
    },
    sendMediaGroup: (chatId, pictures, options = {}, signal) => {
      const form = upload(chatId, options, pictures);
      form.fields.push(["media", JSON.stringify(pictures.map((p, i) => ({ type: "photo", media: `attach://p${i}`, ...(p.caption ? { caption: p.caption } : {}), ...(p.parse_mode ? { parse_mode: p.parse_mode } : {}) })))]);
      return call<TgMessage[]>("sendMediaGroup", form, signal, uploadS(form));
    },
    getFile: (fileId, signal) => call<TgFile>("getFile", { file_id: fileId }, signal),
    setMessageReaction: (chatId, messageId, emoji, signal) => call<true>("setMessageReaction", { chat_id: chatId, message_id: messageId, reaction: emoji ? [{ type: "emoji", emoji }] : [] }, signal),
    answerCallbackQuery: (id, text, signal) => call<true>("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) }, signal),
    editMessageText: (chatId, messageId, text, options = {}, signal) => call<TgMessage | true>("editMessageText", { chat_id: chatId, message_id: messageId, text, ...options }, signal),
    async *download(filePath, signal) {
      // The whole download may take as long as a slow phone link needs; only a stall of `timeoutMs` ends it.
      const controller = new AbortController();
      const stop = () => controller.abort();
      if (signal?.aborted) controller.abort(); else signal?.addEventListener("abort", stop, { once: true });
      let stalled = false;
      let timer = setTimeout(() => { stalled = true; controller.abort(); }, timeoutMs);
      const fresh = () => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; controller.abort(); }, timeoutMs); };
      try {
        let response: Response;
        try { response = await fetch(`${base}/file/bot${token}/${filePath.split("/").map(encodeURIComponent).join("/")}`, { signal: controller.signal }); }
        catch (error) { throw new TelegramError(0, stalled ? "Telegram stopped sending the file." : `Couldn't download the file (${redact(String((error as Error)?.message ?? error), token)}).`); }
        if (!response.ok || !response.body) throw new TelegramError(response.status || 500, `Couldn't download the file (${response.status}).`);
        try {
          for await (const piece of response.body as unknown as AsyncIterable<Uint8Array>) { fresh(); yield piece; }
        } catch (error) {
          if (signal?.aborted) throw new TelegramError(0, "Stopped.");
          throw new TelegramError(0, stalled ? "Telegram stopped sending the file." : `The download broke off (${redact(String((error as Error)?.message ?? error), token)}).`);
        }
      } finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); }
    },
  };
}
