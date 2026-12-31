import { clipText } from "../shared/clip-text";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { runInNewContext } from "node:vm";
import { lstat, readFile, realpath, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { botKey, TelegramPoller } from "./telegram-poller";
import { jsonIfThere, textIfThere, whenReadable } from "./kept-file";
import { redact, telegramApi, TELEGRAM_API, withRetries, worthRetry, type TelegramApi, type TgMessage, type TgUpdate, type TgUser } from "./telegram-api";
import { REDACTION_OFF, redactionSchema, type Redaction, type TelegramCode, type TelegramPaste, type TelegramStatus } from "../shared/channel";
import { cacheAge } from "../shared/cache-age";
import { botText, tokenText } from "./telegram-text";
import { applyHtml, applyPlain, substitute, type Find } from "./telegram-html";

/**
 * The Telegram channel (docs/channels.md#telegram): the bot token Follow-up keeps, pairing, and which messages count.
 *
 * - **The token.** It comes from Settings' masked box (`paste`), or Connect reads an attached secret's file once (Attach
 *   Secrets deletes its file after a day). Either way it is checked with Telegram first, and this module keeps
 *   a copy at `telegram/token`, mode 0600. It's read by this module and the poller only: never returned, logged,
 *   synced, exported or put in a report. Disconnect deletes it; connecting another bot replaces it and resets pairing.
 * - **Pairing.** Paseo shows a one-time code (10 minutes, five wrong tries over all senders); the developer sends it
 *   to the bot (or opens its `t.me/<bot>?start=<code>` link: Telegram shows only "/start" but sends the code). Only
 *   paired user ids in a private chat are accepted. The bot guides someone pairing (`botText`, server/telegram-text.ts): what to
 *   send, a wrong or an expired code; at most once per chat every `HINT_EVERY_MS`, and only while a code is open or
 *   nobody is paired yet (a bot in use doesn't explain itself to strangers). Everything else is dropped and counted.
 * - **Consumed (invariant 1021).** An update the pairing step handles, whatever came of it, never reaches `onMessage`:
 *   its id is saved as consumed in the same write as its effect, so a replay or a retry of it does nothing, and a
 *   paired person sending the code again (the link paired them; they typed it too) gets "Already connected".
 */

export const TOKEN_FILE = "token";
/** The status's `privacy`: what a bot chat is and what goes into it. Said by the worker alone, so no client carries it. */
const CLOUD_CHATS = "Telegram bot chats aren't end-to-end encrypted: Telegram keeps them on its servers. Your Assistant's words go there as written, from every workspace. The bot token is always cut out; redaction rules, when on, rewrite the rest.";
/** The redaction setting (docs/channels.md#redaction). Kept through disconnect and a bot change: it's the developer's choice, not the bot's. */
export const SETTINGS_FILE = "settings.json";
/** How long one redaction rule may run on one message before the message is dropped (a ReDoS can't stall the worker). */
export const RULE_TIMEOUT_MS = 50;

/** How a text goes to Telegram: as HTML (parse_mode, the bot's own messages and agents' sends) or as plain words (pairing replies, button labels). */
export type SendMode = "html" | "plain";

/**
 * One rule's hits in shown text, found in a fresh context with a time limit (V8 interrupts a backtracking regex at the
 * timeout). The replacement's `$` patterns are read as String.prototype.replace reads them.
 */
function ruleHits(rule: { pattern: string; ignoreCase?: boolean; replace: string }, timeoutMs: number): Find {
  return shown => {
    const found = runInNewContext(HITS, { t: shown, p: rule.pattern, f: rule.ignoreCase ? "gi" : "g" }, { timeout: timeoutMs }) as [string, (string | undefined)[], number, Record<string, string> | undefined][];
    return Array.from(found, ([match, captures, at, named]) => ({ start: at, end: at + match.length, replacement: substitute(rule.replace, match, shown, at, captures, named) }));
  };
}
const HITS = "var r = []; t.replace(new RegExp(p, f), function () { var a = Array.prototype.slice.call(arguments); var named = typeof a[a.length - 1] === 'object' ? a.pop() : undefined; a.pop(); var at = a.pop(); r.push([a[0], a.slice(1), at, named]); return ''; }); r";

/**
 * redaction-reads-what-the-developer-reads (invariant 1063): the rules match the text Telegram shows, never the
 * markup that carries it. In HTML the entities are decoded and the tags set aside, the hits are put back escaped and
 * every tag kept; plain words are matched as they are.
 */
export function redactWithin(text: string, r: Redaction, timeoutMs = RULE_TIMEOUT_MS, mode: SendMode = "html"): string {
  if (!r.enable_redaction) return text;
  return r.rules.reduce((t, rule) => (mode === "html" ? applyHtml : applyPlain)(t, ruleHits(rule, timeoutMs)), text);
}

/** The token cut out of a text however it is written: raw (a link's address, any markup), then as shown. */
export function cutToken(text: string, token: string, mode: SendMode): string {
  const raw = redact(text, token);
  const find: Find = shown => { const hits = []; for (let at = shown.indexOf(token); at !== -1; at = shown.indexOf(token, at + token.length)) hits.push({ start: at, end: at + token.length, replacement: "<token>" }); return hits; };
  return mode === "html" ? applyHtml(raw.split("<token>").join("&lt;token&gt;"), find) : raw;
}
const PAIRING_FILE = "pairing.json";
const OFFSET_FILE = "offset.json";
const JOURNAL_FILE = "inbox.json";
export const CODE_TTL_MS = 10 * 60_000;
export const CODE_TRIES = 5;
/** A guiding reply to one unpaired chat goes at most this often (a stranger can't make the bot talk). */
export const HINT_EVERY_MS = 5 * 60_000;
/** How long the code that paired someone still counts as theirs, so sending it again is consumed, not forwarded. */
const USED_KEPT_MS = 60 * 60_000;
const CONSUMED_KEPT = 200;
/** No 0/O, 1/I/L: a code read off a screen and typed on a phone. */
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 6;
const TOKEN_SHAPE = /^\d{3,20}:[A-Za-z0-9_-]{30,64}$/;
/** The tokens in a pasted text: BotFather's whole message holds one, between its own words. */
const TOKENS_IN = /(?<![A-Za-z0-9_:-])\d{3,20}:[A-Za-z0-9_-]{30,64}(?![A-Za-z0-9_-])/g;

export type PairedUser = { userId: number; chatId: number; name: string; at: number };
type Pairing = {
  version: 1;
  /** The bot the token belongs to (never the token): its id, @username and `botKey`. */
  bot: { id: number; username: string; key: string } | null;
  paired: PairedUser[];
  code: { hash: string; expiresAt: number; tries: number } | null;
  /** The code that last paired someone (its hash): sending it again is consumed, never forwarded. */
  used?: { hash: string; at: number } | null;
  /** Update ids the pairing step handled: a replay or a retry of one does nothing (invariant 1021). */
  consumed?: number[];
  dropped: { count: number; lastAt: number | null };
};
const EMPTY: Pairing = { version: 1, bot: null, paired: [], code: null, used: null, consumed: [], dropped: { count: 0, lastAt: null } };
/** What a code-shaped message from someone not paired came to. */
type CodeOutcome = { kind: "paired" } | { kind: "wrong"; left: number } | { kind: "used-up"; now?: true } | { kind: "expired" } | { kind: "unexpected" };
/**
 * The Telegram settings file: redaction, whether messages get reactions (eyes thumbs-up), and whether every open
 * question goes to Telegram while the developer is on it (`questions`, off by default; telegram-decisions).
 */
type TelegramSettings = { redaction: Redaction; reactions: boolean; questions: boolean };

/** A message from a paired developer, as the rest of Follow-up sees it. */
export type InboundMessage = { channel: "telegram"; updateId: number; chatId: number; messageId: number; userId: number; name: string; at: number; message: TgMessage };

export type InboundPress = { channel: "telegram"; updateId: number; chatId: number; messageId: number; userId: number; name: string; id: string; data: string };

export type TelegramChannelOptions = {
  /** `plugin-data/follow-up/telegram`. */
  directory: string;
  /** Where Attach Secrets writes secrets (`$PASEO_HOME/secrets`): connect reads only files under it. */
  secretsDirectory: string;
  /** Whether this worker holds the lock (left out: yes). What is read before that isn't kept: the previous worker may still save. */
  mine?: () => boolean;
  base?: string;
  fetch?: typeof globalThis.fetch;
  onMessage?: (message: InboundMessage) => Promise<void>;
  /** A paired person pressed a button under one of the bot's messages. */
  onPress?: (press: InboundPress) => Promise<void>;
  log?: (line: string) => void;
  now?: () => number;
  /** The poller's long-poll and backoff, for tests. */
  poll?: { timeoutS?: number; backoff?: { min: number; max: number } };
};

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const nameOf = (m: TgMessage) => clipText([m.from?.first_name, m.from?.last_name].filter(Boolean).join(" "), 80) || "Telegram user";

/** The code the developer sent: `/start CODE`, `CODE` or `code` with spaces or a dash. Null when it isn't code-shaped. */
export function codeIn(text: string | undefined): string | null {
  const t = (text ?? "").trim().replace(/^\/start(@\w+)?\s*/i, "").replace(/[\s-]/g, "").toUpperCase();
  return t.length === CODE_LENGTH && [...t].every(c => CODE_ALPHABET.includes(c)) ? t : null;
}

export class TelegramChannel {
  readonly poller: TelegramPoller;
  private pairing: Pairing | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;
  constructor(private readonly o: TelegramChannelOptions) {
    this.now = o.now ?? Date.now;
    this.poller = new TelegramPoller({
      token: () => this.token(), offsetFile: join(o.directory, OFFSET_FILE), journalFile: join(o.directory, JOURNAL_FILE), log: o.log, now: this.now,
      api: token => this.api(token), onUpdate: update => this.handle(update), ...o.poll,
    });
  }

  start(): void { if (this.stopping.signal.aborted) this.stopping = new AbortController(); this.poller.start(); }
  stop(): Promise<void> { this.stopping.abort(); return this.poller.stop(); }
  /** Ends a pairing answer that waits for a file when the line stops. */
  private stopping = new AbortController();

  /** The Bot API for `token`. Only this module and the poller hold a token. */
  api(token: string): TelegramApi { return telegramApi({ token, base: this.o.base ?? process.env.FOLLOW_UP_TELEGRAM_API ?? TELEGRAM_API, fetch: this.o.fetch }); }

  /** The kept token, or null when there is none; throws when that can't be known now. Never leaves the worker. */
  async token(): Promise<string | null> {
    const t = (await textIfThere(join(this.o.directory, TOKEN_FILE)))?.trim();
    return t && TOKEN_SHAPE.test(t) ? t : null;
  }

  /** Run `fn` on the kept token and API; null when not connected. For the send tool and acks. */
  async withApi<T>(fn: (api: TelegramApi, token: string) => Promise<T>): Promise<T | null> {
    const token = await this.token();
    if (!token) return null;
    try { return await fn(this.api(token), token); } catch (error) {
      // The same error (its class tells callers what it means), with the token cut out of its words.
      if (error instanceof Error) { error.message = redact(error.message, token); if (error.stack) error.stack = redact(error.stack, token); throw error; }
      throw new Error(redact(String(error), token));
    }
  }

  /** The connected bot's id (the inbound state is per bot), or null. */
  async botId(): Promise<string | null> { const p = await this.read(); return p.bot ? String(p.bot.id) : null; }

  async status(): Promise<TelegramStatus> {
    const p = await this.read();
    const connected = await this.token().then(t => !!t, () => true) && !!p.bot; // unreadable for a moment is still connected
    const code = p.code && p.code.expiresAt > this.now() && p.code.tries < CODE_TRIES ? this.shown : null;
    return {
      connected, bot: connected ? `@${p.bot!.username}` : null,
      paired: connected ? p.paired.map(u => ({ name: u.name, at: u.at })) : [],
      pairing: connected && code && p.code ? {
        code, link: `https://t.me/${p.bot!.username}?start=${code}`, expiresAt: p.code.expiresAt,
        say: botText.pairSteps(p.bot!.username, code),
      } : null,
      code: connected ? this.codeState(p) : null,
      dropped: p.dropped.count, transport: this.poller.status(),
      redaction: await this.redaction(), reactions: await this.reactions(), questions: await this.questions(), privacy: CLOUD_CHATS,
    };
  }

  /**
   * What became of the newest code, for the card in Settings: open (and the tries left once one was wrong), used up, or
   * gone (its time ran out, or a restart forgot it: only its hash is on disk). Null with none, or long after it ended.
   */
  private codeState(p: Pairing): TelegramCode | null {
    if (!p.code || p.code.expiresAt + CODE_TTL_MS <= this.now()) return null;
    if (p.code.tries >= CODE_TRIES) return { state: "used-up", left: 0 };
    return { state: this.shown && p.code.expiresAt > this.now() ? "open" : "gone", left: p.code.tries ? CODE_TRIES - p.code.tries : null };
  }

  /** The redaction setting: off with no rules until the developer (or an agent, planned) sets it. */
  async redaction(): Promise<Redaction> { return (await this.settings()).redaction; }
  /** Whether messages get reactions (eyes when saved, writing-hand while a voice note is transcribed, thumbs-up once delivered). On by default. */
  async reactions(): Promise<boolean> { return (await this.settings()).reactions; }
  /** Whether any open question goes to Telegram while the developer is on it. Off by default. */
  async questions(): Promise<boolean> { return (await this.settings()).questions; }
  private async settings(): Promise<TelegramSettings> {
    if (this.settingsKept) return this.settingsKept;
    const keep = this.o.mine?.() ?? true; // as the read starts: one that lands after the lock may still be old
    // Throws when it can't be read: redaction that is on is never taken for off.
    const saved = await jsonIfThere<{ redaction?: unknown; reactions?: unknown; questions?: unknown }>(join(this.o.directory, SETTINGS_FILE)) ?? {};
    const parsed = redactionSchema.safeParse(saved.redaction);
    // A change that landed while this read was out wins: a cold read never puts the old value back.
    const read = { redaction: parsed.success ? parsed.data as Redaction : REDACTION_OFF, reactions: saved.reactions !== false, questions: saved.questions === true };
    return keep ? this.settingsKept ??= read : read;
  }
  private settingsKept: TelegramSettings | null = null;
  private settingsLock: Promise<unknown> = Promise.resolve();
  /** One settings change at a time: read, merge, write and keep, so two changes at once both land. */
  private changeSettings(change: (now: TelegramSettings) => TelegramSettings): Promise<void> {
    const run = this.settingsLock.then(async () => {
      const next = change(await this.settings());
      await writeFileAtomic(join(this.o.directory, SETTINGS_FILE), JSON.stringify({ version: 1, ...next }), { mkdir: true });
      this.settingsKept = next;
    });
    this.settingsLock = run.catch(() => undefined);
    return run;
  }

  /** Turn redaction on or off and/or replace its rules (each a regular expression; checked before it's kept). */
  async setRedaction(change: { enable_redaction?: boolean; rules?: unknown }): Promise<TelegramStatus> {
    await this.changeSettings(now => ({ ...now, redaction: redactionSchema.parse({ enable_redaction: change.enable_redaction ?? now.redaction.enable_redaction, rules: change.rules ?? now.redaction.rules }) as Redaction }));
    return this.status();
  }

  /** Turn message reactions on or off (telegram_act `reactions`). */
  async setReactions(on: boolean): Promise<TelegramStatus> {
    await this.changeSettings(now => ({ ...now, reactions: on }));
    return this.status();
  }

  /** Send every open question to Telegram while the developer is on it, or only those about a question asked there (telegram_act `questions`). */
  async setQuestions(on: boolean): Promise<TelegramStatus> {
    await this.changeSettings(now => ({ ...now, questions: on }));
    return this.status();
  }

  /**
   * Every text the line sends, last (the inbound path's `filter`): the bot token is always cut out, and the rules
   * apply while redaction is on. What the Assistant says otherwise goes as written (Q315: everywhere, no exclusions).
   * Throws when the token or the rules can't be read now: it isn't sent unchecked, and whoever sends it tries again.
   */
  async outgoing(text: string, mode: SendMode): Promise<string | null> {
    const token = await this.token(), redaction = await this.redaction();
    try {
      const cut = token ? cutToken(text, token, mode) : text;
      return redactWithin(cut, redaction, RULE_TIMEOUT_MS, mode);
    } catch (error) {
      // Fail closed: a rule that ran too long (or threw) means the words weren't checked, so they aren't sent.
      this.o.log?.(`telegram: a redaction rule failed (${String((error as Error)?.message ?? error).slice(0, 120)}); that message wasn't sent`);
      return null;
    }
  }
  /** The live code, in memory only (the file keeps its hash). Gone after a restart: Pair again makes a new one. */
  private shown: string | null = null;

  /**
   * Connect a bot from an attached secret's file: read it once, check it with Telegram (getMe), keep a 0600 copy.
   * A different bot than before resets pairing and the offset.
   */
  async connect(secretFile: string): Promise<TelegramStatus> {
    const check = ++this.checks;
    const token = await this.readSecret(secretFile);
    let me;
    try { me = await this.api(token).getMe(); } catch (error) { throw new Error(`Telegram didn't accept that token: ${redact(String((error as Error)?.message ?? error), token)}`); }
    if (!me.is_bot || !me.username) throw new Error("That token isn't a bot's. Make one with @BotFather and attach its token.");
    if (!await this.keep(token, me, check)) throw new Error(tokenText.overtaken.problem);
    await this.firstCode(check);
    return this.status();
  }

  /**
   * Telegram's answer about a token can take seconds. Each check and each Disconnect takes the next number; `settled` is
   * the newest one that decided the line. A check that ends after a newer one decided keeps nothing (invariant 1299).
   */
  private checks = 0;
  private settled = 0;

  /** Keep a token Telegram accepted, and start polling with it. False when a Disconnect or a newer token came first. */
  private async keep(token: string, me: TgUser, check: number): Promise<boolean> {
    const kept = await this.locked(async () => {
      if (check <= this.settled) return false;
      const p = await this.read();
      const key = botKey(token), bot = { id: me.id, username: me.username!, key };
      const commit = () => writeFileAtomic(join(this.o.directory, TOKEN_FILE), token + "\n", { mode: 0o600, mkdir: true });
      // A new token for the same bot (BotFather's /revoke) keeps who is paired and every message still waiting.
      if (p.bot && p.bot.id === me.id && p.bot.key !== key) await this.poller.renew(p.bot.key, token, commit);
      else await commit();
      this.settled = Math.max(this.settled, check); // a Disconnect that is waiting for this lock stays the newest
      if (p.bot?.id === me.id) await this.save({ ...p, bot });
      else { await this.forgetUpdates(); this.shown = null; await this.save({ ...EMPTY, bot }); }
      return true;
    });
    if (kept) this.poller.wake();
    return kept;
  }

  /**
   * A token pasted into Settings' masked box (docs/channels.md#the-token), or BotFather's whole message with one in it:
   * checked with Telegram, kept only when it works, and never answered back. A refused one changes nothing, so a working
   * line stays up. With nobody paired yet the one-time code is made at once, so the card's next step is ready.
   */
  async paste(text: string): Promise<TelegramPaste> {
    const found = [...new Set(text.match(TOKENS_IN) ?? [])];
    if (found.length !== 1) return { ok: false, retry: false, ...(found.length ? tokenText.several : tokenText.shape) };
    const token = found[0]!, check = ++this.checks;
    let me: TgUser;
    try { me = await this.api(token).getMe(); } catch (error) {
      return worthRetry(error) ? { ok: false, retry: true, ...tokenText.unreachable } : { ok: false, retry: false, ...tokenText.refused };
    }
    if (!me.is_bot || !me.username) return { ok: false, retry: false, ...tokenText.refused };
    if (await this.keep(token, me, check)) await this.firstCode(check);
    if (this.settled !== check) return { ok: false, retry: false, ...tokenText.overtaken };
    return { ok: true, retry: false, problem: null, fix: null };
  }

  /**
   * With nobody paired yet the one-time code opens by itself, so the card in Settings shows its next step. The bot is
   * kept by now: a code that couldn't be written is logged, never a failed connect, and Settings can make one.
   */
  private async firstCode(check: number): Promise<void> {
    try { await this.newCode(check); } catch (error) { this.o.log?.(`telegram: the bot is connected, but its first code wasn't written (${String((error as Error)?.message ?? error).slice(0, 99)})`); }
  }

  /** Delete the kept token and forget pairing; the poller stops. */
  async disconnect(): Promise<TelegramStatus> {
    this.settled = ++this.checks; // before the lock: a token still being checked is no longer wanted
    await this.locked(async () => {
      const { dropped } = await this.read();
      await rm(join(this.o.directory, TOKEN_FILE), { force: true });
      await this.forgetUpdates();
      this.shown = null;
      await this.save({ ...EMPTY, dropped });
    });
    this.poller.wake();
    return this.status();
  }

  /** A new one-time code (replacing any open one). */
  async pair(): Promise<TelegramStatus> {
    if (!await this.newCode()) throw new Error("Connect a Telegram bot first.");
    return this.status();
  }
  /**
   * False with no bot. `check` is given for a code that opens by itself: false too when a newer check decided the line,
   * somebody is paired or a code is open, all read under the lock, so it never replaces the one Settings just made.
   */
  private newCode(check?: number): Promise<boolean> {
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
    return this.locked(async () => {
      if (check !== undefined && check !== this.settled || !await this.token()) return false;
      const p = await this.read();
      if (check !== undefined && (p.paired.length || this.shown && this.codeOpen(p))) return false;
      await this.save({ ...p, code: { hash: sha(code), expiresAt: this.now() + CODE_TTL_MS, tries: 0 } });
      this.shown = code; // only once the hash it matches is on disk
      return true;
    });
  }

  /** Remove one paired person, or everyone. By name (all who share it), user id, or `at` from the status: theirs alone. */
  async unpair(who?: string | number): Promise<TelegramStatus> {
    await this.locked(async () => {
      const p = await this.read();
      const keep = who === undefined ? [] : p.paired.filter(u => ![u.name, String(u.userId), String(u.at)].includes(String(who)));
      await this.save({ ...p, paired: keep });
    });
    return this.status();
  }

  /** Paired chats, for the send tool. */
  async chats(): Promise<PairedUser[]> { return (await this.read()).paired; }

  /**
   * One update from the poller's journal: a pairing step, a paired developer's message or press, or dropped and counted.
   * What the pairing step handles is consumed (invariant 1021): never `onMessage`, also on a replay or a retry.
   */
  async handle(update: TgUpdate): Promise<void> {
    if ((await this.read()).consumed?.includes(update.update_id)) return;
    const press = update.callback_query;
    if (press) {
      // A button under one of the bot's messages: only a paired person's counts.
      const paired = (await this.read()).paired.find(u => u.userId === press.from.id);
      if (!paired || !press.message || press.message.chat.type !== "private") return this.drop(update.update_id);
      await this.o.onPress?.({ channel: "telegram", updateId: update.update_id, chatId: press.message.chat.id, messageId: press.message.message_id, userId: paired.userId, name: paired.name, id: press.id, data: press.data ?? "" });
      return;
    }
    const message = update.message;
    if (!message?.from || message.from.is_bot || message.chat.type !== "private") return this.drop(update.update_id);
    const userId = message.from.id;
    const code = codeIn(message.text);
    const paired = (await this.read()).paired.find(u => u.userId === userId);
    if (paired) {
      // The code again (the link paired them, then they typed it), or a fresh one: consumed, never forwarded.
      if (code && await this.isPairingCode(code)) {
        await this.consume(update.update_id);
        return this.answer(message.chat.id, botText.alreadyPaired);
      }
      // A throw here leaves the update in the journal for another try (server/telegram-poller.ts).
      await this.o.onMessage?.({ channel: "telegram", updateId: update.update_id, chatId: message.chat.id, messageId: message.message_id, userId, name: paired.name, at: message.date * 1000, message });
      return;
    }
    if (code) {
      const outcome = await this.tryCode(code, message, update.update_id);
      if (outcome.kind === "paired") return this.answer(message.chat.id, await this.pairedText());
      if (outcome.kind === "wrong") return this.answer(message.chat.id, botText.wrongCode(outcome.left));
      // The guess that used the code up was made while it was open; any later one is a stranger's once someone is paired.
      if (outcome.kind === "used-up" && (outcome.now || await this.guiding()) && this.hintDue(message.chat.id, !!outcome.now)) return this.answer(message.chat.id, botText.usedUp);
      if (outcome.kind === "expired" && await this.guiding() && this.hintDue(message.chat.id)) return this.answer(message.chat.id, botText.expired);
      if (outcome.kind === "unexpected" && await this.guiding() && this.hintDue(message.chat.id)) return this.answer(message.chat.id, botText.unexpectedCode);
      return;
    }
    await this.drop(update.update_id);
    if (await this.guiding() && this.hintDue(message.chat.id)) await this.answer(message.chat.id, botText.askForCode);
  }

  /** "Paired." and what works now; the reactions' meaning only while they're on. */
  private async pairedText(): Promise<string> {
    return [botText.paired, ...(await this.reactions().catch(() => false) ? [botText.marks] : []), botText.pairedTo].join(" ");
  }

  /** The bot answers someone not paired only while pairing is possible: a code is open, or nobody is paired yet. */
  private async guiding(): Promise<boolean> {
    const p = await this.read();
    return !p.paired.length || this.codeOpen(p);
  }
  private codeOpen(p: Pairing): boolean { return !!p.code && p.code.expiresAt > this.now() && p.code.tries < CODE_TRIES; }

  /** One guiding reply per chat every `HINT_EVERY_MS` (in memory: a restart may answer once more, never a flood). */
  private hintDue(chatId: number, force = false): boolean {
    const last = this.hinted.get(chatId);
    if (!force && last !== undefined && cacheAge(this.now(), last) < HINT_EVERY_MS) return false;
    this.hinted.set(chatId, this.now());
    if (this.hinted.size > 500) this.hinted.delete(this.hinted.keys().next().value!);
    return true;
  }
  private hinted = new Map<number, number>();

  /** The open code or the one that last paired someone (recently): a paired person sending it is pairing, not talk. */
  private async isPairingCode(code: string): Promise<boolean> {
    const p = await this.read();
    const hash = sha(code);
    return (!!p.code && sameHash(hash, p.code.hash)) || (!!p.used && cacheAge(this.now(), p.used.at) < USED_KEPT_MS && sameHash(hash, p.used.hash));
  }

  /** A code from someone not paired. Its effect and the update's id are saved together: a replay changes nothing. */
  private async tryCode(code: string, message: TgMessage, updateId: number): Promise<CodeOutcome> {
    return this.locked(async () => {
      const p = await this.read();
      const consumed = [...(p.consumed ?? []), updateId].slice(-CONSUMED_KEPT);
      const hash = sha(code);
      let outcome: CodeOutcome;
      let next: Pairing = { ...p, consumed };
      if (!p.code) outcome = { kind: "unexpected" };
      else if (p.code.expiresAt <= this.now()) outcome = sameHash(hash, p.code.hash) ? { kind: "expired" } : { kind: "unexpected" };
      else if (p.code.tries >= CODE_TRIES) outcome = { kind: "used-up" };
      else if (!sameHash(hash, p.code.hash)) {
        const tries = p.code.tries + 1;
        next = { ...next, code: { ...p.code, tries } };
        outcome = tries >= CODE_TRIES ? { kind: "used-up", now: true } : { kind: "wrong", left: CODE_TRIES - tries };
      } else {
        const user: PairedUser = { userId: message.from!.id, chatId: message.chat.id, name: nameOf(message), at: this.now() };
        next = { ...next, code: null, used: { hash, at: this.now() }, paired: [...p.paired.filter(u => u.userId !== user.userId), user] };
        outcome = { kind: "paired" };
      }
      if (outcome.kind !== "paired") next = { ...next, dropped: { count: p.dropped.count + 1, lastAt: this.now() } };
      await this.save(next);
      if (outcome.kind === "paired") this.shown = null;
      return outcome;
    });
  }

  /**
   * The bot's answer while pairing: through the redaction rules like every text the line sends, retried on a network
   * failure in the background (the update is done), and only through the bot that got the message: another bot
   * connected during a retry's wait means the answer is dropped. One at a time per chat, in the order they were given: a
   * first one that is retried would else come after the next ("1 try left" under "it no longer works").
   */
  private answer(chatId: number, text: string): void {
    const stopping = this.stopping.signal;
    const got = this.token(); got.catch(() => undefined); // now, not when its turn comes: another bot may be connected by then
    const sent = (this.answers.get(chatId) ?? Promise.resolve()).then(async () => {
      const bot = await got;
      // Unchecked it never goes: while the settings can't be read it waits, and goes once they can. Sent without parse_mode.
      const kept = bot ? await whenReadable(() => this.outgoing(text, "plain").catch(error => { this.o.log?.(`telegram: a pairing reply waits: ${String((error as Error)?.message ?? error)}`); throw error; }), stopping, this.o.poll?.backoff?.min) : null;
      if (!bot || kept === null) return;
      await withRetries(() => this.withApi((api, token) => token === bot ? api.sendMessage(chatId, kept) : Promise.resolve(null)));
    }).catch(error => this.o.log?.(`telegram: pairing reply failed: ${String((error as Error)?.message ?? error)}`))
      .finally(() => { if (this.answers.get(chatId) === sent) this.answers.delete(chatId); });
    this.answers.set(chatId, sent);
  }
  /** Each chat's last answer on its way; gone once it's sent. */
  private readonly answers = new Map<number, Promise<void>>();

  private async consume(updateId: number): Promise<void> {
    await this.locked(async () => { const p = await this.read(); await this.save({ ...p, consumed: [...(p.consumed ?? []), updateId].slice(-CONSUMED_KEPT) }); });
  }

  private async drop(updateId: number): Promise<void> {
    await this.locked(async () => {
      const p = await this.read();
      await this.save({ ...p, consumed: [...(p.consumed ?? []), updateId].slice(-CONSUMED_KEPT), dropped: { count: p.dropped.count + 1, lastAt: this.now() } });
    });
  }

  /** The secret's value, only from a regular file under the secrets folder. */
  private async readSecret(path: string): Promise<string> {
    const root = await realpath(this.o.secretsDirectory).catch(() => resolve(this.o.secretsDirectory));
    const full = await realpath(resolve(path)).catch(() => null);
    if (!full || !full.startsWith(root + sep)) throw new Error("Attach the bot token with Attach Secrets and pass its file (under Paseo's secrets folder).");
    const info = await lstat(full);
    if (!info.isFile() || info.size > 256) throw new Error("That secret isn't a bot token file.");
    const token = (await readFile(full, "utf8")).trim();
    if (!TOKEN_SHAPE.test(token)) throw new Error("That secret doesn't look like a bot token (digits, a colon, then letters). Copy it again from @BotFather.");
    return token;
  }

  /** Another bot, or none: its offset and journal mean nothing now (update ids are per bot). */
  private async forgetUpdates(): Promise<void> {
    await rm(join(this.o.directory, OFFSET_FILE), { force: true });
    await rm(join(this.o.directory, JOURNAL_FILE), { force: true });
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async read(): Promise<Pairing> {
    if (this.pairing) return this.pairing;
    const keep = this.o.mine?.() ?? true;
    // Throws when it can't be read: that is never "nobody is paired".
    const p = await jsonIfThere<Pairing>(join(this.o.directory, PAIRING_FILE));
    const read: Pairing = p?.version === 1 ? { ...EMPTY, ...p, dropped: p.dropped ?? EMPTY.dropped, paired: Array.isArray(p.paired) ? p.paired : [], consumed: Array.isArray(p.consumed) ? p.consumed : [] } : { ...EMPTY };
    return keep ? this.pairing ??= read : read; // a save that landed meanwhile wins, as in settings()
  }
  /** Disk first, then memory: a failed write never leaves someone paired (or an update consumed) in memory only. */
  private async save(p: Pairing): Promise<void> {
    await writeFileAtomic(join(this.o.directory, PAIRING_FILE), JSON.stringify(p), { mkdir: true });
    this.pairing = p;
  }
}
