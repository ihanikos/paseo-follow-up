import { execFile } from "node:child_process";
import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath, rename, rm } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { homeScreen } from "./slack-text";
import { appKey, SlackSocket, type Envelope, type MayConnect, type SocketLike } from "./slack-socket";
import { LineOwner, type Ownership } from "./line-owner";
import { hardLinksWork } from "./line-owner/files";
import type { PluginCallResult } from "./call-plugin/index";
import { SLACK_PLUGIN, slackEditedSchema, slackFileSchema, slackPluginStatusSchema, slackSentSchema, type SlackDelivery, type SlackPluginStatus } from "../shared/slack-line";
import { slackContent, type SlackContent } from "./slack-content";
import { jsonIfThere, textIfThere } from "./kept-file";
import { redactAll, SlackError, slackApi, worthRetry, SLACK_API, type SlackApi, type SlackAuth, type SlackHistoryMessage } from "./slack-api";
import { UnreadableVoice } from "./slack-voice";
import { collect, PictureRefused } from "./line-images";
import { TRANSPORT_OFF, type SlackPaste, type SlackStatus } from "../shared/channel";
import { APP_ID, APP_TOKEN_SHAPE, BOT_SCOPES, BOT_TOKEN_SHAPE, MEMBER_ID, SLACK_APP_TOKEN, SLACK_BOT_TOKEN, TEAM_ID, slackBackoffReason, slackChatLink, slackCreateLink, slackDmLink, slackDmUrl, slackManifest, slackSenderIs } from "../shared/slack";
import { cacheAge } from "../shared/cache-age";
import { appPages, cleanName, explainSlackError, nameNote, noNameAsk, readToken, slackName } from "../shared/slack-setup/index.mjs";

/**
 * The Slack channel (docs/channels.md#slack): the two tokens Follow-up keeps, the one member it answers, and which
 * envelopes count.
 *
 * - **The tokens.** Connect reads two secret files once (the secret-request flow writes them under Paseo's secrets
 *   folder): the app-level token (`xapp-`, Socket Mode) and the bot token (`xoxb-`, sending). It checks the bot token
 *   with Slack (`auth.test`), opens one Socket Mode URL with the app token, and keeps 0600 copies at `slack/app-token`
 *   and `slack/bot-token`. Only this module and the socket read them: never returned, logged, synced, exported or put
 *   in a report. Disconnect deletes them.
 *   Settings' two boxes (`paste`) hand over one token at a time: each is checked with Slack and held in memory only until
 *   the pair is whole, then kept the same way. Until then a working line runs on, untouched.
 * - **Is it you.** With no member set, Settings shows a one-time code (10 minutes, five wrong tries per sender, one use); whoever
 *   sends it in a DM from the bot's workspace becomes the member. A wrong code gets no answer: only Settings says so.
 * - **One user (invariant `slack-answers-one-user`).** The line answers exactly one member (`user`) of the workspace
 *   the bot token belongs to, in a DM with the app. Anything else (another member, another workspace, a channel, a
 *   bot, the app's own echo, or anything before a member is set) gets no reply and no processing: only a count.
 */

export const APP_TOKEN_FILE = "app-token";
export const BOT_TOKEN_FILE = "bot-token";
const LINE_FILE = "line.json";
/** This plugin in the record of who has the app. */
const ME = "follow-up";
/** Added to a token file's name once the Slack plugin has the app: nothing here finds it any more, an older version included. */
const MOVED = ".moved";
/**
 * Somebody else's: settled so, or a move back here that ran out of time, which only the one who gave can settle. When that
 * one was removed nobody ever does, so for the status and for a press it counts as settled there. Nothing connects by itself.
 */
const elsewhere = (o: Ownership): boolean => o.state === "settled" ? o.owner !== ME : o.state === "expired" && o.from !== ME;
/** A file of a message the Slack plugin passed on: its id there, never an address. */
const FILE_ID = /^[0-9a-f]{32}$/;
const PLUGIN_NAME = "Paseo for Slack";
const JOURNAL_FILE = "inbox.json";
/** A send for a member who is no longer the line's: it never goes. */
export class MemberChanged extends Error {
  constructor() { super("The line's member changed: nothing meant for the member before is sent."); this.name = "MemberChanged"; }
}
/** How many redirects a file download follows (each one checked). */
const CLIP_HOPS = 3;
/** The local fake Slack's host (tests): the one place a file may come over plain HTTP. */
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/;

type Line = {
  version: 1;
  /** The workspace the bot token belongs to, and the bot user (its own messages are never the developer's). */
  team: { id: string; name: string } | null;
  bot: { userId: string; key: string } | null;
  /** The app id Slack's hello carried. */
  app: string | null;
  /** The one member the line answers. */
  user: string | null;
  /** The owner's name in the app's names ("Follow-up (alice)"); "" for none, null until set (then it is suggested). */
  name: string | null;
  /** The open one-time code: its hash only, the wrong tries of each sender (so nobody can use up another's), and who sent the last. Then the one that last set the member: sending that again is consumed. */
  code: { hash: string; expiresAt: number; tries: Record<string, number>; last: string | null } | null;
  used: { hash: string; at: number } | null;
  dropped: { count: number; lastAt: number | null };
};
const EMPTY: Line = { version: 1, team: null, bot: null, app: null, user: null, name: null, code: null, used: null, dropped: { count: 0, lastAt: null } };

/** A DM from the developer, as the rest of Follow-up sees it. */
export type SlackMessage = { channel: "slack"; key: string; dm: string; ts: string; threadTs: string | null; user: string; text: string; at: number; clip?: SlackClip | null; /** Brought only now, after a gap. */ late?: true; /** Nobody can say that they wrote it (shared/slack-line.ts): it allows and answers nothing. */ unproven?: true } & Partial<Omit<SlackContent, "text">>;
/** A voice clip attached to the developer's DM: where Slack serves it (with the bot token) and its declared size. */
export type SlackClip = { id: string; url: string; size: number; mimetype: string; /** Someone else recorded it: its words are theirs, a forwarded message's. */ theirs?: true };
/**
 * The clip of a message's files: the first audio file (Slack's recorder marks its clips slack_audio). `sender`: who sent
 * the message. A file Slack doesn't say they uploaded is someone else's voice (a clip shared from another chat).
 */
export function clipOf(files: unknown, sender: string): SlackClip | null {
  if (!Array.isArray(files)) return null;
  for (const f of files as Record<string, unknown>[]) {
    const mimetype = String(f?.mimetype ?? ""), url = f?.url_private_download ?? f?.url_private;
    if ((mimetype.startsWith("audio/") || f?.subtype === "slack_audio") && typeof url === "string" && typeof f?.id === "string")
      return { id: f.id, url, size: Number(f.size) || 0, mimetype, ...(f.user === sender ? {} : { theirs: true as const }) };
  }
  return null;
}
/** A button the developer pressed under one of the app's messages. */
export type SlackPress = { channel: "slack"; key: string; dm: string; ts: string; user: string; value: string; unproven?: true };

export type SlackChannelOptions = {
  /** `plugin-data/follow-up/slack`. */
  directory: string;
  /** Paseo's secrets folder: connect reads only files under it. */
  secretsDirectory: string;
  /** Where the record of who has the app is (`plugin-data/slack-line`), the Slack plugin's too. Left out: always this line. */
  ownerDirectory?: string;
  /** Asks the Slack plugin. Used only once the app was moved to it, or a record says it had it. */
  call?: (rpc: string, input: unknown, timeoutMs: number) => Promise<PluginCallResult>;
  /** Connected, with an owner record there: read back what came meanwhile. The first event waits until it returns. */
  onGap?: () => Promise<void>;
  /** Whether this worker holds the lock (left out: yes). What is read before that isn't kept: the previous worker may still save. */
  mine?: () => boolean;
  /** Throws, in words, where the record of a move can't be kept safely (tests: a disk without hard links). */
  links?: (directory: string) => Promise<void>;
  base?: string;
  fetch?: typeof globalThis.fetch;
  open?: (url: string) => SocketLike;
  onMessage?: (message: SlackMessage) => Promise<void>;
  onPress?: (press: SlackPress) => Promise<void>;
  /** The code just named the member, or they sent it again: greet them in that DM. */
  onPaired?: (m: { dm: string; ts: string; user: string }) => Promise<void>;
  /** The member's DM with this app, once they wrote in it, or null. Shown only inside the status's link, never logged. */
  dm?: () => Promise<string | null>;
  /** Whether ffmpeg runs on this host (AAC clips), or null while unknown: it returns at once and starts the one check. */
  ffmpeg?: () => boolean | null;
  /** A first name to suggest for the app's names, known without asking anyone (gitFirstName), or null. */
  suggestName?: () => Promise<string | null>;
  log?: (line: string) => void;
  now?: () => number;
  socket?: { backoff?: { min: number; max: number }; helloMs?: number };
};

/** The first word of the host's global git user.name, or null: read only while the setup steps show, never throws. */
export const gitFirstName = (): Promise<string | null> => new Promise(resolve =>
  execFile("git", ["config", "--global", "user.name"], { timeout: 2_000, windowsHide: true }, (error, stdout) => resolve(error ? null : cleanName(stdout).split(" ")[0] || null)));

export const CODE_TTL_MS = 10 * 60_000, CODE_TRIES = 5;
/** How long the code that set the member still counts as theirs, so sending it again never goes to the Assistant. */
const USED_KEPT_MS = 60 * 60_000;
/** No 0/O, 1/I/L: read off a screen, typed on a phone. */
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ", CODE_LENGTH = 6;
/** How long a first answer after pairing may take before Settings stops asking for it. */
const ANSWER_SOON_MS = 30_000;
/**
 * Slack's codes for "this bot can't post in that DM". The DM is the app token's app's, so the usual reason is a bot token
 * of another app. Slack's docs name no field that would prove it (a sent message's reply carries only a bot_id, 2026-12-22),
 * so the card says to check, not that it is so.
 */
const NOT_ITS_DM = new Set(["channel_not_found", "not_in_channel", "no_permission", "user_not_found"]);
/** The trouble is Slack's, not the token's: the box keeps what was pasted, for Try again. */
const SLACK_ITSELF = new Set(["network", "ratelimited", "rate_limited", "internal_error", "fatal_error", "service_unavailable", "request_timeout"]);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** A message that is a code and nothing else, however it is spaced or cased. */
export function codeIn(text: unknown): string | null {
  const t = String(text ?? "").replace(/[\s`-]/g, "").toUpperCase();
  return t.length === CODE_LENGTH && [...t].every(c => CODE_ALPHABET.includes(c)) ? t : null;
}

/** The app may read files, and Slack still doesn't serve this one (a forwarded message's, from a chat it isn't in). */
export class NoFileAccess extends Error {
  constructor() { super("Slack doesn't let the app open that file."); this.name = "NoFileAccess"; }
}
/** A link outside Slack's file host: never asked. */
export class NotSlackFile extends Error {
  constructor() { super("A file link that isn't Slack's: not downloaded."); this.name = "NotSlackFile"; }
}
/** The app has no files:read scope (made before voice): the developer is told how to add it. */
export class MissingFilesScope extends Error {
  constructor() { super("Files need the files:read scope"); this.name = "MissingFilesScope"; }
}

const DISCONNECTED = "This token wasn't saved: Slack was disconnected while it was being checked.";

export class SlackChannel {
  readonly socket: SlackSocket;
  private line: Line | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private suggested: Promise<string | null> | null = null;
  /** Tokens pasted and accepted by Slack, waiting for their pair. Memory only. */
  private pasted: { app?: { token: string; appId: string | null }; bot?: { token: string; auth: SlackAuth } } = {};
  /** How often Disconnect was pressed: a check that began before the last one keeps nothing. */
  private disconnects = 0;
  /** Slack's code when it last refused the kept bot token for a call, until it is replaced. */
  private botRefused: string | null = null;
  /** Slack's code when it refused the newest answer (null: it went, or none was sent), and until when a first one is awaited. */
  private undelivered: string | null = null;
  private answerBy = 0;
  /** The live one-time code. The file keeps only its hash, so a restart needs a new one. */
  private shown: string | null = null;
  private readonly now: () => number;
  /** Who has the app: this line, or the Slack plugin (server/line-owner). */
  private readonly owner: LineOwner | null;
  constructor(private readonly o: SlackChannelOptions) {
    this.now = o.now ?? Date.now;
    this.owner = o.ownerDirectory ? new LineOwner({ directory: o.ownerDirectory, me: ME, now: this.now }) : null;
    this.socket = new SlackSocket({
      token: () => this.token(), may: () => this.may(), journalFile: join(o.directory, JOURNAL_FILE), log: o.log, now: this.now, open: o.open,
      api: token => this.api(token), onEnvelope: envelope => this.handle(envelope), onHeld: () => this.putAside(),
      onHello: (app, recorded) => { const said = this.hello(app); return recorded ? said.then(() => this.o.onGap?.()) : undefined; }, ...o.socket,
    });
  }

  /** Switched off: what still waited for something then never connects again. Only start() does. */
  private stopped = false;
  start(): void { this.stopped = false; this.socket.start(); }
  stop(): Promise<void> { this.stopped = true; return this.socket.stop(); }
  private goOn(): void { if (!this.stopped) this.socket.start(); }

  /** Whether this line may connect to its app. With no record it does, as it always did: only the Slack plugin's move writes one. */
  private async may(): Promise<MayConnect> {
    const app = this.owner ? lineApp(await this.read(), await this.appToken()) : null;
    if (!app || (await this.owner!.read(app)).state === "none") return { may: true, again: null, recorded: false };
    return { ...await this.owner!.mayConnect(app, true), recorded: true };
  }

  /** Whether the keys put aside are `app`'s: the line can have another app since. */
  private async aside(app: string | null): Promise<boolean> {
    const token = app ? await this.kept(APP_TOKEN_FILE + MOVED, APP_TOKEN_SHAPE) : null;
    return !!token && [app, null].includes(readToken(token).appId);
  }
  /** The app token to connect with. Keys put aside come back once the record gives the app to this line again. */
  private async token(): Promise<string | null> {
    const here = await this.appToken();
    if (here || !this.owner) return here;
    const { app } = await this.read();
    if (!app || !await this.aside(app) || !(await this.owner.mayConnect(app, false)).may) return null;
    // Asked by the connection and by a status at once: whoever comes second finds them back already.
    await this.locked(async () => { for (const f of [BOT_TOKEN_FILE, APP_TOKEN_FILE]) await rename(join(this.o.directory, f + MOVED), join(this.o.directory, f)).catch(error => { if (error?.code !== "ENOENT") throw error; }); });
    return this.appToken();
  }
  /** Held, with nothing left to handle: once the app is somebody else's, its keys are put aside. */
  private async putAside(): Promise<void> {
    await this.locked(async () => {
      const app = lineApp(await this.read(), await this.appToken()), o = app ? await this.owner!.read(app) : null;
      if (!o || !elsewhere(o)) return;
      // The app token first: without it nothing connects, whatever happens to the other one.
      for (const f of [APP_TOKEN_FILE, BOT_TOKEN_FILE]) await rename(join(this.o.directory, f), join(this.o.directory, f + MOVED)).catch(error => { if (error?.code !== "ENOENT") throw error; });
      this.pasted = {}; this.botRefused = null; this.undelivered = null;
    });
  }
  /** The record already gives the app to this line, whatever its connection last saw. */
  private async oursNow(): Promise<boolean> { const o = await this.ownership().catch(() => null); return !!o && (o.state === "settled" || o.state === "trial") && o.owner === ME; }
  /** The Slack plugin has this line's app for good. Read only while there is no token here, so never on a line of its own. */
  private async away(): Promise<boolean> {
    if (!this.owner || await this.appToken()) return false;
    const { app } = await this.read(), o = app ? await this.owner.read(app) : null;
    return !!o && elsewhere(o);
  }
  private async ask(rpc: string, input: Record<string, unknown>, timeoutMs: number): Promise<PluginCallResult> {
    return this.o.call?.(rpc, { v: 1, ...input }, timeoutMs) ?? { status: "absent", reason: "not-installed" };
  }
  /** What the Slack plugin says of itself. "gone": it isn't there. "unknown": it runs without an answer or couldn't be asked, which is never "gone". */
  private async plugin(): Promise<SlackPluginStatus | "gone" | "unknown"> {
    const r = await this.ask("slack.status", {}, 4_000);
    if (r.status !== "ok") return r.status === "absent" && r.reason === "not-installed" ? "gone" : "unknown";
    const s = slackPluginStatusSchema.safeParse(r.value);
    return s.success ? s.data : "unknown";
  }
  /**
   * Whether an answer given in Slack counts as theirs. Not on an app that somebody else runs, before they said so in
   * Settings. Throws while the plugin doesn't say: the message goes when it does.
   */
  async answersCount(): Promise<boolean> {
    if (await this.appToken()) return true;
    const s = await this.plugin();
    if (s === "unknown") throw new Error(`${PLUGIN_NAME} didn't say whether answers there count. Try again in a moment.`);
    return s === "gone" || s.counts !== false;
  }
  private async moved(l: Line): Promise<NonNullable<SlackStatus["moved"]>> {
    const s = await this.plugin(), back = await this.aside(l.app);
    if (typeof s === "string") return { state: s, back };
    return { state: !s.connected || s.app !== l.app ? "off" : s.chat === ME ? "on" : "other", back };
  }

  /** Why this line can't have `app` now, in words. Null: it can, and a record there is says so from here on. */
  private async taken(app: string | null): Promise<{ problem: string; fix: string } | null> {
    if (!this.owner || !app) return null;
    const o = await this.owner.read(app);
    if (o.state === "none" || (o.state === "settled" && o.owner === ME) || (await this.owner.mayConnect(app, true)).may) return null;
    if (o.state === "trial") return { problem: `This app is being moved to ${PLUGIN_NAME}.`, fix: "Try again in two minutes." };
    const there = await this.plugin();
    if (there === "unknown") return { problem: `${PLUGIN_NAME} didn't say whether it uses this app.`, fix: "Try again in a moment." };
    if (there !== "gone" && there.connected && there.app === app) return { problem: `${PLUGIN_NAME} has this app.`, fix: "Move it back in its settings, or disconnect it there first." };
    await this.owner.claim(app);
    return null;
  }

  /** What the line has to give, for a move (server/slack-handover.ts); null while it has no app that works, or not any more. */
  async holding(): Promise<{ app: string; team: { id: string; name: string }; bot: string; name: string | null; user: string | null; directory: string } | null> {
    const l = await this.read(), token = await this.appToken(), app = lineApp(l, token);
    if (!this.owner || !token || !await this.botToken() || !app || !l.team || !l.bot) return null;
    if (l.app !== app) await this.hello(app); // the record and the keys put aside are found by it
    return { app, team: l.team, bot: l.bot.userId, name: l.name, user: l.user, directory: this.o.directory };
  }
  async ownership(): Promise<Ownership> { const l = await this.read(), app = lineApp(l, await this.appToken()); return this.owner && app ? this.owner.read(app) : { state: "none" }; }
  /** Closes the connection for good, then gives the app away until then. The line goes on, held, until that time is up. */
  async give(to: string, ms: number): Promise<number> {
    const { app } = (await this.holding())!;
    await (this.o.links ?? hardLinksWork)(this.o.ownerDirectory!);
    if (this.stopped) throw new Error("Slack was just turned off in Follow-up.");
    await this.socket.stop();
    try { return (await this.owner!.give(app, to, ms)).until; } finally { this.goOn(); }
  }
  /** While the app is tried here on its way back: it works, so it is this line's. */
  async confirm(): Promise<void> {
    const l = await this.read(), o = this.owner && l.app ? await this.owner.read(l.app) : null;
    if (o?.state === "trial" && o.owner === ME) await this.owner!.confirm(l.app!);
  }
  /** Look at the record again now, unless the line is connected already. */
  look(): void { this.goOn(); if (this.socket.status().state !== "connected") this.socket.wake(); }

  /**
   * What the Slack plugin passes on, as this line's own message or press. Only this line's app and member; anyone else only
   * when the plugin itself says that is whom it answers (somebody new sent the code there, or the app was never here).
   * Its time is Slack's own (`ts`), as for a message that comes in here: it decides whether their words still count.
   * Who gets their new messages doesn't count: a thread that began here comes here also after another agent was chosen.
   */
  async passedOn(d: SlackDelivery): Promise<{ message: SlackMessage } | { press: SlackPress }> {
    if (!this.owner || (await this.owner.read(d.app)).state === "none") throw new Error("This app wasn't moved.");
    const l = await this.read(), { user, team } = d.person;
    const mine = l.app === d.app && l.team?.id === team;
    if (!mine || l.user !== user) {
      if (!mine && await this.appToken()) throw new Error("Follow-up has a Slack app of its own.");
      const s = await this.plugin();
      if (typeof s === "string" || s.app !== d.app || s.person?.user !== user || s.person.team !== team || !MEMBER_ID.test(user) || !TEAM_ID.test(team)) throw new Error("These messages aren't for Follow-up.");
      await this.locked(async () => {
        const now = await this.read();
        await this.save({ ...(mine ? now : { ...EMPTY, name: now.name, dropped: now.dropped, team: { id: team, name: now.team?.id === team ? now.team.name : "Slack" }, app: d.app, bot: { userId: "", key: appKey(d.app) } }), user, code: null });
      });
    }
    const unproven = d.unproven ? { unproven: true as const } : {};
    if (d.kind === "press") return { press: { channel: "slack", key: d.id, dm: d.dm, ts: d.ts, user, value: d.value, ...unproven } };
    const clip = d.clip?.sources[0] ? { id: d.clip.sources[0].at, url: d.clip.sources[0].at, size: d.clip.bytes, mimetype: d.clip.type, ...(d.clip.theirs ? { theirs: true as const } : {}) } : null;
    return { message: { channel: "slack", key: `ts:${d.ts}`, dm: d.dm, ts: d.ts, threadTs: d.thread, user, text: d.text, at: Math.round(Number(d.ts) * 1000), forwards: d.forwards, undelivered: d.undelivered, cut: d.cut, pictures: d.pictures, clip, ...(d.late ? { late: true as const } : {}), ...unproven } };
  }

  /** The Web API as far as the Slack plugin does it: this line's messages, sent and rewritten there. */
  private via(l: Line): SlackApi {
    const said = (r: PluginCallResult, what: string) => { if (r.status === "ok") return r.value; throw new SlackError(0, r.status === "absent" ? `${PLUGIN_NAME} isn't running.` : `${PLUGIN_NAME} didn't answer (${what}: ${r.reason}).`); };
    const no = (r?: { code: string; words: string; retry: boolean }) => r?.retry ? new SlackError(0, r.words) : new SlackError(200, r?.code ?? "not_sent");
    const none = async (): Promise<never> => { throw new SlackError(200, "not_available"); };
    return {
      postMessage: async a => {
        const r = slackSentSchema.parse(said(await this.ask("slack.send", { key: `follow-up:${sha(a.key ?? randomUUID()).slice(0, 40)}`, person: `${l.team?.id}-${l.user}`, text: a.text.slice(0, 40_000), thread: a.thread_ts ?? null,
          ...(a.blocks ? { blocks: a.blocks } : {}), ...(a.mrkdwn === false ? { plain: true } : {}) }, 25_000), "sending"));
        if (!r.sent || !r.ts) throw no(r.refused);
        return { channel: r.dm ?? a.channel, ts: r.ts };
      },
      update: async a => {
        const r = slackEditedSchema.parse(said(await this.ask("slack.edit", { person: `${l.team?.id}-${l.user}`, ts: a.ts, text: a.text, ...(a.blocks ? { blocks: a.blocks } : {}) }, 25_000), "changing a message"));
        if (r.edited) return { channel: a.channel, ts: a.ts };
        // Sent from here, before the move.
        const before = r.refused?.code === "not_ours" ? await this.kept(BOT_TOKEN_FILE + MOVED, BOT_TOKEN_SHAPE) : null;
        if (before) return this.api(before).update(a);
        throw no(r.refused);
      },
      authTest: none, connectionsOpen: none, history: none, replies: none,
    };
  }

  /** A file of a passed-on message, from the copy the Slack plugin made on this computer. */
  private async *fromPlugin(file: string, max: number, signal: AbortSignal | undefined, tooLarge: () => Error): AsyncGenerator<Uint8Array> {
    for (;;) {
      if (signal?.aborted) throw new Error("The download was stopped before it began.");
      const r = await this.ask("slack.file", { file, max }, 28_000);
      if (r.status !== "ok") throw new Error(`${PLUGIN_NAME} didn't hand the file over (${r.reason}).`);
      const f = slackFileSchema.parse(r.value);
      if (f.state === "loading") continue; // it answers after a while, so this is no busy loop
      if (f.refused?.code === "too_large") throw tooLarge();
      if (f.refused?.code === "missing_scope") throw new MissingFilesScope();
      if (f.refused?.code === "no_access") throw new NoFileAccess();
      if (f.state !== "ready" || !f.path) throw new Error(f.refused?.words ?? "It couldn't be fetched.");
      const root = await realpath(join(dirname(this.o.ownerDirectory!), SLACK_PLUGIN)), path = await realpath(f.path);
      if (!path.startsWith(root + sep)) throw new Error("That file isn't where the Slack plugin keeps them.");
      let total = 0;
      for await (const piece of createReadStream(path, { signal }) as AsyncIterable<Uint8Array>) { total += piece.length; if (total > max) throw tooLarge(); yield piece; }
      return;
    }
  }

  /** The Web API for `token`. Only this module and the socket hold a token. */
  api(token: string): SlackApi { return slackApi({ token, base: this.o.base ?? process.env.FOLLOW_UP_SLACK_API ?? SLACK_API, fetch: this.o.fetch }); }

  /** A kept token, or null when there is none; throws when that can't be known now. */
  private async kept(file: string, shape: RegExp): Promise<string | null> {
    const t = (await textIfThere(join(this.o.directory, file)))?.trim();
    return t && shape.test(t) ? t : null;
  }
  async appToken(): Promise<string | null> { return this.kept(APP_TOKEN_FILE, APP_TOKEN_SHAPE); }
  async botToken(): Promise<string | null> { return this.kept(BOT_TOKEN_FILE, BOT_TOKEN_SHAPE); }

  /** The bot token's API as the rest of Follow-up gets it: what became of each new message is kept for the status. */
  private async sender(bot: string | null): Promise<SlackApi> {
    if (!bot) return this.via(await this.read());
    const api = this.api(bot);
    return { ...api, postMessage: async (args, signal) => {
      try {
        const posted = await api.postMessage(args, signal);
        this.undelivered = null; this.answerBy = 0;
        return posted;
      } catch (error) {
        if (error instanceof SlackError && !worthRetry(error) && !error.unauthorized && bot === await this.botToken().catch(() => null)) { this.undelivered = error.code; this.answerBy = 0; }
        throw error;
      }
    } };
  }

  /**
   * Run `fn` with the bot token's API; null when not connected. Errors come back with every token cut out. With
   * `member` (who a send is for), `fn` is started under the lock setUser takes, only while that is still the line's
   * member (invariant 1110.2): a member changed at any point before the request goes means it never goes.
   */
  async withApi<T>(fn: (api: SlackApi) => Promise<T>, member?: string | null): Promise<T | null> {
    const bot = await this.botToken();
    if (!bot && !await this.away()) return null;
    const app = await this.appToken(), api = await this.sender(bot);
    try {
      if (member === undefined) return await fn(api);
      // The request is dispatched (not awaited) under the lock: setUser waits for the dispatch, never for Slack.
      const sent = await this.locked(async () => {
        if ((await this.read()).user !== member) throw new MemberChanged();
        return { request: fn(api) };
      });
      return await sent.request;
    } catch (error) {
      if (error instanceof SlackError && error.unauthorized && bot && bot === await this.botToken().catch(() => null)) this.botRefused = error.code;
      if (error instanceof Error) { error.message = redactAll(error.message, [bot, app]); if (error.stack) error.stack = redactAll(error.stack, [bot, app]); throw error; }
      throw new Error(redactAll(String(error), [bot, app]));
    }
  }

  /**
   * A file's bytes (a clip's, an image's) as they download, with the bot token: only from Slack's file host (or the
   * local fake's own), at most `max` bytes by its declared size and again while it streams. Only the developer's files get
   * here (the one-user rule runs in handle, before onMessage).
   */
  async *download(clip: SlackClip | Pick<SlackClip, "url" | "size">, max: number, signal?: AbortSignal, tooLarge = (): Error => new UnreadableVoice(`larger than ${Math.round(max / 1024 / 1024)} MB`)): AsyncGenerator<Uint8Array> {
    if (clip.size > max) throw tooLarge();
    if (FILE_ID.test(clip.url)) return yield* this.fromPlugin(clip.url, max, signal, tooLarge);
    const url = new URL(clip.url);
    const apiHost = new URL(this.o.base ?? process.env.FOLLOW_UP_SLACK_API ?? SLACK_API).host;
    // The bot token goes only over HTTPS to Slack's file host. Plain HTTP only to the local fake (a loopback API base).
    const slackFile = (u: URL) => u.protocol === "https:" ? u.host === "files.slack.com"
      : u.protocol === "http:" && u.host === apiHost && LOOPBACK.test(u.hostname);
    if (!slackFile(url)) throw new NotSlackFile();
    // A message from before a move keeps its address, and its key is only put aside.
    const bot = await this.botToken() ?? await this.kept(BOT_TOKEN_FILE + MOVED, BOT_TOKEN_SHAPE);
    if (!bot) throw new Error("Slack isn't connected.");
    // Already over (its deadline passed, or the line stopped, while it waited its turn or the token was read): its event is gone.
    if (signal?.aborted) throw new Error("The download was stopped before it began.");
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 120_000);
    const stop = () => abort.abort();
    signal?.addEventListener("abort", stop, { once: true });
    try {
    // Redirects are followed here, a few hops at most, and each hop is checked before it's asked: the token only ever
    // goes to Slack's file host. Slack's own sign-in page (an app without files:read) means the scope.
    let at = url, res: Response;
    for (let hop = 0; ; hop++) {
      res = await (this.o.fetch ?? fetch)(at, { headers: { authorization: `Bearer ${bot}` }, redirect: "manual", signal: abort.signal }).catch((error: unknown) => {
        throw new Error(`Slack didn't serve the file: ${redactAll(errorText(error), [bot]).slice(0, 200)}`);
      });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) break;
      await res.body?.cancel();
      if (hop >= CLIP_HOPS) throw new Error("Slack sent the file through too many redirects: not downloaded.");
      const next = new URL(location, at);
      if (!slackFile(next)) {
        if (next.protocol === "https:" && /(^|\.)slack\.com$/.test(next.hostname)) throw new MissingFilesScope();
        throw new NotSlackFile();
      }
      at = next;
    }
    // Without files:read Slack answers with its sign-in page, not the file.
    if (res.status === 401 || res.status === 403 || (res.headers.get("content-type") ?? "").startsWith("text/html")) { await res.body?.cancel(); throw new MissingFilesScope(); }
    if (!res.ok || !res.body) { await res.body?.cancel(); throw new Error(`Slack didn't serve the file (HTTP ${res.status}).`); }
    if (Number(res.headers.get("content-length") ?? 0) > max) { await res.body.cancel(); throw tooLarge(); }
    let total = 0;
    for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
      total += piece.length;
      if (total > max) throw tooLarge();
      yield piece;
    }
    } catch (error) {
      if (error instanceof Error) { error.message = redactAll(error.message, [bot]); if (error.stack) error.stack = redactAll(error.stack, [bot]); }
      throw error;
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); abort.abort(); }
  }

  /**
   * An image's bytes, under the same rules. Slack answers its sign-in page both without the files:read scope and for a
   * file the app may not see, so the token's own scopes say which.
   */
  async image(url: string, max: number, signal: AbortSignal): Promise<Uint8Array> {
    try { return await collect(this.download({ url, size: 0 }, max, signal, () => new PictureRefused(`it is larger than ${Math.round(max / 1024 / 1024)} MB`)), max); } catch (error) {
      if (!(error instanceof MissingFilesScope)) throw error;
      const auth = await this.withApi(api => api.authTest()).catch(() => null);
      throw auth?.scopes?.includes("files:read") ? new NoFileAccess() : error;
    }
  }

  /** The connected app's key (the inbound state is per app), or null. */
  async appKey(): Promise<string | null> { const t = await this.appToken(); return t ? appKey(t) : await this.away() ? (await this.read()).bot!.key : null; }

  /** The one member and workspace the line answers, once both are set. */
  async developer(): Promise<{ user: string; team: string } | null> {
    const l = await this.read();
    return l.user && l.team ? { user: l.user, team: l.team.id } : null;
  }

  async status(): Promise<SlackStatus> {
    await this.token().catch(() => null); // the app may be this line's again: its keys first, so it never reads as one that was never set up
    const l = await this.read();
    // One that can't be read for a moment is still there: the line is connected, and its state says what is wrong.
    const app = await this.appToken().catch(() => "unread"), bot = await this.botToken().catch(() => "unread");
    const { held, ...transport } = this.socket.status();
    const moved: SlackStatus["moved"] | null = held && app && !await this.oursNow() ? { state: "moving", back: false } : await this.away().catch(() => false) ? await this.moved(l) : null;
    const own = !!app && !!bot && !!l.team;
    // Couldn't ask the plugin: as it was, never "not connected".
    const connected = own || moved?.state === "on" || moved?.state === "unknown";
    const refused = connected && transport.state === "unauthorized";
    const name = connected && !refused ? null : l.name ?? await (this.suggested ??= this.o.suggestName?.() ?? Promise.resolve(null)) ?? "";
    const appId = lineApp(l, app);
    const next = this.pasted;
    // A pasted token of another app than the line's needs its own pair; one of the same app needs only itself.
    const appBox = next.app ? "checked" : !app || (next.bot && !this.sameBot(l, next.bot.auth)) ? "empty" : refused ? "refused" : "kept";
    const botBox = next.bot ? "checked" : !bot || (next.app && !this.sameApp(l, app, next.app)) ? "empty" : this.botRefused ? "refused" : "kept";
    // A kept token worked once, so one Slack no longer knows was revoked: never "it may be cut short".
    const later = (code: string | null | undefined) => code === "invalid_auth" || code === "not_authed" ? "token_revoked" : code ?? "";
    const why = appBox === "refused" ? explainSlackError(later(transport.reason), "app") : botBox === "refused" ? explainSlackError(later(this.botRefused), "bot") : null;
    const open = connected && l.code ? l.code : null;
    const state = !open ? null : open.expiresAt <= this.now() || !this.shown ? "expired" : "open";
    const dm = connected ? await this.o.dm?.().catch(() => null) ?? null : null;
    return {
      ...(moved ? { moved } : {}),
      connected, team: connected ? l.team : null, app: connected ? l.app : null, user: l.user,
      dmLink: connected ? slackDmLink(l.team?.id, l.app, dm) : null, homeScreen: connected ? homeScreen(slackChatLink(l.team?.id, dm)) : null, dmUrl: connected ? slackDmUrl(l.team?.id, appId) : null, dropped: l.dropped.count,
      aacVoice: aacVoice(connected ? this.o.ffmpeg?.() ?? null : null),
      setup: name === null ? null : { name, manifest: slackManifest(name), link: slackCreateLink(name), note: nameNote("Follow-up", name), ask: slackName(name) ? null : noNameAsk("Follow-up") },
      tokens: { app: appBox, bot: botBox, why, pages: appPages(next.app ? next.app.appId : appId) },
      code: open && state ? { state, code: state === "open" ? this.shown : null, expiresAt: open.expiresAt, left: open.last ? Math.max(0, CODE_TRIES - (open.tries[open.last] ?? 0)) : null } : null,
      answer: !connected ? null : this.undelivered ? { problem: `Slack didn't deliver the last answer (${this.undelivered}).`, fix: NOT_ITS_DM.has(this.undelivered) ? "Check that both tokens come from the same app." : null }
        : this.answerBy > this.now() ? "soon" : null,
      // The reason as the plain-words key Settings says (slackBackoffReason), or null: Slack's own words stay in lastError.
      transport: moved ? { ...TRANSPORT_OFF, state: moved.state === "moving" ? "backoff" : connected ? "connected" : "off" } : connected ? { ...transport, reason: slackBackoffReason(transport.reason) } : { ...TRANSPORT_OFF, state: "off" },
    };
  }
  /** Whether a pasted app token is the line's own app's: the kept token itself, or one that names the same app. */
  private sameApp(l: Line, kept: string | null, next: { token: string; appId: string | null }): boolean { return next.token === kept || (!!next.appId && next.appId === lineApp(l, kept)); }
  private sameBot(l: Line, auth: SlackAuth): boolean { return l.team?.id === auth.team_id && l.bot?.userId === auth.user_id; }

  /**
   * One token from Settings' boxes: told apart by its prefix (the wrong box is fine), checked with Slack, and kept once
   * its pair is whole. The answer is data in plain words, never the token. A refused token changes nothing, and over a
   * line that works, one of its own tokens never pairs with a waiting one of another app: `other` says so.
   */
  async paste(text: string, box: "app" | "bot"): Promise<SlackPaste> {
    const since = this.disconnects;
    const { kind, token, appId } = readToken(text);
    const to = kind === "app" || kind === "bot" ? kind : box;
    const no = (code: string, retry = false): SlackPaste => ({ box: to, moved: to !== box, ok: false, retry, ...explainSlackError(code, to), other: null });
    if (!token || (kind !== "app" && kind !== "bot")) return no(kind === "user" ? "user_token" : kind === "config" ? "config_token" : "not_a_token");
    if (!(kind === "app" ? APP_TOKEN_SHAPE : BOT_TOKEN_SHAPE).test(token)) return no("invalid_auth");
    let auth: SlackAuth | null = null;
    try {
      if (kind === "app") await this.api(token).connectionsOpen(); else auth = await this.api(token).authTest();
    } catch (error) {
      const e = error instanceof SlackError ? error : new SlackError(0, "network");
      const code = e.status === 0 ? "network" : e.status >= 500 ? "internal_error" : e.code;
      return no(code, SLACK_ITSELF.has(code));
    }
    if (auth && (!TEAM_ID.test(auth.team_id) || !auth.bot_id)) return no("not_allowed_token_type");
    if (auth?.scopes && BOT_SCOPES.some(s => !auth.scopes!.includes(s))) return no("missing_scope");
    let not: { problem: string; fix: string } | null = null;
    const other = await this.locked(async (): Promise<SlackPaste["other"] | "disconnected"> => {
      if (since !== this.disconnects) return "disconnected";
      this.pasted = auth ? { ...this.pasted, bot: { token, auth } } : { ...this.pasted, app: { token, appId } };
      const l = await this.read(), next = this.pasted, keptApp = await this.appToken(), keptBot = await this.botToken();
      const ownApp = !!next.app && this.sameApp(l, keptApp, next.app), ownBot = !!next.bot && this.sameBot(l, next.bot.auth);
      // One is the line's own and the other isn't, so they don't match. The kept one stays, unless it no longer works
      // (or the kept pair can't deliver): then the new pair goes in, so nobody is locked out.
      let foreign: "app" | "bot" | null = null;
      if (next.app && next.bot && keptApp && keptBot && ownApp !== ownBot && !NOT_ITS_DM.has(this.undelivered ?? "")) {
        if (ownApp && !this.botRefused) { foreign = "bot"; delete next.bot; }
        else if (ownBot && this.socket.status().state !== "unauthorized") { foreign = "app"; delete next.app; }
      }
      const app = next.app?.token ?? (ownBot ? keptApp : null), bot = next.bot?.token ?? (ownApp ? keptBot : null);
      if (!app || !bot) return null;
      const theirs = await this.taken(next.app?.appId ?? lineApp(l, keptApp));
      if (theirs) { delete this.pasted[kind as "app" | "bot"]; not = theirs; return null; }
      const who = next.bot?.auth ?? { team: l.team!.name, team_id: l.team!.id, user_id: l.bot!.userId };
      // A new app token says nothing about the kept bot token: what Slack last said of it still stands.
      const still = next.bot ? null : { refused: this.botRefused, undelivered: this.undelivered };
      await this.keep(app, bot, who, next.app?.appId ?? lineApp(l, keptApp));
      if (still) { this.botRefused = still.refused; this.undelivered = still.undelivered; }
      this.socket.wake();
      return foreign && otherApp(foreign);
    });
    if (not) return { box: to, moved: to !== box, ok: false, retry: false, ...(not as { problem: string; fix: string }), other: null };
    if (other === "disconnected") return { box: to, moved: to !== box, ok: false, retry: false, problem: DISCONNECTED, fix: "Paste it again to connect.", other: null };
    return { box: to, moved: to !== box, ok: true, retry: false, problem: null, fix: null, other };
  }
  /** Drop a pasted token that waits for its pair (Change in Settings). What the line keeps stays as it is. */
  async forget(box: "app" | "bot"): Promise<void> {
    await this.locked(async () => { const { ...rest } = this.pasted; delete rest[box]; this.pasted = rest; });
  }

  /**
   * Keep a checked pair (under the lock): 0600 copies, then the line. Another workspace than before forgets the member;
   * with no member, the one-time code opens.
   */
  private async keep(app: string, bot: string, auth: SlackAuth, appId: string | null, user?: string): Promise<void> {
    const l = await this.read();
    const same = l.team?.id === auth.team_id;
    await writeFileAtomic(join(this.o.directory, APP_TOKEN_FILE), app + "\n", { mode: 0o600, mkdir: true });
    await writeFileAtomic(join(this.o.directory, BOT_TOKEN_FILE), bot + "\n", { mode: 0o600, mkdir: true });
    await this.dropAside();
    if (!same || l.bot?.key !== appKey(app)) await rm(join(this.o.directory, JOURNAL_FILE), { force: true });
    const member = user ?? (same ? l.user : null);
    const code = member ? null : this.newCode();
    await this.save({ ...EMPTY, name: l.name, dropped: l.dropped, team: { id: auth.team_id, name: String(auth.team ?? "").slice(0, 80) || auth.team_id },
      bot: { userId: auth.user_id, key: appKey(app) }, app: appId, user: member, code: code?.kept ?? null });
    this.shown = code?.code ?? null;
    this.pasted = {}; this.botRefused = null; this.undelivered = null; this.answerBy = 0;
  }

  private async dropAside(): Promise<void> { for (const f of [APP_TOKEN_FILE, BOT_TOKEN_FILE]) await rm(join(this.o.directory, f + MOVED), { force: true }); }

  private newCode() {
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
    return { code, kept: { hash: sha(code), expiresAt: this.now() + CODE_TTL_MS, tries: {}, last: null } };
  }
  /** A fresh one-time code (the one before stops working). A member already set stays until someone sends it. */
  async startCode(): Promise<SlackStatus> {
    await this.locked(async () => {
      if (!await this.botToken() || !await this.appToken()) throw new Error("Connect Slack first: the code is sent to your app in Slack.");
      const { code, kept } = this.newCode();
      await this.save({ ...await this.read(), code: kept });
      this.shown = code; // only once the hash it matches is on disk
    });
    return this.status();
  }

  /**
   * A code someone sent in a DM. "member": it was right, and they are the member now (or already were). Its effect is
   * saved before anything is said; a wrong one only counts.
   */
  private async tryCode(code: string, user: string): Promise<"member" | "wrong" | "none"> {
    return this.locked(async () => {
      const l = await this.read(), hash = sha(code), mine = l.user === user;
      const live = l.code && l.code.expiresAt > this.now() ? l.code : null;
      const tried = live && Object.hasOwn(live.tries, user) ? live.tries[user]! : 0;
      if (live && tried < CODE_TRIES && sameHash(hash, live.hash)) {
        await this.save({ ...l, user, code: null, used: { hash, at: this.now() } });
        this.shown = null; this.answerBy = this.now() + ANSWER_SOON_MS;
        return "member";
      }
      if (mine) return l.used && cacheAge(this.now(), l.used.at) < USED_KEPT_MS && sameHash(hash, l.used.hash) ? "member" : "none";
      if (live && tried < CODE_TRIES) await this.save({ ...l, code: { ...live, tries: { ...live.tries, [user]: tried + 1 }, last: user } });
      return "wrong";
    });
  }

  /**
   * Connect from two secret files (SLACK_APP_TOKEN, SLACK_BOT_TOKEN): read each once, check them with Slack, keep 0600
   * copies. `user` (optional here) sets the one member the line answers. Another workspace than before forgets the
   * member, so a token from elsewhere never inherits who to answer.
   */
  async connect(input: { app_token_file: string; bot_token_file: string; user?: string }): Promise<SlackStatus> {
    const since = this.disconnects;
    const app = await this.readSecret(input.app_token_file, APP_TOKEN_SHAPE, SLACK_APP_TOKEN);
    const bot = await this.readSecret(input.bot_token_file, BOT_TOKEN_SHAPE, SLACK_BOT_TOKEN);
    if (input.user !== undefined && !MEMBER_ID.test(input.user)) throw new Error(memberHelp);
    let auth;
    try { auth = await this.api(bot).authTest(); } catch (error) { throw new Error(`Slack didn't accept the bot token: ${redactAll(errorText(error), [app, bot])}`); }
    if (!TEAM_ID.test(auth.team_id) || !auth.bot_id) throw new Error("That isn't a bot token (xoxb-). Copy the Bot User OAuth Token from the app's Install App page.");
    try { await this.api(app).connectionsOpen(); } catch (error) { throw new Error(`Slack didn't accept the app-level token: ${redactAll(errorText(error), [app, bot])}. Make one under Basic Information, App-Level Tokens, with the connections:write scope.`); }
    await this.locked(async () => {
      if (since !== this.disconnects) throw new Error(DISCONNECTED);
      const theirs = await this.taken(readToken(app).appId);
      if (theirs) throw new Error(`${theirs.problem} ${theirs.fix}`);
      const l = await this.read();
      const kept = l.team?.id === auth.team_id && l.bot?.key === appKey(app) ? l.app : null;
      await this.keep(app, bot, auth, readToken(app).appId ?? kept, input.user);
    });
    this.socket.wake();
    return this.status();
  }

  /** The app is the Slack plugin's, and that one is gone or doesn't use it: connect here again with the keys put aside. */
  async connectAgain(): Promise<SlackStatus> {
    if (!await this.away() || !await this.aside((await this.read()).app)) throw new Error("Connect needs app_token_file and bot_token_file: the files request_secrets wrote for SLACK_APP_TOKEN and SLACK_BOT_TOKEN.");
    const theirs = await this.taken((await this.read()).app);
    if (theirs) throw new Error(`${theirs.problem} ${theirs.fix}`);
    this.goOn(); this.socket.wake();
    return this.status();
  }

  /** Set the one member the line answers (their member id: Profile, the menu, Copy member ID). */
  async setUser(user: string): Promise<SlackStatus> {
    if (!MEMBER_ID.test(user)) throw new Error(memberHelp);
    await this.locked(async () => { const l = await this.read(); await this.save({ ...l, user, code: null }); this.shown = null; });
    return this.status();
  }

  /** Set the owner's name for the app's names; "" for none. An app that already exists keeps its name in Slack. */
  async setName(name: string): Promise<SlackStatus> {
    await this.locked(async () => { const l = await this.read(); await this.save({ ...l, name: cleanName(name) }); });
    return this.status();
  }

  /** Delete the kept tokens and the journal; the socket closes. The member is kept for a reconnect to the same workspace. */
  async disconnect(): Promise<SlackStatus> {
    const o = this.owner && await this.appToken() ? await this.ownership() : null;
    if (o?.state === "trial") throw new Error("Your Slack app is being moved right now. Try again in two minutes.");
    if (await this.away() && ["on", "unknown"].includes((await this.moved(await this.read())).state)) throw new Error(`${PLUGIN_NAME} has your Slack app and passes your messages on here. Choose another agent for them in its settings.`);
    this.disconnects++; // before the lock: a token still being checked is no longer wanted
    await this.locked(async () => {
      const l = await this.read();
      await rm(join(this.o.directory, APP_TOKEN_FILE), { force: true });
      await rm(join(this.o.directory, BOT_TOKEN_FILE), { force: true });
      await this.dropAside();
      await rm(join(this.o.directory, JOURNAL_FILE), { force: true });
      await this.save({ ...EMPTY, name: l.name, user: l.user, team: l.team, dropped: l.dropped });
      this.pasted = {}; this.botRefused = null; this.shown = null; this.undelivered = null; this.answerBy = 0;
    });
    this.socket.wake();
    return this.status();
  }

  /** Every text the line sends, last: both tokens always cut out. */
  async outgoing(text: string): Promise<string> {
    return redactAll(text, [await this.appToken(), await this.botToken()]);
  }

  /** Whether these words are the open one-time code, or the one that set the member: read back, that is never a message. */
  private async isCode(code: string): Promise<boolean> { const { used, code: open } = await this.read(); return [used?.hash, open?.hash].some(h => !!h && sameHash(sha(code), h)); }

  private async hello(app: string | null): Promise<void> {
    if (!app || !APP_ID.test(app)) return;
    await this.locked(async () => { const l = await this.read(); if (l.app !== app) await this.save({ ...l, app }); }).catch(() => undefined);
  }

  /** A message from the DM's history, by the same rules as one that arrives. */
  readBack(m: SlackHistoryMessage, dm: string): Promise<void> {
    return this.read().then(l => this.handle({ type: "events_api", payload: { team_id: l.team?.id, event_id: `ts:${m.ts}`, event: { ...m, type: "message", channel: dm, channel_type: "im" } } }, true));
  }

  /**
   * One envelope from the socket's journal: the developer's DM or press goes on; everything else is counted and
   * dropped with no reply (the one-user rule). A throw leaves the envelope in the journal for another try.
   */
  async handle(envelope: Envelope, readBack = false): Promise<void> {
    const l = await this.read();
    const line = { user: l.user, team: l.team?.id ?? null };
    const p = envelope.payload ?? {};
    if (envelope.type === "events_api") {
      const e = p.event ?? {};
      if (e.type !== "message") return; // not a message (the app subscribes to message.im only): nothing to count
      // The app's own messages echo back as events: never the developer's and never counted.
      if (e.user && e.user === l.bot?.userId) return;
      const edit = typeof e.subtype === "string" && e.subtype !== "file_share" && e.subtype !== "thread_broadcast" && e.subtype !== "me_message";
      const sender = { user: e.user, team: e.team ?? p.team_id, im: e.channel_type === "im", bot: !!e.bot_id || e.subtype === "bot_message" };
      // The one-time code: a DM from a real member of the bot's own workspace (never an app's message, never someone from another workspace in a shared channel).
      const code = edit || !sender.im || sender.bot || e.app_id || e.bot_profile ? null : codeIn(e.text);
      if (code && readBack && await this.isCode(code)) return;
      const home = line.team && [p.team_id, e.team, e.user_team, e.source_team].every(t => t === undefined || t === null || t === line.team) && !!(e.team ?? p.team_id);
      if (code && !readBack && home && typeof e.user === "string" && MEMBER_ID.test(e.user) && e.user !== "USLACKBOT") {
        const said = await this.tryCode(code, e.user);
        if (said === "member") return this.o.onPaired?.({ dm: String(e.channel), ts: String(e.ts), user: e.user });
        if (said === "wrong") return this.drop();
      }
      if (edit || slackSenderIs(sender, line) !== "developer") return this.drop();
      await this.o.onMessage?.({ channel: "slack", key: String(p.event_id ?? e.ts), dm: String(e.channel), ts: String(e.ts), threadTs: e.thread_ts ? String(e.thread_ts) : null,
        user: String(e.user), ...slackContent(e), at: Math.round(Number(e.ts) * 1000) || this.now(), clip: clipOf(e.files, String(e.user)), ...(readBack ? { late: true as const } : {}) });
      return;
    }
    if (envelope.type === "interactive" && p.type === "block_actions") {
      const action = Array.isArray(p.actions) ? p.actions[0] : null;
      const dm = p.channel?.id ?? p.container?.channel_id;
      const sender = { user: p.user?.id, team: p.user?.team_id ?? p.team?.id, im: typeof dm === "string" && dm.startsWith("D") };
      if (!action || slackSenderIs(sender, line) !== "developer") return this.drop();
      await this.o.onPress?.({ channel: "slack", key: String(p.trigger_id ?? action.action_ts), dm: String(dm), ts: String(p.container?.message_ts ?? p.message?.ts ?? ""), user: String(p.user.id), value: String(action.value ?? "") });
      return;
    }
    if (envelope.type === "slash_commands" || envelope.type === "interactive") return this.drop();
  }

  private async drop(): Promise<void> {
    await this.locked(async () => { const l = await this.read(); await this.save({ ...l, dropped: { count: l.dropped.count + 1, lastAt: this.now() } }); });
  }

  /** A secret's value, only from a regular file under the secrets folder. */
  private async readSecret(path: string, shape: RegExp, name: string): Promise<string> {
    const root = await realpath(this.o.secretsDirectory).catch(() => resolve(this.o.secretsDirectory));
    const full = await realpath(resolve(path)).catch(() => null);
    if (!full || !full.startsWith(root + sep)) throw new Error(`Ask for ${name} with request_secrets and pass the file it wrote (under Paseo's secrets folder).`);
    const info = await lstat(full);
    if (!info.isFile() || info.size > 512) throw new Error(`That secret isn't a ${name} file.`);
    const token = (await readFile(full, "utf8")).trim();
    if (!shape.test(token)) throw new Error(name === SLACK_APP_TOKEN ? "That doesn't look like an app-level token (xapp-...)." : "That doesn't look like a bot token (xoxb-...).");
    return token;
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async read(): Promise<Line> {
    if (this.line) return this.line;
    const keep = this.o.mine?.() ?? true; // as the read starts: one that lands after the lock may still be old
    // Throws when it can't be read: that is never "no member".
    const l = await jsonIfThere<Line>(join(this.o.directory, LINE_FILE));
    const read: Line = l?.version === 1 ? { ...EMPTY, ...l, dropped: l.dropped ?? EMPTY.dropped } : { ...EMPTY };
    return keep ? this.line ??= read : read; // a save that landed meanwhile wins
  }
  private async save(l: Line): Promise<void> {
    await writeFileAtomic(join(this.o.directory, LINE_FILE), JSON.stringify(l), { mkdir: true });
    this.line = l;
  }
}

/** The line's app id: what Slack's hello said, or (a line that never heard one) the id inside its app token. */
const lineApp = (l: Line, appToken: string | null): string | null => l.app ?? readToken(appToken ?? "").appId;
const otherApp = (box: "app" | "bot") => ({
  problem: `That ${box === "app" ? "App-level token" : "Bot token"} is from another app, so the saved one stays.`,
  fix: "To use the other app, paste both of its tokens. If the saved one is wrong, disconnect first.",
});
const memberHelp = "That isn't a Slack member id (U or W, then letters and digits). In Slack: your profile, the menu, Copy member ID.";
/** Never waits on the ffmpeg check (a status reply is fast): unknown reads as null until it settles. */
const aacVoice = (ready: boolean | null): SlackStatus["aacVoice"] => ready === null ? null : ready ? "ready" : "needs-ffmpeg";
const errorText = (error: unknown) => error instanceof SlackError ? error.code : String((error as Error)?.message ?? error);
